import { t } from '../../i18n/index.js';
import { escapeHtml as esc, escapeHtmlAttr as attr } from '../../utils/dom-escape.js';
import { createLibraryLoader } from '../../utils/observers.js';
import { getQQV2Facade } from '../../qq-v2/runtime/default-runtime.js';
import { MESSAGING_PLATFORMS } from '../../qq-v2/platforms.js';
import { parseQQV2TagInput } from '../../qq-v2/domain/story-context-tags.js';
import { getGlobalUxSettings, updateGlobalUxSettings } from '../../qq-v2/ui/client-store.js';
import { loadQQSettingsOptions, replyPresetOptions } from '../../qq-v2/ui/settings-model.js';
import { playPlatformNotificationChime } from '../../qq-v2/ui/sound-effects.js';
import { downloadImageLibraryPack, pickImageLibraryPackFile } from '../../qq-v2/ui/image-library-pack-actions.js';
import { createStickerUploadDialog } from '../../qq-v2/ui/sticker-upload-dialog.js';
import { openAvatarFrameCalibrationDialog } from '../../qq-v2/ui/avatar-frame-calibration.js';
import { fileToDataUrl, pickImageFiles } from '../services/media-upload.js';
import { buildSettingsPageFrame } from '../layout/primitives.js';
import { bindSettingsGroupedControls } from '../ui/settings-controls.js';
import { showSettingsActionSheet, showSettingsOptionSheet, showSettingsSheet } from '../ui/settings-layer.js';
import { showToast } from '../ui/toast.js';
import { iosEntryRow, iosGroup, iosInputRow, iosMiniBtn, iosSliderRow, iosSwitchRow } from '../ui/ios-builders.js';
import { asArray, asObject, asText, clampInt, confirmDialogAsync, createCleanupBag } from '../ui/page-helpers.js';
import { bindInlineTipToggles, buildInlineTipButtonHtml, buildInlineTipPanelHtml, openCommOnboardingGuide } from './comm-onboarding-guide.js';

const ALL_PLATFORM_IDS = Object.freeze(MESSAGING_PLATFORMS.map(item => item.id));
const WORLDBOOK_TIME_UNITS = Object.freeze([['hour', '小时'], ['day', '天'], ['month', '月'], ['year', '年']]);
const MEDIA_LIBRARIES = Object.freeze([
    { library: 'avatar', title: '头像库', sticker: false },
    { library: 'profile-background', title: '资料 / 朋友圈封面', sticker: false },
    { library: 'chat-background', title: '聊天背景库', sticker: false },
    { library: 'avatar-frame', title: '头像框', sticker: false },
    { library: 'bubble', title: '聊天气泡', sticker: false },
    { library: 'sticker', title: '表情仓库', sticker: true },
]);

function splitKeywords(raw) {
    const seen = new Set();
    return String(raw ?? '').split(/[、,，\n\r]+/u).map(s => s.trim()).filter((item) => {
        if (!item) return false;
        const key = item.toLocaleLowerCase('zh-CN');
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

function normalizeProactiveUiModel(proactive = {}) {
    const src = asObject(proactive);
    const everyTurns = clampInt(src.everyTurns, 5, 1, 999);
    const minTurns = clampInt(src.minTurns, everyTurns, 1, 999);
    const maxTurns = clampInt(src.maxTurns, Math.max(minTurns, everyTurns), minTurns, 999);
    return {
        enabled: src.enabled === true,
        everyTurns: minTurns,
        minTurns,
        maxTurns,
        privateWeight: clampInt(src.privateWeight, 50, 0, 100),
        enabledPlatforms: Array.isArray(src.enabledPlatforms) ? src.enabledPlatforms.filter(id => ALL_PLATFORM_IDS.includes(id)) : ['qq'],
    };
}

async function loadCommSnapshot(facade, kind) {
    const safe = fn => Promise.resolve().then(fn).catch(() => null);
    const [bootstrapRes, options] = await Promise.all([
        safe(() => facade?.query?.bootstrap?.()),
        safe(() => loadQQSettingsOptions(facade, kind)),
    ]);
    return {
        scopeId: asText(bootstrapRes?.context?.scopeId, 512),
        globalSettings: { ...asObject(bootstrapRes?.globalSettings) },
        options,
        ux: getGlobalUxSettings(),
    };
}

const withTipPanel = (html, tipKey) => (tipKey ? `${html}${buildInlineTipPanelHtml(tipKey)}` : html);
const makeSwitchRow = ({ id, label, checked = false, dataAttr = '', tipKey = '', tourId = '' }) => withTipPanel(
    iosSwitchRow({
        id, tag: 'div', label, labelClass: 'phone-comm-label-with-tip', checked, inputAttrs: dataAttr,
        labelExtra: tipKey ? buildInlineTipButtonHtml(tipKey, `${label}说明`) : '',
        rowAttrs: tourId ? `data-comm-tour="${attr(tourId)}"` : '',
    }),
    tipKey,
);
const makeEntryRow = (entry, label) => iosEntryRow({ label, attrs: `data-comm-entry="${attr(entry)}"` });
const makePickerRow = ({ picker, label, valueText = '', tipKey = '', tourId = '' }) => withTipPanel(
    iosEntryRow({
        label, labelClass: 'phone-comm-label-with-tip',
        rawLabel: `${esc(label)}${tipKey ? buildInlineTipButtonHtml(tipKey, `${label}说明`) : ''}`,
        value: valueText, valueAttrs: `data-comm-picker-val="${attr(picker)}"`,
        attrs: `data-comm-picker="${attr(picker)}"${tourId ? ` data-comm-tour="${attr(tourId)}"` : ''}`,
    }),
    tipKey,
);
const makeNumberRow = ({ id = '', label, value, min, max, tipKey = '', rowAttrs = '', inputAttrs = '' }) => {
    const tipBtn = tipKey ? buildInlineTipButtonHtml(tipKey, `${label}说明`) : '';
    return withTipPanel(iosInputRow({
        id, type: 'number', value, rawLabel: `${esc(label)}${tipBtn}`,
        labelClass: tipBtn ? 'phone-ios-row-label phone-comm-label-with-tip' : 'phone-ios-row-label',
        inputClass: 'phone-comm-num-input',
        inputAttrs: `min="${attr(min)}" max="${attr(max)}"${inputAttrs ? ` ${inputAttrs}` : ''}`,
        rowAttrs,
    }), tipKey);
};

function toggleRowWithTip(container, rowSel, tipKey, visible) {
    const row = container.querySelector(rowSel);
    const tip = container.querySelector(`[data-comm-tip-panel="${tipKey}"]`);
    if (row) row.hidden = !visible;
    if (!visible && tip) tip.hidden = true;
}

function bindCommPickers(container, add, pageRuntime, specs) {
    container.querySelectorAll('[data-comm-picker]').forEach((btn) => {
        add(btn, 'click', () => {
            const key = btn.dataset.commPicker, spec = specs[key];
            if (!spec) return;
            const cur = spec.current();
            showSettingsOptionSheet({
                title: spec.title, runtime: pageRuntime,
                groups: [{ options: spec.opts.map(([value, label]) => ({ value, label, selected: value === cur })) }],
                onSelect: async (val, opt) => {
                    const valEl = container.querySelector(`[data-comm-picker-val="${key}"]`);
                    if (valEl) valEl.textContent = opt.label;
                    await spec.onSelect(val, opt);
                },
            });
        });
    });
}

function createCommSubPage(ctx, { title, rightActionHtml = '', onBack, kind, build, bind }) {
    const { container, state, render, pageRuntime } = ctx;
    const bag = createCleanupBag({ runtime: pageRuntime });
    let version = 0;
    const mountOrUpdate = async (fallback) => {
        const current = ++version;
        const facade = ctx.facade || getQQV2Facade();
        const loaded = await loadCommSnapshot(facade, kind);
        if (current !== version) return;
        const snap = fallback && !loaded.scopeId ? fallback : loaded;
        bag.dispose();
        const toast = (msg, isError = false) => showToast(container, msg, isError, pageRuntime);
        let saveVersion = 0;
        const savePatch = async (patch, msg = '') => {
            const attempt = ++saveVersion;
            let res;
            try {
                res = await facade?.intent?.updateGlobalSettings?.({ ...(snap.scopeId ? { scopeId: snap.scopeId } : {}), settings: patch });
            } catch (error) {
                res = { ok: false, error };
            }
            if (current !== version || attempt !== saveVersion) return;
            if (!res?.ok) {
                const reason = patch.worldbook?.enabled && !patch.worldbook.bookName
                    ? t('请先选择注入世界书') : res?.error?.message || t('保存失败');
                if (patch.worldbook) {
                    const scrollTop = container.querySelector('.phone-settings-scroll')?.scrollTop || 0;
                    await mountOrUpdate(snap);
                    if (version !== current + 1) return;
                    const scroll = container.querySelector('.phone-settings-scroll');
                    if (scroll) scroll.scrollTop = scrollTop;
                }
                toast(reason, true);
            } else {
                if (res.settings) snap.globalSettings = res.settings;
                if (msg) toast(msg);
            }
            return res;
        };
        const view = build({ snap, facade });
        container.innerHTML = buildSettingsPageFrame({
            title,
            rightActionHtml: typeof rightActionHtml === 'function' ? rightActionHtml(snap) : rightActionHtml,
            bodyClass: 'phone-app-body phone-settings-scroll phone-ios-grouped-page',
            bodyHtml: view.bodyHtml,
        });
        bag.bind(container.querySelector('.phone-nav-back'), 'click', () => (onBack ? onBack(ctx) : ((state.mode = 'comm'), render())));
        bindInlineTipToggles(container, bag.bind);
        bind({ snap, facade, add: bag.bind, toast, savePatch, view, q: sel => container.querySelector(sel) });
    };
    return {
        mount() { void mountOrUpdate(); },
        update() { void mountOrUpdate(); },
        dispose() { version += 1; bag.dispose(); },
    };
}

export function createCommHubPage(ctx) {
    const { container, state, render, navigateBack } = ctx;
    return createCommSubPage(ctx, {
        title: t('QQ、微信设置'),
        rightActionHtml: `<button type="button" class="phone-comm-nav-pill" data-comm-open-guide="1" aria-label="指南">${t('指南')}</button>`,
        onBack: () => {
            if (state.commReturnOnBack) { state.commReturnOnBack = false; navigateBack(); }
            else { state.mode = 'home'; render(); }
        },
        build({ snap: { globalSettings: gs, ux } }) {
            return {
                bodyHtml: [
                    iosGroup({ body: makeEntryRow('comm_proactive', 'AI 回复与主动消息') + makeEntryRow('comm_ai_context', '上下文') }),
                    iosGroup({ body: makeEntryRow('comm_worldbook', '世界书注入') + makeEntryRow('comm_media_library', '图片资料') }),
                    iosGroup({
                        body: makeSwitchRow({ id: 'yuzi-comm-send-btn-toggle', label: '发送键', checked: gs.sendButtonEnabled === true })
                            + `<details class="phone-ios-details" data-comm-advanced="1">
                                <summary class="phone-ios-row is-tappable"><span class="phone-ios-row-label">${t('高级选项')}</span><span class="phone-ios-row-chevron" aria-hidden="true">›</span></summary>
                                ${makeSwitchRow({ id: 'yuzi-comm-pacing-toggle', label: '拟真在线与回复节奏', checked: ux.pacingEnabled === true, tipKey: 'pacing', tourId: 'hub-pacing' })}
                                ${makeNumberRow({ label: '热聊防失联时长（分钟）', value: ux.liveChatWindowMinutes ?? 10, min: 0, max: 60, tipKey: 'liveChatWindow', rowAttrs: `data-comm-live-chat-row="1"${ux.pacingEnabled ? '' : ' hidden'}`, inputAttrs: 'data-comm-live-chat-minutes="1"' })}
                                ${makeSwitchRow({ id: 'yuzi-comm-dnd-toggle', label: '勿扰静音模式', checked: ux.dndMuted === true, tipKey: 'dndMuted', tourId: 'hub-dnd-sound' })}
                                <div class="phone-ios-row">
                                    <span class="phone-ios-row-label phone-comm-label-with-tip">轻提示音${buildInlineTipButtonHtml('notificationSound', '轻提示音说明')}</span>
                                    <div class="phone-comm-sound-actions">${iosMiniBtn({ label: '试听', attrs: 'data-comm-sound-preview="1"' })}<label class="phone-ios-switch" for="yuzi-comm-sound-toggle"><input id="yuzi-comm-sound-toggle" type="checkbox" ${ux.notificationSoundEnabled === true ? 'checked' : ''}><span class="phone-ios-switch-track"></span></label></div>
                                </div>
                                ${buildInlineTipPanelHtml('notificationSound')}
                                ${makeSwitchRow({ id: 'yuzi-comm-feed-toggle', label: '社交动态', checked: ux.socialFeedEnabled === true, tipKey: 'socialFeed' })}
                            </details>`,
                    }),
                ].join(''),
            };
        },
        bind({ snap, facade, add, toast, savePatch, q }) {
            add(q('[data-comm-open-guide]'), 'click', () => openCommOnboardingGuide({
                container, state, render, facade, scopeId: snap.scopeId, globalSettings: snap.globalSettings,
                hasApiPreset: Boolean(asText(snap.globalSettings.activeApiPresetId)), toast,
                onOpenAiSettings: () => { state.mode = 'comm_proactive'; render(); },
                onCompleted: () => { state.mode = 'comm'; render(); },
            }));
            add(q('#yuzi-comm-send-btn-toggle'), 'change', (e) => {
                const enabled = e.currentTarget.checked === true;
                void savePatch({ sendButtonEnabled: enabled }, enabled ? '已开启发送键' : '已关闭发送键');
            });
            const bindUxToggle = (sel, key, label, onAfter) => add(q(sel), 'change', (e) => {
                const enabled = e.currentTarget.checked === true;
                updateGlobalUxSettings({ [key]: enabled });
                onAfter?.(enabled);
                toast(enabled ? `已开启${label}` : `已关闭${label}`);
            });
            bindUxToggle('#yuzi-comm-pacing-toggle', 'pacingEnabled', '拟真在线与回复节奏', on => toggleRowWithTip(container, '[data-comm-live-chat-row]', 'liveChatWindow', on));
            add(q('[data-comm-live-chat-minutes]'), 'change', (e) => {
                const minutes = clampInt(e.currentTarget.value, 10, 0, 60);
                e.currentTarget.value = String(minutes);
                updateGlobalUxSettings({ liveChatWindowMinutes: minutes });
                toast(`已设为 ${minutes} 分钟`);
            });
            bindUxToggle('#yuzi-comm-dnd-toggle', 'dndMuted', '勿扰静音模式', () => void facade?.intent?.syncLiveStatusWorldbook?.({}).catch(() => {}));
            bindUxToggle('#yuzi-comm-sound-toggle', 'notificationSoundEnabled', '轻提示音', on => { if (on) playPlatformNotificationChime('wechat', { forcePreview: true }); });
            bindUxToggle('#yuzi-comm-feed-toggle', 'socialFeedEnabled', '社交动态', on => Promise.resolve().then(() => facade?.intent?.syncSocialFeedWorldbook?.({ forceCleanup: !on })).catch(() => {}));
            let previewChimeIdx = 0;
            add(q('[data-comm-sound-preview]'), 'click', () => {
                const pf = MESSAGING_PLATFORMS[previewChimeIdx++ % MESSAGING_PLATFORMS.length];
                toast(playPlatformNotificationChime(pf.id, { forcePreview: true }) ? `试听：${pf.name}` : '当前环境暂不支持音频播放');
            });
            container.querySelectorAll('[data-comm-entry]').forEach(btn => add(btn, 'click', () => {
                const entry = asText(btn.dataset.commEntry);
                if (entry) { state.mode = entry; render(); }
            }));
        },
    });
}

export function createCommProactivePage(ctx) {
    const { container, pageRuntime } = ctx;
    const PRESET_PICKERS = [
        ['activeApiPresetId', 'API 预设', 'api', 'ai-api-preset'],
        ['assistantReplyPresetId', '陪聊提示词预设', 'prompt', ''],
        ['privateReplyPresetId', '私聊回复预设', 'prompt', ''],
        ['groupReplyPresetId', '群聊回复预设', 'prompt', ''],
        ['privateProactivePresetId', '私聊主动预设', 'prompt', ''],
        ['groupProactivePresetId', '群聊主动预设', 'prompt', ''],
    ];
    return createCommSubPage(ctx, {
        title: t('AI 回复与主动消息'),
        kind: 'reply',
        build({ snap }) {
            const gs = snap.globalSettings, p = normalizeProactiveUiModel(gs.proactive);
            const optionSets = replyPresetOptions(snap.options);
            const pickerRow = ([picker, label, setKey, tourId]) => makePickerRow({
                picker, label, tourId, valueText: optionSets[setKey].find(([value]) => value === asText(gs[picker]))?.[1] || '未选择',
            });
            const hiddenAttr = p.enabled ? '' : ' hidden';
            const bodyHtml = [
                iosGroup({ header: t('预设'), body: PRESET_PICKERS.slice(0, 4).map(pickerRow).join('') }),
                iosGroup({
                    header: t('主动消息'),
                    body: makeSwitchRow({ id: 'yuzi-comm-proactive-enabled', label: '启用主动消息', checked: p.enabled })
                        + `<div class="phone-comm-proactive-details" data-comm-proactive-details="1"${hiddenAttr}>
                            <div class="phone-ios-row">
                                <span class="phone-ios-row-label phone-comm-label-with-tip">${t('每隔多少轮')}${buildInlineTipButtonHtml('proactiveInterval', '主动消息轮数区间说明')}</span>
                                <div class="phone-comm-range-inputs">
                                    <input class="phone-ios-inline-input phone-comm-num-input" type="number" id="yuzi-comm-min-turns" min="1" max="999" value="${attr(p.minTurns)}" aria-label="${t('最小间隔轮数')}">
                                    <span class="phone-comm-range-sep" aria-hidden="true">～</span>
                                    <input class="phone-ios-inline-input phone-comm-num-input" type="number" id="yuzi-comm-max-turns" min="1" max="999" value="${attr(p.maxTurns)}" aria-label="${t('最大间隔轮数')}">
                                </div>
                            </div>
                            ${buildInlineTipPanelHtml('proactiveInterval')}
                            ${PRESET_PICKERS.slice(4).map(pickerRow).join('')}
                            ${iosSliderRow({ id: 'yuzi-comm-weight', label: `主动类型占比：私聊 ${p.privateWeight}% / 群聊 ${100 - p.privateWeight}%`, labelAttrs: 'data-comm-ratio-label="1"', block: true, leftGlyph: '私聊', rightGlyph: '群聊', min: 0, max: 100, step: 1, value: p.privateWeight })}
                        </div>`,
                }),
                `<div data-comm-proactive-details="1"${hiddenAttr}>
                    <h2 class="phone-ios-group-header phone-comm-header-with-tip">${t('参与主动消息的软件')}${buildInlineTipButtonHtml('proactivePlatforms', '参与软件说明')}</h2>
                    ${buildInlineTipPanelHtml('proactivePlatforms')}
                    ${iosGroup({ groupAttrs: 'data-comm-tour="proactive-platforms"', body: MESSAGING_PLATFORMS.map(pf => makeSwitchRow({ id: `yuzi-comm-pf-${pf.id}`, label: pf.name, checked: p.enabledPlatforms.includes(pf.id), dataAttr: `data-comm-platform="${attr(pf.id)}"` })).join('') })}
                </div>`,
            ].join('');
            return { bodyHtml, optionSets };
        },
        bind({ snap: { globalSettings: gs }, add, savePatch, view: { optionSets }, q }) {
            bindCommPickers(container, add, pageRuntime, Object.fromEntries(PRESET_PICKERS.map(([key, title, setKey]) => [key, {
                title, opts: optionSets[setKey], current: () => asText(gs[key]),
                onSelect: async (value) => { gs[key] = value; await savePatch({ [key]: value }); },
            }])));
            const detailBlocks = [...container.querySelectorAll('[data-comm-proactive-details]')];
            const [enabledEl, minEl, maxEl, weightEl] = ['#yuzi-comm-proactive-enabled', '#yuzi-comm-min-turns', '#yuzi-comm-max-turns', '#yuzi-comm-weight'].map(q);
            const persist = async (editedBound = '') => {
                let minTurns = clampInt(minEl?.value, 5, 1, 999), maxTurns = clampInt(maxEl?.value, minTurns, 1, 999);
                if (editedBound === 'min' && minTurns > maxTurns) maxTurns = minTurns;
                else if (editedBound === 'max' && maxTurns < minTurns) minTurns = maxTurns;
                else if (minTurns > maxTurns) [minTurns, maxTurns] = [maxTurns, minTurns];
                if (minEl) minEl.value = String(minTurns);
                if (maxEl) maxEl.value = String(maxTurns);
                const enabledPlatforms = [...container.querySelectorAll('[data-comm-platform]')].filter(i => i.checked).map(i => i.dataset.commPlatform);
                await savePatch({ proactive: { enabled: enabledEl?.checked === true, everyTurns: minTurns, minTurns, maxTurns, privateWeight: clampInt(weightEl?.value, 50, 0, 100), enabledPlatforms } });
            };
            add(enabledEl, 'change', () => { detailBlocks.forEach(el => { el.hidden = !enabledEl.checked; }); void persist(); });
            add(minEl, 'change', () => void persist('min'));
            add(maxEl, 'change', () => void persist('max'));
            add(weightEl, 'input', () => {
                const v = clampInt(weightEl.value, 50, 0, 100), lb = q('[data-comm-ratio-label]');
                if (lb) lb.textContent = `主动类型占比：私聊 ${v}% / 群聊 ${100 - v}%`;
            });
            add(weightEl, 'change', () => void persist());
            container.querySelectorAll('[data-comm-platform]').forEach(inp => add(inp, 'change', () => void persist()));
        },
    });
}

export function createCommAiContextPage(ctx) {
    return createCommSubPage(ctx, {
        title: t('上下文'),
        build({ snap: { globalSettings: gs } }) {
            return {
                bodyHtml: iosGroup({
                    body: makeNumberRow({ id: 'yuzi-ctx-turns', label: t('宿主上下文条数'), value: gs.hostContextTurns ?? 3, min: 0, max: 200 })
                        + iosInputRow({ id: 'yuzi-ctx-extract', label: t('标签提取'), value: gs.hostContextExtractTag ?? 'content', placeholder: 'content', block: true })
                        + iosInputRow({ id: 'yuzi-ctx-exclude', label: t('标签排除'), value: asArray(gs.hostContextExcludeTags).join('、'), placeholder: '例如：status、table', block: true })
                        + makeNumberRow({ id: 'yuzi-ctx-limit', label: t('聊天历史条数'), value: gs.conversationHistoryLimit ?? 100, min: 0, max: 1000 }),
                }),
            };
        },
        bind({ add, toast, savePatch, q }) {
            const [turnsEl, extractEl, excludeEl, limitEl] = ['#yuzi-ctx-turns', '#yuzi-ctx-extract', '#yuzi-ctx-exclude', '#yuzi-ctx-limit'].map(q);
            const saveNow = async () => {
                const parsed = parseQQV2TagInput(excludeEl.value);
                if (parsed.invalid.length > 0) { toast(`标签格式有误：${parsed.invalid.join('、')}`, true); return; }
                const hostContextTurns = clampInt(turnsEl.value, 3, 0, 200);
                const conversationHistoryLimit = clampInt(limitEl.value, 100, 0, 1000);
                turnsEl.value = String(hostContextTurns);
                limitEl.value = String(conversationHistoryLimit);
                await savePatch({ hostContextTurns, hostContextExtractTag: asText(extractEl.value, 64), hostContextExcludeTags: parsed.tags, conversationHistoryLimit });
            };
            [turnsEl, extractEl, excludeEl, limitEl].forEach(el => add(el, 'change', () => void saveNow()));
        },
    });
}

export function createCommWorldbookPage(ctx) {
    const { container, pageRuntime } = ctx;
    return createCommSubPage(ctx, {
        title: t('世界书注入'),
        kind: 'worldbook',
        build({ snap }) {
            const wb = asObject(snap.globalSettings.worldbook), tw = asObject(wb.timeWindow), ux = snap.ux;
            const wbState = {
                bookName: asText(wb.bookName),
                twMode: tw.mode === 'all' ? 'all' : 'relative',
                twUnit: ['hour', 'day', 'month', 'year'].includes(tw.unit) ? tw.unit : 'month',
                light: wb.light === 'green' ? 'green' : 'blue',
            };
            const bookOptions = [['', t('未选择')], ...asArray(snap.options?.worldbooks).map(b => [asText(b.bookName), asText(b.bookName)])];
            if (wbState.bookName && !bookOptions.some(([value]) => value === wbState.bookName)) bookOptions.push([wbState.bookName, wbState.bookName]);
            const unitLabel = WORLDBOOK_TIME_UNITS.find(([k]) => k === wbState.twUnit)?.[1] || '月';
            const liveOn = ux.liveStatusWorldbookEnabled === true, feedOn = ux.socialFeedSyncWorldbook === true;

            const bodyHtml = [
                iosGroup({
                    body: [
                        makeSwitchRow({ id: 'yuzi-comm-wb-enabled', label: '启用世界书注入', checked: wb.enabled === true }),
                        makePickerRow({ picker: 'bookName', label: '注入世界书', valueText: wbState.bookName || '未选择' }),
                        withTipPanel(iosInputRow({ id: 'yuzi-wb-channel', rawLabel: `${t('通讯方式')}${buildInlineTipButtonHtml('channelName', '通讯方式说明')}`, labelClass: 'phone-ios-row-label phone-comm-label-with-tip', maxlength: 64, value: asText(wb.channelName) || 'QQ' }), 'channelName'),
                        makePickerRow({ picker: 'timeWindowMode', label: '时间范围', valueText: wbState.twMode === 'all' ? '全部时间' : '近期' }),
                        `<div class="phone-ios-row" data-wb-tw-rel="1"${wbState.twMode === 'all' ? ' hidden' : ''}><span class="phone-ios-row-label">${t('近期时长')}</span><div class="phone-ios-row-actions"><input class="phone-ios-inline-input phone-comm-num-input" type="number" id="yuzi-wb-tw-val" min="1" max="999" value="${attr(clampInt(tw.value, 1, 1, 999))}">${iosMiniBtn({ label: unitLabel, attrs: 'data-comm-picker="timeWindowUnit" data-comm-picker-val="timeWindowUnit"' })}</div></div>`,
                        makeNumberRow({ id: 'yuzi-wb-count', label: t('注入条数'), value: wb.injectionCount ?? 30, min: 0, max: 500 }),
                        makePickerRow({ picker: 'light', label: '灯色', valueText: wbState.light === 'green' ? '绿灯（关键词）' : '蓝灯（常驻）' }),
                        makeNumberRow({ id: 'yuzi-wb-depth', label: t('深度'), value: wb.depth ?? 999, min: 0, max: 9999 }),
                        iosInputRow({ id: 'yuzi-wb-keywords', label: t('关键词'), value: asArray(wb.keywords).join('、'), placeholder: '顿号或逗号分隔', block: true, rowAttrs: `data-comm-wb-keywords="1"${wbState.light === 'green' ? '' : ' hidden'}` }),
                    ].join(''),
                }),
                iosGroup({
                    header: t('实时状态与防全知'), groupAttrs: 'data-comm-tour="wb-live-status"',
                    body: makeSwitchRow({ id: 'yuzi-comm-live-wb-enabled', label: '启用实时状态与防全知规则', checked: liveOn, tipKey: 'liveStatusWb' })
                        + makeNumberRow({ id: 'yuzi-wb-quiet', label: t('静默保留轮数'), value: ux.liveStatusQuietTurns ?? 3, min: 1, max: 20, tipKey: 'liveStatusQuietTurns', rowAttrs: `data-comm-live-quiet-row="1"${liveOn ? '' : ' hidden'}` }),
                }),
                iosGroup({
                    header: t('社交动态注入世界书'),
                    body: makeSwitchRow({ id: 'yuzi-comm-feed-wb-toggle', label: '将社交动态注入世界书', checked: feedOn, tipKey: 'socialFeedWorldbook' })
                        + `<div class="phone-comm-proactive-details" data-comm-feed-wb-details="1"${feedOn ? '' : ' hidden'}>${makeNumberRow({ id: 'yuzi-wb-feed-max-count', label: t('最多保留条数'), value: ux.socialFeedMaxCount ?? 30, min: 1, max: 200, tipKey: 'feedMaxCount' })}</div>`,
                }),
            ].join('');
            return { bodyHtml, wbState, bookOptions };
        },
        bind({ facade, add, toast, savePatch, view: { wbState, bookOptions }, q }) {
            const [chatEnEl, chanEl, twValEl, countEl, depthEl, kwEl, liveEnEl, quietEl, feedWbEnEl, feedMaxEl] = [
                '#yuzi-comm-wb-enabled', '#yuzi-wb-channel', '#yuzi-wb-tw-val', '#yuzi-wb-count', '#yuzi-wb-depth',
                '#yuzi-wb-keywords', '#yuzi-comm-live-wb-enabled', '#yuzi-wb-quiet', '#yuzi-comm-feed-wb-toggle', '#yuzi-wb-feed-max-count',
            ].map(q);
            const syncFeed = on => Promise.resolve().then(() => facade?.intent?.syncSocialFeedWorldbook?.({ forceCleanup: !on })).catch(() => {});
            const saveFeedNow = (msg = '') => {
                const on = feedWbEnEl?.checked === true, max = clampInt(feedMaxEl?.value, 30, 1, 200);
                if (feedMaxEl) feedMaxEl.value = String(max);
                toggleRowWithTip(container, '[data-comm-feed-wb-details="1"]', 'feedMaxCount', on);
                updateGlobalUxSettings({ socialFeedSyncWorldbook: on, socialFeedMaxCount: max });
                void syncFeed(on);
                if (msg) toast(msg);
            };
            const saveWorldbookNow = async () => {
                const clampInput = (el, fb, min, max) => { const v = clampInt(el.value, fb, min, max); el.value = String(v); return v; };
                const live = { liveStatusWorldbookEnabled: liveEnEl.checked === true, liveStatusQuietTurns: clampInput(quietEl, 3, 1, 20) };
                const twValue = clampInput(twValEl, 1, 1, 999), injectionCount = clampInput(countEl, 30, 0, 500), depth = clampInput(depthEl, 999, 0, 9999);
                const result = await savePatch({
                    worldbook: {
                        enabled: chatEnEl.checked === true, bookName: wbState.bookName, channelName: asText(chanEl.value, 64) || 'QQ',
                        timeWindow: wbState.twMode === 'all' ? { mode: 'all' } : { mode: 'relative', value: twValue, unit: wbState.twUnit },
                        injectionCount, light: wbState.light, depth, keywords: splitKeywords(kwEl.value),
                    },
                });
                if (!result?.ok) return;
                updateGlobalUxSettings(live);
                void facade?.intent?.syncLiveStatusWorldbook?.({ reconcileConversations: true }).catch(() => {});
                void syncFeed(feedWbEnEl?.checked === true);
            };

            bindCommPickers(container, add, pageRuntime, {
                bookName: { title: '注入世界书', opts: bookOptions, current: () => wbState.bookName, onSelect: async (v) => { wbState.bookName = v; await saveWorldbookNow(); } },
                timeWindowMode: {
                    title: '时间范围', opts: [['relative', '近期'], ['all', '全部时间']], current: () => wbState.twMode,
                    onSelect: async (v) => { wbState.twMode = v; const el = q('[data-wb-tw-rel]'); if (el) el.hidden = v === 'all'; await saveWorldbookNow(); },
                },
                timeWindowUnit: {
                    title: '时间单位', opts: WORLDBOOK_TIME_UNITS, current: () => wbState.twUnit,
                    onSelect: async (v) => { wbState.twUnit = v; await saveWorldbookNow(); },
                },
                light: {
                    title: '灯色', opts: [['blue', '蓝灯（常驻）'], ['green', '绿灯（关键词）']], current: () => wbState.light,
                    onSelect: async (v) => { wbState.light = v; const el = q('[data-comm-wb-keywords]'); if (el) el.hidden = v !== 'green'; await saveWorldbookNow(); },
                },
            });
            add(liveEnEl, 'change', () => { toggleRowWithTip(container, '[data-comm-live-quiet-row]', 'liveStatusQuietTurns', liveEnEl.checked === true); void saveWorldbookNow(); });
            [chatEnEl, chanEl, twValEl, countEl, depthEl, kwEl, quietEl].forEach(el => add(el, 'change', () => void saveWorldbookNow()));
            add(feedWbEnEl, 'change', () => saveFeedNow(feedWbEnEl.checked ? '已开启社交动态注入世界书' : '已关闭社交动态注入世界书'));
            add(feedMaxEl, 'change', () => saveFeedNow());
        },
    });
}

export function createCommMediaLibraryPage(ctx) {
    const { container, state, render, pageRuntime } = ctx;
    let disposed = false, selectionMode = false, calibrating = false, renderVersion = 0;
    const selectedAssets = new Set(), selectedStickers = new Set();
    const activeMediaLeases = [], activeStickerLeases = [];
    const mediaBag = createCleanupBag({ runtime: pageRuntime });
    const toast = (msg, isError = false) => {
        if (!disposed) showToast(container, msg, isError, pageRuntime);
    };

    const releaseAllLeases = (facade) => {
        mediaBag.dispose();
        const drain = (list, method) => { while (list.length) { const id = list.pop(); if (id) void facade?.intent?.[method]?.({ leaseId: id }); } };
        drain(activeMediaLeases, 'releaseMediaRender');
        drain(activeStickerLeases, 'releaseStickerRender');
    };

    const mountOrUpdate = async () => {
        if (disposed) return;
        const myVersion = ++renderVersion;
        const facade = ctx.facade || getQQV2Facade();
        const results = await Promise.all(MEDIA_LIBRARIES.map(({ library, sticker }) => (
            Promise.resolve().then(() => (sticker ? facade?.query?.stickers?.() : facade?.query?.imageLibrary?.({ library }))).catch(() => null)
        )));
        if (disposed || myVersion !== renderVersion) return;

        const sections = MEDIA_LIBRARIES.map((item, idx) => ({ ...item, items: results[idx]?.ok ? asArray(item.sticker ? results[idx].stickers : results[idx].assets) : [] }));
        const availableAssets = new Set(), availableStickers = new Set(), sectionItemIds = new Map();
        sections.forEach((sec) => {
            const ids = [];
            sec.items.forEach((item) => {
                const id = asText(sec.sticker ? item.stickerId : item.assetId);
                if (!id) return;
                ids.push(id);
                (sec.sticker ? availableStickers : availableAssets).add(id);
            });
            sectionItemIds.set(sec.library, { sticker: sec.sticker, ids });
        });
        [...selectedAssets].forEach(id => { if (!availableAssets.has(id)) selectedAssets.delete(id); });
        [...selectedStickers].forEach(id => { if (!availableStickers.has(id)) selectedStickers.delete(id); });

        const selectedTotal = selectedAssets.size + selectedStickers.size;
        const bodyHtml = `<div class="phone-comm-lib-sel-bar" data-comm-lib-sel-bar="1"${selectionMode ? '' : ' hidden'}><span data-comm-lib-sel-count="1">已选择 ${selectedTotal} 项</span><button type="button" class="phone-comm-nav-pill" data-comm-lib-sel-done="1">完成</button></div>`
            + sections.map(sec => `
                <div class="phone-comm-lib-sec-head">
                    <h2 class="phone-ios-group-header">${esc(sec.title)}（${sec.items.length}）</h2>
                    <div class="phone-comm-lib-sec-actions" data-comm-lib-sec-actions="${attr(sec.library)}"${selectionMode ? '' : ' hidden'}>
                        ${iosMiniBtn({ label: '全选', attrs: `data-comm-lib-select-all="${attr(sec.library)}"` })}
                        ${iosMiniBtn({ label: '清空', attrs: `data-comm-lib-clear-all="${attr(sec.library)}"` })}
                    </div>
                </div>
                <section class="phone-ios-group phone-comm-lib-card"><div class="phone-comm-lib-grid">
                    ${sec.items.map((item) => {
                        const id = asText(sec.sticker ? item.stickerId : item.assetId);
                        const isSel = (sec.sticker ? selectedStickers : selectedAssets).has(id);
                        const desc = sec.sticker ? asText(item.description) : '';
                        const itemTitle = sec.library === 'avatar-frame' ? `${sec.title}（点击校准位置与缩放）` : (desc || sec.title);
                        const kind = sec.sticker ? 'sticker' : 'asset';
                        return `<button type="button" class="phone-comm-lib-cell${isSel ? ' is-selected' : ''}" data-comm-lib-item="${attr(id)}" data-comm-lib-kind="${kind}" data-comm-lib-library="${attr(sec.library)}" title="${attr(itemTitle)}" aria-label="${attr(itemTitle)}"><span class="phone-comm-lib-thumb" data-comm-thumb-id="${attr(id)}" data-comm-thumb-kind="${kind}">${esc(desc ? desc.slice(0, 8) : '…')}</span><span class="phone-comm-lib-check"${selectionMode ? '' : ' hidden'}>${isSel ? '✓' : ''}</span></button>`;
                    }).join('')}
                    <button type="button" class="phone-comm-lib-cell is-upload" data-comm-lib-upload="${attr(sec.library)}" data-comm-lib-sticker="${sec.sticker ? '1' : '0'}"><span class="phone-comm-lib-plus">＋</span><span class="phone-comm-lib-upload-txt">${sec.sticker ? '传表情' : '传图片'}</span></button>
                </div></section>`).join('');

        releaseAllLeases(facade);
        container.innerHTML = buildSettingsPageFrame({
            title: t('图片资料'),
            rightActionHtml: `<div class="phone-comm-lib-nav-actions"><button type="button" class="phone-comm-nav-pill" data-comm-lib-pack="1">导入/导出</button><button type="button" class="phone-comm-nav-pill${selectionMode ? ' is-danger' : ''}" data-comm-lib-delete-mode="1">${selectionMode ? (selectedTotal ? `删(${selectedTotal})` : '取消') : '管理'}</button></div>`,
            bodyClass: 'phone-app-body phone-settings-scroll phone-ios-grouped-page',
            bodyHtml,
        });

        const clearSelection = () => { selectionMode = false; selectedAssets.clear(); selectedStickers.clear(); };
        const syncSelectionUi = () => {
            const total = selectedAssets.size + selectedStickers.size;
            const selBar = container.querySelector('[data-comm-lib-sel-bar]');
            const selCount = container.querySelector('[data-comm-lib-sel-count]');
            const delBtn = container.querySelector('[data-comm-lib-delete-mode]');
            if (selBar) selBar.hidden = !selectionMode;
            if (selCount) selCount.textContent = `已选择 ${total} 项`;
            if (delBtn) { delBtn.classList.toggle('is-danger', selectionMode); delBtn.textContent = selectionMode ? (total ? `删(${total})` : '取消') : '管理'; }
            container.querySelectorAll('[data-comm-lib-sec-actions]').forEach((box) => {
                box.hidden = !selectionMode;
                const info = sectionItemIds.get(asText(box.dataset.commLibSecActions));
                const ids = info?.ids || [], set = info?.sticker ? selectedStickers : selectedAssets;
                const count = ids.reduce((n, id) => n + (set.has(id) ? 1 : 0), 0);
                const selectAllBtn = box.querySelector('[data-comm-lib-select-all]');
                const clearAllBtn = box.querySelector('[data-comm-lib-clear-all]');
                if (selectAllBtn) selectAllBtn.disabled = ids.length === 0 || count === ids.length;
                if (clearAllBtn) clearAllBtn.disabled = count === 0;
            });
            container.querySelectorAll('[data-comm-lib-item]').forEach((cell) => {
                const isSel = selectionMode && (cell.dataset.commLibKind === 'sticker' ? selectedStickers : selectedAssets).has(asText(cell.dataset.commLibItem));
                cell.classList.toggle('is-selected', isSel);
                cell.setAttribute('aria-pressed', String(isSel));
                const check = cell.querySelector('.phone-comm-lib-check');
                if (check) { check.hidden = !selectionMode; check.textContent = isSel ? '✓' : ''; }
            });
        };
        syncSelectionUi();

        const loader = createLibraryLoader({
            root: container.querySelector('.phone-settings-scroll'), rootMargin: '180px 0px',
        });
        mediaBag.add(loader.dispose);
        const current = thumb => !disposed && myVersion === renderVersion && thumb.isConnected;
        const loadThumb = async thumb => {
            const id = asText(thumb.dataset.commThumbId);
            if (!id || !current(thumb)) return;
            const isSticker = thumb.dataset.commThumbKind === 'sticker';
            const res = isSticker
                ? await facade?.query?.stickerRender?.({ stickerId: id })
                : await facade?.query?.mediaRender?.({ assetId: id });
            const leaseId = asText(res?.render?.leaseId);
            if (!current(thumb) || !res?.ok || !res.render?.url) {
                if (leaseId) void facade?.intent?.[isSticker ? 'releaseStickerRender' : 'releaseMediaRender']?.({ leaseId });
                return;
            }
            if (leaseId) (isSticker ? activeStickerLeases : activeMediaLeases).push(leaseId);
            const img = document.createElement('img');
            img.alt = '';
            img.decoding = 'async';
            img.src = res.render.url;
            thumb.replaceChildren(img);
        };
        container.querySelectorAll('[data-comm-thumb-id]').forEach(thumb => loader.loadWhenVisible(thumb, loadThumb));

        const calibrateExistingAvatarFrame = async (assetId) => {
            if (calibrating || disposed || !availableAssets.has(assetId)) return;
            calibrating = true;
            let tempLeaseId = '';
            try {
                const renderRes = await facade?.query?.mediaRender?.({ assetId });
                tempLeaseId = asText(renderRes?.render?.leaseId);
                if (disposed || myVersion !== renderVersion) return;
                if (!renderRes?.ok || !renderRes.render?.url) { toast(renderRes?.error?.message || '读取头像框图片失败', true); return; }
                const transform = await openAvatarFrameCalibrationDialog(renderRes.render.url, {
                    initialTransform: renderRes.media?.avatarFrameTransform, runtime: pageRuntime,
                });
                if (!transform || disposed) return;
                const saveRes = await facade.intent.updateAvatarFrameTransform({ assetId, transform });
                if (!saveRes?.ok) { toast(saveRes?.error?.message || '保存头像框校准失败', true); return; }
                toast('已保存头像框校准');
            } catch (error) {
                if (!disposed) toast(error?.message || '校准头像框失败', true);
            } finally {
                if (tempLeaseId) void facade?.intent?.releaseMediaRender?.({ leaseId: tempLeaseId });
                calibrating = false;
            }
        };

        const handleUpload = (library, isSticker) => pickImageFiles(async (files) => {
            if (disposed || !files?.length) return;
            if (isSticker) {
                let sheet = null;
                const dialog = createStickerUploadDialog({
                    files, close: () => { dialog.dispose(); sheet?.close?.(); },
                    save: entries => facade?.intent?.saveStickers?.({ stickers: entries }),
                    onSaved: () => { toast(`已上传 ${files.length} 个表情`); void mountOrUpdate(); },
                });
                sheet = showSettingsSheet({ title: '上传表情包', className: 'phone-settings-page yuzi-qq-settings-layer', runtime: pageRuntime, onClose: () => dialog.dispose() });
                if (sheet?.overlay) {
                    const actionsBar = document.createElement('div');
                    actionsBar.className = 'phone-comm-sheet-actions';
                    actionsBar.append(...dialog.actions);
                    sheet.overlay.querySelector('.phone-ios-sheet-body')?.append(dialog.content, actionsBar);
                    dialog.content.querySelectorAll('input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), textarea, select').forEach(f => f.classList.add('phone-ios-field'));
                    dialog.focus();
                } else dialog.dispose();
                return;
            }
            if (library === 'avatar-frame') {
                let savedCount = 0;
                for (const { file } of files) {
                    if (disposed) return;
                    const imageUrl = await fileToDataUrl(file);
                    if (disposed) return;
                    const transform = await openAvatarFrameCalibrationDialog(imageUrl, { runtime: pageRuntime });
                    if (!transform || disposed) break;
                    const res = await facade?.intent?.saveImageLibraryAssets?.({ assets: [{ library: 'avatar-frame', blob: file, mimeType: file.type || 'image/png', avatarFrameTransform: transform }] });
                    if (!res?.ok) { toast(res?.error?.message || '上传失败', true); return; }
                    savedCount += 1;
                }
                if (savedCount > 0) { toast(`已上传 ${savedCount} 个头像框`); void mountOrUpdate(); }
                return;
            }
            const res = await facade?.intent?.saveImageLibraryAssets?.({ assets: files.map(({ file }) => ({ library, blob: file, mimeType: file.type || 'image/png' })) });
            if (!res?.ok) { toast(res?.error?.message || '上传失败', true); return; }
            toast(`已上传 ${files.length} 张素材`);
            void mountOrUpdate();
        }, { runtime: pageRuntime, multiple: true, maxSizeMB: 8, onError: msg => toast(msg || '读取失败', true) });

        mediaBag.bind(container, 'click', async (event) => {
            const btn = event.target?.closest?.('button');
            if (!btn || !container.contains(btn)) return;
            if (btn.classList.contains('phone-nav-back')) { clearSelection(); state.mode = 'comm'; render(); return; }
            if (btn.dataset.commLibSelDone) { clearSelection(); syncSelectionUi(); return; }
            if (btn.dataset.commLibSelectAll || btn.dataset.commLibClearAll) {
                const info = selectionMode ? sectionItemIds.get(asText(btn.dataset.commLibSelectAll || btn.dataset.commLibClearAll)) : null;
                if (!info) return;
                const set = info.sticker ? selectedStickers : selectedAssets;
                info.ids.forEach(id => (btn.dataset.commLibSelectAll ? set.add(id) : set.delete(id)));
                syncSelectionUi();
                return;
            }
            if (btn.dataset.commLibDeleteMode) {
                if (!selectionMode) { selectionMode = true; syncSelectionUi(); return; }
                const total = selectedAssets.size + selectedStickers.size;
                if (!total) { selectionMode = false; syncSelectionUi(); return; }
                if (!await confirmDialogAsync(container, '删除所选素材', `确定删除已选的 ${total} 项素材？`, '删除', '取消', pageRuntime) || disposed) return;
                if (selectedAssets.size > 0) await facade?.intent?.deleteImageLibraryAssets?.({ assetIds: [...selectedAssets] });
                if (selectedStickers.size > 0) await facade?.intent?.deleteStickers?.({ stickerIds: [...selectedStickers] });
                clearSelection(); toast(`已删除 ${total} 项素材`); void mountOrUpdate();
                return;
            }
            if (btn.dataset.commLibItem) {
                const id = asText(btn.dataset.commLibItem);
                if (!id) return;
                if (selectionMode) {
                    const set = btn.dataset.commLibKind === 'sticker' ? selectedStickers : selectedAssets;
                    if (set.has(id)) set.delete(id); else set.add(id);
                    syncSelectionUi();
                } else if (btn.dataset.commLibLibrary === 'avatar-frame') void calibrateExistingAvatarFrame(id);
                return;
            }
            if (btn.dataset.commLibUpload) { handleUpload(asText(btn.dataset.commLibUpload), btn.dataset.commLibSticker === '1'); return; }
            if (btn.dataset.commLibPack) {
                showSettingsActionSheet({
                    title: '图片资料包', runtime: pageRuntime,
                    actions: [
                        { label: '导出图片资料包（JSON）', onSelect: async () => {
                            const res = await facade?.query?.imageLibraryPack?.();
                            if (!res?.ok || !res.pack) { toast(res?.error?.message || '导出失败', true); return; }
                            downloadImageLibraryPack(res.pack); toast('已导出图片资料包');
                        } },
                        { label: '导入图片资料包（追加合并）', onSelect: () => pickImageLibraryPackFile(async (source) => {
                            if (!source || disposed) return;
                            const res = await facade?.intent?.importImageLibraryPack?.({ source });
                            if (!res?.ok) { toast(res?.error?.message || '导入失败', true); return; }
                            toast('导入完成'); void mountOrUpdate();
                        }, { onError: msg => toast(msg || '读取失败', true) }) },
                    ],
                });
            }
        });
        mediaBag.add(bindSettingsGroupedControls(container, pageRuntime));
    };

    return {
        mount() { disposed = false; void mountOrUpdate(); },
        update() { void mountOrUpdate(); },
        dispose() { disposed = true; renderVersion += 1; releaseAllLeases(ctx.facade || getQQV2Facade()); },
    };
}
