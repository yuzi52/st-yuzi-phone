import { t } from '../../../i18n/index.js';
import { getTableData } from '../../../phone-core/data-api.js';
import { flushPhoneSettingsSave, getPhoneSettings, savePhoneSettingsPatch } from '../../../settings.js';
import { STORAGE_BUDGETS } from '../../constants.js';
import { estimateBase64Bytes, estimateIconsStorageBytes } from '../media-upload.js';
import { collectAppearanceIconSlots } from './icon-slots.js';
import { asArray, isPlainObject } from '../../ui/page-helpers.js';

export const APPEARANCE_PACK_FORMAT = 'yuzi-phone-appearance-pack';
export const APPEARANCE_PACK_SCHEMA_VERSION = 1;
export const APPEARANCE_PACK_MIN_COMPAT_SCHEMA_VERSION = 1;

const IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml']);
const safeString = (value, maxLength = 256) => String(value ?? '').trim().slice(0, maxLength);
function normalizeIconMatchName(value) { return safeString(value, 160); }
function normalizeIconScoreName(value) {
    return safeString(value, 160).replace(/[\s\u3000]+/g, '').replace(/[（）()【】\[\]{}「」『』]/g, '').replace(/表$/u, '');
}
function tokenizeIconName(value) {
    const normalized = normalizeIconScoreName(value);
    return normalized ? Array.from(new Set([normalized, ...normalized.split(/[与和及、,，/\\|]+/u).filter(Boolean)])) : [];
}

function countCommonCharacters(left, right) {
    const rightChars = new Map();
    Array.from(right).forEach(ch => rightChars.set(ch, (rightChars.get(ch) || 0) + 1));
    let count = 0;
    Array.from(left).forEach((ch) => {
        const rest = rightChars.get(ch) || 0;
        if (rest <= 0) return;
        count += 1;
        rightChars.set(ch, rest - 1);
    });
    return count;
}

function scoreIconNameMatch(iconName, slotName) {
    const icon = normalizeIconScoreName(iconName), slot = normalizeIconScoreName(slotName);
    if (!icon || !slot) return 0;
    if (icon === slot) return 100;
    if (tokenizeIconName(iconName).includes(slot) || tokenizeIconName(slotName).includes(icon)) return 92;
    if (icon.includes(slot) || slot.includes(icon)) {
        return Math.round(80 + (Math.min(icon.length, slot.length) / Math.max(icon.length, slot.length)) * 10);
    }
    const denom = Math.max(icon.length, slot.length);
    return Math.round((denom > 0 ? countCommonCharacters(icon, slot) / denom : 0) * 70);
}

function parsePackInput(input) {
    if (typeof input === 'string') return JSON.parse(input);
    if (isPlainObject(input)) return input;
    throw new Error(t("外观包必须是 JSON 对象"));
}

function computeResourceHash(dataUrl) {
    const source = String(dataUrl || '');
    let hash = 5381;
    for (let i = 0; i < source.length; i += 1) hash = (((hash << 5) + hash) ^ source.charCodeAt(i)) >>> 0;
    return `djb2:${hash.toString(16).padStart(8, '0')}:${source.length}`;
}

function normalizeImageResource(raw, index = 0, kind = 'resource') {
    if (!isPlainObject(raw)) return null;
    const dataUrl = safeString(raw.dataUrl, Number.MAX_SAFE_INTEGER);
    const mime = safeString(raw.mime || dataUrl.match(/^data:([^;,]+)[;,]/i)?.[1], 64).toLowerCase();
    if (!dataUrl || !mime || !IMAGE_MIME_TYPES.has(mime) || !dataUrl.startsWith(`data:${mime}`)) return null;
    const id = safeString(raw.id, 96) || `${kind}_${index + 1}`;
    const slotKey = safeString(raw.slotKey, 160);
    return {
        id,
        name: safeString(raw.name, 120) || id,
        ...(slotKey ? { slotKey: safeString(raw.slotKey, 160) } : {}),
        mime,
        dataUrl,
        hash: safeString(raw.hash, 160) || computeResourceHash(dataUrl),
        bytes: estimateBase64Bytes(dataUrl),
        width: Number.isFinite(Number(raw.width)) ? Math.max(0, Math.round(Number(raw.width))) : 0,
        height: Number.isFinite(Number(raw.height)) ? Math.max(0, Math.round(Number(raw.height))) : 0,
        source: safeString(raw.source || 'pack', 48) || 'pack',
    };
}

function dedupeResourcesByContent(resources) {
    const used = new Set();
    return resources.filter((resource) => {
        const key = resource?.hash || resource?.dataUrl;
        if (!resource || !key || used.has(key)) return false;
        used.add(key);
        return true;
    });
}

function dedupeIconSlotResources(resources) {
    const used = new Set();
    return resources.filter((resource, index) => {
        if (!resource) return false;
        const slotKey = safeString(resource.slotKey, 160);
        const key = slotKey
            ? `slot:${slotKey}`
            : `legacy:${resource.id || resource.hash || resource.dataUrl || index}`;
        if (used.has(key)) return false;
        used.add(key);
        return true;
    });
}

function normalizeResourceList(list, kind) { return dedupeResourcesByContent(asArray(list).map((item, i) => normalizeImageResource(item, i, kind)).filter(Boolean)); }
function normalizeIconSlotResourceList(list, kind) { return dedupeIconSlotResources(asArray(list).map((item, i) => normalizeImageResource(item, i, kind)).filter(Boolean)); }
const createEmptyAppearanceResourcePool = () => ({ wallpapers: [], icons: [] });

function validatePack(pack) {
    if (!isPlainObject(pack)) throw new Error(t("外观包必须是对象"));
    if (pack.format !== APPEARANCE_PACK_FORMAT) throw new Error(t`外观包 format 必须是 ${APPEARANCE_PACK_FORMAT}`);
    const schemaVersion = Number(pack.schemaVersion || 0);
    if (!Number.isFinite(schemaVersion) || schemaVersion < APPEARANCE_PACK_MIN_COMPAT_SCHEMA_VERSION) throw new Error(t("外观包 schemaVersion 过旧或无效"));
    if (schemaVersion > APPEARANCE_PACK_SCHEMA_VERSION) throw new Error(t`外观包 schemaVersion=${schemaVersion} 高于当前支持版本 ${APPEARANCE_PACK_SCHEMA_VERSION}`);
    return {
        ...pack,
        schemaVersion,
        wallpapers: normalizeResourceList(pack.wallpapers, 'wallpaper'),
        icons: normalizeIconSlotResourceList(pack.icons, 'icon'),
        iconPool: normalizeResourceList(pack.iconPool, 'icon'),
        preferences: isPlainObject(pack.preferences) ? pack.preferences : {},
    };
}

function buildSlotNameIndex(slots) {
    const nameIndex = new Map();
    slots.forEach((slot) => {
        const name = normalizeIconMatchName(slot?.name);
        if (!name) return;
        if (!nameIndex.has(name)) nameIndex.set(name, []);
        nameIndex.get(name).push(slot);
    });
    return nameIndex;
}

function buildReplacingIconAssignment({ iconSlots, packIcons }) {
    const slots = asArray(iconSlots).filter(slot => slot?.key);
    const slotNameIndex = buildSlotNameIndex(slots);
    const usedSlotKeys = new Set(), usedIconIndexes = new Set();
    const nextIcons = {}, assigned = [], discarded = [], unmatchedNameIcons = [], scoreMatchedIcons = [], sequentialFilledIcons = [];

    const assignIconToSlot = (icon, iconIndex, slot, strategy, score = 0) => {
        nextIcons[slot.key] = icon.dataUrl;
        usedSlotKeys.add(slot.key);
        usedIconIndexes.add(iconIndex);
        assigned.push({ slotKey: slot.key, slotName: slot.name, resourceId: icon.id, strategy, score });
    };

    packIcons.forEach((icon, iconIndex) => {
        const iconName = normalizeIconMatchName(icon?.name);
        const nameSlot = iconName ? (slotNameIndex.get(iconName) || []).find(s => !usedSlotKeys.has(s.key)) || null : null;
        if (!nameSlot) { unmatchedNameIcons.push(icon); return; }
        assignIconToSlot(icon, iconIndex, nameSlot, 'name-exact', 100);
    });

    const scoreCandidates = [];
    packIcons.forEach((icon, iconIndex) => {
        if (usedIconIndexes.has(iconIndex)) return;
        slots.forEach((slot, slotIndex) => {
            if (usedSlotKeys.has(slot.key)) return;
            const score = scoreIconNameMatch(icon?.name, slot?.name);
            if (score > 0) scoreCandidates.push({ icon, iconIndex, slot, slotIndex, score });
        });
    });
    scoreCandidates
        .sort((a, b) => (b.score - a.score) || (a.iconIndex - b.iconIndex) || (a.slotIndex - b.slotIndex))
        .forEach((candidate) => {
            if (usedIconIndexes.has(candidate.iconIndex) || usedSlotKeys.has(candidate.slot.key)) return;
            assignIconToSlot(candidate.icon, candidate.iconIndex, candidate.slot, 'name-score', candidate.score);
            scoreMatchedIcons.push(candidate.icon);
        });

    let remainingSlotIndex = 0;
    packIcons.forEach((icon, iconIndex) => {
        if (usedIconIndexes.has(iconIndex)) return;
        while (remainingSlotIndex < slots.length && usedSlotKeys.has(slots[remainingSlotIndex].key)) remainingSlotIndex += 1;
        const slot = slots[remainingSlotIndex];
        if (!slot) { discarded.push(icon); return; }
        assignIconToSlot(icon, iconIndex, slot, 'sequential-fill', 0);
        sequentialFilledIcons.push(icon);
        remainingSlotIndex += 1;
    });

    return { nextIcons, assigned, discarded, unmatchedNameIcons, scoreMatchedIcons, sequentialFilledIcons };
}

function collectActiveIconKeys() {
    const rawData = getTableData();
    if (!rawData) return { keys: new Set(), available: false };
    return { keys: new Set(collectAppearanceIconSlots(rawData).map(s => s.key).filter(Boolean)), available: true };
}

function splitAppIconsByActiveSlots(appIcons, activeKeys) {
    const activeIcons = {}, orphanIcons = {};
    Object.entries(appIcons || {}).forEach(([key, dataUrl]) => { (activeKeys.has(key) ? activeIcons : orphanIcons)[key] = dataUrl; });
    return { activeIcons, orphanIcons };
}

export function clearAppearanceResourcePoolIcons() {
    const settings = getPhoneSettings();
    const activeKeyResult = collectActiveIconKeys();
    const currentAppIcons = settings.appIcons || {};
    const { activeIcons, orphanIcons } = activeKeyResult.available
        ? splitAppIconsByActiveSlots(currentAppIcons, activeKeyResult.keys)
        : { activeIcons: currentAppIcons, orphanIcons: {} };
    const removedPoolIcons = asArray(settings.appearanceResourcePool?.icons).length;
    const removedOrphanAppIcons = Object.keys(orphanIcons).length;
    const removedCount = removedPoolIcons + removedOrphanAppIcons;
    const skippedOrphanCleanup = !activeKeyResult.available;

    if (removedCount <= 0) {
        return {
            success: false, removedCount: 0, removedPoolIcons: 0, removedOrphanAppIcons: 0, skippedOrphanCleanup,
            message: activeKeyResult.available ? t("未发现可清理的未使用图标") : t("当前数据不可用，已跳过隐藏旧图标扫描"),
        };
    }
    const patch = { appearanceResourcePool: createEmptyAppearanceResourcePool() };
    if (removedOrphanAppIcons > 0) patch.appIcons = activeIcons;
    if (!savePhoneSettingsPatch(patch)) {
        return { success: false, removedCount: 0, removedPoolIcons: 0, removedOrphanAppIcons: 0, skippedOrphanCleanup, message: t("未使用图标清理失败：设置保存失败") };
    }
    flushPhoneSettingsSave();
    return {
        success: true, removedCount, removedPoolIcons, removedOrphanAppIcons, skippedOrphanCleanup,
        message: t`已清理未使用图标 ${removedCount} 个（兼容旧资源 ${removedPoolIcons} 个，隐藏旧图标 ${removedOrphanAppIcons} 个）`,
    };
}

export function exportAppearanceResourcePack(options = {}) {
    const settings = getPhoneSettings();
    const slotNameMap = new Map(collectAppearanceIconSlots().map(slot => [slot.key, slot.name]));
    const wallpapers = [];
    const icons = [];
    if (settings.backgroundImage) {
        const wp = normalizeImageResource({ id: 'current-background', name: t("当前背景"), dataUrl: settings.backgroundImage, source: 'current' }, 0, 'export');
        if (wp) wallpapers.push(wp);
    }
    Object.entries(settings.appIcons || {}).forEach(([key, dataUrl]) => {
        const icon = normalizeImageResource({ id: `current-icon-${key}`, name: slotNameMap.get(key) || t`当前图标 ${key}`, dataUrl, source: 'current', slotKey: key }, 0, 'export');
        if (icon) icons.push(icon);
    });
    return {
        success: true,
        pack: {
            format: APPEARANCE_PACK_FORMAT,
            schemaVersion: APPEARANCE_PACK_SCHEMA_VERSION,
            minCompatSchemaVersion: APPEARANCE_PACK_MIN_COMPAT_SCHEMA_VERSION,
            packMeta: { name: safeString(options.packName, 120) || t("玉子手机外观资源包"), exportedAt: new Date().toISOString(), exporter: 'YuziPhone' },
            wallpapers: dedupeResourcesByContent(wallpapers),
            icons: dedupeIconSlotResources(icons),
            iconPool: [],
            preferences: {
                wallpaperStrategy: 'replace-current',
                iconAssignStrategy: 'slot-key-overwrite',
                overwriteExistingIcons: true,
                discardExtraIcons: true,
                clearMissingIconSlots: true,
            },
        },
    };
}

const createAppearancePackFailure = (message, errors = [], warnings = [], extra = {}) => ({
    success: false, imported: 0, assignedIcons: 0, poolIcons: 0, discardedIcons: 0, unmatchedIcons: 0,
    warnings, errors, message, ...extra,
});

export function validateAppearanceResourcePack(input) {
    try {
        const pack = validatePack(parsePackInput(input));
        const packIcons = [
            ...pack.icons,
            ...dedupeResourcesByContent(pack.iconPool),
        ];
        const wallpaper = pack.wallpapers[0] || null;
        if (wallpaper && wallpaper.bytes > STORAGE_BUDGETS.backgroundImageBytes) {
            return createAppearancePackFailure(t("导入失败：背景图过大"), [t("背景图超过当前背景容量上限，未导入")]);
        }
        const oversized = packIcons.find(icon => icon.bytes > STORAGE_BUDGETS.appIconBytes);
        if (oversized) {
            return createAppearancePackFailure(t("导入失败：图标过大"), [t`图标“${oversized.name}”超过单图容量上限，未导入`]);
        }
        return { success: true, pack, imported: 0, assignedIcons: 0, poolIcons: 0, discardedIcons: 0, unmatchedIcons: 0, warnings: [], errors: [], message: t("外观包校验通过") };
    } catch (error) {
        const message = error?.message || t("未知错误");
        return createAppearancePackFailure(t`导入失败：${message}`, [message]);
    }
}

export function applyAppearanceResourcePack(packInput, options = {}) {
    const warnings = [];
    const validation = validateAppearanceResourcePack(packInput);
    if (!validation.success || !validation.pack) return validation;
    const pack = validation.pack;
    const currentSettings = getPhoneSettings();
    const iconSlots = collectAppearanceIconSlots();
    const packIcons = [
        ...pack.icons,
        ...dedupeResourcesByContent(pack.iconPool),
    ];
    const wallpaper = pack.wallpapers[0] || null;
    const assignment = buildReplacingIconAssignment({ iconSlots, packIcons });
    const discardedCount = assignment.discarded.length;

    if (estimateIconsStorageBytes(assignment.nextIcons) > STORAGE_BUDGETS.appIconsTotalBytes) {
        return createAppearancePackFailure(t("导入失败：图标总容量超限"), [t("导入后图标总容量超过上限，未导入")], warnings, { discardedIcons: discardedCount, unmatchedIcons: discardedCount });
    }
    if (iconSlots.length === 0 && packIcons.length > 0) warnings.push(t("当前没有可分配图标位，图标已丢弃"));
    else if (discardedCount > 0) warnings.push(t`有 ${discardedCount} 个图标超过当前图标位数量，已丢弃`);
    if (assignment.scoreMatchedIcons.length > 0) warnings.push(t`有 ${assignment.scoreMatchedIcons.length} 个图标通过名称相似度匹配`);
    if (assignment.sequentialFilledIcons.length > 0) warnings.push(t`有 ${assignment.sequentialFilledIcons.length} 个图标未找到名称相似项，已按剩余图标位顺序补位`);

    const backup = {
        backgroundImage: currentSettings.backgroundImage || null,
        appIcons: { ...(currentSettings.appIcons || {}) },
        appIconOrigins: { ...(currentSettings.appIconOrigins || {}) },
        appearanceResourcePool: currentSettings.appearanceResourcePool || createEmptyAppearanceResourcePool(),
        appearanceActivePackId: safeString(currentSettings.appearanceActivePackId, 160),
    };
    const activePackId = safeString(options.activePackId, 160);
    const patch = {
        backgroundImage: wallpaper ? wallpaper.dataUrl : backup.backgroundImage,
        appIcons: assignment.nextIcons,
        appIconOrigins: {},
        appearanceResourcePool: createEmptyAppearanceResourcePool(),
        ...(activePackId && options.markActivePack !== false ? { appearanceActivePackId: activePackId } : {}),
    };
    if (!savePhoneSettingsPatch(patch)) {
        savePhoneSettingsPatch(backup);
        flushPhoneSettingsSave();
        return createAppearancePackFailure(t("导入失败：设置保存失败"), [t("设置保存失败，已回滚")], warnings, { discardedIcons: discardedCount, unmatchedIcons: discardedCount });
    }
    flushPhoneSettingsSave();
    return {
        success: true,
        imported: (wallpaper ? 1 : 0) + assignment.assigned.length,
        assignedIcons: assignment.assigned.length,
        poolIcons: 0,
        discardedIcons: assignment.discarded.length,
        unmatchedIcons: assignment.discarded.length,
        warnings,
        errors: [],
        message: t`导入完成：背景 ${wallpaper ? 1 : 0}，分配图标 ${assignment.assigned.length}，丢弃多余图标 ${discardedCount}`,
    };
}

export function importAppearanceResourcePackFromData(input) {
    return applyAppearanceResourcePack(input, { markActivePack: false });
}
