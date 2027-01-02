const { assert, importModule, readSource, runSuite } = require('./helpers/test-env.cjs');
const { createDeferred } = require('./helpers/deferred.cjs');

async function createRepoHarness() {
    const { createMemoryQQV2StateStore } = await importModule('modules/qq-v2/storage/state-store.js');
    const { createQQV2Repository } = await importModule('modules/qq-v2/domain/repository.js');
    const stateStore = createMemoryQQV2StateStore();
    return { stateStore, repository: createQQV2Repository({ stateStore }) };
}

async function createRepository() {
    return (await createRepoHarness()).repository;
}

async function testDomainIsolationQuotesAndGroupRules() {
    // 1) Scope isolation & stable people
    {
        const repo = await createRepository();
        const first = await repo.createPrivateConversation('scope-a', { name: '  林知夏  ' });
        const duplicate = await repo.createPrivateConversation('scope-a', { name: '林知夏' });
        const otherScope = await repo.createPrivateConversation('scope-b', { name: '林知夏' });
        assert.equal(first.created, true);
        assert.equal(duplicate.created, true);
        assert.notEqual(duplicate.conversation.conversationId, first.conversation.conversationId);
        assert.notEqual(otherScope.person.personId, first.person.personId);
        assert.equal((await repo.listConversations('scope-a')).length, 2);
        assert.equal((await repo.listConversations('scope-b')).length, 1);
    }

    // 2) StoryTime & deleted quote redaction
    {
        const repo = await createRepository();
        const { conversation, person } = await repo.createPrivateConversation('scope-a', { name: '林知夏' });
        const [first] = await repo.appendMessages('scope-a', conversation.conversationId, [{ senderId: '__self__', senderType: 'self', type: 'text', content: '第一句', storyTime: '' }]);
        const [reply] = await repo.appendMessages('scope-a', conversation.conversationId, [{ senderId: person.personId, senderType: 'person', type: 'text', content: '回复第一句', quoteMessageId: first.messageId, storyTime: '2042-05-01 10:00' }]);
        assert.equal(first.storyTime, '');
        assert.equal(first.sequence, 1);
        assert.equal(reply.sequence, 2);
        const before = await repo.listMessages('scope-a', conversation.conversationId);
        assert.equal(before.at(-1).quote.senderName, '用户');
        assert.equal(before.at(-1).quote.storyTime, '');
        const deletion = await repo.deleteMessages('scope-a', conversation.conversationId, [first.messageId, 'missing-message']);
        assert.deepEqual(deletion.deletedMessageIds, [first.messageId]);
        const messages = await repo.listMessages('scope-a', conversation.conversationId);
        assert.equal(messages.length, 1);
        assert.equal(messages[0].quote.status, 'deleted');
        assert.equal(messages[0].quote.content, '');
    }

    // 3) Group permissions, mute, kick, reinvite, NPC continuation after exit & leave/owner-transfer guard
    {
        const repo = await createRepository();
        const alice = await repo.createPrivateConversation('scope-a', { name: 'Alice' });
        const bob = await repo.createPrivateConversation('scope-a', { name: 'Bob' });
        const charlie = await repo.createPrivateConversation('scope-a', { name: 'Charlie' });
        const group = await repo.createGroupConversation('scope-a', { name: '测试群', memberIds: [alice.person.personId, bob.person.personId], ownerId: alice.person.personId });

        await repo.appointAdministrator('scope-a', group.group.groupId, alice.person.personId, bob.person.personId, '2042-05-01 10:00');
        assert.equal((await repo.listMessages('scope-a', group.conversation.conversationId)).at(-1).content, 'Bob已被设为管理员');
        await repo.muteGroupMember('scope-a', group.group.groupId, bob.person.personId, '__self__', '1 小时', '2042-05-01 10:00');
        await assert.rejects(() => repo.appendMessages('scope-a', group.conversation.conversationId, [{ senderId: '__self__', senderType: 'self', type: 'text', content: '我被禁言了', storyTime: '2042-05-01 10:30' }]), /禁言/);

        await repo.kickGroupMember('scope-a', group.group.groupId, alice.person.personId, '__self__', '2042-05-01 10:31');
        assert.equal((await repo.getConversation('scope-a', group.conversation.conversationId)).status, 'exited');
        assert.equal((await repo.appendMessages('scope-a', group.conversation.conversationId, [{ senderId: bob.person.personId, senderType: 'person', type: 'text', content: '她退群之后我们继续聊。', storyTime: '2042-05-01 10:31' }]))[0].content, '她退群之后我们继续聊。');
        await assert.rejects(() => repo.appendMessages('scope-a', group.conversation.conversationId, [{ senderId: '__self__', senderType: 'self', type: 'text', content: '退出后不能发言', storyTime: '2042-05-01 10:31' }]), /已退出|只读|不在当前群聊/);
        await repo.reinviteSelf('scope-a', group.group.groupId, alice.person.personId, '2042-05-01 10:32');
        assert.equal((await repo.getConversation('scope-a', group.conversation.conversationId)).status, 'active');
        assert.equal((await repo.getGroup('scope-a', group.group.groupId)).selfRole, 'member');

        // Member leave returns pending transfers; owner must transfer first
        const memberGroup = await repo.createGroupConversation('scope-a', { name: '成员退群测试', memberIds: [alice.person.personId, bob.person.personId], ownerId: alice.person.personId });
        const [pendingTransfer] = await repo.appendMessages('scope-a', memberGroup.conversation.conversationId, [{
            senderId: alice.person.personId, senderType: 'person', type: 'transfer', content: '退群前给你的转账',
            storyTime: '2026-09-04 10:00', transfer: { amount: '100', recipientId: '__self__', status: 'pending' },
        }]);
        await repo.manageGroup('scope-a', { groupId: memberGroup.group.groupId, action: 'leave', storyTime: '2026-09-04 10:01' });
        const leftGroup = await repo.getGroup('scope-a', memberGroup.group.groupId);
        const leftMessages = await repo.listMessages('scope-a', memberGroup.conversation.conversationId);
        assert.equal(leftGroup.selfExited, true);
        assert.equal(leftGroup.selfRole, 'member');
        assert.equal((await repo.getConversation('scope-a', memberGroup.conversation.conversationId)).status, 'exited');
        assert.equal(leftMessages.find((m) => m.messageId === pendingTransfer.messageId).transfer.status, 'returned');
        assert.equal(leftMessages.at(-1).content, '用户退出了群聊');
        await assert.rejects(() => repo.appendMessages('scope-a', memberGroup.conversation.conversationId, [{ senderId: '__self__', senderType: 'self', type: 'text', content: '退出后不能再发言', storyTime: '2026-09-04 10:02' }]), (e) => e?.code === 'group_read_only');
        assert.equal((await repo.appendMessages('scope-a', memberGroup.conversation.conversationId, [{ senderId: bob.person.personId, senderType: 'person', type: 'text', content: 'NPC 继续聊天', storyTime: '2026-09-04 10:03' }]))[0].content, 'NPC 继续聊天');

        const ownerGroup = await repo.createGroupConversation('scope-a', { name: '群主退群测试', memberIds: [alice.person.personId, bob.person.personId] });
        await assert.rejects(() => repo.manageGroup('scope-a', { groupId: ownerGroup.group.groupId, action: 'leave', storyTime: '2026-09-04 10:04' }), (e) => e?.code === 'group_owner_must_transfer');
        assert.equal((await repo.getConversation('scope-a', ownerGroup.conversation.conversationId)).status, 'active');

        // Real permission enforcement (rename, add, appoint-admin, mute, transfer-owner)
        const groupId = ownerGroup.group.groupId;
        assert.equal((await repo.manageGroup('scope-a', { groupId, action: 'rename', value: 'Renamed group', storyTime: '2042-05-01 10:00' })).name, 'Renamed group');
        assert.deepEqual((await repo.manageGroup('scope-a', { groupId, action: 'add', targetPersonId: charlie.person.personId, storyTime: '2042-05-01 10:01' })).memberIds.sort(), [alice.person.personId, bob.person.personId, charlie.person.personId].sort());
        await repo.manageGroup('scope-a', { groupId, action: 'appoint-admin', targetPersonId: alice.person.personId, storyTime: '2042-05-01 10:02' });
        await repo.manageGroup('scope-a', { groupId, action: 'mute', targetPersonId: alice.person.personId, duration: '1 小时', storyTime: '2042-05-01 10:03' });
        await assert.rejects(() => repo.appendMessages('scope-a', ownerGroup.conversation.conversationId, [{ senderId: alice.person.personId, senderType: 'person', type: 'text', content: 'Muted message', storyTime: '2042-05-01 10:04' }]), (e) => e?.code === 'group_member_muted');
        await repo.manageGroup('scope-a', { groupId, action: 'transfer-owner', targetPersonId: alice.person.personId, storyTime: '2042-05-01 10:05' });
        await assert.rejects(() => repo.manageGroup('scope-a', { groupId, action: 'rename', value: 'Forbidden rename' }), (e) => e?.code === 'permission_denied');
    }
}

async function testDomainAssetsTransfersProfilesActionsAndScopedTx() {
    // 1) Deletion modes, asset cleanup & avatar retention/replacement
    {
        const repo = await createRepository();
        const alice = await repo.createPrivateConversation('scope-a', { name: 'Alice' });
        const bob = await repo.createPrivateConversation('scope-a', { name: 'Bob' });
        const charlie = await repo.createPrivateConversation('scope-a', { name: 'Charlie' });
        const ownedGroup = await repo.createGroupConversation('scope-a', { name: 'Owned group', memberIds: [alice.person.personId, bob.person.personId] });
        await repo.saveScopeAsset('scope-a', { conversationId: alice.conversation.conversationId, kind: 'background', blob: new Blob(['asset']) });
        assert.equal((await repo.deleteConversation('scope-a', alice.conversation.conversationId)).mode, 'private');
        assert.ok(await repo.getPerson('scope-a', alice.person.personId));
        assert.equal((await repo.listScopeAssets('scope-a', alice.conversation.conversationId)).length, 0);
        assert.equal((await repo.deleteConversation('scope-a', charlie.conversation.conversationId)).mode, 'private');

        await repo.appendMessages('scope-a', ownedGroup.conversation.conversationId, [{ senderId: '__self__', senderType: 'self', type: 'text', content: '清空前的群消息', storyTime: '2026-09-04 11:00' }]);
        assert.equal((await repo.deleteConversation('scope-a', ownedGroup.conversation.conversationId)).mode, 'group-history');
        assert.ok(await repo.getGroup('scope-a', ownedGroup.group.groupId));
        assert.ok(await repo.getConversation('scope-a', ownedGroup.conversation.conversationId));
        assert.deepEqual(await repo.listMessages('scope-a', ownedGroup.conversation.conversationId), []);
        const joinedGroup = await repo.createGroupConversation('scope-a', { name: 'Joined group', memberIds: [alice.person.personId, bob.person.personId], ownerId: alice.person.personId });
        assert.equal((await repo.deleteConversation('scope-a', joinedGroup.conversation.conversationId)).mode, 'group-history');
        assert.ok(await repo.getGroup('scope-a', joinedGroup.group.groupId));
    }

    // 2) Historical avatars, private/group profiles, unread counter & scoped media validation
    {
        const repo = await createRepository();
        const chat = await repo.createPrivateConversation('scope-a', { name: 'Alice' });
        const origAvatar = await repo.saveScopeAsset('scope-a', { kind: 'avatar', blob: new Blob(['orig'], { type: 'image/webp' }), mimeType: 'image/webp' });
        await repo.updatePrivateProfile('scope-a', chat.conversation.conversationId, { avatarAssetId: origAvatar.assetId });
        await repo.appendMessages('scope-a', chat.conversation.conversationId, [{ senderId: chat.person.personId, senderType: 'person', type: 'text', content: 'A historical reply', storyTime: '2042-05-01 10:00' }]);
        const nextAvatar = await repo.saveScopeAsset('scope-a', { kind: 'avatar', blob: new Blob(['next'], { type: 'image/webp' }), mimeType: 'image/webp' });
        await repo.updatePrivateProfile('scope-a', chat.conversation.conversationId, { avatarAssetId: nextAvatar.assetId });
        const [msg] = await repo.listMessages('scope-a', chat.conversation.conversationId);
        assert.equal(msg.senderName, 'Alice');
        assert.equal(msg.senderAvatarAssetId, nextAvatar.assetId);
        assert.equal((await repo.listScopeAssets('scope-a')).some((a) => a.assetId === origAvatar.assetId), false);

        await repo.deleteConversation('scope-a', chat.conversation.conversationId);
        const remaining = new Set((await repo.listScopeAssets('scope-a')).map((a) => a.assetId));
        assert.equal(remaining.has(origAvatar.assetId), false);
        assert.equal(remaining.has(nextAvatar.assetId), true);
        assert.equal((await repo.getPerson('scope-a', chat.person.personId)).formalName, 'Alice');

        // Private profile media scoping + group profile isolation + unread clearing
        const p2 = await repo.createPrivateConversation('scope-a', { name: 'Bob' });
        const bg = await repo.saveScopeAsset('scope-a', { conversationId: p2.conversation.conversationId, kind: 'background', blob: new Blob(['bg'], { type: 'image/webp' }), mimeType: 'image/webp' });
        const av = await repo.saveScopeAsset('scope-a', { kind: 'avatar', blob: new Blob(['av'], { type: 'image/webp' }), mimeType: 'image/webp' });
        await repo.ensureScope('scope-b');
        const foreign = await repo.saveScopeAsset('scope-b', { kind: 'avatar', blob: new Blob(['f'], { type: 'image/webp' }), mimeType: 'image/webp' });
        const updated = await repo.updatePrivateProfile('scope-a', p2.conversation.conversationId, { remark: 'Bobby', avatarAssetId: av.assetId, backgroundAssetId: bg.assetId, formalName: 'Bobby' });
        assert.equal(updated.person.formalName, 'Bobby');
        assert.equal(updated.conversation.remark, 'Bobby');
        assert.equal(updated.conversation.backgroundAssetId, bg.assetId);
        await assert.rejects(() => repo.updatePrivateProfile('scope-a', p2.conversation.conversationId, { avatarAssetId: foreign.assetId }), (e) => e?.code === 'asset_not_found');
        await assert.rejects(() => repo.updatePrivateProfile('scope-a', p2.conversation.conversationId, { avatarAssetId: bg.assetId }), (e) => e?.code === 'asset_kind_mismatch');
        await assert.rejects(() => repo.updatePrivateProfile('scope-a', p2.conversation.conversationId, { backgroundAssetId: av.assetId }), (e) => e?.code === 'asset_kind_mismatch');

        const grp = await repo.createGroupConversation('scope-a', { name: 'Original group', memberIds: [chat.person.personId, p2.person.personId] });
        const gbg = await repo.saveScopeAsset('scope-a', { conversationId: grp.conversation.conversationId, kind: 'background', blob: new Blob(['gbg'], { type: 'image/webp' }), mimeType: 'image/webp' });
        const gRes = await repo.updateGroupProfile('scope-a', grp.conversation.conversationId, { backgroundAssetId: gbg.assetId, name: 'Must not bypass' });
        assert.equal(gRes.group.name, 'Original group');
        assert.equal(gRes.conversation.backgroundAssetId, gbg.assetId);
        await assert.rejects(() => repo.updateGroupProfile('scope-a', p2.conversation.conversationId, {}), (e) => e?.code === 'group_conversation_required');

        assert.equal((await repo.incrementConversationUnread('scope-a', p2.conversation.conversationId, 2)).unreadCount, 2);
        assert.equal((await repo.openConversation('scope-a', p2.conversation.conversationId)).unreadCount, 0);
        await assert.rejects(() => repo.incrementConversationUnread('scope-a', p2.conversation.conversationId, 0), (e) => e?.code === 'unread_increment_invalid');
    }

    // 3) Transfers (private & group) + atomic AI actions + create-private first-message guard
    {
        const repo = await createRepository();
        const alice = await repo.createPrivateConversation('scope-a', { name: 'Alice' });
        const bob = await repo.createPrivateConversation('scope-a', { name: 'Bob' });
        const [t1] = await repo.appendMessages('scope-a', alice.conversation.conversationId, [{
            senderId: alice.person.personId, senderType: 'person', type: 'transfer', content: 'Travel funds',
            storyTime: '2042-05-01 10:00', transfer: { amount: '88', currency: 'USD', note: 'Travel funds', status: 'pending' },
        }]);
        const handled = await repo.handleIncomingTransfer('scope-a', alice.conversation.conversationId, t1.messageId, 'accept', '2042-05-01 10:05');
        assert.equal(handled.transfer.status, 'accepted');
        assert.equal(handled.transfer.handledStoryTime, '2042-05-01 10:05');
        await assert.rejects(() => repo.handleIncomingTransfer('scope-a', alice.conversation.conversationId, t1.messageId, 'return', '2042-05-01 10:06'), (e) => e?.code === 'transfer_not_pending');

        const group = await repo.createGroupConversation('scope-a', { name: 'Transfer group', memberIds: [alice.person.personId, bob.person.personId] });
        const cid = group.conversation.conversationId;
        const [incoming] = await repo.appendMessages('scope-a', cid, [{ senderId: alice.person.personId, senderType: 'person', type: 'transfer', content: '给你', storyTime: '2026-09-04 10:00', transfer: { amount: '100', recipientId: '__self__', status: 'pending' } }]);
        assert.equal((await repo.handleIncomingTransfer('scope-a', cid, incoming.messageId, 'accept', '2026-09-04 10:01')).transfer.status, 'accepted');
        const [npcTransfer] = await repo.appendMessages('scope-a', cid, [{ senderId: alice.person.personId, senderType: 'person', type: 'transfer', content: '给 Bob', storyTime: '2026-09-04 10:02', transfer: { amount: '8', recipientId: bob.person.personId, status: 'pending' } }]);
        await repo.applyAIActions('scope-a', [{ type: 'transfer', conversation: 'G1', message: npcTransfer.messageId, actor: bob.person.personId, action: 'accept' }], { references: { G1: cid }, storyTime: '2026-09-04 10:03' });
        assert.equal((await repo.listMessages('scope-a', cid)).find((m) => m.messageId === npcTransfer.messageId).transfer.status, 'accepted');
        const [pendingForAlice] = await repo.appendMessages('scope-a', cid, [{ senderId: '__self__', senderType: 'self', type: 'transfer', content: '待退回', storyTime: '2026-09-04 10:04', transfer: { amount: '20', recipientId: alice.person.personId, status: 'pending' } }]);
        await repo.manageGroup('scope-a', { groupId: group.group.groupId, action: 'kick', targetPersonId: alice.person.personId, storyTime: '2026-09-04 10:05' });
        assert.equal((await repo.listMessages('scope-a', cid)).find((m) => m.messageId === pendingForAlice.messageId).transfer.status, 'returned');

        // Atomic batch rollback + create-private requires first message
        const group2 = await repo.createGroupConversation('scope-a', { name: '测试群', memberIds: [alice.person.personId, bob.person.personId] });
        const beforeAliceMsgs = (await repo.listMessages('scope-a', alice.conversation.conversationId)).length;
        await assert.rejects(() => repo.applyAIActions('scope-a', [
            { type: 'message', conversation: 'P1', sender: alice.person.personId, messageType: 'text', content: '这条不能留下', mentions: [], mentionAll: false },
            { type: 'group', conversation: 'G1', action: 'kick', actor: bob.person.personId, target: alice.person.personId },
        ], { references: { P1: alice.conversation.conversationId, G1: group2.conversation.conversationId }, storyTime: '2042-05-01 10:00' }));
        assert.equal((await repo.listMessages('scope-a', alice.conversation.conversationId)).length, beforeAliceMsgs);
        await assert.rejects(() => repo.applyAIActions('scope-a', [{ type: 'create-private', id: 'P2', name: '新人物' }], { references: {}, storyTime: '2042-05-01 10:00' }), /首条消息/);
        const created = await repo.applyAIActions('scope-a', [
            { type: 'create-private', id: 'P2', name: '新人物' },
            { type: 'message', conversation: 'P2', sender: 'new-person', senderPersonReference: 'P2', messageType: 'text', content: '你好，我来加你好友。', mentions: [], mentionAll: false },
        ], { references: {}, storyTime: '2042-05-01 10:00' });
        assert.equal(created.createdConversationIds.length, 1);
        assert.equal((await repo.getConversation('scope-a', created.createdConversationIds[0])).unreadCount, 0);
        assert.equal((await repo.listMessages('scope-a', created.createdConversationIds[0])).length, 1);
    }

    // 4) Scoped projection write & openConversation revalidate inside transaction
    for (const op of ['projection', 'open']) {
        const { stateStore, repository } = await createRepoHarness();
        const { conversation } = await repository.createPrivateConversation('scope-a', { name: 'Alice' });
        if (op === 'open') await repository.incrementConversationUnread('scope-a', conversation.conversationId, 2);
        const beforeProjection = (await repository.getConversation('scope-a', conversation.conversationId)).injection.projection;
        const entered = createDeferred(), release = createDeferred();
        const blocker = stateStore.transact(async () => { entered.resolve(); await release.promise; });
        await entered.promise;
        let current = true;
        const scopeSession = {
            scopeId: 'scope-a', isCurrent: () => current,
            assertCurrent() { if (current) return this; throw Object.assign(new Error('scope inactive'), { code: 'scope_inactive' }); },
        };
        const pending = op === 'projection'
            ? repository.setConversationProjection('scope-a', conversation.conversationId, { bookName: '不应写入', managedBookNames: ['不应写入'], pending: true }, { scopeSession })
            : repository.openConversation('scope-a', conversation.conversationId, { scopeSession });
        const rejected = assert.rejects(pending, (e) => e?.code === 'scope_inactive');
        current = false;
        release.resolve();
        await blocker;
        await rejected;
        if (op === 'projection') assert.deepEqual((await repository.getConversation('scope-a', conversation.conversationId)).injection.projection, beforeProjection);
        else assert.equal((await repository.getConversation('scope-a', conversation.conversationId)).unreadCount, 2);
    }
}

async function testMessageSemanticsAndPromptMaterializer() {
    const { formatQQV2MessageSemantic } = await importModule('modules/qq-v2/domain/message-semantics.js');
    const {
        materializeQQV2PromptBlocks, QQ_V2_PROMPT_PLACEHOLDERS,
        buildManualQQV2Request, buildProactiveQQV2Request,
        buildQQV2GroupMemorySections, buildQQV2PrivateMemorySections,
        buildQQV2StoryContext, buildQQV2ProactiveSections,
    } = await importModule('modules/qq-v2/prompt/materializer.js');
    const { QQ_V2_PROMPT_PLACEHOLDER_DEFINITIONS } = await importModule('modules/qq-v2/prompt/placeholders.js');
    const { buildQQV2StickerCatalog, mapQQV2StickerActionReferences } = await importModule('modules/qq-v2/prompt/sticker-catalog.js');
    const { createQQV2ResourceService } = await importModule('modules/qq-v2/resources/service.js');

    // 1) Message semantics & built-in prompt protocol guards
    assert.equal(formatQQV2MessageSemantic({ type: 'voice', content: '今晚见' }), '语音：今晚见');
    assert.equal(formatQQV2MessageSemantic({ type: 'image', content: '海边的照片' }), '图片：海边的照片');
    assert.equal(formatQQV2MessageSemantic({ type: 'video', content: '烟花' }), '视频：烟花');
    assert.equal(formatQQV2MessageSemantic({ type: 'sticker', content: '开心挥手' }), '表情：开心挥手');
    assert.equal(
        formatQQV2MessageSemantic({ type: 'transfer', transfer: { amount: '88', currency: '金币', recipientId: 'person-1', note: '晚饭', status: 'pending' } }, { resolvePersonName: (id) => (id === 'person-1' ? '玉子' : '') }),
        '转账，金额：88 金币，收款人：玉子，状态：待收款，备注：晚饭',
    );

    const runtimeSrc = readSource('modules/qq-v2/application/production-runtime.js');
    const projectionSrc = readSource('modules/qq-v2/worldbook/projection-service.js');
    const resources = createQQV2ResourceService({ storage: { async get() {}, async set() {}, async delete() {} }, cryptoApi: {} });
    const presets = await resources.listPromptPresets();
    const protocol = (id) => presets.find((p) => p.id === id).messages.find((b) => b.id.endsWith('-output')).content;
    assert.match(runtimeSrc, /function formatWorldbookHistory\([\s\S]*formatQQV2MessageSemantic\(message/);
    assert.ok((runtimeSrc.match(/formatWorldbookHistory\(/g) || []).length >= 3);
    assert.equal(buildQQV2ProactiveSections({ kind: 'private', conversations: [{ title: '玉子', personId: 'npc', messages: [{ senderId: 'npc', senderType: 'person', type: 'voice', content: '今晚见' }] }] }), '[private|玉子]\n[P1-M1][voice|玉子|今晚见]');
    assert.match(projectionSrc, /senderName\(message[\s\S]*formatQQV2MessageSemantic\(message/);
    assert.match(projectionSrc, /data\.conversation\?\.kind === 'group'[\s\S]*message\.quoteMessageId/);
    assert.match(runtimeSrc, /recipientId:\s*asText\(message\.transfer\?\.recipientId,\s*256\)[\s\S]*conversation\?\.kind === 'private'[\s\S]*conversation\.personId\s*:\s*''/);
    for (const id of ['builtin-private-reply', 'builtin-private-proactive', 'builtin-assistant-reply']) {
        assert.ok(protocol(id).includes('[text|内容]'));
        assert.doesNotMatch(protocol(id), /\[(?:quote|at|group|new-group|kick)\|/u);
    }
    assert.ok(protocol('builtin-group-reply').includes('[quote|M编号]'));
    assert.ok(protocol('builtin-group-proactive').includes('[quote|G编号-M编号]'));

    // 2) Placeholders, manual/proactive builders, stickers & story context
    assert.deepEqual(QQ_V2_PROMPT_PLACEHOLDERS, QQ_V2_PROMPT_PLACEHOLDER_DEFINITIONS.map(({ token }) => token));
    assert.equal(QQ_V2_PROMPT_PLACEHOLDER_DEFINITIONS.find(({ token }) => token === '{{私聊人物}}')?.description, '人物名字。');
    assert.equal(QQ_V2_PROMPT_PLACEHOLDER_DEFINITIONS.find(({ token }) => token === '{{私聊主动人物}}')?.description, '联系人所有人名字。');
    assert.equal(QQ_V2_PROMPT_PLACEHOLDERS.includes('{{私聊记录}}'), false);
    assert.deepEqual(materializeQQV2PromptBlocks([{
        role: 'system',
        content: '{{私聊人物}}|{{私聊主动人物}}|{{群聊成员}}|{{群聊记忆}}|{{主动群聊记忆}}|{{私聊记忆}}|{{主动私聊记忆}}|{{私聊主动记录}}|{{群聊记录}}|{{正文上下文}}|{{世界书内容}}|{{故事时间}}|{{可用表情}}|{{天气}}',
    }], {
        privatePerson: '林知夏', privateProactivePeople: 'P1：林知夏\nP2：顾言', groupMembers: '',
        groupMemory: '当前人物参加的群聊', proactiveGroupMemory: '主动私聊人物参加的群聊',
        privateMemory: '当前群成员各自的私聊', proactivePrivateMemory: '主动群成员各自的私聊',
        privateProactiveHistory: '全部私聊分区历史', groupHistory: '群聊历史', storyContext: '正文',
        worldbookContent: '世界书', storyTime: '2026-09-04 10:00', availableStickers: 'S1｜开心',
    }), [{
        role: 'system',
        content: '林知夏|P1：林知夏\nP2：顾言|无|当前人物参加的群聊|主动私聊人物参加的群聊|当前群成员各自的私聊|主动群成员各自的私聊|全部私聊分区历史|群聊历史|正文|世界书|2026-09-04 10:00|S1｜开心|{{天气}}',
    }]);

    const history = [{ senderType: 'self', content: '早一点' }, { senderType: 'person', content: '收到' }, { senderType: 'self', content: '最新一句' }];
    const manual = buildManualQQV2Request({ preset: { blocks: [{ role: 'system', content: '规则 {{私聊人物}}' }] }, variables: { privatePerson: '林知夏' }, history });
    assert.deepEqual(manual.map((m) => [m.role, m.content]), [['system', '规则 林知夏'], ['user', '早一点'], ['assistant', '收到'], ['user', '最新一句']]);
    assert.equal(manual.filter((m) => m.content === '最新一句').length, 1);
    assert.deepEqual(buildProactiveQQV2Request({ preset: { blocks: [{ role: 'user', content: '{{私聊主动记录}}' }] }, variables: { privateProactiveHistory: '<private id="P1">历史</private>' }, history }), [{ role: 'user', content: '<private id="P1">历史</private>' }]);

    const longImageCode = 'A'.repeat(120);
    const catalog = buildQQV2StickerCatalog([
        { id: 'sticker-uuid-a', description: '<img src="data:image/png;base64,AAAA"> 开心挥手' },
        { id: 'sticker-uuid-b', description: `blob:https://example.test/id ${longImageCode} 难过` },
    ]);
    assert.equal(catalog.text, 'S1｜开心挥手\nS2｜难过');
    assert.deepEqual(catalog.references, { S1: 'sticker-uuid-a', S2: 'sticker-uuid-b' });
    assert.doesNotMatch(catalog.text, /data:|blob:|<img|sticker-uuid|A{80}/u);
    assert.deepEqual(mapQQV2StickerActionReferences([{ type: 'message', messageType: 'sticker', stickerId: 'S2' }], catalog.references), [{ type: 'message', messageType: 'sticker', stickerId: 'sticker-uuid-b' }]);

    const storyMessages = [
        { role: 'user', content: '**第一句**' }, { role: 'assistant', content: '第一段回复' }, { role: 'system', content: '不应出现' },
        { role: 'user', content: '第二句' }, { role: 'assistant', content: '第二段回复' }, { role: 'assistant', content: '失败回复', isSuccessful: false },
        { role: 'user', content: '第三句' }, { role: 'assistant', content: '第三段回复' },
    ];
    assert.equal(buildQQV2StoryContext(storyMessages, 2), '第二段回复\n\n第三段回复');
    assert.equal(buildQQV2StoryContext(storyMessages, 0), '正文空');
    assert.equal(buildQQV2StoryContext([
        { role: 'assistant', content: '<status>表格</status>\n<content>第一段<table>子表</table></content>' },
        { role: 'assistant', content: '<CONTENT data="正文">第二段</CONTENT>' },
        { role: 'assistant', content: '未包裹的旧正文' },
    ], 3, { extractTag: '<content>', excludeTags: ['status', '<table>'] }), '第一段\n\n第二段\n\n未包裹的旧正文');

    assert.equal(buildQQV2ProactiveSections({
        kind: 'private',
        conversations: [{
            referenceId: 'P1', title: '林<知夏', personId: 'person-1',
            messages: [
                { senderType: 'self', content: '你好 & 再见' },
                { senderType: 'person', type: 'voice', content: '今晚见' },
                { senderType: 'self', type: 'image', content: '海边的照片' },
                { senderType: 'person', type: 'video', content: '烟花' },
                { senderType: 'self', type: 'sticker', content: '开心挥手' },
                { senderType: 'self', type: 'transfer', transfer: { amount: '88', currency: '金币', recipientId: 'person-1', status: 'pending', note: '晚饭' } },
            ],
        }],
    }), ['[private|林<知夏]', '[P1-M1][text|user|你好 & 再见]', '[P1-M2][voice|林<知夏|今晚见]', '[P1-M3][image|user|海边的照片]', '[P1-M4][video|林<知夏|烟花]', '[P1-M5][sticker|user|开心挥手]', '[P1-M6][transfer|user|林<知夏|88 金币|pending|晚饭]'].join('\n'));

    assert.equal(buildQQV2GroupMemorySections([{
        conversationId: 'group<&1', name: '周末群', knownBy: ['P1', 'P3'], peopleById: { 'person-1': '林知夏' },
        messages: [{ senderId: 'person-1', senderType: 'person', type: 'voice', content: '今晚见 & 别迟到' }, { senderId: '__self__', senderType: 'self', type: 'text', content: '好' }],
    }]), ['[group|周末群]', '[known-by|P1|P3]', '[voice|林知夏|今晚见 & 别迟到]', '[text|user|好]'].join('\n'));

    assert.equal(buildQQV2PrivateMemorySections([{
        conversationId: 'private-1', personId: 'person-1', personName: '林<知夏', peopleById: { 'person-1': '林<知夏' },
        messages: [{ senderId: '__self__', senderType: 'self', type: 'image', content: '海边 & 落日' }, { senderId: 'person-1', senderType: 'person', type: 'text', content: '看到了' }],
    }]), ['[private|林<知夏]', '[image|user|海边 & 落日]', '[text|林<知夏|看到了]'].join('\n'));
}

async function testXmlProtocolParsingAndValidation() {
    const { parseQQV2Response, validateQQV2ActionBatch, QQV2ProtocolError } = await importModule('modules/qq-v2/protocol/xml.js');
    const node = (tagName, attributes = {}, textContent = '', children = []) => ({
        nodeType: 1, tagName, nodeName: tagName, textContent, children,
        childNodes: children.length ? children : textContent ? [{ nodeType: 3, textContent }] : [],
        attributes: Object.entries(attributes).map(([name, value]) => ({ name, value })),
        getAttribute: (name) => (Object.prototype.hasOwnProperty.call(attributes, name) ? attributes[name] : null),
        hasAttribute: (name) => Object.prototype.hasOwnProperty.call(attributes, name),
    });
    const doc = (root) => ({ documentElement: root, childNodes: [root], getElementsByTagName: () => [] });

    // 1) Strict XML & whitelisted actions
    assert.deepEqual(parseQQV2Response('<qq><message/><read/></qq>', {
        parseDocument: () => doc(node('qq', {}, '', [
            node('message', { conversation: 'P1', sender: 'alice', type: 'text', quote: 'M1' }, '你好'),
            node('read', { conversation: 'P1' }),
            node('transfer', { conversation: 'P1', message: 'M2', actor: 'alice', action: 'accept' }),
        ])),
    }), [
        { type: 'message', conversation: 'P1', sender: 'alice', messageType: 'text', content: '你好', quote: 'M1', mentions: [], mentionAll: false },
        { type: 'read', conversation: 'P1' },
        { type: 'transfer', conversation: 'P1', message: 'M2', actor: 'alice', action: 'accept' },
    ]);
    assert.deepEqual(parseQQV2Response('<thought>analysis</thought>\n<qq><none /></qq>', {
        parseDocument: (xml) => { assert.equal(xml, '<qq><none /></qq>'); return doc(node('qq', {}, '', [node('none')])); },
    }), [{ type: 'none' }]);
    parseQQV2Response('<qq><bad/></qq>\nlatest response:\n<qq/>', {
        parseDocument: (xml) => { assert.equal(xml, '<qq/>'); return doc(node('qq')); },
    });
    assert.throws(() => parseQQV2Response('no qq response', { parseDocument: () => doc(node('qq')) }), QQV2ProtocolError);
    assert.throws(() => parseQQV2Response('<qq><bad/></qq>', { parseDocument: () => doc(node('qq', {}, '', [node('bad')])) }), QQV2ProtocolError);
    assert.throws(() => parseQQV2Response('<qq><message url="https://x"/></qq>', {
        parseDocument: () => doc(node('qq', {}, '', [node('message', { conversation: 'P1', sender: 'alice', type: 'text', url: 'https://x' }, 'x')])),
    }), QQV2ProtocolError);

    // 2) Group actions (add by name, leave without target, mute duration normalization)
    assert.deepEqual(parseQQV2Response('<qq><group /></qq>', {
        parseDocument: () => doc(node('qq', {}, '', [node('group', { conversation: 'G1', action: 'add', actor: 'N1', id: 'N3', name: '沈星河' })])),
    }), [{ type: 'group', conversation: 'G1', action: 'add', actor: 'N1', target: '', value: '', duration: '', id: 'N3', name: '沈星河' }]);
    assert.deepEqual(parseQQV2Response('<qq><group /></qq>', {
        parseDocument: () => doc(node('qq', {}, '', [node('group', { conversation: 'G1', action: 'leave', actor: 'N1' })])),
    }), [{ type: 'group', conversation: 'G1', action: 'leave', actor: 'N1', target: '', value: '', duration: '' }]);
    assert.equal(parseQQV2Response('<qq><group /></qq>', {
        parseDocument: () => doc(node('qq', {}, '', [node('group', { conversation: 'G1', action: 'mute', actor: 'N1', target: 'N2', duration: '10分钟' })])),
    })[0].duration, '10 分钟');

    // 3) Scenario, sticker, transfer visibility & empty group-reply validation
    const transferAction = { type: 'transfer', conversation: 'P1', message: 'M2', actor: 'alice', action: 'reject' };
    assert.doesNotThrow(() => validateQQV2ActionBatch([transferAction], { scenario: 'private-reply', conversations: new Map([['P1', { kind: 'private' }]]), visibleMessageRefs: new Set(['M2']) }));
    assert.throws(() => validateQQV2ActionBatch([transferAction], { scenario: 'private-reply', conversations: new Map([['P1', { kind: 'private' }]]), visibleMessageRefs: new Set() }), QQV2ProtocolError);

    const stickerAction = { type: 'message', conversation: 'P1', sender: 'alice', messageType: 'sticker', content: '笑', stickerId: 'sticker-1', mentions: [], mentionAll: false };
    assert.doesNotThrow(() => validateQQV2ActionBatch([stickerAction], { scenario: 'private-reply', conversations: new Map([['P1', { kind: 'private' }]]), stickers: new Set(['sticker-1']), visibleMessageRefs: new Set() }));
    assert.throws(() => validateQQV2ActionBatch([stickerAction], { scenario: 'private-reply', conversations: new Map([['P1', { kind: 'private' }]]), stickers: new Set(), visibleMessageRefs: new Set() }), QQV2ProtocolError);
    assert.throws(() => validateQQV2ActionBatch([{ type: 'none' }], { scenario: 'private-reply', conversations: new Map([['P1', { kind: 'private' }]]), stickers: new Set(), visibleMessageRefs: new Set() }), QQV2ProtocolError);
    assert.throws(() => validateQQV2ActionBatch([], { scenario: 'group-reply', conversations: new Map([['G1', { kind: 'group' }]]) }), QQV2ProtocolError);
}

runSuite('qq-v2-domain-and-protocol-contract', [
    ['domain isolation, quotes & group permissions/leave rules', testDomainIsolationQuotesAndGroupRules],
    ['domain assets, transfers, profiles, atomic actions & scoped tx', testDomainAssetsTransfersProfilesActionsAndScopedTx],
    ['message semantics, prompt materializer, stickers & story context', testMessageSemanticsAndPromptMaterializer],
    ['XML protocol parsing & batch validation', testXmlProtocolParsingAndValidation],
]);
