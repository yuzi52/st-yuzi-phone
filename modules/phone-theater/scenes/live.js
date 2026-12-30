import { mount as mountBuiltin } from '../builtin/live.js';
import { buildTheaterDeleteKey } from '../core/delete-key.js';
import { hashStringToIndex } from '../core/render-kit.js';
import { getCellByHeader, mapTheaterRows, normalizeText, resolveRowIdentity, splitSemicolonText } from '../core/table-index.js';

const BARRAGE_TONES = Object.freeze(['rose', 'blue', 'violet', 'gold', 'mint']);
const BARRAGE_MARKS = Object.freeze(['✦', '◇', '♕', '☂', '♪', '✧']);
const BARRAGE_INDENTS = Object.freeze([0, 2, 1, 3, 0, 1, 2, 4, 1, 3]);
const BARRAGE_KIND_LABELS = Object.freeze({ plot: '剧情', stan: '推角', clash: '对线' });
const BARRAGE_KIND_SEQUENCE = Object.freeze(['plot', 'stan', 'clash']);
const LIVE_BARRAGE_FIELDS = Object.freeze([
    Object.freeze({ header: '剧情弹幕串', kind: 'plot' }),
    Object.freeze({ header: '推角弹幕串', kind: 'stan' }),
    Object.freeze({ header: '对线弹幕串', kind: 'clash' }),
]);
const LIVE_TABLES = Object.freeze({ rooms: '直播表' });

const pickByHash = (list, seed, offset = 0) => list[(hashStringToIndex(seed, list.length) + offset) % list.length] ?? list[0];

function parseLiveBarrages(value, { time = '', bandIndex = 0, kind = '' } = {}) {
    const text = normalizeText(value);
    if (!text || text.toLowerCase() === 'none') return [];
    const safeTime = normalizeText(time);
    const requestedKind = normalizeText(kind);
    return splitSemicolonText(text).map((segment, itemIndex) => {
        const raw = normalizeText(segment);
        if (!raw) return null;
        const idx = raw.search(/[:：]/);
        const badge = idx < 0 ? '观众' : (normalizeText(raw.slice(0, idx)) || '观众');
        const body = idx < 0 ? raw : (normalizeText(raw.slice(idx + 1)) || '（空弹幕）');
        const resolvedKind = BARRAGE_KIND_LABELS[requestedKind] ? requestedKind : pickByHash(BARRAGE_KIND_SEQUENCE, `${badge}|${body}`, itemIndex);
        const seed = `${badge}|${resolvedKind}|${body}|${bandIndex}|${itemIndex}`;
        return {
            text: body,
            badge,
            kind: resolvedKind,
            kindLabel: BARRAGE_KIND_LABELS[resolvedKind],
            time: safeTime,
            tone: pickByHash(BARRAGE_TONES, badge),
            mark: pickByHash(BARRAGE_MARKS, seed),
            indent: pickByHash(BARRAGE_INDENTS, seed, itemIndex),
        };
    }).filter(Boolean);
}

function buildViewModel(resolved) {
    const table = resolved.tables.rooms;
    const cell = (row, header) => normalizeText(getCellByHeader(table, row, header));
    const rooms = mapTheaterRows(table, (row, rowIndex) => {
        const roomName = resolveRowIdentity(table, row, '直播间名', '直播间 ', rowIndex);
        const time = cell(row, '时间文本');
        return {
            roomName,
            deleteKey: buildTheaterDeleteKey('room', rowIndex, roomName),
            rowIndex,
            castLineup: cell(row, '领衔阵容'),
            castTag: cell(row, '阵容标签'),
            streamTitle: cell(row, '直播标题'),
            stageSummary: cell(row, '剧情舞台概述'),
            chemistryFocus: cell(row, '对手戏看点'),
            interaction: cell(row, '观看/互动数据'),
            time,
            barrageItems: LIVE_BARRAGE_FIELDS.flatMap((field, fieldIndex) => (
                parseLiveBarrages(getCellByHeader(table, row, field.header), { time, kind: field.kind, bandIndex: rowIndex + fieldIndex })
            )),
        };
    });
    return { rooms };
}

function collectDeletableKeys(viewModel) {
    return (viewModel?.content?.rooms || []).map(room => room?.deleteKey).filter(Boolean);
}

function deleteEntities({ tables, selectedSet, filterTableRows, buildDeleteTargets, hasDeleteTarget }) {
    const targets = buildDeleteTargets(selectedSet, 'room');
    return { removed: filterTableRows(tables.rooms, (row, rowIndex) => hasDeleteTarget(targets, rowIndex, resolveRowIdentity(tables.rooms, row, '直播间名', '直播间 ', rowIndex))).removed };
}

export const liveScene = Object.freeze({
    id: 'live',
    mountBuiltin,
    appKey: '__theater_live',
    name: '直播',
    iconText: '播',
    iconColors: ['#AF52DE', '#FF2D55'],
    orderNo: 3,
    title: '直播',
    subtitle: '直播间弹幕页',
    emptyText: '暂无直播间内容',
    styleScope: 'live',
    primaryTableRole: 'rooms',
    tables: LIVE_TABLES,
    editableTables: Object.freeze([Object.freeze({ role: 'rooms', label: '编辑直播表', description: '进入原始直播表格列表' })]),
    fieldSchema: Object.freeze({ rooms: Object.freeze({ identity: '直播间名' }) }),
    contract: Object.freeze({
        styleFile: 'styles/phone-theater/builtin/live.css',
        requiredClasses: ['yuzi-theater-live-scene', 'yuzi-theater-live-ui', 'yuzi-theater-live-host', 'yuzi-theater-live-room-track'],
    }),
    buildViewModel,
    collectDeletableKeys,
    deleteEntities,
});
