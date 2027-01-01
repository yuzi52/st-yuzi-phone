import { getSheetKeys, getTableData } from '../phone-core/data-api.js';
import { bodyDialogueService } from '../body-dialogue/runtime.js';
import { isDialoguePersonName } from '../body-dialogue/config.js';
import { resolveMessagingPlatformLabel } from '../qq-v2/platforms.js';
import { getQQV2Facade } from '../qq-v2/runtime/default-runtime.js';

const NAME_HEADERS = new Set(['姓名', '角色姓名', '人物姓名', '角色名', '人物名']);
const clean = value => typeof value === 'string' ? value.trim() : '';

export function capturePeopleScope() {
    const { card, chat, userName } = bodyDialogueService.getScope();
    return { card, userName, current() {
        const scope = bodyDialogueService.getScope();
        return card === scope.card && chat === scope.chat;
    } };
}

function collectTableNames(data, entryFor) {
    for (const key of getSheetKeys(data)) {
        const { name, content, sourceData } = data[key] || {};
        if (!Array.isArray(content) || !Array.isArray(content[0])) continue;
        const table = clean(name) || '未命名表格';
        content[0].forEach((header, index) => {
            const field = clean(header);
            const aliases = sourceData?.columnAliases?.[field];
            if (!NAME_HEADERS.has(field) && !(Array.isArray(aliases) && aliases.some(a => NAME_HEADERS.has(clean(a))))) return;
            for (let i = 1; i < content.length; i++) {
                const value = clean(content[i]?.[index]);
                if (!value || /^(?:[-—…?？]+|无|暂无|未知|未命名|null|undefined|n\/a|\{\{user\}\}|\{\{char\}\})$/iu.test(value)) continue;
                entryFor(value).tables.add(table);
            }
        });
    }
}

function describe(entry, platform, userName) {
    const { name, tables, body, contacts } = entry;
    const friends = contacts.filter(c => ['active', 'contact'].includes(c.status));
    const friend = friends.length === 1 ? friends[0] : null;
    const sources = [...tables];
    if (body) sources.push('正文人物');
    for (const c of contacts) sources.push(resolveMessagingPlatformLabel(c.platform) + (friends.includes(c) ? '好友' : ' · 已解除'));
    const self = name === clean(userName) || (tables.size === 1 && tables.has('主角信息表'));
    const rank = self ? 3 : tables.has('重要角色表') ? 0 : tables.size ? 1 : 2;
    let disabled = '', action = '';
    if (!platform) {
        if (body) disabled = '已创建';
        else if (!isDialoguePersonName(name)) disabled = '姓名格式不符';
    } else if (contacts.length > 1) disabled = '同名联系人';
    else if (contacts.length) {
        if (contacts[0].platform !== platform) action = friend ? '迁移' : '恢复并迁移';
        else if (friend) disabled = '已添加';
        else action = '重新添加';
    } else if (name.length > 120 || /[\r\n]/u.test(name)) disabled = '姓名格式不符';
    else if (self) action = '单独添加';
    return { name, body, friend, rank, disabled, action, sources: [...new Set(sources)].join(' · '),
        database: tables.size > 0, friends: friends.length > 0, ambiguous: friends.length > 1 };
}

export async function readDirectory({ platform, scope, facade = getQQV2Facade() }) {
    const entries = new Map();
    function entryFor(name) {
        if (!entries.has(name)) entries.set(name, { name, tables: new Set(), contacts: [] });
        return entries.get(name);
    }
    const warnings = [];
    try { collectTableNames(getTableData(), entryFor); }
    catch { warnings.push('表格读取失败'); }
    const [people, chats] = await Promise.allSettled([
        bodyDialogueService.listPeople(), facade?.query.conversations({ kind: 'private' }),
    ]);
    if (people.status === 'fulfilled') {
        for (const person of people.value) if (clean(person.name)) entryFor(clean(person.name)).body = person;
    } else warnings.push('正文人物读取失败');
    if (chats.value?.ok) {
        for (const c of chats.value.conversations) {
            if (c.kind === 'private' && !c.assistantCharacterId && clean(c.formalName)) entryFor(clean(c.formalName)).contacts.push(c);
        }
    } else warnings.push('好友名单暂不可用');
    const entriesByRank = [...entries.values()].map(item => describe(item, platform, scope.userName))
        .filter(item => platform || item.database || item.friends)
        .sort((a, b) => a.rank - b.rank);
    return { entries: entriesByRank, warnings };
}
