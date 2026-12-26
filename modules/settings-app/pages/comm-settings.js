import { t } from '../../i18n/index.js';
import { escapeHtml as esc, escapeHtmlAttr as attr } from '../../utils/dom-escape.js';
import { getQQV2Facade } from '../../qq-v2/runtime/default-runtime.js';
import { MESSAGING_PLATFORMS } from '../../qq-v2/platforms.js';
import { parseQQV2TagInput } from '../../qq-v2/domain/story-context-tags.js';
import {
    getGlobalUxSettings,
    updateGlobalUxSettings,
} from '../../qq-v2/ui/client-store.js';
import { playPlatformNotificationChime } from '../../qq-v2/ui/sound-effects.js';
import { syncSocialFeedWorldbookNow } from '../../qq-v2/ui/social-feed.js';
import {
    downloadImageLibraryPack,
    pickImageLibraryPackFile,
} from '../../qq-v2/ui/image-library-pack-actions.js';
import { createStickerUploadDialog } from '../../qq-v2/ui/sticker-upload-dialog.js';
import { pickImageFiles } from '../services/media-upload.js';
import { buildSettingsPageFrame } from '../layout/primitives.js';
import { bindSettingsGroupedControls } from '../ui/settings-controls.js';
import { showSettingsActionSheet, showSettingsSheet } from '../ui/settings-layer.js';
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

function normalizeProactiveUiModel(proactive = {}) {
    const src = asObject(proactive);
    const everyTurns = clampInt(src.everyTurns, 5, 1, 999);
    const minTurns = clampInt(src.minTurns, everyTurns, 1, 999);
    const maxTurns = clampInt(src.maxTurns, Math.max(minTurns, everyTurns), minTurns, 999);
    const triggerMode = src.triggerMode === 'probability' ? 'probability' : 'interval';
    const probabilityPercent = clampInt(src.probabilityPercent, 25, 1, 100);
    const kindMode = src.kindMode === 'random' ? 'random' : 'ratio';
    const privateWeight = clampInt(src.privateWeight, 50, 0, 100);
    const enabledPlatforms = Array.isArray(src.enabledPlatforms)
        ? src.enabledPlatforms.filter((id) => ALL_PLATFORM_IDS.includes(id))
        : [...ALL_PLATFORM_IDS];
    return {
        enabled: src.enabled === true,
        everyTurns,
        minTurns,
        maxTurns,
        triggerMode,
        probabilityPercent,
        kindMode,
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
    const globalSettings = asObject(bootstrapRes?.globalSettings);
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

function makeSwitchRow({ id, label, desc = '', checked = false, dataAttr = '', tipKey = '', tourId = '' }) {
    const tipBtn = tipKey ? buildInlineTipButtonHtml(tipKey, `${label}说明`) : '';
    const tipPanel = tipKey ? buildInlineTipPanelHtml(tipKey) : '';
    const tourAttr = tourId ? ` data-comm-tour="${attr(tourId)}"` : '';
    return `
        <div class="phone-ios-row phone-comm-switch-row"${tourAttr}>
            <div class="phone-comm-row-copy">
                <span class="phone-ios-row-label phone-comm-label-with-tip">${esc(label)}${tipBtn}</span>
                ${desc ? `<span class="phone-comm-row-sub">${esc(desc)}</span>` : ''}
            </div>
            <label class="phone-ios-switch" for="${attr(id)}">
                <input id="${attr(id)}" type="checkbox" ${checked ? 'checked' : ''} ${dataAttr}>
                <span class="phone-ios-switch-track"></span>
            </label>
        </div>
        ${tipPanel}
    `;
}

function makeSubEntryRow({ entry, label, value = '', desc = '' }) {
    return `
        <button type="button" class="phone-ios-row is-tappable phone-comm-entry-row" data-comm-entry="${attr(entry)}">
            <div class="phone-comm-row-copy">
                <span class="phone-ios-row-label">${esc(label)}</span>
                ${desc ? `<span class="phone-comm-row-sub">${esc(desc)}</span>` : ''}
            </div>
            <span class="phone-ios-row-value">
                ${value ? `<span class="phone-ios-row-value-text">${esc(value)}</span>` : ''}
                <span class="phone-ios-row-chevron" aria-hidden="true">›</span>
            </span>
        </button>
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

function summarizeProactive(proactive) {
    const p = normalizeProactiveUiModel(proactive);
    if (!p.enabled) return t('已关闭');
    const trigger = p.triggerMode === 'probability'
        ? `每轮 ${p.probabilityPercent}%`
        : (p.minTurns === p.maxTurns ? `每 ${p.minTurns} 轮` : `每 ${p.minTurns}～${p.maxTurns} 轮`);
    return `${trigger} · ${p.enabledPlatforms.length}/5 软件`;
}

function summarizeWorldbook(wb, ux) {
    const chatOn = wb?.enabled === true;
    const feedOn = ux?.socialFeedSyncWorldbook === true;
    const liveOn = ux?.liveStatusWorldbookEnabled === true;
    if (!chatOn && !feedOn) return t('已关闭');
    const parts = [];
    if (chatOn) parts.push('聊天');
    if (feedOn) parts.push('动态');
    if (liveOn) parts.push('实时状态');
    return `${parts.join('+')}`;
}

export async function triggerManualProactiveCycle(facade, showMessage) {
    if (typeof facade?.intent?.triggerProactiveCycle !== 'function') {
        showMessage?.('当前预览环境暂不支持手动主动消息', true);
        return false;
    }
    try {
        const res = await facade.intent.triggerProactiveCycle({});
        if (!res?.ok) {
            showMessage?.(res?.error?.message || '触发主动消息失败', true);
            return false;
        }
        const skipped = asText(res?.result?.skipped);
        if (res?.result?.queued) {
            showMessage?.('已发起一次主动消息检查，请稍候查看聊天列表', false);
            return true;
        }
        if (skipped === 'no-enabled-platforms') {
            showMessage?.('请先在「主动消息」中勾选至少一个参与软件', true);
        } else if (skipped === 'request-pending' || skipped === 'manual-pending' || skipped === 'proactive-pending') {
            showMessage?.('当前已有消息请求进行中，请稍后再试', false);
        } else {
            showMessage?.('本次暂未触发主动消息', false);
        }
        return false;
    } catch (error) {
        showMessage?.(error?.message || '触发主动消息失败', true);
        return false;
    }
}

// =========================================================================
// 1. 通讯与社交主菜单（顶部 2 个常用总开关 + 4 个子按钮）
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
        const apiPreset = snap.apiPresets.find((p) => p.presetId === gs.activeApiPresetId);
        const hasApiPreset = Boolean(asText(gs.activeApiPresetId));
        const apiSummary = apiPreset?.name || (hasApiPreset ? '已选择' : '未选择');

        const apiAlertHtml = !hasApiPreset ? `
            <button type="button" class="phone-comm-api-alert" data-comm-api-alert="1">
                <span class="phone-comm-api-alert-ico" aria-hidden="true">⚠️</span>
                <span class="phone-comm-api-alert-copy">
                    <strong>还未选择 AI 接口预设</strong>
                    <small>选好后 5 个软件的聊天与主动消息才会回复 · 点此 10 秒配好</small>
                </span>
                <span class="phone-ios-row-chevron" aria-hidden="true">›</span>
            </button>
        ` : '';

        const guideBannerHtml = !ux.commGuideDismissed ? `
            <div class="phone-comm-guide-banner" data-comm-guide-banner="1">
                <button type="button" class="phone-comm-guide-banner-main" data-comm-open-guide="1">
                    <span class="phone-comm-guide-banner-ico" aria-hidden="true">✨</span>
                    <span class="phone-comm-guide-banner-copy">
                        <strong>第一次用五端聊天？</strong>
                        <small>30 秒上手引导 · 顺手挑软件与推荐方案 →</small>
                    </span>
                </button>
                <button type="button" class="phone-comm-guide-banner-close" data-comm-guide-dismiss="1" aria-label="关闭新手横幅" title="关闭">×</button>
            </div>
        ` : '';

        const bodyHtml = `
            ${apiAlertHtml}
            ${guideBannerHtml}
            <h2 class="phone-ios-group-header">${t('常用总开关')}</h2>
            <section class="phone-ios-group">
                ${makeSwitchRow({
                    id: 'yuzi-comm-pacing-toggle',
                    label: '拟真在线与回复节奏',
                    desc: '关＝经典秒回；开＝在线短延时逐条输入 + 离线延后正文，仅通话响铃尝试叫醒',
                    checked: ux.pacingEnabled,
                    dataAttr: 'data-comm-toggle="pacingEnabled"',
                    tipKey: 'pacing',
                    tourId: 'hub-pacing',
                })}
                <div class="phone-ios-row phone-comm-switch-row" data-comm-live-chat-row="1" ${ux.pacingEnabled ? '' : 'hidden'}>
                    <div class="phone-comm-row-copy">
                        <span class="phone-ios-row-label phone-comm-label-with-tip">热聊防失联时长（分钟）${buildInlineTipButtonHtml('liveChatWindow', '热聊防失联时长说明')}</span>
                        <span class="phone-comm-row-sub">同轮正文内超过此现实时间未互动才恢复离线判定（0＝关闭保护）</span>
                    </div>
                    <input class="phone-ios-inline-input phone-comm-num-input" type="number" min="0" max="60" value="${attr(ux.liveChatWindowMinutes ?? 10)}" data-comm-live-chat-minutes="1" aria-label="热聊防失联时长（分钟）">
                </div>
                ${buildInlineTipPanelHtml('liveChatWindow')}
                ${makeSwitchRow({
                    id: 'yuzi-comm-feed-toggle',
                    label: '社交动态（朋友圈 / VOOM / 动态）',
                    desc: '关＝动态页停用、0 Token 消耗',
                    checked: ux.socialFeedEnabled,
                    dataAttr: 'data-comm-toggle="socialFeedEnabled"',
                    tipKey: 'socialFeed',
                    tourId: 'hub-social-feed',
                })}
                ${makeSwitchRow({
                    id: 'yuzi-comm-dnd-toggle',
                    label: '勿扰静音模式',
                    desc: '静默提示音且世界书不描写手机震动，专注主线（仍保留防全知隔离）',
                    checked: ux.dndMuted === true,
                    dataAttr: 'data-comm-toggle="dndMuted"',
                    tipKey: 'dndMuted',
                    tourId: 'hub-dnd-sound',
                })}
                <div class="phone-ios-row phone-comm-switch-row">
                    <div class="phone-comm-row-copy">
                        <span class="phone-ios-row-label phone-comm-label-with-tip">五端轻提示音${buildInlineTipButtonHtml('notificationSound', '五端轻提示音说明')}</span>
                        <span class="phone-comm-row-sub">默认关闭；收到新主动消息时播放对应软件短音效</span>
                    </div>
                    <div class="phone-comm-sound-actions">
                        <button type="button" class="phone-comm-mini-pill" data-comm-sound-preview="1" title="依次试听 5 个软件提示音">试听</button>
                        <label class="phone-ios-switch" for="yuzi-comm-sound-toggle">
                            <input id="yuzi-comm-sound-toggle" type="checkbox" ${ux.notificationSoundEnabled ? 'checked' : ''} data-comm-toggle="notificationSoundEnabled">
                            <span class="phone-ios-switch-track"></span>
                        </label>
                    </div>
                </div>
                ${buildInlineTipPanelHtml('notificationSound')}
            </section>

            <h2 class="phone-ios-group-header">${t('详细配置（五端共用）')}</h2>
            <section class="phone-ios-group">
                ${makeSubEntryRow({
                    entry: 'comm_ai_context',
                    label: 'AI 接口与上下文',
                    desc: 'API 预设、回复/主动提示词、正文读取与标签过滤',
                    value: apiSummary,
                })}
                ${makeSubEntryRow({
                    entry: 'comm_proactive',
                    label: '主动消息',
                    desc: '每轮概率 / 轮次区间、分软件开关、私群分配',
                    value: summarizeProactive(gs.proactive),
                })}
                ${makeSubEntryRow({
                    entry: 'comm_worldbook',
                    label: '世界书同步与清理',
                    desc: '聊天记录同步与楼层清理、社交动态反写与清理',
                    value: summarizeWorldbook(gs.worldbook, ux),
                })}
                ${makeSubEntryRow({
                    entry: 'comm_media_library',
                    label: '图片与表情资料库',
                    desc: '头像、封面、聊天背景、表情包（五端共用）',
                })}
            </section>
            <p class="phone-ios-group-footer">QQ / 微信 / LINE / WhatsApp / KakaoTalk 共用此处的全部设置，修改一处五端实时生效。</p>
        `;

        container.innerHTML = buildSettingsPageFrame({
            title: t('通讯与社交'),
            rightActionHtml: `<button type="button" class="phone-comm-nav-pill" data-comm-open-guide="1" aria-label="打开新手指南">${t('指南')}</button>`,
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

        add(container.querySelector('[data-comm-api-alert]'), 'click', () => {
            state.mode = 'comm_ai_context';
            render();
        });

        add(container.querySelector('[data-comm-guide-dismiss]'), 'click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            updateGlobalUxSettings({ commGuideDismissed: true });
            container.querySelector('[data-comm-guide-banner]')?.remove();
        });

        container.querySelectorAll('[data-comm-open-guide]').forEach((btn) => {
            add(btn, 'click', () => {
                openCommOnboardingGuide({
                    container,
                    state,
                    render,
                    facade,
                    scopeId: snap.scopeId,
                    globalSettings: gs,
                    hasApiPreset,
                    toast,
                    onOpenAiSettings: () => {
                        state.mode = 'comm_ai_context';
                        render();
                    },
                    onCompleted: () => {
                        state.mode = 'comm';
                        render();
                    },
                });
            });
        });

        const pacingInput = container.querySelector('#yuzi-comm-pacing-toggle');
        const liveChatRow = container.querySelector('[data-comm-live-chat-row]');
        const liveChatTipPanel = container.querySelector('[data-comm-tip-panel="liveChatWindow"]');
        add(pacingInput, 'change', () => {
            const enabled = pacingInput.checked === true;
            updateGlobalUxSettings({ pacingEnabled: enabled });
            if (liveChatRow) liveChatRow.hidden = !enabled;
            if (!enabled && liveChatTipPanel) liveChatTipPanel.hidden = true;
            toast(enabled ? '已开启拟真在线与回复节奏' : '已切换为经典即时回复');
        });

        const liveChatMinInput = container.querySelector('[data-comm-live-chat-minutes]');
        add(liveChatMinInput, 'change', () => {
            const minutes = clampInt(liveChatMinInput.value, 10, 0, 60);
            liveChatMinInput.value = String(minutes);
            updateGlobalUxSettings({ liveChatWindowMinutes: minutes });
            toast(minutes > 0 ? `热聊防失联窗口已设为 ${minutes} 分钟` : '已关闭热聊防失联保护');
        });

        const feedInput = container.querySelector('#yuzi-comm-feed-toggle');
        add(feedInput, 'change', async () => {
            const enabled = feedInput.checked === true;
            updateGlobalUxSettings({ socialFeedEnabled: enabled });
            if (snap.scopeId) await syncSocialFeedWorldbookNow(snap.scopeId, facade);
            toast(enabled ? '已开启社交动态' : '已关闭社交动态（0 Token 消耗）');
        });

        const dndInput = container.querySelector('#yuzi-comm-dnd-toggle');
        add(dndInput, 'change', async () => {
            const dndMuted = dndInput.checked === true;
            updateGlobalUxSettings({ dndMuted });
            if (typeof facade?.intent?.syncLiveStatusWorldbook === 'function') {
                void facade.intent.syncLiveStatusWorldbook({}).catch(() => {});
            }
            toast(dndMuted ? '已开启勿扰静音模式（静音且不抢正文戏）' : '已关闭勿扰静音模式');
        });

        const soundInput = container.querySelector('#yuzi-comm-sound-toggle');
        add(soundInput, 'change', () => {
            const enabled = soundInput.checked === true;
            updateGlobalUxSettings({ notificationSoundEnabled: enabled });
            if (enabled) playPlatformNotificationChime('wechat', { forcePreview: true });
            toast(enabled ? '已开启五端轻提示音' : '已关闭五端轻提示音');
        });

        let previewChimeIdx = 0;
        add(container.querySelector('[data-comm-sound-preview]'), 'click', () => {
            const pf = MESSAGING_PLATFORMS[previewChimeIdx % MESSAGING_PLATFORMS.length];
            previewChimeIdx += 1;
            const played = playPlatformNotificationChime(pf.id, { forcePreview: true });
            toast(played ? `试听：${pf.name} 提示音` : '当前环境暂不支持音频播放');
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
// 2. 子页一：AI 接口与上下文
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

        const apiOptions = [['', t('未选择')]].concat(
            snap.apiPresets.map((p) => [asText(p.presetId), asText(p.name) || asText(p.presetId)]),
        );
        const promptOptions = snap.promptPresets.length
            ? snap.promptPresets.map((p) => [asText(p.presetId), asText(p.name) || asText(p.presetId)])
            : [['', t('无可用预设')]];

        const makeSelect = (name, label, value, options, tourId = '') => `
            <label class="phone-ios-row phone-comm-select-row"${tourId ? ` data-comm-tour="${attr(tourId)}"` : ''}>
                <span class="phone-ios-row-label">${esc(label)}</span>
                <select class="phone-comm-native-select" name="${attr(name)}">
                    ${options.map(([v, text]) => `<option value="${attr(v)}" ${v === value ? 'selected' : ''}>${esc(text)}</option>`).join('')}
                </select>
            </label>
        `;

        const bodyHtml = `
            <form data-comm-ai-form="1">
                <h2 class="phone-ios-group-header">${t('AI 接口与提示词预设')}</h2>
                <section class="phone-ios-group">
                    ${makeSelect('activeApiPresetId', 'API 预设', asText(gs.activeApiPresetId), apiOptions, 'ai-api-preset')}
                    ${makeSelect('privateReplyPresetId', '私聊回复预设', asText(gs.privateReplyPresetId), promptOptions)}
                    ${makeSelect('groupReplyPresetId', '群聊回复预设', asText(gs.groupReplyPresetId), promptOptions)}
                    ${makeSelect('privateProactivePresetId', '私聊主动预设', asText(gs.privateProactivePresetId), promptOptions)}
                    ${makeSelect('groupProactivePresetId', '群聊主动预设', asText(gs.groupProactivePresetId), promptOptions)}
                    ${makeSelect('assistantReplyPresetId', '陪聊提示词预设', asText(gs.assistantReplyPresetId), promptOptions)}
                    ${makeSwitchRow({
                        id: 'yuzi-comm-send-btn-toggle',
                        label: '手动发送键',
                        desc: '开启后可连发多条消息，点击发送键再统一请求 AI 回复',
                        checked: gs.sendButtonEnabled === true,
                        dataAttr: 'name="sendButtonEnabled"',
                    })}
                </section>

                <h2 class="phone-ios-group-header">${t('上下文读取')}</h2>
                <section class="phone-ios-group">
                    <label class="phone-ios-row">
                        <span class="phone-ios-row-label">读取正文条数</span>
                        <input class="phone-ios-inline-input phone-comm-num-input" type="number" name="hostContextTurns" min="0" max="200" value="${attr(gs.hostContextTurns ?? 3)}">
                    </label>
                    <label class="phone-ios-row is-block">
                        <span class="phone-ios-field-label">正文标签提取（留空读全部，无需尖括号）</span>
                        <input class="phone-ios-field" type="text" name="hostContextExtractTag" value="${attr(gs.hostContextExtractTag ?? 'content')}" placeholder="content">
                    </label>
                    <label class="phone-ios-row is-block">
                        <span class="phone-ios-field-label">正文标签排除（顿号/逗号/空格分隔）</span>
                        <input class="phone-ios-field" type="text" name="hostContextExcludeTags" value="${attr(asArray(gs.hostContextExcludeTags).join('、'))}" placeholder="例如：status、table">
                    </label>
                    <label class="phone-ios-row">
                        <span class="phone-ios-row-label">聊天历史条数上限</span>
                        <input class="phone-ios-inline-input phone-comm-num-input" type="number" name="conversationHistoryLimit" min="0" max="1000" value="${attr(gs.conversationHistoryLimit ?? 100)}">
                    </label>
                </section>

                <div class="phone-comm-actions">
                    <button type="submit" class="phone-settings-btn phone-settings-btn-primary phone-comm-save-btn" data-comm-ai-save="1">保存设置</button>
                </div>
            </form>
        `;

        container.innerHTML = buildSettingsPageFrame({
            title: t('AI 接口与上下文'),
            bodyClass: 'phone-app-body phone-settings-scroll phone-ios-grouped-page',
            bodyHtml,
        });

        add(container.querySelector('.phone-nav-back'), 'click', () => {
            state.mode = 'comm';
            render();
        });

        const form = container.querySelector('[data-comm-ai-form]');
        const saveForm = async (silent = false) => {
            if (!form) return;
            const excludeParsed = parseQQV2TagInput(form.elements.hostContextExcludeTags.value);
            if (excludeParsed.invalid.length > 0) {
                toast(`标签名格式有误：${excludeParsed.invalid.join('、')}`, true);
                return;
            }
            const patch = {
                activeApiPresetId: asText(form.elements.activeApiPresetId.value, 256),
                privateReplyPresetId: asText(form.elements.privateReplyPresetId.value, 256),
                groupReplyPresetId: asText(form.elements.groupReplyPresetId.value, 256),
                privateProactivePresetId: asText(form.elements.privateProactivePresetId.value, 256),
                groupProactivePresetId: asText(form.elements.groupProactivePresetId.value, 256),
                assistantReplyPresetId: asText(form.elements.assistantReplyPresetId.value, 256),
                sendButtonEnabled: form.elements.sendButtonEnabled.checked === true,
                hostContextTurns: clampInt(form.elements.hostContextTurns.value, 3, 0, 200),
                hostContextExtractTag: asText(form.elements.hostContextExtractTag.value, 64),
                hostContextExcludeTags: excludeParsed.tags,
                conversationHistoryLimit: clampInt(form.elements.conversationHistoryLimit.value, 100, 0, 1000),
            };
            const res = await facade?.intent?.updateGlobalSettings?.({
                ...(snap.scopeId ? { scopeId: snap.scopeId } : {}),
                settings: patch,
            });
            if (res && !res.ok) {
                toast(res.error?.message || '保存失败', true);
            } else if (!silent) {
                toast('AI 接口与上下文设置已保存');
            }
        };

        add(form, 'submit', (e) => {
            e.preventDefault();
            void saveForm(false);
        });
        form?.querySelectorAll('select, input[type="checkbox"]').forEach((ctrl) => {
            add(ctrl, 'change', () => { void saveForm(true); });
        });
    };

    return {
        mount() { disposed = false; void mountOrUpdate(); },
        update() { void mountOrUpdate(); },
        dispose() { disposed = true; },
    };
}

// =========================================================================
// 3. 子页二：主动消息（每轮概率 / 轮次区间二选一 + 5 App 开关 + 随机/占比）
// =========================================================================
export function createCommProactivePage(ctx) {
    const { container, state, render, pageRuntime } = ctx;
    let disposed = false;

    const mountOrUpdate = async () => {
        const facade = ctx.facade || getQQV2Facade();
        const snap = await loadCommSnapshot(facade);
        if (disposed) return;
        const { add, toast } = bindPageEvents(pageRuntime, container);
        const p = normalizeProactiveUiModel(snap.globalSettings.proactive);

        const bodyHtml = `
            <form data-comm-proactive-form="1">
                <section class="phone-ios-group">
                    ${makeSwitchRow({
                        id: 'yuzi-comm-proactive-enabled',
                        label: '启用主动消息',
                        desc: '开启后，好友或群成员会在正文推进时主动给你发消息',
                        checked: p.enabled,
                        dataAttr: 'name="enabled"',
                    })}
                </section>

                <div data-comm-proactive-details="1" ${p.enabled ? '' : 'hidden'}>
                    <h2 class="phone-ios-group-header phone-comm-header-with-tip">${t('触发方式（二选一）')}${buildInlineTipButtonHtml('proactiveTrigger', '触发方式说明')}</h2>
                    ${buildInlineTipPanelHtml('proactiveTrigger')}
                    <section class="phone-ios-group" data-comm-tour="proactive-trigger">
                        <div class="phone-ios-row phone-comm-seg-row">
                            <div class="phone-ios-seg phone-comm-seg" role="group" aria-label="主动消息触发方式">
                                <button type="button" class="phone-ios-seg-item${p.triggerMode === 'probability' ? ' is-active' : ''}" data-comm-trigger-mode="probability" aria-pressed="${p.triggerMode === 'probability'}">每轮概率</button>
                                <button type="button" class="phone-ios-seg-item${p.triggerMode === 'interval' ? ' is-active' : ''}" data-comm-trigger-mode="interval" aria-pressed="${p.triggerMode === 'interval'}">轮次区间</button>
                            </div>
                        </div>

                        <div data-comm-prob-panel="1" ${p.triggerMode === 'probability' ? '' : 'hidden'}>
                            <div class="phone-ios-row phone-comm-range-row">
                                <div class="phone-comm-range-head">
                                    <span class="phone-ios-row-label">每轮触发概率</span>
                                    <span class="phone-ios-row-value-text" data-comm-prob-label="1">${p.probabilityPercent}%</span>
                                </div>
                                <input class="phone-comm-range" type="range" name="probabilityPercent" min="1" max="100" step="1" value="${attr(p.probabilityPercent)}">
                                <span class="phone-comm-row-sub">每轮正文结束后按该概率判定，每一轮都有机会收到消息</span>
                            </div>
                        </div>

                        <div data-comm-interval-panel="1" ${p.triggerMode === 'interval' ? '' : 'hidden'}>
                            <label class="phone-ios-row">
                                <span class="phone-ios-row-label">最小间隔轮数</span>
                                <input class="phone-ios-inline-input phone-comm-num-input" type="number" name="minTurns" min="1" max="99" value="${attr(p.minTurns)}">
                            </label>
                            <label class="phone-ios-row">
                                <span class="phone-ios-row-label">最大间隔轮数</span>
                                <input class="phone-ios-inline-input phone-comm-num-input" type="number" name="maxTurns" min="1" max="99" value="${attr(p.maxTurns)}">
                            </label>
                            <div class="phone-ios-row">
                                <span class="phone-comm-row-sub">在区间内随机抽下次间隔（如 2～4 轮）；两格填相同数字即固定轮数</span>
                            </div>
                        </div>
                    </section>

                    <h2 class="phone-ios-group-header phone-comm-header-with-tip">${t('参与主动消息的软件')}${buildInlineTipButtonHtml('proactivePlatforms', '参与软件说明')}</h2>
                    ${buildInlineTipPanelHtml('proactivePlatforms')}
                    <section class="phone-ios-group" data-comm-tour="proactive-platforms">
                        ${MESSAGING_PLATFORMS.map((pf) => makeSwitchRow({
                            id: `yuzi-comm-pf-${pf.id}`,
                            label: pf.name,
                            checked: p.enabledPlatforms.includes(pf.id),
                            dataAttr: `data-comm-platform="${attr(pf.id)}"`,
                        })).join('')}
                    </section>
                    <p class="phone-ios-group-footer">关闭的软件不会打包进主动消息候选列表，直接节省 Token。</p>

                    <h2 class="phone-ios-group-header">${t('私聊 / 群聊分配')}</h2>
                    <section class="phone-ios-group">
                        <div class="phone-ios-row phone-comm-seg-row">
                            <div class="phone-ios-seg phone-comm-seg" role="group" aria-label="私聊与群聊分配方式">
                                <button type="button" class="phone-ios-seg-item${p.kindMode === 'random' ? ' is-active' : ''}" data-comm-kind-mode="random" aria-pressed="${p.kindMode === 'random'}">随机</button>
                                <button type="button" class="phone-ios-seg-item${p.kindMode === 'ratio' ? ' is-active' : ''}" data-comm-kind-mode="ratio" aria-pressed="${p.kindMode === 'ratio'}">自定义占比</button>
                            </div>
                        </div>
                        <div data-comm-ratio-panel="1" ${p.kindMode === 'ratio' ? '' : 'hidden'}>
                            <div class="phone-ios-row phone-comm-range-row">
                                <div class="phone-comm-range-head">
                                    <span class="phone-ios-row-label" data-comm-ratio-label="1">私聊 ${p.privateWeight}% / 群聊 ${100 - p.privateWeight}%</span>
                                </div>
                                <input class="phone-comm-range" type="range" name="privateWeight" min="0" max="100" step="5" value="${attr(p.privateWeight)}">
                            </div>
                        </div>
                    </section>
                    <p class="phone-ios-group-footer">在各聊天软件内开启「消息免打扰」的私聊或群聊，会自动跳过主动消息。</p>
                </div>

                <h2 class="phone-ios-group-header">${t('手动操作')}</h2>
                <section class="phone-ios-group">
                    <button type="button" class="phone-ios-row is-tappable" data-comm-trigger-now="1">
                        <span class="phone-ios-row-label">立即手动刷新一次主动消息</span>
                        <span class="phone-ios-row-chevron" aria-hidden="true">›</span>
                    </button>
                </section>
            </form>
        `;

        container.innerHTML = buildSettingsPageFrame({
            title: t('主动消息'),
            bodyClass: 'phone-app-body phone-settings-scroll phone-ios-grouped-page',
            bodyHtml,
        });

        add(container.querySelector('.phone-nav-back'), 'click', () => {
            state.mode = 'comm';
            render();
        });

        bindInlineTipToggles(container, add);

        const form = container.querySelector('[data-comm-proactive-form]');
        let currentTriggerMode = p.triggerMode;
        let currentKindMode = p.kindMode;

        const detailsBox = container.querySelector('[data-comm-proactive-details]');
        const probPanel = container.querySelector('[data-comm-prob-panel]');
        const intervalPanel = container.querySelector('[data-comm-interval-panel]');
        const ratioPanel = container.querySelector('[data-comm-ratio-panel]');
        const probLabel = container.querySelector('[data-comm-prob-label]');
        const ratioLabel = container.querySelector('[data-comm-ratio-label]');

        const persistProactive = async (notifyMsg = '') => {
            if (!form) return;
            const enabled = form.elements.enabled.checked === true;
            const probabilityPercent = clampInt(form.elements.probabilityPercent.value, 25, 1, 100);
            const rawMin = clampInt(form.elements.minTurns.value, 2, 1, 99);
            const rawMax = clampInt(form.elements.maxTurns.value, rawMin, 1, 99);
            const minTurns = Math.min(rawMin, rawMax);
            const maxTurns = Math.max(rawMin, rawMax);
            const privateWeight = clampInt(form.elements.privateWeight.value, 50, 0, 100);
            const enabledPlatforms = [];
            form.querySelectorAll('[data-comm-platform]').forEach((inp) => {
                if (inp.checked) enabledPlatforms.push(inp.dataset.commPlatform);
            });
            const res = await facade?.intent?.updateGlobalSettings?.({
                ...(snap.scopeId ? { scopeId: snap.scopeId } : {}),
                settings: {
                    proactive: {
                        enabled,
                        triggerMode: currentTriggerMode,
                        probabilityPercent,
                        everyTurns: minTurns,
                        minTurns,
                        maxTurns,
                        kindMode: currentKindMode,
                        privateWeight,
                        enabledPlatforms,
                    },
                },
            });
            if (res && !res.ok) {
                toast(res.error?.message || '保存主动消息设置失败', true);
            } else if (notifyMsg) {
                toast(notifyMsg);
            }
        };

        add(form?.elements?.enabled, 'change', () => {
            if (detailsBox) detailsBox.hidden = !form.elements.enabled.checked;
            void persistProactive(form.elements.enabled.checked ? '已开启主动消息' : '已关闭主动消息');
        });

        container.querySelectorAll('[data-comm-trigger-mode]').forEach((btn) => {
            add(btn, 'click', () => {
                currentTriggerMode = btn.dataset.commTriggerMode === 'probability' ? 'probability' : 'interval';
                container.querySelectorAll('[data-comm-trigger-mode]').forEach((b) => {
                    const active = b.dataset.commTriggerMode === currentTriggerMode;
                    b.classList.toggle('is-active', active);
                    b.setAttribute('aria-pressed', String(active));
                });
                if (probPanel) probPanel.hidden = currentTriggerMode !== 'probability';
                if (intervalPanel) intervalPanel.hidden = currentTriggerMode !== 'interval';
                void persistProactive(currentTriggerMode === 'probability' ? '已切换为每轮概率触发' : '已切换为轮次区间触发');
            });
        });

        container.querySelectorAll('[data-comm-kind-mode]').forEach((btn) => {
            add(btn, 'click', () => {
                currentKindMode = btn.dataset.commKindMode === 'random' ? 'random' : 'ratio';
                container.querySelectorAll('[data-comm-kind-mode]').forEach((b) => {
                    const active = b.dataset.commKindMode === currentKindMode;
                    b.classList.toggle('is-active', active);
                    b.setAttribute('aria-pressed', String(active));
                });
                if (ratioPanel) ratioPanel.hidden = currentKindMode !== 'ratio';
                void persistProactive(currentKindMode === 'random' ? '私聊/群聊已设为随机分配' : '私聊/群聊已设为自定义占比');
            });
        });

        add(form?.elements?.probabilityPercent, 'input', () => {
            if (probLabel) probLabel.textContent = `${form.elements.probabilityPercent.value}%`;
        });
        add(form?.elements?.probabilityPercent, 'change', () => { void persistProactive(); });

        add(form?.elements?.minTurns, 'change', () => { void persistProactive(); });
        add(form?.elements?.maxTurns, 'change', () => { void persistProactive(); });

        add(form?.elements?.privateWeight, 'input', () => {
            const val = clampInt(form.elements.privateWeight.value, 50, 0, 100);
            if (ratioLabel) ratioLabel.textContent = `私聊 ${val}% / 群聊 ${100 - val}%`;
        });
        add(form?.elements?.privateWeight, 'change', () => { void persistProactive(); });

        form?.querySelectorAll('[data-comm-platform]').forEach((inp) => {
            add(inp, 'change', () => { void persistProactive(); });
        });

        const triggerBtn = container.querySelector('[data-comm-trigger-now]');
        add(triggerBtn, 'click', async () => {
            triggerBtn.disabled = true;
            try {
                await triggerManualProactiveCycle(facade, toast);
            } finally {
                if (!disposed && triggerBtn.isConnected) triggerBtn.disabled = false;
            }
        });
    };

    return {
        mount() { disposed = false; void mountOrUpdate(); },
        update() { void mountOrUpdate(); },
        dispose() { disposed = true; },
    };
}

// =========================================================================
// 4. 子页三：世界书同步与清理（明确区分聊天记录 & 社交动态）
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
        const twMode = tw.mode === 'all' ? 'all' : 'relative';
        const twValue = clampInt(tw.value, 1, 1, 999);
        const twUnit = ['hour', 'day', 'month', 'year'].includes(tw.unit) ? tw.unit : 'month';
        const light = wb.light === 'green' ? 'green' : 'blue';
        const chatMaxTurns = clampInt(wb.maxStoryTurns ?? ux.chatWorldbookMaxTurns, 0, 0, 5000);
        const bookOptions = [['', t('未选择')]].concat(
            snap.worldbooks.map((b) => [asText(b.bookName), asText(b.bookName)]),
        );
        if (wb.bookName && !bookOptions.some(([v]) => v === wb.bookName)) {
            bookOptions.push([wb.bookName, wb.bookName]);
        }

        const bodyHtml = `
            <form data-comm-wb-form="1">
                <h2 class="phone-ios-group-header">${t('聊天记录同步到世界书')}</h2>
                <section class="phone-ios-group">
                    ${makeSwitchRow({
                        id: 'yuzi-comm-wb-enabled',
                        label: '启用聊天记录写入世界书',
                        desc: '让正文 AI 能感知各通讯软件中的近期对话',
                        checked: wb.enabled === true,
                        dataAttr: 'name="chatEnabled"',
                    })}
                    <label class="phone-ios-row phone-comm-select-row">
                        <span class="phone-ios-row-label">目标世界书</span>
                        <select class="phone-comm-native-select" name="bookName">
                            ${bookOptions.map(([v, text]) => `<option value="${attr(v)}" ${v === asText(wb.bookName) ? 'selected' : ''}>${esc(text)}</option>`).join('')}
                        </select>
                    </label>
                    <label class="phone-ios-row">
                        <span class="phone-ios-row-label phone-comm-label-with-tip">默认渠道名${buildInlineTipButtonHtml('channelName', '默认渠道名说明')}</span>
                        <input class="phone-ios-inline-input" type="text" name="channelName" maxlength="64" value="${attr(asText(wb.channelName) || 'QQ')}">
                    </label>
                    ${buildInlineTipPanelHtml('channelName')}
                    <div class="phone-ios-row is-block">
                        <span class="phone-ios-field-label">同步时间范围</span>
                        <div class="phone-comm-timewindow-row">
                            <select class="phone-comm-native-select" name="timeWindowMode">
                                <option value="relative" ${twMode === 'relative' ? 'selected' : ''}>近期</option>
                                <option value="all" ${twMode === 'all' ? 'selected' : ''}>全部时间</option>
                            </select>
                            <input class="phone-ios-inline-input phone-comm-num-input" type="number" name="timeWindowValue" min="1" max="999" value="${attr(twValue)}" ${twMode === 'all' ? 'hidden' : ''}>
                            <select class="phone-comm-native-select" name="timeWindowUnit" ${twMode === 'all' ? 'hidden' : ''}>
                                ${WORLDBOOK_TIME_UNITS.map(([u, lb]) => `<option value="${attr(u)}" ${u === twUnit ? 'selected' : ''}>${esc(lb)}</option>`).join('')}
                            </select>
                        </div>
                    </div>
                    <label class="phone-ios-row">
                        <span class="phone-ios-row-label">单会话注入条数上限</span>
                        <input class="phone-ios-inline-input phone-comm-num-input" type="number" name="injectionCount" min="0" max="500" value="${attr(wb.injectionCount ?? 30)}">
                    </label>
                    <label class="phone-ios-row" data-comm-tour="wb-chat-prune">
                        <div class="phone-comm-row-copy">
                            <span class="phone-ios-row-label phone-comm-label-with-tip">聊天记录按正文楼层自动清理${buildInlineTipButtonHtml('chatPrune', '聊天记录自动清理说明')}</span>
                            <span class="phone-comm-row-sub">0 为不限；调小保存后立刻移出世界书旧聊天（手机内完整记录永不删）</span>
                        </div>
                        <input class="phone-ios-inline-input phone-comm-num-input" type="number" name="chatWorldbookMaxTurns" min="0" max="5000" value="${attr(chatMaxTurns)}">
                    </label>
                    ${buildInlineTipPanelHtml('chatPrune')}
                    <label class="phone-ios-row phone-comm-select-row">
                        <span class="phone-ios-row-label">触发方式</span>
                        <select class="phone-comm-native-select" name="light">
                            <option value="blue" ${light === 'blue' ? 'selected' : ''}>蓝灯（常驻）</option>
                            <option value="green" ${light === 'green' ? 'selected' : ''}>绿灯（关键词）</option>
                        </select>
                    </label>
                    <label class="phone-ios-row">
                        <span class="phone-ios-row-label">注入深度</span>
                        <input class="phone-ios-inline-input phone-comm-num-input" type="number" name="depth" min="0" max="9999" value="${attr(wb.depth ?? 999)}">
                    </label>
                    <label class="phone-ios-row is-block" data-comm-wb-keywords="1" ${light === 'green' ? '' : 'hidden'}>
                        <span class="phone-ios-field-label">绿灯关键词（顿号或逗号分隔）</span>
                        <input class="phone-ios-field" type="text" name="keywords" value="${attr(asArray(wb.keywords).join('、'))}" placeholder="例如：手机、微信、聊天">
                    </label>
                </section>

                <h2 class="phone-ios-group-header">${t('社交动态同步到世界书')}</h2>
                <section class="phone-ios-group">
                    ${makeSwitchRow({
                        id: 'yuzi-comm-feed-wb-enabled',
                        label: '动态反写世界书',
                        desc: '单条目精简同步朋友圈 / LINE VOOM / WhatsApp 动态与评论',
                        checked: ux.socialFeedSyncWorldbook === true,
                        dataAttr: 'name="socialFeedSyncWorldbook"',
                    })}
                    <label class="phone-ios-row">
                        <span class="phone-ios-row-label">动态最多保留条数</span>
                        <input class="phone-ios-inline-input phone-comm-num-input" type="number" name="socialFeedMaxCount" min="1" max="200" value="${attr(ux.socialFeedMaxCount)}">
                    </label>
                    <label class="phone-ios-row">
                        <div class="phone-comm-row-copy">
                            <span class="phone-ios-row-label phone-comm-label-with-tip">动态按正文楼层自动清理${buildInlineTipButtonHtml('feedPrune', '动态自动清理说明')}</span>
                            <span class="phone-comm-row-sub">默认 20 轮（0 为不按轮数清理），调小保存后立刻清理</span>
                        </div>
                        <input class="phone-ios-inline-input phone-comm-num-input" type="number" name="socialFeedMaxTurns" min="0" max="5000" value="${attr(ux.socialFeedMaxTurns)}">
                    </label>
                    ${buildInlineTipPanelHtml('feedPrune')}
                </section>

                <h2 class="phone-ios-group-header">${t('手机实时状态与防全知隔离')}</h2>
                <section class="phone-ios-group" data-comm-tour="wb-live-status">
                    ${makeSwitchRow({
                        id: 'yuzi-comm-live-wb-enabled',
                        label: '启用实时状态与防全知规则',
                        desc: '蓝灯常驻防读心与防抢戏铁律，并精准标注已读/未读分界线与刚震动/已读未回',
                        checked: ux.liveStatusWorldbookEnabled === true,
                        dataAttr: 'name="liveStatusWorldbookEnabled"',
                        tipKey: 'liveStatusWb',
                    })}
                    <label class="phone-ios-row">
                        <div class="phone-comm-row-copy">
                            <span class="phone-ios-row-label phone-comm-label-with-tip">静默状态保留轮数${buildInlineTipButtonHtml('liveStatusQuietTurns', '静默状态保留轮数说明')}</span>
                            <span class="phone-comm-row-sub">新震动仅到达当轮亮 1 次，之后静默保留该回合数后自动移出总览</span>
                        </div>
                        <input class="phone-ios-inline-input phone-comm-num-input" type="number" name="liveStatusQuietTurns" min="1" max="20" value="${attr(ux.liveStatusQuietTurns ?? 3)}">
                    </label>
                    ${buildInlineTipPanelHtml('liveStatusQuietTurns')}
                </section>

                <div class="phone-comm-actions">
                    <button type="submit" class="phone-settings-btn phone-settings-btn-primary phone-comm-save-btn" data-comm-wb-save="1">保存并立即生效</button>
                </div>
            </form>
        `;

        container.innerHTML = buildSettingsPageFrame({
            title: t('世界书同步与清理'),
            bodyClass: 'phone-app-body phone-settings-scroll phone-ios-grouped-page',
            bodyHtml,
        });

        add(container.querySelector('.phone-nav-back'), 'click', () => {
            state.mode = 'comm';
            render();
        });

        bindInlineTipToggles(container, add);

        const form = container.querySelector('[data-comm-wb-form]');
        const twModeEl = form?.elements?.timeWindowMode;
        const twValEl = form?.elements?.timeWindowValue;
        const twUnitEl = form?.elements?.timeWindowUnit;
        const lightEl = form?.elements?.light;
        const kwRow = container.querySelector('[data-comm-wb-keywords]');

        add(twModeEl, 'change', () => {
            const isAll = twModeEl.value === 'all';
            if (twValEl) twValEl.hidden = isAll;
            if (twUnitEl) twUnitEl.hidden = isAll;
        });
        add(lightEl, 'change', () => {
            if (kwRow) kwRow.hidden = lightEl.value !== 'green';
        });

        add(form, 'submit', async (e) => {
            e.preventDefault();
            const saveBtn = container.querySelector('[data-comm-wb-save]');
            if (saveBtn) {
                saveBtn.disabled = true;
                saveBtn.textContent = '保存并清理中…';
            }
            try {
                const nextChatMaxTurns = clampInt(form.elements.chatWorldbookMaxTurns.value, 0, 0, 5000);
                const nextUx = updateGlobalUxSettings({
                    chatWorldbookMaxTurns: nextChatMaxTurns,
                    socialFeedSyncWorldbook: form.elements.socialFeedSyncWorldbook.checked === true,
                    socialFeedMaxCount: clampInt(form.elements.socialFeedMaxCount.value, 30, 1, 200),
                    socialFeedMaxTurns: clampInt(form.elements.socialFeedMaxTurns.value, 20, 0, 5000),
                    liveStatusWorldbookEnabled: form.elements.liveStatusWorldbookEnabled?.checked === true,
                    liveStatusQuietTurns: clampInt(form.elements.liveStatusQuietTurns?.value, 3, 1, 20),
                });
                const nextWb = {
                    enabled: form.elements.chatEnabled.checked === true,
                    bookName: asText(form.elements.bookName.value, 256),
                    channelName: asText(form.elements.channelName.value, 64) || 'QQ',
                    timeWindow: form.elements.timeWindowMode.value === 'all'
                        ? { mode: 'all' }
                        : {
                            mode: 'relative',
                            value: clampInt(form.elements.timeWindowValue.value, 1, 1, 999),
                            unit: ['hour', 'day', 'month', 'year'].includes(form.elements.timeWindowUnit.value)
                                ? form.elements.timeWindowUnit.value
                                : 'month',
                        },
                    injectionCount: clampInt(form.elements.injectionCount.value, 30, 0, 500),
                    maxStoryTurns: nextChatMaxTurns,
                    light: form.elements.light.value === 'green' ? 'green' : 'blue',
                    depth: clampInt(form.elements.depth.value, 999, 0, 9999),
                    keywords: splitKeywords(form.elements.keywords.value),
                };
                const res = await facade?.intent?.updateGlobalSettings?.({
                    ...(snap.scopeId ? { scopeId: snap.scopeId } : {}),
                    settings: { worldbook: nextWb },
                });
                await syncSocialFeedWorldbookNow(snap.scopeId || '__default_scope__', facade);
                if (typeof facade?.intent?.syncLiveStatusWorldbook === 'function') {
                    await facade.intent.syncLiveStatusWorldbook({ reconcileConversations: true }).catch(() => {});
                }
                if (res && !res.ok) {
                    toast(res.error?.message || '世界书同步保存失败', true);
                } else {
                    const prunedTip = nextChatMaxTurns > 0 || nextUx.socialFeedMaxTurns > 0
                        ? '设置已保存，世界书已立即按楼层清理同步'
                        : '世界书同步设置已保存并立即生效';
                    toast(prunedTip);
                }
            } finally {
                if (!disposed && saveBtn?.isConnected) {
                    saveBtn.disabled = false;
                    saveBtn.textContent = '保存并立即生效';
                }
            }
        });
    };

    return {
        mount() { disposed = false; void mountOrUpdate(); },
        update() { void mountOrUpdate(); },
        dispose() { disposed = true; },
    };
}

// =========================================================================
// 5. 子页四：图片与表情资料库（五端共用）
// =========================================================================
const MEDIA_LIBRARIES = Object.freeze([
    { library: 'avatar', title: '头像库', sticker: false },
    { library: 'profile-background', title: '资料 / 朋友圈封面', sticker: false },
    { library: 'chat-background', title: '聊天背景库', sticker: false },
    { library: 'avatar-frame', title: '头像框', sticker: false },
    { library: 'bubble', title: '聊天气泡', sticker: false },
    { library: 'sticker', title: '表情仓库', sticker: true },
]);

export function createCommMediaLibraryPage(ctx) {
    const { container, state, render, pageRuntime } = ctx;
    let disposed = false;
    let selectionMode = false;
    const selectedAssets = new Set();
    const selectedStickers = new Set();
    const activeMediaLeases = [];
    const activeStickerLeases = [];

    const releaseAllLeases = (facade) => {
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
        const facade = ctx.facade || getQQV2Facade();
        releaseAllLeases(facade);
        const results = await Promise.all(MEDIA_LIBRARIES.map(({ library, sticker }) => (
            Promise.resolve()
                .then(() => (sticker ? facade?.query?.stickers?.() : facade?.query?.imageLibrary?.({ library })))
                .catch(() => null)
        )));
        if (disposed) return;

        const { add, toast } = bindPageEvents(pageRuntime, container);
        const sections = MEDIA_LIBRARIES.map((item, idx) => ({
            ...item,
            items: results[idx]?.ok
                ? asArray(item.sticker ? results[idx].stickers : results[idx].assets)
                : [],
        }));

        const selectedTotal = selectedAssets.size + selectedStickers.size;
        const rightActionHtml = `
            <div class="phone-comm-lib-nav-actions">
                <button type="button" class="phone-comm-nav-pill" data-comm-lib-pack="1" title="导入/导出资料包">导入/导出</button>
                <button type="button" class="phone-comm-nav-pill${selectionMode ? ' is-danger' : ''}" data-comm-lib-delete-mode="1">${selectionMode ? (selectedTotal ? `删(${selectedTotal})` : '取消') : '管理'}</button>
            </div>
        `;

        const bodyHtml = `
            ${selectionMode ? `<div class="phone-comm-lib-sel-bar"><span>已选择 ${selectedTotal} 项</span><button type="button" class="phone-comm-nav-pill" data-comm-lib-sel-done="1">完成</button></div>` : ''}
            ${sections.map((sec) => `
                <h2 class="phone-ios-group-header">${esc(sec.title)}（${sec.items.length}）</h2>
                <section class="phone-ios-group phone-comm-lib-card">
                    <div class="phone-comm-lib-grid">
                        ${sec.items.map((item) => {
                            const id = asText(sec.sticker ? item.stickerId : item.assetId);
                            const isSel = sec.sticker ? selectedStickers.has(id) : selectedAssets.has(id);
                            const desc = sec.sticker ? asText(item.description) : '';
                            return `
                                <button type="button" class="phone-comm-lib-cell${isSel ? ' is-selected' : ''}" data-comm-lib-item="${attr(id)}" data-comm-lib-kind="${sec.sticker ? 'sticker' : 'asset'}" title="${attr(desc || sec.title)}">
                                    <span class="phone-comm-lib-thumb" data-comm-thumb-id="${attr(id)}" data-comm-thumb-kind="${sec.sticker ? 'sticker' : 'asset'}">${esc(desc ? desc.slice(0, 8) : '…')}</span>
                                    ${selectionMode ? `<span class="phone-comm-lib-check">${isSel ? '✓' : ''}</span>` : ''}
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
            <p class="phone-ios-group-footer">此处素材由 QQ / 微信 / LINE / WhatsApp / KakaoTalk 共同调用，单张不超过 8 MB。</p>
        `;

        container.innerHTML = buildSettingsPageFrame({
            title: t('图片与表情资料库'),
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

        // Load thumbnails lazily in small batches
        const thumbs = [...container.querySelectorAll('[data-comm-thumb-id]')];
        void (async () => {
            for (const thumb of thumbs) {
                if (disposed || !thumb.isConnected) return;
                const id = asText(thumb.dataset.commThumbId);
                const isSticker = thumb.dataset.commThumbKind === 'sticker';
                try {
                    const res = isSticker
                        ? await facade?.query?.stickerRender?.({ stickerId: id })
                        : await facade?.query?.mediaRender?.({ assetId: id });
                    if (disposed || !thumb.isConnected) {
                        if (res?.render?.leaseId) {
                            if (isSticker) void facade?.intent?.releaseStickerRender?.({ leaseId: res.render.leaseId });
                            else void facade?.intent?.releaseMediaRender?.({ leaseId: res.render.leaseId });
                        }
                        return;
                    }
                    if (res?.ok && res?.render?.url) {
                        if (res.render.leaseId) {
                            (isSticker ? activeStickerLeases : activeMediaLeases).push(res.render.leaseId);
                        }
                        const img = document.createElement('img');
                        img.src = res.render.url;
                        img.alt = '';
                        img.decoding = 'async';
                        thumb.replaceChildren(img);
                    }
                } catch { /* ignore broken preview thumb */ }
            }
        })();

        // Selection toggle & deletion
        add(container.querySelector('[data-comm-lib-sel-done]'), 'click', () => {
            selectionMode = false;
            selectedAssets.clear();
            selectedStickers.clear();
            void mountOrUpdate();
        });

        add(container.querySelector('[data-comm-lib-delete-mode]'), 'click', async () => {
            if (!selectionMode) {
                selectionMode = true;
                void mountOrUpdate();
                return;
            }
            const total = selectedAssets.size + selectedStickers.size;
            if (!total) {
                selectionMode = false;
                void mountOrUpdate();
                return;
            }
            const confirmed = await showConfirmDialog({
                title: '删除所选素材',
                message: `确定删除已选的 ${total} 项素材？五端正在引用该素材的位置将自动恢复默认。`,
                confirmText: '删除',
                danger: true,
                runtime: pageRuntime,
            });
            if (!confirmed || disposed) return;
            if (selectedAssets.size > 0) {
                await facade?.intent?.deleteImageLibraryAssets?.({ assetIds: [...selectedAssets] });
            }
            if (selectedStickers.size > 0) {
                await facade?.intent?.deleteStickers?.({ stickerIds: [...selectedStickers] });
            }
            selectedAssets.clear();
            selectedStickers.clear();
            selectionMode = false;
            toast(`已删除 ${total} 项素材`);
            void mountOrUpdate();
        });

        container.querySelectorAll('[data-comm-lib-item]').forEach((cell) => {
            add(cell, 'click', () => {
                if (!selectionMode) return;
                const id = asText(cell.dataset.commLibItem);
                const set = cell.dataset.commLibKind === 'sticker' ? selectedStickers : selectedAssets;
                if (set.has(id)) set.delete(id);
                else set.add(id);
                void mountOrUpdate();
            });
        });

        // Upload images / stickers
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
                            close: () => {
                                dialog.dispose();
                                sheet?.close?.();
                            },
                            save: (entries) => facade?.intent?.saveStickers?.({ stickers: entries }),
                            onSaved: () => {
                                toast(`已上传 ${files.length} 个表情`);
                                void mountOrUpdate();
                            },
                        });
                        sheet = showSettingsSheet({
                            title: '上传表情包',
                            runtime: pageRuntime,
                            onClose: () => dialog.dispose(),
                        });
                        if (sheet?.overlay) {
                            const body = sheet.overlay.querySelector('.phone-ios-sheet-body');
                            const actionsBar = document.createElement('div');
                            actionsBar.className = 'phone-comm-sheet-actions';
                            actionsBar.append(...dialog.actions);
                            body?.append(dialog.content, actionsBar);
                            dialog.focus();
                        }
                        return;
                    }
                    const res = await facade?.intent?.saveImageLibraryAssets?.({
                        assets: files.map(({ file }) => ({
                            library,
                            blob: file,
                            mimeType: file.type || 'image/png',
                        })),
                    });
                    if (!res?.ok) {
                        toast(res?.error?.message || '图片上传失败', true);
                        return;
                    }
                    toast(`已上传 ${files.length} 张素材`);
                    void mountOrUpdate();
                }, {
                    multiple: true,
                    maxSizeMB: 8,
                    onError: (msg) => toast(msg || '图片读取失败', true),
                });
            });
        });

        // Export / import pack
        add(container.querySelector('[data-comm-lib-pack]'), 'click', () => {
            showSettingsActionSheet({
                title: '图片与表情资料包',
                runtime: pageRuntime,
                actions: [
                    {
                        label: '导出图片资料包（JSON）',
                        onSelect: async () => {
                            const res = await facade?.query?.imageLibraryPack?.();
                            if (!res?.ok || !res.pack) {
                                toast(res?.error?.message || '导出失败', true);
                                return;
                            }
                            downloadImageLibraryPack(res.pack);
                            toast('已导出图片与表情资料包');
                        },
                    },
                    {
                        label: '导入图片资料包（追加合并）',
                        onSelect: () => {
                            pickImageLibraryPackFile(async (source) => {
                                if (!source || disposed) return;
                                const res = await facade?.intent?.importImageLibraryPack?.({ source });
                                if (!res?.ok) {
                                    toast(res?.error?.message || '导入失败', true);
                                    return;
                                }
                                const imp = asObject(res.imported);
                                toast(`已导入：头像 ${imp.avatars || 0}、封面 ${imp.profileBackgrounds || 0}、背景 ${imp.chatBackgrounds || 0}、表情 ${imp.stickers || 0}`);
                                void mountOrUpdate();
                            }, {
                                onError: (msg) => toast(msg || '读取资料包失败', true),
                            });
                        },
                    },
                ],
            });
        });

        bindSettingsGroupedControls(container);
    };

    return {
        mount() { disposed = false; void mountOrUpdate(); },
        update() { void mountOrUpdate(); },
        dispose() {
            disposed = true;
            releaseAllLeases(ctx.facade || getQQV2Facade());
        },
    };
}
