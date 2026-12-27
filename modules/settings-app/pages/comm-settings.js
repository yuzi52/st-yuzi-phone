import { t } from '../../i18n/index.js';
import { escapeHtml as esc, escapeHtmlAttr as attr } from '../../utils/dom-escape.js';
import { createLazyLoader } from '../../utils/observers.js';
import { getQQV2Facade } from '../../qq-v2/runtime/default-runtime.js';
import { MESSAGING_PLATFORMS } from '../../qq-v2/platforms.js';
import { parseQQV2TagInput } from '../../qq-v2/domain/story-context-tags.js';
import {
    getGlobalUxSettings,
    updateGlobalUxSettings,
} from '../../qq-v2/ui/client-store.js';
import { playPlatformNotificationChime } from '../../qq-v2/ui/sound-effects.js';
import {
    downloadImageLibraryPack,
    pickImageLibraryPackFile,
} from '../../qq-v2/ui/image-library-pack-actions.js';
import { createStickerUploadDialog } from '../../qq-v2/ui/sticker-upload-dialog.js';
import { openAvatarFrameCalibrationDialog } from '../../qq-v2/ui/avatar-frame-calibration.js';
import { fileToDataUrl, pickImageFiles } from '../services/media-upload.js';
import { buildSettingsPageFrame } from '../layout/primitives.js';
import { bindSettingsGroupedControls } from '../ui/settings-controls.js';
import { showSettingsActionSheet, showSettingsOptionSheet, showSettingsSheet } from '../ui/settings-layer.js';
import { showConfirmDialog } from '../ui/confirm-dialog.js';
import { showToast } from '../ui/toast.js';
import {
    bindInlineTipToggles,
    buildInlineTipButtonHtml,
    buildInlineTipPanelHtml,
    openCommOnboardingGuide,
} from './comm-onboarding-guide.js';

const ALL_PLATFORM_IDS = Object.freeze(MESSAGING_PLATFORMS.map((item) => item.id));
const WORLDBOOK_TIME_UNITS = Object.freeze([
    ['hour', '小时'],
    ['day', '天'],
    ['month', '月'],
    ['year', '年'],
]);

function asText(value, maxLength = 0) {
    const text = String(value ?? '').trim();
    return maxLength > 0 ? text.slice(0, maxLength) : text;
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function asObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function clampInt(value, fallback, min = 0, max = 99999) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.trunc(n)));
}

function splitKeywords(raw) {
    const seen = new Set();
    return String(raw ?? '')
        .split(/[、,，\n\r]+/u)
        .map((item) => item.trim())
        .filter((item) => {
            if (!item) return false;
            const key = item.toLocaleLowerCase('zh-CN');
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
}

function createBoundedTaskQueue(limit = 4) {
    const maxConcurrency = Math.max(1, Math.trunc(Number(limit) || 1));
    const queue = [];
    let running = 0;
    let disposed = false;

    const pump = () => {
        while (!disposed && running < maxConcurrency && queue.length > 0) {
            const task = queue.shift();
            if (typeof task !== 'function') continue;
            running += 1;
            Promise.resolve()
                .then(() => task())
                .catch(() => {})
                .finally(() => {
                    running -= 1;
                    pump();
                });
        }
    };

    return Object.freeze({
        add(task) {
            if (disposed || typeof task !== 'function') return;
            queue.push(task);
            pump();
        },
        dispose() {
            disposed = true;
            queue.length = 0;
        },
    });
}

function normalizeProactiveUiModel(proactive = {}) {
    const src = asObject(proactive);
    const everyTurns = clampInt(src.everyTurns, 5, 1, 999);
    const minTurns = clampInt(src.minTurns, everyTurns, 1, 999);
    const maxTurns = clampInt(src.maxTurns, Math.max(minTurns, everyTurns), minTurns, 999);
    const privateWeight = clampInt(src.privateWeight, 50, 0, 100);
    const enabledPlatforms = Array.isArray(src.enabledPlatforms)
        ? src.enabledPlatforms.filter((id) => ALL_PLATFORM_IDS.includes(id))
        : ['qq'];
    return {
        enabled: src.enabled === true,
        everyTurns: minTurns,
        minTurns,
        maxTurns,
        privateWeight,
        enabledPlatforms,
    };
}

async function loadCommSnapshot(facade) {
    const [bootstrapRes, resourcesRes, worldbooksRes] = await Promise.all([
        Promise.resolve().then(() => facade?.query?.bootstrap?.()).catch(() => null),
        Promise.resolve().then(() => facade?.query?.sharedResources?.()).catch(() => null),
        Promise.resolve().then(() => facade?.query?.worldbooks?.()).catch(() => null),
    ]);
    const globalSettings = { ...asObject(bootstrapRes?.globalSettings) };
    const scopeId = asText(bootstrapRes?.context?.scopeId, 512);
    return {
        ok: bootstrapRes?.ok === true,
        scopeId,
        globalSettings,
        apiPresets: asArray(resourcesRes?.apiPresets),
        promptPresets: asArray(resourcesRes?.promptPresets),
        worldbooks: asArray(worldbooksRes?.worldbooks),
        ux: getGlobalUxSettings(),
    };
}

// 极简纯净行：绝不塞行内丑小字，仅标题 + 可选 ? + 右侧开关/值
function makeCleanSwitchRow({ id, label, checked = false, dataAttr = '', tipKey = '', tourId = '' }) {
    const tipBtn = tipKey ? buildInlineTipButtonHtml(tipKey, `${label}说明`) : '';
    const tipPanel = tipKey ? buildInlineTipPanelHtml(tipKey) : '';
    const tourAttr = tourId ? ` data-comm-tour="${attr(tourId)}"` : '';
    return `
        <div class="phone-ios-row"${tourAttr}>
            <span class="phone-ios-row-label phone-comm-label-with-tip">${esc(label)}${tipBtn}</span>
            <label class="phone-ios-switch" for="${attr(id)}">
                <input id="${attr(id)}" type="checkbox" ${checked ? 'checked' : ''} ${dataAttr}>
                <span class="phone-ios-switch-track"></span>
            </label>
        </div>
        ${tipPanel}
    `;
}

function makeCleanEntryRow({ entry, label, value = '' }) {
    return `
        <button type="button" class="phone-ios-row is-tappable" data-comm-entry="${attr(entry)}">
            <span class="phone-ios-row-label">${esc(label)}</span>
            <span class="phone-ios-row-value">
                ${value ? `<span class="phone-ios-row-value-text">${esc(value)}</span>` : ''}
                <span class="phone-ios-row-chevron" aria-hidden="true">›</span>
            </span>
        </button>
    `;
}

function makeCleanPickerRow({ picker, label, valueText = '', tipKey = '', tourId = '' }) {
    const tipBtn = tipKey ? buildInlineTipButtonHtml(tipKey, `${label}说明`) : '';
    const tipPanel = tipKey ? buildInlineTipPanelHtml(tipKey) : '';
    return `
        <button type="button" class="phone-ios-row is-tappable" data-comm-picker="${attr(picker)}"${tourId ? ` data-comm-tour="${attr(tourId)}"` : ''}>
            <span class="phone-ios-row-label phone-comm-label-with-tip">${esc(label)}${tipBtn}</span>
            <span class="phone-ios-row-value">
                <span class="phone-ios-row-value-text" data-comm-picker-val="${attr(picker)}">${esc(valueText)}</span>
                <span class="phone-ios-row-chevron" aria-hidden="true">›</span>
            </span>
        </button>
        ${tipPanel}
    `;
}

function bindPageEvents(pageRuntime, container) {
    const add = (target, type, listener, options) => {
        if (!target) return;
        if (pageRuntime?.addEventListener) {
            pageRuntime.addEventListener(target, type, listener, options);
        } else {
            target.addEventListener(type, listener, options);
        }
    };
    const toast = (msg, isError = false) => showToast(container, msg, isError, pageRuntime);
    return { add, toast };
}

// =========================================================================
// 1. 「QQ、微信设置」主菜单（3 分组 + 发送键下方默认折叠「高级选项」）
// =========================================================================
export function createCommHubPage(ctx) {
    const { container, state, render, navigateBack, pageRuntime } = ctx;
    let disposed = false;

    const mountOrUpdate = async () => {
        const facade = ctx.facade || getQQV2Facade();
        const snap = await loadCommSnapshot(facade);
        if (disposed) return;
        const { add, toast } = bindPageEvents(pageRuntime, container);
        const gs = snap.globalSettings;
        const ux = snap.ux;

        const bodyHtml = `
            <section class="phone-ios-group">
                ${makeCleanEntryRow({ entry: 'comm_proactive', label: 'AI 回复与主动消息' })}
                ${makeCleanEntryRow({ entry: 'comm_ai_context', label: '上下文' })}
            </section>

            <section class="phone-ios-group">
                ${makeCleanEntryRow({ entry: 'comm_worldbook', label: '世界书注入' })}
                ${makeCleanEntryRow({ entry: 'comm_media_library', label: '图片资料' })}
            </section>

            <section class="phone-ios-group">
                ${makeCleanSwitchRow({
                    id: 'yuzi-comm-send-btn-toggle',
                    label: '发送键',
                    checked: gs.sendButtonEnabled === true,
                })}
                <details class="phone-ios-details" data-comm-advanced="1">
                    <summary class="phone-ios-row is-tappable">
                        <span class="phone-ios-row-label">${t('高级选项')}</span>
                        <span class="phone-ios-row-chevron" aria-hidden="true">›</span>
                    </summary>
                    ${makeCleanSwitchRow({
                        id: 'yuzi-comm-pacing-toggle',
                        label: '拟真在线与回复节奏',
                        checked: ux.pacingEnabled === true,
                        tipKey: 'pacing',
                        tourId: 'hub-pacing',
                    })}
                    <div class="phone-ios-row" data-comm-live-chat-row="1" ${ux.pacingEnabled ? '' : 'hidden'}>
                        <span class="phone-ios-row-label phone-comm-label-with-tip">热聊防失联时长（分钟）${buildInlineTipButtonHtml('liveChatWindow', '热聊防失联时长说明')}</span>
                        <input class="phone-ios-inline-input phone-comm-num-input" type="number" min="0" max="60" value="${attr(ux.liveChatWindowMinutes ?? 10)}" data-comm-live-chat-minutes="1">
                    </div>
                    ${buildInlineTipPanelHtml('liveChatWindow')}
                    ${makeCleanSwitchRow({
                        id: 'yuzi-comm-dnd-toggle',
                        label: '勿扰静音模式',
                        checked: ux.dndMuted === true,
                        tipKey: 'dndMuted',
                        tourId: 'hub-dnd-sound',
                    })}
                    <div class="phone-ios-row">
                        <span class="phone-ios-row-label phone-comm-label-with-tip">轻提示音${buildInlineTipButtonHtml('notificationSound', '轻提示音说明')}</span>
                        <div class="phone-comm-sound-actions">
                            <button type="button" class="phone-ios-mini-btn" data-comm-sound-preview="1">试听</button>
                            <label class="phone-ios-switch" for="yuzi-comm-sound-toggle">
                                <input id="yuzi-comm-sound-toggle" type="checkbox" ${ux.notificationSoundEnabled === true ? 'checked' : ''}>
                                <span class="phone-ios-switch-track"></span>
                            </label>
                        </div>
                    </div>
                    ${buildInlineTipPanelHtml('notificationSound')}
                    ${makeCleanSwitchRow({
                        id: 'yuzi-comm-feed-toggle',
                        label: '社交动态',
                        checked: ux.socialFeedEnabled === true,
                        tipKey: 'socialFeed',
                    })}
                </details>
            </section>
        `;

        container.innerHTML = buildSettingsPageFrame({
            title: t('QQ、微信设置'),
            rightActionHtml: `<button type="button" class="phone-comm-nav-pill" data-comm-open-guide="1" aria-label="指南">${t('指南')}</button>`,
            bodyClass: 'phone-app-body phone-settings-scroll phone-ios-grouped-page',
            bodyHtml,
        });

        add(container.querySelector('.phone-nav-back'), 'click', () => {
            if (state.commReturnOnBack) {
                state.commReturnOnBack = false;
                navigateBack();
            } else {
                state.mode = 'home';
                render();
            }
        });

        bindInlineTipToggles(container, add);

        add(container.querySelector('[data-comm-open-guide]'), 'click', () => {
            openCommOnboardingGuide({
                container,
                state,
                render,
                facade,
                scopeId: snap.scopeId,
                globalSettings: gs,
                hasApiPreset: Boolean(asText(gs.activeApiPresetId)),
                toast,
                onOpenAiSettings: () => {
                    state.mode = 'comm_proactive';
                    render();
                },
                onCompleted: () => {
                    state.mode = 'comm';
                    render();
                },
            });
        });

        const sendInput = container.querySelector('#yuzi-comm-send-btn-toggle');
        add(sendInput, 'change', async () => {
            const enabled = sendInput.checked === true;
            const res = await facade?.intent?.updateGlobalSettings?.({
                ...(snap.scopeId ? { scopeId: snap.scopeId } : {}),
                settings: { sendButtonEnabled: enabled },
            });
            if (res && !res.ok) toast(res.error?.message || '保存失败', true);
            else toast(enabled ? '已开启发送键' : '已关闭发送键');
        });

        const pacingInput = container.querySelector('#yuzi-comm-pacing-toggle');
        const liveChatRow = container.querySelector('[data-comm-live-chat-row]');
        const liveChatTipPanel = container.querySelector('[data-comm-tip-panel="liveChatWindow"]');
        add(pacingInput, 'change', () => {
            const enabled = pacingInput.checked === true;
            updateGlobalUxSettings({ pacingEnabled: enabled });
            if (liveChatRow) liveChatRow.hidden = !enabled;
            if (!enabled && liveChatTipPanel) liveChatTipPanel.hidden = true;
            toast(enabled ? '已开启拟真在线与回复节奏' : '已关闭拟真在线与回复节奏');
        });

        const liveChatMinInput = container.querySelector('[data-comm-live-chat-minutes]');
        add(liveChatMinInput, 'change', () => {
            const minutes = clampInt(liveChatMinInput.value, 10, 0, 60);
            liveChatMinInput.value = String(minutes);
            updateGlobalUxSettings({ liveChatWindowMinutes: minutes });
            toast(`已设为 ${minutes} 分钟`);
        });

        const dndInput = container.querySelector('#yuzi-comm-dnd-toggle');
        add(dndInput, 'change', () => {
            const dndMuted = dndInput.checked === true;
            updateGlobalUxSettings({ dndMuted });
            void facade?.intent?.syncLiveStatusWorldbook?.({}).catch(() => {});
            toast(dndMuted ? '已开启勿扰静音模式' : '已关闭勿扰静音模式');
        });

        const soundInput = container.querySelector('#yuzi-comm-sound-toggle');
        add(soundInput, 'change', () => {
            const enabled = soundInput.checked === true;
            updateGlobalUxSettings({ notificationSoundEnabled: enabled });
            if (enabled) playPlatformNotificationChime('wechat', { forcePreview: true });
            toast(enabled ? '已开启轻提示音' : '已关闭轻提示音');
        });

        const feedInput = container.querySelector('#yuzi-comm-feed-toggle');
        add(feedInput, 'change', () => {
            const enabled = feedInput.checked === true;
            updateGlobalUxSettings({ socialFeedEnabled: enabled });
            Promise.resolve()
                .then(() => facade?.intent?.syncSocialFeedWorldbook?.({ forceCleanup: !enabled }))
                .catch(() => {});
            toast(enabled ? '已开启社交动态' : '已关闭社交动态');
        });

        let previewChimeIdx = 0;
        add(container.querySelector('[data-comm-sound-preview]'), 'click', () => {
            const pf = MESSAGING_PLATFORMS[previewChimeIdx % MESSAGING_PLATFORMS.length];
            previewChimeIdx += 1;
            const played = playPlatformNotificationChime(pf.id, { forcePreview: true });
            toast(played ? `试听：${pf.name}` : '当前环境暂不支持音频播放');
        });

        container.querySelectorAll('[data-comm-entry]').forEach((btn) => {
            add(btn, 'click', () => {
                const entry = asText(btn.dataset.commEntry);
                if (!entry) return;
                state.mode = entry;
                render();
            });
        });
    };

    return {
        mount() { disposed = false; void mountOrUpdate(); },
        update() { void mountOrUpdate(); },
        dispose() { disposed = true; },
    };
}

// =========================================================================
// 2. 子页一：AI 回复与主动消息（对齐原版 QQ，关闭主动消息时折叠所有子项）
// =========================================================================
export function createCommProactivePage(ctx) {
    const { container, state, render, pageRuntime } = ctx;
    let disposed = false;

    const mountOrUpdate = async () => {
        const facade = ctx.facade || getQQV2Facade();
        const snap = await loadCommSnapshot(facade);
        if (disposed) return;
        const { add, toast } = bindPageEvents(pageRuntime, container);
        const gs = snap.globalSettings;
        const p = normalizeProactiveUiModel(gs.proactive);

        const apiOptions = [{ value: '', label: t('未选择') }].concat(
            snap.apiPresets.map((item) => ({
                value: asText(item.presetId),
                label: asText(item.name) || asText(item.presetId),
            })),
        );
        const promptOptions = snap.promptPresets.length
            ? snap.promptPresets.map((item) => ({
                value: asText(item.presetId),
                label: asText(item.name) || asText(item.presetId),
            }))
            : [{ value: '', label: t('无可用预设') }];
        const labelOf = (opts, val, fallback = '未选择') => (
            opts.find((o) => o.value === asText(val))?.label || fallback
        );

        const bodyHtml = `
            <h2 class="phone-ios-group-header">${t('预设')}</h2>
            <section class="phone-ios-group">
                ${makeCleanPickerRow({ picker: 'activeApiPresetId', label: 'API 预设', valueText: labelOf(apiOptions, gs.activeApiPresetId), tourId: 'ai-api-preset' })}
                ${makeCleanPickerRow({ picker: 'assistantReplyPresetId', label: '陪聊提示词预设', valueText: labelOf(promptOptions, gs.assistantReplyPresetId) })}
                ${makeCleanPickerRow({ picker: 'privateReplyPresetId', label: '私聊回复预设', valueText: labelOf(promptOptions, gs.privateReplyPresetId) })}
                ${makeCleanPickerRow({ picker: 'groupReplyPresetId', label: '群聊回复预设', valueText: labelOf(promptOptions, gs.groupReplyPresetId) })}
            </section>

            <h2 class="phone-ios-group-header">${t('主动消息')}</h2>
            <section class="phone-ios-group">
                ${makeCleanSwitchRow({
                    id: 'yuzi-comm-proactive-enabled',
                    label: '启用主动消息',
                    checked: p.enabled,
                })}
                <div class="phone-comm-proactive-details" data-comm-proactive-details="1" ${p.enabled ? '' : 'hidden'}>
                    <div class="phone-ios-row">
                        <span class="phone-ios-row-label phone-comm-label-with-tip">${t('每隔多少轮')}${buildInlineTipButtonHtml('proactiveInterval', '主动消息轮数区间说明')}</span>
                        <div class="phone-comm-range-inputs">
                            <input class="phone-ios-inline-input phone-comm-num-input" type="number" id="yuzi-comm-min-turns" min="1" max="999" value="${attr(p.minTurns)}" aria-label="${t('最小间隔轮数')}">
                            <span class="phone-comm-range-sep" aria-hidden="true">～</span>
                            <input class="phone-ios-inline-input phone-comm-num-input" type="number" id="yuzi-comm-max-turns" min="1" max="999" value="${attr(p.maxTurns)}" aria-label="${t('最大间隔轮数')}">
                        </div>
                    </div>
                    ${buildInlineTipPanelHtml('proactiveInterval')}
                    ${makeCleanPickerRow({ picker: 'privateProactivePresetId', label: '私聊主动预设', valueText: labelOf(promptOptions, gs.privateProactivePresetId) })}
                    ${makeCleanPickerRow({ picker: 'groupProactivePresetId', label: '群聊主动预设', valueText: labelOf(promptOptions, gs.groupProactivePresetId) })}
                    <div class="phone-ios-row is-block">
                        <label class="phone-ios-field-label" for="yuzi-comm-weight" data-comm-ratio-label="1">主动类型占比：私聊 ${p.privateWeight}% / 群聊 ${100 - p.privateWeight}%</label>
                        <div class="phone-ios-slider-row">
                            <span class="phone-ios-slider-glyph">私聊</span>
                            <input type="range" id="yuzi-comm-weight" min="0" max="100" step="1" value="${attr(p.privateWeight)}">
                            <span class="phone-ios-slider-glyph">群聊</span>
                        </div>
                    </div>
                </div>
            </section>

            <div data-comm-proactive-details="1" ${p.enabled ? '' : 'hidden'}>
                <h2 class="phone-ios-group-header phone-comm-header-with-tip">${t('参与主动消息的软件')}${buildInlineTipButtonHtml('proactivePlatforms', '参与软件说明')}</h2>
                ${buildInlineTipPanelHtml('proactivePlatforms')}
                <section class="phone-ios-group" data-comm-tour="proactive-platforms">
                    ${MESSAGING_PLATFORMS.map((pf) => makeCleanSwitchRow({
                        id: `yuzi-comm-pf-${pf.id}`,
                        label: pf.name,
                        checked: p.enabledPlatforms.includes(pf.id),
                        dataAttr: `data-comm-platform="${attr(pf.id)}"`,
                    })).join('')}
                </section>
            </div>
        `;

        container.innerHTML = buildSettingsPageFrame({
            title: t('AI 回复与主动消息'),
            bodyClass: 'phone-app-body phone-settings-scroll phone-ios-grouped-page',
            bodyHtml,
        });

        add(container.querySelector('.phone-nav-back'), 'click', () => {
            state.mode = 'comm';
            render();
        });
        bindInlineTipToggles(container, add);

        const savePatch = async (patch, msg = '') => {
            const res = await facade?.intent?.updateGlobalSettings?.({
                ...(snap.scopeId ? { scopeId: snap.scopeId } : {}),
                settings: patch,
            });
            if (res && !res.ok) toast(res.error?.message || '保存失败', true);
            else if (msg) toast(msg);
        };

        const pickerMeta = {
            activeApiPresetId: { title: 'API 预设', opts: apiOptions, current: () => asText(gs.activeApiPresetId) },
            assistantReplyPresetId: { title: '陪聊提示词预设', opts: promptOptions, current: () => asText(gs.assistantReplyPresetId) },
            privateReplyPresetId: { title: '私聊回复预设', opts: promptOptions, current: () => asText(gs.privateReplyPresetId) },
            groupReplyPresetId: { title: '群聊回复预设', opts: promptOptions, current: () => asText(gs.groupReplyPresetId) },
            privateProactivePresetId: { title: '私聊主动预设', opts: promptOptions, current: () => asText(gs.privateProactivePresetId) },
            groupProactivePresetId: { title: '群聊主动预设', opts: promptOptions, current: () => asText(gs.groupProactivePresetId) },
        };

        container.querySelectorAll('[data-comm-picker]').forEach((btn) => {
            add(btn, 'click', () => {
                const key = btn.dataset.commPicker;
                const meta = pickerMeta[key];
                if (!meta) return;
                const cur = meta.current();
                showSettingsOptionSheet({
                    title: meta.title,
                    runtime: pageRuntime,
                    groups: [{
                        options: meta.opts.map((o) => ({
                            value: o.value,
                            label: o.label,
                            selected: o.value === cur,
                        })),
                    }],
                    onSelect: async (value, opt) => {
                        gs[key] = value;
                        const valEl = container.querySelector(`[data-comm-picker-val="${key}"]`);
                        if (valEl) valEl.textContent = opt.label;
                        await savePatch({ [key]: value });
                    },
                });
            });
        });

        const detailBlocks = [...container.querySelectorAll('[data-comm-proactive-details]')];
        const enabledEl = container.querySelector('#yuzi-comm-proactive-enabled');
        const minTurnsEl = container.querySelector('#yuzi-comm-min-turns');
        const maxTurnsEl = container.querySelector('#yuzi-comm-max-turns');
        const weightEl = container.querySelector('#yuzi-comm-weight');

        const persistProactive = async (editedBound = '') => {
            let minTurns = clampInt(minTurnsEl?.value, 5, 1, 999);
            let maxTurns = clampInt(maxTurnsEl?.value, minTurns, 1, 999);
            if (editedBound === 'min' && minTurns > maxTurns) {
                maxTurns = minTurns;
            } else if (editedBound === 'max' && maxTurns < minTurns) {
                minTurns = maxTurns;
            } else if (minTurns > maxTurns) {
                [minTurns, maxTurns] = [maxTurns, minTurns];
            }
            if (minTurnsEl) minTurnsEl.value = String(minTurns);
            if (maxTurnsEl) maxTurnsEl.value = String(maxTurns);
            const privateWeight = clampInt(weightEl?.value, 50, 0, 100);
            const enabledPlatforms = [];
            container.querySelectorAll('[data-comm-platform]').forEach((inp) => {
                if (inp.checked) enabledPlatforms.push(inp.dataset.commPlatform);
            });
            await savePatch({
                proactive: {
                    enabled: enabledEl?.checked === true,
                    everyTurns: minTurns,
                    minTurns,
                    maxTurns,
                    privateWeight,
                    enabledPlatforms,
                },
            });
        };

        add(enabledEl, 'change', () => {
            const enabled = enabledEl.checked === true;
            detailBlocks.forEach((el) => { el.hidden = !enabled; });
            void persistProactive();
        });
        add(minTurnsEl, 'change', () => { void persistProactive('min'); });
        add(maxTurnsEl, 'change', () => { void persistProactive('max'); });
        add(weightEl, 'input', () => {
            const v = clampInt(weightEl.value, 50, 0, 100);
            const lb = container.querySelector('[data-comm-ratio-label]');
            if (lb) lb.textContent = `主动类型占比：私聊 ${v}% / 群聊 ${100 - v}%`;
        });
        add(weightEl, 'change', () => { void persistProactive(); });
        container.querySelectorAll('[data-comm-platform]').forEach((inp) => {
            add(inp, 'change', () => { void persistProactive(); });
        });
    };

    return {
        mount() { disposed = false; void mountOrUpdate(); },
        update() { void mountOrUpdate(); },
        dispose() { disposed = true; },
    };
}

// =========================================================================
// 3. 子页二：上下文（保持原版 QQ 4 项，改了即刻生效，零底部大绿条，零小字）
// =========================================================================
export function createCommAiContextPage(ctx) {
    const { container, state, render, pageRuntime } = ctx;
    let disposed = false;

    const mountOrUpdate = async () => {
        const facade = ctx.facade || getQQV2Facade();
        const snap = await loadCommSnapshot(facade);
        if (disposed) return;
        const { add, toast } = bindPageEvents(pageRuntime, container);
        const gs = snap.globalSettings;

        const bodyHtml = `
            <section class="phone-ios-group">
                <label class="phone-ios-row">
                    <span class="phone-ios-row-label">${t('宿主上下文条数')}</span>
                    <input class="phone-ios-inline-input phone-comm-num-input" type="number" id="yuzi-ctx-turns" min="0" max="200" value="${attr(gs.hostContextTurns ?? 3)}">
                </label>
                <label class="phone-ios-row is-block">
                    <span class="phone-ios-field-label">${t('标签提取')}</span>
                    <input class="phone-ios-field" type="text" id="yuzi-ctx-extract" value="${attr(gs.hostContextExtractTag ?? 'content')}" placeholder="content">
                </label>
                <label class="phone-ios-row is-block">
                    <span class="phone-ios-field-label">${t('标签排除')}</span>
                    <input class="phone-ios-field" type="text" id="yuzi-ctx-exclude" value="${attr(asArray(gs.hostContextExcludeTags).join('、'))}" placeholder="例如：status、table">
                </label>
                <label class="phone-ios-row">
                    <span class="phone-ios-row-label">${t('聊天历史条数')}</span>
                    <input class="phone-ios-inline-input phone-comm-num-input" type="number" id="yuzi-ctx-limit" min="0" max="1000" value="${attr(gs.conversationHistoryLimit ?? 100)}">
                </label>
            </section>
        `;

        container.innerHTML = buildSettingsPageFrame({
            title: t('上下文'),
            bodyClass: 'phone-app-body phone-settings-scroll phone-ios-grouped-page',
            bodyHtml,
        });

        add(container.querySelector('.phone-nav-back'), 'click', () => {
            state.mode = 'comm';
            render();
        });

        const turnsEl = container.querySelector('#yuzi-ctx-turns');
        const extractEl = container.querySelector('#yuzi-ctx-extract');
        const excludeEl = container.querySelector('#yuzi-ctx-exclude');
        const limitEl = container.querySelector('#yuzi-ctx-limit');

        const saveNow = async () => {
            const parsed = parseQQV2TagInput(excludeEl.value);
            if (parsed.invalid.length > 0) {
                toast(`标签格式有误：${parsed.invalid.join('、')}`, true);
                return;
            }
            const hostContextTurns = clampInt(turnsEl.value, 3, 0, 200);
            const conversationHistoryLimit = clampInt(limitEl.value, 100, 0, 1000);
            turnsEl.value = String(hostContextTurns);
            limitEl.value = String(conversationHistoryLimit);
            const res = await facade?.intent?.updateGlobalSettings?.({
                ...(snap.scopeId ? { scopeId: snap.scopeId } : {}),
                settings: {
                    hostContextTurns,
                    hostContextExtractTag: asText(extractEl.value, 64),
                    hostContextExcludeTags: parsed.tags,
                    conversationHistoryLimit,
                },
            });
            if (res && !res.ok) toast(res.error?.message || '保存失败', true);
        };

        [turnsEl, extractEl, excludeEl, limitEl].forEach((el) => add(el, 'change', () => { void saveNow(); }));
    };

    return {
        mount() { disposed = false; void mountOrUpdate(); },
        update() { void mountOrUpdate(); },
        dispose() { disposed = true; },
    };
}

// =========================================================================
// 4. 子页三：世界书注入（与原版 QQ 对齐 + 实时状态与防全知，无楼层清理）
// =========================================================================
export function createCommWorldbookPage(ctx) {
    const { container, state, render, pageRuntime } = ctx;
    let disposed = false;

    const mountOrUpdate = async () => {
        const facade = ctx.facade || getQQV2Facade();
        const snap = await loadCommSnapshot(facade);
        if (disposed) return;
        const { add, toast } = bindPageEvents(pageRuntime, container);
        const wb = asObject(snap.globalSettings.worldbook);
        const tw = asObject(wb.timeWindow);
        const ux = snap.ux;

        let currentBook = asText(wb.bookName);
        let currentTwMode = tw.mode === 'all' ? 'all' : 'relative';
        let currentTwUnit = ['hour', 'day', 'month', 'year'].includes(tw.unit) ? tw.unit : 'month';
        let currentLight = wb.light === 'green' ? 'green' : 'blue';
        const twValue = clampInt(tw.value, 1, 1, 999);
        const liveStatusEnabled = ux.liveStatusWorldbookEnabled === true;
        const feedWbEnabled = ux.socialFeedSyncWorldbook === true;

        const bookOptions = [{ value: '', label: t('未选择') }].concat(
            snap.worldbooks.map((b) => ({ value: asText(b.bookName), label: asText(b.bookName) })),
        );
        if (currentBook && !bookOptions.some((o) => o.value === currentBook)) {
            bookOptions.push({ value: currentBook, label: currentBook });
        }
        const unitLabel = (u) => WORLDBOOK_TIME_UNITS.find(([k]) => k === u)?.[1] || '月';

        const bodyHtml = `
            <section class="phone-ios-group">
                ${makeCleanSwitchRow({
                    id: 'yuzi-comm-wb-enabled',
                    label: '启用世界书注入',
                    checked: wb.enabled === true,
                })}
                ${makeCleanPickerRow({ picker: 'bookName', label: '注入世界书', valueText: currentBook || '未选择' })}
                <label class="phone-ios-row">
                    <span class="phone-ios-row-label phone-comm-label-with-tip">${t('通讯方式')}${buildInlineTipButtonHtml('channelName', '通讯方式说明')}</span>
                    <input class="phone-ios-inline-input" type="text" id="yuzi-wb-channel" maxlength="64" value="${attr(asText(wb.channelName) || 'QQ')}">
                </label>
                ${buildInlineTipPanelHtml('channelName')}
                ${makeCleanPickerRow({ picker: 'timeWindowMode', label: '时间范围', valueText: currentTwMode === 'all' ? '全部时间' : '近期' })}
                <div class="phone-ios-row" data-wb-tw-rel="1" ${currentTwMode === 'all' ? 'hidden' : ''}>
                    <span class="phone-ios-row-label">${t('近期时长')}</span>
                    <div class="phone-ios-row-actions">
                        <input class="phone-ios-inline-input phone-comm-num-input" type="number" id="yuzi-wb-tw-val" min="1" max="999" value="${attr(twValue)}">
                        <button type="button" class="phone-ios-mini-btn" data-comm-picker="timeWindowUnit" data-comm-picker-val="timeWindowUnit">${esc(unitLabel(currentTwUnit))}</button>
                    </div>
                </div>
                <label class="phone-ios-row">
                    <span class="phone-ios-row-label">${t('注入条数')}</span>
                    <input class="phone-ios-inline-input phone-comm-num-input" type="number" id="yuzi-wb-count" min="0" max="500" value="${attr(wb.injectionCount ?? 30)}">
                </label>
                ${makeCleanPickerRow({ picker: 'light', label: '灯色', valueText: currentLight === 'green' ? '绿灯（关键词）' : '蓝灯（常驻）' })}
                <label class="phone-ios-row">
                    <span class="phone-ios-row-label">${t('深度')}</span>
                    <input class="phone-ios-inline-input phone-comm-num-input" type="number" id="yuzi-wb-depth" min="0" max="9999" value="${attr(wb.depth ?? 999)}">
                </label>
                <label class="phone-ios-row is-block" data-comm-wb-keywords="1" ${currentLight === 'green' ? '' : 'hidden'}>
                    <span class="phone-ios-field-label">${t('关键词')}</span>
                    <input class="phone-ios-field" type="text" id="yuzi-wb-keywords" value="${attr(asArray(wb.keywords).join('、'))}" placeholder="顿号或逗号分隔">
                </label>
            </section>

            <h2 class="phone-ios-group-header">${t('实时状态与防全知')}</h2>
            <section class="phone-ios-group" data-comm-tour="wb-live-status">
                ${makeCleanSwitchRow({
                    id: 'yuzi-comm-live-wb-enabled',
                    label: '启用实时状态与防全知规则',
                    checked: liveStatusEnabled,
                    tipKey: 'liveStatusWb',
                })}
                <label class="phone-ios-row" data-comm-live-quiet-row="1" ${liveStatusEnabled ? '' : 'hidden'}>
                    <span class="phone-ios-row-label phone-comm-label-with-tip">${t('静默保留轮数')}${buildInlineTipButtonHtml('liveStatusQuietTurns', '静默保留轮数说明')}</span>
                    <input class="phone-ios-inline-input phone-comm-num-input" type="number" id="yuzi-wb-quiet" min="1" max="20" value="${attr(ux.liveStatusQuietTurns ?? 3)}">
                </label>
                ${buildInlineTipPanelHtml('liveStatusQuietTurns')}
            </section>

            <h2 class="phone-ios-group-header">${t('社交动态注入世界书')}</h2>
            <section class="phone-ios-group">
                ${makeCleanSwitchRow({
                    id: 'yuzi-comm-feed-wb-toggle',
                    label: '将社交动态注入世界书',
                    checked: feedWbEnabled,
                    tipKey: 'socialFeedWorldbook',
                })}
                <div class="phone-comm-proactive-details" data-comm-feed-wb-details="1" ${feedWbEnabled ? '' : 'hidden'}>
                    <label class="phone-ios-row">
                        <span class="phone-ios-row-label phone-comm-label-with-tip">${t('最多保留条数')}${buildInlineTipButtonHtml('feedMaxCount', '最多保留条数说明')}</span>
                        <input class="phone-ios-inline-input phone-comm-num-input" type="number" id="yuzi-wb-feed-max-count" min="1" max="200" value="${attr(ux.socialFeedMaxCount ?? 30)}">
                    </label>
                    ${buildInlineTipPanelHtml('feedMaxCount')}
                </div>
            </section>
        `;

        container.innerHTML = buildSettingsPageFrame({
            title: t('世界书注入'),
            bodyClass: 'phone-app-body phone-settings-scroll phone-ios-grouped-page',
            bodyHtml,
        });

        add(container.querySelector('.phone-nav-back'), 'click', () => {
            state.mode = 'comm';
            render();
        });
        bindInlineTipToggles(container, add);

        const chatEnEl = container.querySelector('#yuzi-comm-wb-enabled');
        const chanEl = container.querySelector('#yuzi-wb-channel');
        const twValEl = container.querySelector('#yuzi-wb-tw-val');
        const countEl = container.querySelector('#yuzi-wb-count');
        const depthEl = container.querySelector('#yuzi-wb-depth');
        const kwEl = container.querySelector('#yuzi-wb-keywords');
        const liveEnEl = container.querySelector('#yuzi-comm-live-wb-enabled');
        const liveQuietRow = container.querySelector('[data-comm-live-quiet-row]');
        const liveQuietTipPanel = container.querySelector('[data-comm-tip-panel="liveStatusQuietTurns"]');
        const quietEl = container.querySelector('#yuzi-wb-quiet');
        const feedWbEnEl = container.querySelector('#yuzi-comm-feed-wb-toggle');
        const feedWbDetails = container.querySelector('[data-comm-feed-wb-details="1"]');
        const feedMaxCountTipPanel = container.querySelector('[data-comm-tip-panel="feedMaxCount"]');
        const feedMaxCountEl = container.querySelector('#yuzi-wb-feed-max-count');

        const saveFeedWorldbookNow = (msg = '') => {
            const nextEnabled = feedWbEnEl?.checked === true;
            const nextMaxCount = clampInt(feedMaxCountEl?.value, 30, 1, 200);
            if (feedMaxCountEl) feedMaxCountEl.value = String(nextMaxCount);
            if (feedWbDetails) feedWbDetails.hidden = !nextEnabled;
            if (!nextEnabled && feedMaxCountTipPanel) feedMaxCountTipPanel.hidden = true;
            updateGlobalUxSettings({
                socialFeedSyncWorldbook: nextEnabled,
                socialFeedMaxCount: nextMaxCount,
            });
            Promise.resolve()
                .then(() => facade?.intent?.syncSocialFeedWorldbook?.({ forceCleanup: !nextEnabled }))
                .catch(() => {});
            if (msg) toast(msg);
        };

        const saveWorldbookNow = async () => {
            const liveEnabled = liveEnEl.checked === true;
            const quietTurns = clampInt(quietEl.value, 3, 1, 20);
            quietEl.value = String(quietTurns);
            updateGlobalUxSettings({
                liveStatusWorldbookEnabled: liveEnabled,
                liveStatusQuietTurns: quietTurns,
            });
            const nextTwValue = clampInt(twValEl.value, 1, 1, 999);
            const nextCount = clampInt(countEl.value, 30, 0, 500);
            const nextDepth = clampInt(depthEl.value, 999, 0, 9999);
            twValEl.value = String(nextTwValue);
            countEl.value = String(nextCount);
            depthEl.value = String(nextDepth);
            const nextWb = {
                enabled: chatEnEl.checked === true,
                bookName: currentBook,
                channelName: asText(chanEl.value, 64) || 'QQ',
                timeWindow: currentTwMode === 'all'
                    ? { mode: 'all' }
                    : { mode: 'relative', value: nextTwValue, unit: currentTwUnit },
                injectionCount: nextCount,
                light: currentLight,
                depth: nextDepth,
                keywords: splitKeywords(kwEl.value),
            };
            const res = await facade?.intent?.updateGlobalSettings?.({
                ...(snap.scopeId ? { scopeId: snap.scopeId } : {}),
                settings: { worldbook: nextWb },
            });
            void facade?.intent?.syncLiveStatusWorldbook?.({ reconcileConversations: true }).catch(() => {});
            Promise.resolve()
                .then(() => facade?.intent?.syncSocialFeedWorldbook?.({ forceCleanup: !(feedWbEnEl?.checked === true) }))
                .catch(() => {});
            if (res && !res.ok) toast(res.error?.message || '保存失败', true);
        };

        container.querySelectorAll('[data-comm-picker]').forEach((btn) => {
            add(btn, 'click', () => {
                const key = btn.dataset.commPicker;
                if (key === 'bookName') {
                    showSettingsOptionSheet({
                        title: '注入世界书',
                        runtime: pageRuntime,
                        groups: [{ options: bookOptions.map((o) => ({ ...o, selected: o.value === currentBook })) }],
                        onSelect: async (val, opt) => {
                            currentBook = val;
                            const el = container.querySelector('[data-comm-picker-val="bookName"]');
                            if (el) el.textContent = opt.label;
                            await saveWorldbookNow();
                        },
                    });
                } else if (key === 'timeWindowMode') {
                    showSettingsOptionSheet({
                        title: '时间范围',
                        runtime: pageRuntime,
                        groups: [{
                            options: [
                                { value: 'relative', label: '近期', selected: currentTwMode === 'relative' },
                                { value: 'all', label: '全部时间', selected: currentTwMode === 'all' },
                            ],
                        }],
                        onSelect: async (val, opt) => {
                            currentTwMode = val;
                            const el = container.querySelector('[data-comm-picker-val="timeWindowMode"]');
                            if (el) el.textContent = opt.label;
                            const relRow = container.querySelector('[data-wb-tw-rel]');
                            if (relRow) relRow.hidden = val === 'all';
                            await saveWorldbookNow();
                        },
                    });
                } else if (key === 'timeWindowUnit') {
                    showSettingsOptionSheet({
                        title: '时间单位',
                        runtime: pageRuntime,
                        groups: [{
                            options: WORLDBOOK_TIME_UNITS.map(([v, lb]) => ({ value: v, label: lb, selected: v === currentTwUnit })),
                        }],
                        onSelect: async (val, opt) => {
                            currentTwUnit = val;
                            const el = container.querySelector('[data-comm-picker-val="timeWindowUnit"]');
                            if (el) el.textContent = opt.label;
                            await saveWorldbookNow();
                        },
                    });
                } else if (key === 'light') {
                    showSettingsOptionSheet({
                        title: '灯色',
                        runtime: pageRuntime,
                        groups: [{
                            options: [
                                { value: 'blue', label: '蓝灯（常驻）', selected: currentLight === 'blue' },
                                { value: 'green', label: '绿灯（关键词）', selected: currentLight === 'green' },
                            ],
                        }],
                        onSelect: async (val, opt) => {
                            currentLight = val;
                            const el = container.querySelector('[data-comm-picker-val="light"]');
                            if (el) el.textContent = opt.label;
                            const kwRow = container.querySelector('[data-comm-wb-keywords]');
                            if (kwRow) kwRow.hidden = val !== 'green';
                            await saveWorldbookNow();
                        },
                    });
                }
            });
        });

        add(liveEnEl, 'change', () => {
            const enabled = liveEnEl.checked === true;
            if (liveQuietRow) liveQuietRow.hidden = !enabled;
            if (!enabled && liveQuietTipPanel) liveQuietTipPanel.hidden = true;
            void saveWorldbookNow();
        });

        [chatEnEl, chanEl, twValEl, countEl, depthEl, kwEl, quietEl].forEach((el) => {
            add(el, 'change', () => { void saveWorldbookNow(); });
        });

        add(feedWbEnEl, 'change', () => {
            saveFeedWorldbookNow(feedWbEnEl.checked ? '已开启社交动态注入世界书' : '已关闭社交动态注入世界书');
        });
        add(feedMaxCountEl, 'change', () => { saveFeedWorldbookNow(); });
    };

    return {
        mount() { disposed = false; void mountOrUpdate(); },
        update() { void mountOrUpdate(); },
        dispose() { disposed = true; },
    };
}

// =========================================================================
// 5. 子页四：图片资料（6 类素材 + 分区全选/清空 + IntersectionObserver 懒加载 + 头像框校准）
// =========================================================================
const MEDIA_LIBRARIES = Object.freeze([
    { library: 'avatar', title: '头像库', sticker: false },
    { library: 'profile-background', title: '资料 / 朋友圈封面', sticker: false },
    { library: 'chat-background', title: '聊天背景库', sticker: false },
    { library: 'avatar-frame', title: '头像框', sticker: false },
    { library: 'bubble', title: '聊天气泡', sticker: false },
    { library: 'sticker', title: '表情仓库', sticker: true },
]);

async function rebindAvatarFrameReferences(facade, oldAssetId, newAssetId) {
    if (!facade || !oldAssetId || !newAssetId || oldAssetId === newAssetId) return;
    try {
        const selfRes = await facade.query?.currentProfile?.().catch(() => null);
        if (selfRes?.ok && asText(selfRes.profile?.avatarFrameAssetId) === oldAssetId) {
            await facade.intent?.updateCurrentProfile?.({
                profile: { avatarFrameAssetId: newAssetId },
            }).catch(() => {});
        }
        const convRes = await facade.query?.conversations?.().catch(() => null);
        for (const conv of asArray(convRes?.conversations)) {
            if (conv?.kind === 'private' && asText(conv.person?.avatarFrameAssetId) === oldAssetId) {
                await facade.intent?.updatePrivateProfile?.({
                    conversationId: conv.conversationId,
                    profile: { avatarFrameAssetId: newAssetId },
                }).catch(() => {});
            }
        }
        const assistRes = await facade.query?.assistantCharacters?.().catch(() => null);
        for (const ch of asArray(assistRes?.characters)) {
            if (asText(ch?.avatarFrameAssetId) === oldAssetId) {
                await facade.intent?.saveAssistantCharacter?.({
                    character: {
                        characterId: ch.characterId,
                        avatarFrameAssetId: newAssetId,
                    },
                }).catch(() => {});
            }
        }
    } catch { /* best-effort rebind */ }
}

export function createCommMediaLibraryPage(ctx) {
    const { container, state, render, pageRuntime } = ctx;
    let disposed = false;
    let selectionMode = false;
    let calibrating = false;
    let renderVersion = 0;
    const selectedAssets = new Set();
    const selectedStickers = new Set();
    const activeMediaLeases = [];
    const activeStickerLeases = [];
    let lazyLoadingCleanup = null;
    let groupedControlsCleanup = null;

    const disposeLazyLoading = () => {
        if (typeof lazyLoadingCleanup === 'function') {
            const fn = lazyLoadingCleanup;
            lazyLoadingCleanup = null;
            fn();
        }
    };

    const disposeGroupedControls = () => {
        if (typeof groupedControlsCleanup === 'function') {
            const fn = groupedControlsCleanup;
            groupedControlsCleanup = null;
            fn();
        }
    };

    const releaseAllLeases = (facade) => {
        disposeLazyLoading();
        disposeGroupedControls();
        while (activeMediaLeases.length) {
            const leaseId = activeMediaLeases.pop();
            if (leaseId) void facade?.intent?.releaseMediaRender?.({ leaseId });
        }
        while (activeStickerLeases.length) {
            const leaseId = activeStickerLeases.pop();
            if (leaseId) void facade?.intent?.releaseStickerRender?.({ leaseId });
        }
    };

    const mountOrUpdate = async () => {
        const myVersion = ++renderVersion;
        const facade = ctx.facade || getQQV2Facade();
        releaseAllLeases(facade);
        const results = await Promise.all(MEDIA_LIBRARIES.map(({ library, sticker }) => (
            Promise.resolve()
                .then(() => (sticker ? facade?.query?.stickers?.() : facade?.query?.imageLibrary?.({ library })))
                .catch(() => null)
        )));
        if (disposed || myVersion !== renderVersion) return;

        const { add, toast } = bindPageEvents(pageRuntime, container);
        const sections = MEDIA_LIBRARIES.map((item, idx) => ({
            ...item,
            items: results[idx]?.ok
                ? asArray(item.sticker ? results[idx].stickers : results[idx].assets)
                : [],
        }));

        const availableAssets = new Set();
        const availableStickers = new Set();
        const assetById = new Map();
        const sectionItemIds = new Map();

        sections.forEach((sec) => {
            const ids = [];
            sec.items.forEach((item) => {
                const id = asText(sec.sticker ? item.stickerId : item.assetId);
                if (!id) return;
                ids.push(id);
                if (sec.sticker) {
                    availableStickers.add(id);
                } else {
                    availableAssets.add(id);
                    assetById.set(id, { library: sec.library, asset: item });
                }
            });
            sectionItemIds.set(sec.library, { sticker: sec.sticker, ids });
        });
        [...selectedAssets].forEach((id) => { if (!availableAssets.has(id)) selectedAssets.delete(id); });
        [...selectedStickers].forEach((id) => { if (!availableStickers.has(id)) selectedStickers.delete(id); });

        const selectedTotal = selectedAssets.size + selectedStickers.size;
        const rightActionHtml = `
            <div class="phone-comm-lib-nav-actions">
                <button type="button" class="phone-comm-nav-pill" data-comm-lib-pack="1">导入/导出</button>
                <button type="button" class="phone-comm-nav-pill${selectionMode ? ' is-danger' : ''}" data-comm-lib-delete-mode="1">${selectionMode ? (selectedTotal ? `删(${selectedTotal})` : '取消') : '管理'}</button>
            </div>
        `;

        const bodyHtml = `
            <div class="phone-comm-lib-sel-bar" data-comm-lib-sel-bar="1" ${selectionMode ? '' : 'hidden'}>
                <span data-comm-lib-sel-count="1">已选择 ${selectedTotal} 项</span>
                <button type="button" class="phone-comm-nav-pill" data-comm-lib-sel-done="1">完成</button>
            </div>
            ${sections.map((sec) => `
                <div class="phone-comm-lib-sec-head">
                    <h2 class="phone-ios-group-header">${esc(sec.title)}（${sec.items.length}）</h2>
                    <div class="phone-comm-lib-sec-actions" data-comm-lib-sec-actions="${attr(sec.library)}" ${selectionMode ? '' : 'hidden'}>
                        <button type="button" class="phone-ios-mini-btn" data-comm-lib-select-all="${attr(sec.library)}">全选</button>
                        <button type="button" class="phone-ios-mini-btn" data-comm-lib-clear-all="${attr(sec.library)}">清空</button>
                    </div>
                </div>
                <section class="phone-ios-group phone-comm-lib-card">
                    <div class="phone-comm-lib-grid">
                        ${sec.items.map((item) => {
                            const id = asText(sec.sticker ? item.stickerId : item.assetId);
                            const isSel = sec.sticker ? selectedStickers.has(id) : selectedAssets.has(id);
                            const desc = sec.sticker ? asText(item.description) : '';
                            const isFrame = sec.library === 'avatar-frame';
                            const itemTitle = isFrame ? `${sec.title}（点击校准位置与缩放）` : (desc || sec.title);
                            return `
                                <button type="button" class="phone-comm-lib-cell${isSel ? ' is-selected' : ''}" data-comm-lib-item="${attr(id)}" data-comm-lib-kind="${sec.sticker ? 'sticker' : 'asset'}" data-comm-lib-library="${attr(sec.library)}" title="${attr(itemTitle)}" aria-label="${attr(itemTitle)}">
                                    <span class="phone-comm-lib-thumb" data-comm-thumb-id="${attr(id)}" data-comm-thumb-kind="${sec.sticker ? 'sticker' : 'asset'}">${esc(desc ? desc.slice(0, 8) : '…')}</span>
                                    <span class="phone-comm-lib-check" ${selectionMode ? '' : 'hidden'}>${isSel ? '✓' : ''}</span>
                                </button>
                            `;
                        }).join('')}
                        <button type="button" class="phone-comm-lib-cell is-upload" data-comm-lib-upload="${attr(sec.library)}" data-comm-lib-sticker="${sec.sticker ? '1' : '0'}">
                            <span class="phone-comm-lib-plus">＋</span>
                            <span class="phone-comm-lib-upload-txt">${sec.sticker ? '传表情' : '传图片'}</span>
                        </button>
                    </div>
                </section>
            `).join('')}
        `;

        container.innerHTML = buildSettingsPageFrame({
            title: t('图片资料'),
            rightActionHtml,
            bodyClass: 'phone-app-body phone-settings-scroll phone-ios-grouped-page',
            bodyHtml,
        });

        add(container.querySelector('.phone-nav-back'), 'click', () => {
            selectionMode = false;
            selectedAssets.clear();
            selectedStickers.clear();
            state.mode = 'comm';
            render();
        });

        const syncSelectionUi = () => {
            const total = selectedAssets.size + selectedStickers.size;
            const selBar = container.querySelector('[data-comm-lib-sel-bar]');
            const selCount = container.querySelector('[data-comm-lib-sel-count]');
            const delBtn = container.querySelector('[data-comm-lib-delete-mode]');
            if (selBar) selBar.hidden = !selectionMode;
            if (selCount) selCount.textContent = `已选择 ${total} 项`;
            if (delBtn) {
                delBtn.classList.toggle('is-danger', selectionMode);
                delBtn.textContent = selectionMode ? (total ? `删(${total})` : '取消') : '管理';
            }
            container.querySelectorAll('[data-comm-lib-sec-actions]').forEach((box) => {
                const lib = asText(box.dataset.commLibSecActions);
                box.hidden = !selectionMode;
                const info = sectionItemIds.get(lib);
                const ids = info?.ids || [];
                const set = info?.sticker ? selectedStickers : selectedAssets;
                let count = 0;
                for (const id of ids) {
                    if (set.has(id)) count += 1;
                }
                const selectAllBtn = box.querySelector('[data-comm-lib-select-all]');
                const clearAllBtn = box.querySelector('[data-comm-lib-clear-all]');
                if (selectAllBtn) selectAllBtn.disabled = ids.length === 0 || count === ids.length;
                if (clearAllBtn) clearAllBtn.disabled = count === 0;
            });
            container.querySelectorAll('[data-comm-lib-item]').forEach((cell) => {
                const id = asText(cell.dataset.commLibItem);
                const set = cell.dataset.commLibKind === 'sticker' ? selectedStickers : selectedAssets;
                const isSel = selectionMode && set.has(id);
                cell.classList.toggle('is-selected', isSel);
                cell.setAttribute('aria-pressed', String(isSel));
                const check = cell.querySelector('.phone-comm-lib-check');
                if (check) {
                    check.hidden = !selectionMode;
                    check.textContent = isSel ? '✓' : '';
                }
            });
        };
        syncSelectionUi();

        // IntersectionObserver 懒加载 + 最多 4 并发读取（不再一次性全量解租）
        const scrollRoot = container.querySelector('.phone-settings-scroll');
        const lazyTasks = new WeakMap();
        const loadQueue = createBoundedTaskQueue(4);
        const lazyLoader = createLazyLoader((thumb) => {
            const task = lazyTasks.get(thumb);
            lazyTasks.delete(thumb);
            if (task) loadQueue.add(task);
        }, {
            root: scrollRoot || null,
            rootMargin: '180px 0px',
            threshold: 0.01,
        });
        lazyLoadingCleanup = () => {
            lazyLoader.disconnect();
            loadQueue.dispose();
        };

        container.querySelectorAll('[data-comm-thumb-id]').forEach((thumb) => {
            const id = asText(thumb.dataset.commThumbId);
            const isSticker = thumb.dataset.commThumbKind === 'sticker';
            if (!id) return;
            lazyTasks.set(thumb, async () => {
                if (disposed || myVersion !== renderVersion || !thumb.isConnected) return;
                try {
                    const res = isSticker
                        ? await facade?.query?.stickerRender?.({ stickerId: id })
                        : await facade?.query?.mediaRender?.({ assetId: id });
                    const leaseId = res?.ok ? asText(res?.render?.leaseId) : '';
                    if (disposed || myVersion !== renderVersion || !thumb.isConnected) {
                        if (leaseId) {
                            if (isSticker) void facade?.intent?.releaseStickerRender?.({ leaseId });
                            else void facade?.intent?.releaseMediaRender?.({ leaseId });
                        }
                        return;
                    }
                    if (res?.ok && res?.render?.url) {
                        if (leaseId) (isSticker ? activeStickerLeases : activeMediaLeases).push(leaseId);
                        const img = document.createElement('img');
                        img.src = res.render.url;
                        img.alt = '';
                        img.decoding = 'async';
                        thumb.replaceChildren(img);
                    }
                } catch {}
            });
            lazyLoader.observe(thumb);
        });

        add(container.querySelector('[data-comm-lib-sel-done]'), 'click', () => {
            selectionMode = false;
            selectedAssets.clear();
            selectedStickers.clear();
            syncSelectionUi();
        });

        container.querySelectorAll('[data-comm-lib-select-all]').forEach((btn) => {
            add(btn, 'click', () => {
                if (!selectionMode) return;
                const info = sectionItemIds.get(asText(btn.dataset.commLibSelectAll));
                if (!info) return;
                const set = info.sticker ? selectedStickers : selectedAssets;
                info.ids.forEach((id) => set.add(id));
                syncSelectionUi();
            });
        });

        container.querySelectorAll('[data-comm-lib-clear-all]').forEach((btn) => {
            add(btn, 'click', () => {
                if (!selectionMode) return;
                const info = sectionItemIds.get(asText(btn.dataset.commLibClearAll));
                if (!info) return;
                const set = info.sticker ? selectedStickers : selectedAssets;
                info.ids.forEach((id) => set.delete(id));
                syncSelectionUi();
            });
        });

        add(container.querySelector('[data-comm-lib-delete-mode]'), 'click', async () => {
            if (!selectionMode) {
                selectionMode = true;
                syncSelectionUi();
                return;
            }
            const total = selectedAssets.size + selectedStickers.size;
            if (!total) {
                selectionMode = false;
                syncSelectionUi();
                return;
            }
            const confirmed = await new Promise((resolve) => {
                let settled = false;
                const done = (value) => {
                    if (settled) return;
                    settled = true;
                    resolve(value);
                };
                showConfirmDialog(
                    container,
                    '删除所选素材',
                    `确定删除已选的 ${total} 项素材？`,
                    () => done(true),
                    '删除',
                    '取消',
                    pageRuntime,
                    { onCancel: () => done(false) },
                );
            });
            if (!confirmed || disposed) return;
            if (selectedAssets.size > 0) await facade?.intent?.deleteImageLibraryAssets?.({ assetIds: [...selectedAssets] });
            if (selectedStickers.size > 0) await facade?.intent?.deleteStickers?.({ stickerIds: [...selectedStickers] });
            selectedAssets.clear();
            selectedStickers.clear();
            selectionMode = false;
            toast(`已删除 ${total} 项素材`);
            void mountOrUpdate();
        });

        const calibrateExistingAvatarFrame = async (assetId) => {
            if (calibrating || disposed || !assetId) return;
            const meta = assetById.get(assetId);
            if (!meta || meta.library !== 'avatar-frame') return;
            calibrating = true;
            let tempLeaseId = '';
            try {
                const renderRes = await facade?.query?.mediaRender?.({ assetId });
                if (disposed || !renderRes?.ok || !renderRes?.render?.url) {
                    toast(renderRes?.error?.message || '读取头像框图片失败', true);
                    return;
                }
                tempLeaseId = asText(renderRes.render.leaseId);
                const transform = await openAvatarFrameCalibrationDialog(renderRes.render.url, {
                    title: t('校准头像框'),
                    initialTransform: meta.asset?.avatarFrameTransform,
                    runtime: pageRuntime,
                });
                if (!transform || disposed) return;
                const blobResp = await fetch(renderRes.render.url);
                const blob = await blobResp.blob();
                if (disposed) return;
                const saveRes = await facade?.intent?.saveImageLibraryAssets?.({
                    assets: [{
                        library: 'avatar-frame',
                        blob,
                        mimeType: asText(meta.asset?.mimeType) || blob.type || 'image/png',
                        avatarFrameTransform: transform,
                    }],
                });
                if (!saveRes?.ok) {
                    toast(saveRes?.error?.message || '保存头像框校准失败', true);
                    return;
                }
                const newAssetId = asText(saveRes.assets?.[0]?.assetId);
                if (newAssetId && newAssetId !== assetId) {
                    await rebindAvatarFrameReferences(facade, assetId, newAssetId);
                    await facade?.intent?.deleteImageLibraryAssets?.({ assetIds: [assetId] }).catch(() => {});
                }
                toast('已保存头像框校准');
                void mountOrUpdate();
            } catch (error) {
                if (!disposed) toast(error?.message || '校准头像框失败', true);
            } finally {
                if (tempLeaseId) void facade?.intent?.releaseMediaRender?.({ leaseId: tempLeaseId });
                calibrating = false;
            }
        };

        container.querySelectorAll('[data-comm-lib-item]').forEach((cell) => {
            add(cell, 'click', () => {
                const id = asText(cell.dataset.commLibItem);
                if (!id) return;
                if (selectionMode) {
                    const set = cell.dataset.commLibKind === 'sticker' ? selectedStickers : selectedAssets;
                    if (set.has(id)) set.delete(id); else set.add(id);
                    syncSelectionUi();
                    return;
                }
                if (cell.dataset.commLibLibrary === 'avatar-frame') {
                    void calibrateExistingAvatarFrame(id);
                }
            });
        });

        container.querySelectorAll('[data-comm-lib-upload]').forEach((btn) => {
            add(btn, 'click', () => {
                const library = asText(btn.dataset.commLibUpload);
                const isSticker = btn.dataset.commLibSticker === '1';
                pickImageFiles(async (files) => {
                    if (disposed || !files?.length) return;
                    if (isSticker) {
                        let sheet = null;
                        const dialog = createStickerUploadDialog({
                            files,
                            close: () => { dialog.dispose(); sheet?.close?.(); },
                            save: (entries) => facade?.intent?.saveStickers?.({ stickers: entries }),
                            onSaved: () => { toast(`已上传 ${files.length} 个表情`); void mountOrUpdate(); },
                        });
                        sheet = showSettingsSheet({
                            title: '上传表情包',
                            className: 'phone-settings-page yuzi-qq-settings-layer',
                            runtime: pageRuntime,
                            onClose: () => dialog.dispose(),
                        });
                        if (sheet?.overlay) {
                            const body = sheet.overlay.querySelector('.phone-ios-sheet-body');
                            const actionsBar = document.createElement('div');
                            actionsBar.className = 'phone-comm-sheet-actions';
                            actionsBar.append(...dialog.actions);
                            body?.append(dialog.content, actionsBar);
                            dialog.content
                                .querySelectorAll('input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), textarea, select')
                                .forEach((field) => field.classList.add('phone-ios-field'));
                            dialog.focus();
                        } else {
                            dialog.dispose();
                        }
                        return;
                    }
                    if (library === 'avatar-frame') {
                        let savedCount = 0;
                        for (const { file } of files) {
                            if (disposed) return;
                            const transform = await openAvatarFrameCalibrationDialog(await fileToDataUrl(file), {
                                runtime: pageRuntime,
                            });
                            if (!transform || disposed) {
                                if (savedCount > 0) {
                                    toast(`已上传 ${savedCount} 个头像框`);
                                    void mountOrUpdate();
                                }
                                return;
                            }
                            const res = await facade?.intent?.saveImageLibraryAssets?.({
                                assets: [{
                                    library: 'avatar-frame',
                                    blob: file,
                                    mimeType: file.type || 'image/png',
                                    avatarFrameTransform: transform,
                                }],
                            });
                            if (!res?.ok) {
                                toast(res?.error?.message || '上传失败', true);
                                return;
                            }
                            savedCount += 1;
                        }
                        if (savedCount > 0) {
                            toast(`已上传 ${savedCount} 个头像框`);
                            void mountOrUpdate();
                        }
                        return;
                    }
                    const res = await facade?.intent?.saveImageLibraryAssets?.({
                        assets: files.map(({ file }) => ({ library, blob: file, mimeType: file.type || 'image/png' })),
                    });
                    if (!res?.ok) { toast(res?.error?.message || '上传失败', true); return; }
                    toast(`已上传 ${files.length} 张素材`);
                    void mountOrUpdate();
                }, { multiple: true, maxSizeMB: 8, onError: (msg) => toast(msg || '读取失败', true) });
            });
        });

        add(container.querySelector('[data-comm-lib-pack]'), 'click', () => {
            showSettingsActionSheet({
                title: '图片资料包',
                runtime: pageRuntime,
                actions: [
                    {
                        label: '导出图片资料包（JSON）',
                        onSelect: async () => {
                            const res = await facade?.query?.imageLibraryPack?.();
                            if (!res?.ok || !res.pack) { toast(res?.error?.message || '导出失败', true); return; }
                            downloadImageLibraryPack(res.pack);
                            toast('已导出图片资料包');
                        },
                    },
                    {
                        label: '导入图片资料包（追加合并）',
                        onSelect: () => {
                            pickImageLibraryPackFile(async (source) => {
                                if (!source || disposed) return;
                                const res = await facade?.intent?.importImageLibraryPack?.({ source });
                                if (!res?.ok) { toast(res?.error?.message || '导入失败', true); return; }
                                toast('导入完成');
                                void mountOrUpdate();
                            }, { onError: (msg) => toast(msg || '读取失败', true) });
                        },
                    },
                ],
            });
        });

        groupedControlsCleanup = bindSettingsGroupedControls(container, pageRuntime);
    };

    return {
        mount() { disposed = false; void mountOrUpdate(); },
        update() { void mountOrUpdate(); },
        dispose() {
            disposed = true;
            renderVersion += 1;
            releaseAllLeases(ctx.facade || getQQV2Facade());
        },
    };
}
