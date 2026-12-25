const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = process.cwd();
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

async function main() {
    const platforms = await load('modules/qq-v2/platforms.js');
    const appDef = await load('modules/qq-v2/app-definition.js');
    const responseMod = await load('modules/qq-v2/protocol/response.js');
    const materializer = await load('modules/qq-v2/prompt/materializer.js');
    const { QQ_V2_PROMPT_PLACEHOLDER_DEFINITIONS } = await load('modules/qq-v2/prompt/placeholders.js');
    const { buildHomeScreenViewModel } = await load('modules/phone-home/view-model.js');
    const { createQQV2Repository } = await load('modules/qq-v2/domain/repository.js');
    const { createQQV2WorldbookProjectionService } = await load('modules/qq-v2/worldbook/projection-service.js');

    // 1. Platform normalization & route resolution
    assert.equal(platforms.normalizeMessagingPlatform('wechat'), 'wechat');
    assert.equal(platforms.normalizeMessagingPlatform('微信'), 'wechat');
    assert.equal(platforms.normalizeMessagingPlatform('wx'), 'wechat');
    assert.equal(platforms.normalizeMessagingPlatform(''), 'qq');
    assert.equal(platforms.resolveMessagingPlatformFromRoute('qq:wechat'), 'wechat');
    assert.equal(platforms.resolveMessagingPlatformFromRoute('qq'), 'qq');
    assert.equal(appDef.WECHAT_APP.id, '__wechat__');
    assert.equal(appDef.WECHAT_APP.route, 'qq:wechat');

    // 2. Desktop home view-model shows both QQ and WeChat with independent unread badges
    const homeVm = buildHomeScreenViewModel({}, {}, { qqUnreadTotal: 3, wechatUnreadTotal: 5 });
    const qqItem = homeVm.apps.find((a) => a.key === '__qq__');
    const wxItem = homeVm.apps.find((a) => a.key === '__wechat__');
    assert.ok(qqItem && wxItem, 'Home screen must include both QQ and WeChat system apps');
    assert.equal(qqItem.badgeText, '3');
    assert.equal(wxItem.badgeText, '5');
    assert.equal(wxItem.route, 'qq:wechat');

    // 3. Prompt placeholder {{聊天软件}} defaults to QQ and switches to 微信 cleanly
    assert.ok(QQ_V2_PROMPT_PLACEHOLDER_DEFINITIONS.some((d) => d.token === '{{聊天软件}}'));
    const qqMat = materializer.materializeQQV2PromptBlocks([{ role: 'user', content: '这是手机上的 {{聊天软件}}' }], {});
    assert.equal(qqMat[0].content, '这是手机上的 QQ');
    const wxMat = materializer.materializeQQV2PromptBlocks([{ role: 'user', content: '这是手机上的 {{聊天软件}}' }], { platformName: '微信' });
    assert.equal(wxMat[0].content, '这是手机上的 微信');

    // 4. Protocol supports [new-private|人物|微信] and [platform|微信] + [new-group|...]
    const proactivePrivateActions = responseMod.parseQQResponse('<qq>\n[new-private|林晚|微信]\n[text|刚通过你的微信好友啦]\n</qq>', {
        scenario: 'private-proactive',
        conversations: [],
        people: [],
    });
    assert.equal(proactivePrivateActions[0].type, 'create-private');
    assert.equal(proactivePrivateActions[0].name, '林晚');
    assert.equal(proactivePrivateActions[0].platform, 'wechat');

    const proactiveGroupActions = responseMod.parseQQResponse('<qq>\n[platform|微信]\n[new-group|周末聚餐群|林晚|周舟]\n[text|林晚|大家周末有空吗]\n</qq>', {
        scenario: 'group-proactive',
        conversations: [],
        people: [['p1', { formalName: '林晚' }], ['p2', { formalName: '周舟' }]],
    });
    assert.equal(proactiveGroupActions[0].type, 'create-group');
    assert.equal(proactiveGroupActions[0].platform, 'wechat');

    // 5. Repository isolates platforms & supports migration + AI auto-create into WeChat
    const { createMemoryQQV2StateStore } = await load('modules/qq-v2/storage/state-store.js');
    const repo = createQQV2Repository({ stateStore: createMemoryQQV2StateStore() });
    await repo.ensureScope('scope-1');
    const qqRes = await repo.createPrivateConversation('scope-1', { name: '张三' });
    const wxRes = await repo.createPrivateConversation('scope-1', { name: '林晚', platform: 'wechat' });
    assert.equal(qqRes.conversation.platform, 'qq');
    assert.equal(wxRes.conversation.platform, 'wechat');

    const aiRes = await repo.applyAIActions('scope-1', [
        { type: 'create-private', id: 'new1', name: '陈思语', platform: 'wechat' },
        { type: 'message', conversation: 'new1', sender: 'new1', messageType: 'text', content: '你好，刚加上微信' },
    ], { storyTime: '2026-07-10 18:30' });
    const createdConv = await repo.getConversation('scope-1', aiRes.createdConversationIds[0]);
    assert.equal(createdConv.platform, 'wechat');

    // 6. Worldbook projection outputs 【微信 私聊：陈思语】 for WeChat conversations
    const books = { MainBook: { entries: {} } };
    await repo.updateWorldbookSettings('scope-1', { enabled: true, bookName: 'MainBook', channelName: 'QQ' });
    const projection = createQQV2WorldbookProjectionService({
        repository: repo,
        worldbookGateway: {
            async loadBook(name) { return structuredClone(books[name] || null); },
            async saveBook(name, data) { books[name] = structuredClone(data); },
        },
    });
    await projection.syncConversation({
        scopeId: 'scope-1',
        conversationId: createdConv.conversationId,
        userName: '主角',
        storyTime: '2026-07-10 18:30',
    });
    const projectedEntry = Object.values(books.MainBook.entries)[0];
    assert.ok(projectedEntry, 'WeChat conversation must project to worldbook');
    assert.ok(projectedEntry.content.includes('【微信 私聊：陈思语】'), `Expected WeChat header, got: ${projectedEntry.content}`);

    // 7. Platform migration (wechat -> qq)
    const migrated = await repo.updateConversationPlatform('scope-1', wxRes.conversation.conversationId, 'qq');
    assert.equal(migrated.changed, true);
    assert.equal(migrated.conversation.platform, 'qq');

    console.log('[check-wechat-platform-contract] all assertions passed');
}

main().catch((err) => {
    console.error('[check-wechat-platform-contract] failed:', err);
    process.exitCode = 1;
});
