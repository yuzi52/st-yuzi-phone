import { t } from '../../../i18n/index.js';
import { getTableData } from '../../../phone-core/data-api.js';
import { buildTableNavigationContext } from '../../../table-navigation/catalog.js';
import { VARIABLE_MANAGER_APP } from '../../../variable-manager/index.js';
import { KAKAOTALK_APP, LINE_APP, QQ_APP, WECHAT_APP, WHATSAPP_APP } from '../../../qq-v2/app-definition.js';
import { TABLE_UPDATE_REVIEW_APP_ID, TABLE_UPDATE_REVIEW_APP_NAME } from '../../../table-update-review/constants.js';

const DOCK_ICON_SLOTS = Object.freeze([
    ['dock_settings', '设置'], ['dock_visualizer', '可视化'], ['dock_db_settings', '数据库'], ['dock_fusion', '缝合'],
].map(([key, name]) => Object.freeze({ key, name, type: 'dock' })));

function dedupeIconSlots(slots) {
    const used = new Set();
    return slots.reduce((out, slot) => {
        const key = String(slot?.key || '').trim();
        if (!key || used.has(key)) return out;
        used.add(key);
        out.push({ key, name: String(slot?.name || '').trim() || key, type: String(slot?.type || '').trim() || 'app' });
        return out;
    }, []);
}

export function collectAppearanceIconSlots(rawData = getTableData(), options = {}) {
    if (!rawData || typeof rawData !== 'object') return [];
    const navigationContext = options.navigationContext || buildTableNavigationContext(rawData);
    return dedupeIconSlots([
        { key: TABLE_UPDATE_REVIEW_APP_ID, name: TABLE_UPDATE_REVIEW_APP_NAME, type: 'system' },
        { key: VARIABLE_MANAGER_APP.id, name: VARIABLE_MANAGER_APP.name, type: 'system' },
        { key: QQ_APP.id, name: QQ_APP.name, type: 'system' },
        ...[WECHAT_APP, LINE_APP, WHATSAPP_APP, KAKAOTALK_APP].map(app => ({ key: app.id, name: app.name, type: 'system' })),
        ...navigationContext.theaterScenes.map(scene => ({ key: scene.appKey, name: scene.name, type: 'theater' })),
        ...navigationContext.catalog.filter(item => item.presentation === 'generic').map(item => ({ key: item.sheetKey, name: item.tableName, type: 'table' })),
        ...DOCK_ICON_SLOTS,
    ]);
}

export function buildAppearanceAppCatalog(rawData = getTableData()) {
    const navigationContext = buildTableNavigationContext(rawData);
    return Object.freeze({
        rawData,
        navigationContext,
        iconSlots: collectAppearanceIconSlots(rawData, { navigationContext }),
    });
}

// 只供控件显示；name 继续作为外观包匹配事实，不能本地化。
export function getAppearanceIconDisplayName(item) {
    return ['system', 'dock'].includes(item?.type) ? t(item.name) : String(item?.name || '');
}
