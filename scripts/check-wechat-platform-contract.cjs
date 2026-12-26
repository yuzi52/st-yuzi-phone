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

    // 1. Platform normalization & route resolution (QQ / WeChat / LINE / WhatsApp)
    assert.equal(platforms.normalizeMessagingPlatform('wechat'), 'wechat');
    assert.equal(platforms.normalizeMessagingPlatform('微信'), 'wechat');
    assert.equal(platforms.normalizeMessagingPlatform('wx'), 'wechat');
    assert.equal(platforms.normalizeMessagingPlatform('line'), 'line');
    assert.equal(platforms.normalizeMessagingPlatform('LINE'), 'line');
    assert.equal(platforms.normalizeMessagingPlatform('ライン'), 'line');
    assert.equal(platforms.normalizeMessagingPlatform('whatsapp'), 'whatsapp');
    assert.equal(platforms.normalizeMessagingPlatform('WhatsApp'), 'whatsapp');
    assert.equal(platforms.normalizeMessagingPlatform('wa'), 'whatsapp');
    assert.equal(platforms.normalizeMessagingPlatform('kakaotalk'), 'kakaotalk');
    assert.equal(platforms.normalizeMessagingPlatform('카톡'), 'kakaotalk');
    assert.equal(platforms.normalizeMessagingPlatform('카카오톡'), 'kakaotalk');
    assert.equal(platforms.normalizeMessagingPlatform(''), 'qq');
    assert.equal(platforms.resolveMessagingPlatformFromRoute('qq:wechat'), 'wechat');
    assert.equal(platforms.resolveMessagingPlatformFromRoute('qq:line'), 'line');
    assert.equal(platforms.resolveMessagingPlatformFromRoute('qq:whatsapp'), 'whatsapp');
    assert.equal(platforms.resolveMessagingPlatformFromRoute('qq:kakaotalk'), 'kakaotalk');
    assert.equal(platforms.resolveMessagingPlatformFromRoute('qq'), 'qq');
    assert.equal(appDef.WECHAT_APP.id, '__wechat__');
    assert.equal(appDef.WECHAT_APP.route, 'qq:wechat');
    assert.equal(appDef.LINE_APP.id, '__line__');
    assert.equal(appDef.LINE_APP.route, 'qq:line');
    assert.equal(appDef.WHATSAPP_APP.id, '__whatsapp__');
    assert.equal(appDef.WHATSAPP_APP.route, 'qq:whatsapp');
    assert.equal(appDef.KAKAOTALK_APP.id, '__kakaotalk__');
    assert.equal(appDef.KAKAOTALK_APP.route, 'qq:kakaotalk');

    // 2. Desktop home view-model shows QQ, WeChat, LINE, WhatsApp, and KakaoTalk with independent unread badges
    const homeVm = buildHomeScreenViewModel({}, {}, { qqUnreadTotal: 3, wechatUnreadTotal: 5, lineUnreadTotal: 4, whatsappUnreadTotal: 6, kakaotalkUnreadTotal: 7 });
    const qqItem = homeVm.apps.find((a) => a.key === '__qq__');
    const wxItem = homeVm.apps.find((a) => a.key === '__wechat__');
    const lnItem = homeVm.apps.find((a) => a.key === '__line__');
    const waItem = homeVm.apps.find((a) => a.key === '__whatsapp__');
    const ktItem = homeVm.apps.find((a) => a.key === '__kakaotalk__');
    assert.ok(qqItem && wxItem && lnItem && waItem && ktItem, 'Home screen must include all 5 messaging apps');
    assert.equal(qqItem.badgeText, '3');
    assert.equal(wxItem.badgeText, '5');
    assert.equal(lnItem.badgeText, '4');
    assert.equal(waItem.badgeText, '6');
    assert.equal(ktItem.badgeText, '7');
    assert.equal(wxItem.route, 'qq:wechat');
    assert.equal(lnItem.route, 'qq:line');
    assert.equal(waItem.route, 'qq:whatsapp');
    assert.equal(ktItem.route, 'qq:kakaotalk');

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

    // 7. LINE protocol parsing, AI creation, worldbook projection & platform migration
    const lineProactiveActions = responseMod.parseQQResponse('<qq>\n[new-private|佐伯玲奈|LINE]\n[text|放学后在涩谷站见。]\n</qq>', {
        scenario: 'private-proactive',
        conversations: [],
        people: [],
    });
    assert.equal(lineProactiveActions[0].type, 'create-private');
    assert.equal(lineProactiveActions[0].platform, 'line');

    const lineAiRes = await repo.applyAIActions('scope-1', [
        { type: 'create-private', id: 'new2', name: '佐伯玲奈', platform: 'line' },
        { type: 'message', conversation: 'new2', sender: 'new2', messageType: 'text', content: '晚上一起去吃拉面吗？' },
    ], { storyTime: '2026-07-10 19:00' });
    const lineConv = await repo.getConversation('scope-1', lineAiRes.createdConversationIds[0]);
    assert.equal(lineConv.platform, 'line');

    await projection.syncConversation({
        scopeId: 'scope-1',
        conversationId: lineConv.conversationId,
        userName: '主角',
        storyTime: '2026-07-10 19:00',
    });
    const lineEntry = Object.values(books.MainBook.entries).find((e) => e.content.includes('佐伯玲奈'));
    assert.ok(lineEntry && lineEntry.content.includes('【LINE 私聊：佐伯玲奈】'), `Expected LINE header, got: ${lineEntry?.content}`);

    // 8. WhatsApp protocol parsing, AI creation, worldbook projection & 4-way migration
    const waProactiveActions = responseMod.parseQQResponse('<qq>\n[new-private|Emma Wilson|WhatsApp]\n[text|Hey! Just landed at Haneda Airport.]\n</qq>', {
        scenario: 'private-proactive',
        conversations: [],
        people: [],
    });
    assert.equal(waProactiveActions[0].type, 'create-private');
    assert.equal(waProactiveActions[0].platform, 'whatsapp');

    const waAiRes = await repo.applyAIActions('scope-1', [
        { type: 'create-private', id: 'new3', name: 'Emma Wilson', platform: 'whatsapp' },
        { type: 'message', conversation: 'new3', sender: 'new3', messageType: 'text', content: 'Are we still on for coffee in Ginza?' },
    ], { storyTime: '2026-07-10 19:35' });
    const waConv = await repo.getConversation('scope-1', waAiRes.createdConversationIds[0]);
    assert.equal(waConv.platform, 'whatsapp');

    await projection.syncConversation({
        scopeId: 'scope-1',
        conversationId: waConv.conversationId,
        userName: '主角',
        storyTime: '2026-07-10 19:35',
    });
    const waEntry = Object.values(books.MainBook.entries).find((e) => e.content.includes('Emma Wilson'));
    assert.ok(waEntry && waEntry.content.includes('【WhatsApp 私聊：Emma Wilson】'), `Expected WhatsApp header, got: ${waEntry?.content}`);

    // 9. KakaoTalk protocol parsing, AI creation, worldbook projection & 5-way migration
    const ktProactiveActions = responseMod.parseQQResponse('<qq>\n[new-private|金智恩|KakaoTalk]\n[text|오늘 저녁에 한강에서 치맥할래?]\n</qq>', {
        scenario: 'private-proactive',
        conversations: [],
        people: [],
    });
    assert.equal(ktProactiveActions[0].type, 'create-private');
    assert.equal(ktProactiveActions[0].platform, 'kakaotalk');

    const ktAiRes = await repo.applyAIActions('scope-1', [
        { type: 'create-private', id: 'new4', name: '金智恩', platform: 'kakaotalk' },
        { type: 'message', conversation: 'new4', sender: 'new4', messageType: 'text', content: '晚上一起去汉江吃炸鸡喝啤酒吗？' },
    ], { storyTime: '2026-07-10 19:40' });
    const ktConv = await repo.getConversation('scope-1', ktAiRes.createdConversationIds[0]);
    assert.equal(ktConv.platform, 'kakaotalk');

    await projection.syncConversation({
        scopeId: 'scope-1',
        conversationId: ktConv.conversationId,
        userName: '主角',
        storyTime: '2026-07-10 19:40',
    });
    const ktEntry = Object.values(books.MainBook.entries).find((e) => e.content.includes('金智恩'));
    assert.ok(ktEntry && ktEntry.content.includes('【KakaoTalk 私聊：金智恩】'), `Expected KakaoTalk header, got: ${ktEntry?.content}`);

    // Platform migration (wechat -> line -> whatsapp -> kakaotalk -> qq)
    const toLine = await repo.updateConversationPlatform('scope-1', wxRes.conversation.conversationId, 'line');
    assert.equal(toLine.changed, true);
    assert.equal(toLine.conversation.platform, 'line');
    const toWhatsApp = await repo.updateConversationPlatform('scope-1', wxRes.conversation.conversationId, 'whatsapp');
    assert.equal(toWhatsApp.changed, true);
    assert.equal(toWhatsApp.conversation.platform, 'whatsapp');
    const toKakao = await repo.updateConversationPlatform('scope-1', wxRes.conversation.conversationId, 'kakaotalk');
    assert.equal(toKakao.changed, true);
    assert.equal(toKakao.conversation.platform, 'kakaotalk');
    const migrated = await repo.updateConversationPlatform('scope-1', wxRes.conversation.conversationId, 'qq');
    assert.equal(migrated.changed, true);
    assert.equal(migrated.conversation.platform, 'qq');

    console.log('[check-wechat-platform-contract] all assertions passed');
}

main().catch((err) => {
    console.error('[check-wechat-platform-contract] failed:', err);
    process.exitCode = 1;
});
