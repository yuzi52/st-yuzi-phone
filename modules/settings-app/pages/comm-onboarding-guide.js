import { escapeHtml as esc, escapeHtmlAttr as attr } from '../../utils/dom-escape.js';
import { MESSAGING_PLATFORMS } from '../../qq-v2/platforms.js';
import { updateGlobalUxSettings } from '../../qq-v2/ui/client-store.js';
import { syncSocialFeedWorldbookNow } from '../../qq-v2/ui/social-feed.js';
import { getPhoneTemporaryLayerHost } from '../../phone-core/shell-temporary-layer-host.js';

const ALL_PLATFORM_IDS = Object.freeze(MESSAGING_PLATFORMS.map((item) => item.id));

/**
 * 通讯与社交各关键字段的按需「?」白话说明字典。
 */
export const COMM_FIELD_TIPS = Object.freeze({
    pacing: '关闭＝发完立刻秒回；开启＝角色按人设判断在线/离线：在线会像真人一样短暂延迟并逐条输入；忙碌离线时会延后 1～2 轮正文再看手机（期间连发消息或戳/拍静默不吵醒，只有发起语音/视频通话才会响铃尝试叫醒）。',
    socialFeed: '控制微信朋友圈 / LINE VOOM / WhatsApp 动态的整体开关。关闭后动态页停用、0 Token 消耗；开启后，配图也只在你手动点击 ✨ 按钮时才调用生图，不会后台偷跑额度。',
    proactiveTrigger: '「每轮概率」每推进 1 轮正文都按百分比抽奖，告别前几轮干等装死；「轮次区间」则在最小～最大轮数之间随机抽间隔（两格填同一个数＝固定每 N 轮）。',
    proactivePlatforms: '只勾选你当前角色卡会用到的软件（比如日本卡只开 LINE + 微信）。未勾选的软件根本不会打包进主动请求，既防 AI 串台又能直接省 Token。',
    channelName: '微信 / LINE / WhatsApp / KakaoTalk 会自动按真实软件名写入世界书；这里仅用于修改 QQ（及旧存档记录）在世界书里的叫法，例如玩修仙/赛博卡时可改成“传音玉简”或“终端通讯”。',
    chatPrune: '用于控制世界书长度、省 Token。例如填 25 表示世界书只保留近 25 轮正文的聊天记录，调小保存后会立刻清理旧条目；手机 App 里的完整聊天记录永久保留，绝不会被删。',
    feedPrune: '只影响反写到世界书里的社交动态条目。例如填 20 表示超出 20 轮正文后自动移出世界书，调小保存立刻清理；手机朋友圈 / VOOM 里已发布的动态本身不会丢失。',
    dndMuted: '开启后：五端提示音立刻静音，且手机实时状态世界书会彻底屏蔽「新震动」，让正文 100% 专注主线不被打扰（防全知信息隔离和未读分界线仍正常生效）。',
    notificationSound: '默认关闭。开启后，收到非免打扰的主动消息时，使用 WebAudio 合成各软件专属的极轻短提示音（0 网络消耗）；开启勿扰静音时自动静音。',
    liveStatusWb: '蓝灯常驻 1 条总览（五端共用，含防全知信息隔离与防抢戏铁律），并在单会话世界书内标注精确「已读 / 未读分界线」及平台已读回执，让正文更活又不串台读心。',
    liveStatusQuietTurns: '新消息到达当轮仅亮 1 次「新震动」，下一轮自动降级为「静默未读」并在设定的回合数内保留，超时自动清出总览省 Token（单会话的已读/未读分界线会一直守到你点开）。',
    liveChatWindow: '同一轮正文内，对方刚在线回复、刚挂断通话或刚发完主动消息后，在设定的现实分钟数内继续聊天不会无征兆突然失联；正文推进新一轮或超时后自动恢复冷启动离线判定。填 0 代表关闭此保护。',
});

/**
 * 3 套一键推荐场景配置（在聚光灯教程最后一步可直接点选套用）。
 */
export const COMM_RECOMMENDED_PRESETS = Object.freeze([
    Object.freeze({
        id: 'lite',
        icon: '🍃',
        badge: '省 Token',
        name: '轻量省钱流',
        desc: '经典秒回 · 关动态 · 每轮 20% 主动 · 聊天世界书保留近 15 轮',
        uxPatch: Object.freeze({
            pacingEnabled: false,
            socialFeedEnabled: false,
            socialFeedSyncWorldbook: false,
            liveStatusWorldbookEnabled: false,
            chatWorldbookMaxTurns: 15,
            socialFeedMaxTurns: 15,
        }),
        proactivePatch: Object.freeze({
            enabled: true,
            triggerMode: 'probability',
            probabilityPercent: 20,
            everyTurns: 4,
            minTurns: 3,
            maxTurns: 5,
            kindMode: 'random',
            privateWeight: 50,
        }),
        worldbookMaxStoryTurns: 15,
    }),
    Object.freeze({
        id: 'immersive',
        icon: '✨',
        badge: '推荐',
        name: '拟真沉浸流',
        desc: '拟真在线/离线节奏 · 开动态 · 每轮 25% 主动 · 聊天 25 轮 / 动态 20 轮清理',
        uxPatch: Object.freeze({
            pacingEnabled: true,
            socialFeedEnabled: true,
            liveStatusWorldbookEnabled: true,
            liveStatusQuietTurns: 3,
            chatWorldbookMaxTurns: 25,
            socialFeedMaxTurns: 20,
        }),
        proactivePatch: Object.freeze({
            enabled: true,
            triggerMode: 'probability',
            probabilityPercent: 25,
            everyTurns: 3,
            minTurns: 2,
            maxTurns: 4,
            kindMode: 'random',
            privateWeight: 50,
        }),
        worldbookMaxStoryTurns: 25,
    }),
    Object.freeze({
        id: 'clingy',
        icon: '⚡',
        badge: '高互动',
        name: '高频粘人流',
        desc: '拟真节奏 · 开动态 · 每 1～2 轮高频主动 · 聊天 30 轮 / 动态 25 轮清理',
        uxPatch: Object.freeze({
            pacingEnabled: true,
            socialFeedEnabled: true,
            liveStatusWorldbookEnabled: true,
            liveStatusQuietTurns: 4,
            chatWorldbookMaxTurns: 30,
            socialFeedMaxTurns: 25,
        }),
        proactivePatch: Object.freeze({
            enabled: true,
            triggerMode: 'interval',
            probabilityPercent: 45,
            everyTurns: 1,
            minTurns: 1,
            maxTurns: 2,
            kindMode: 'random',
            privateWeight: 60,
        }),
        worldbookMaxStoryTurns: 30,
    }),
]);

/**
 * 10 步实景聚光灯框选教程步骤定义（自动切页 + 自动滚入视野 + 真实高亮框选控件）。
 */
export const COMM_TOUR_STEPS = Object.freeze([
    Object.freeze({
        id: 'hub-pacing',
        mode: 'comm',
        selector: '[data-comm-tour="hub-pacing"]',
        badge: '总开关 · 回复手感',
        title: '拟真在线与回复节奏（含热聊防失联）',
        body: '关＝经典秒回；开＝角色按人设判断在线/忙碌离线，并在下方展开「热聊防失联时长」（默认 10 分钟可调，同轮正文内正在热聊或刚挂电话不会突然失联）。离线时发消息/戳一戳静默不吵醒，仅语音/视频通话响铃尝试叫醒。',
        interactiveHint: '框内开关可直接点击体验',
        padding: 4,
    }),
    Object.freeze({
        id: 'hub-social-feed',
        mode: 'comm',
        selector: '[data-comm-tour="hub-social-feed"]',
        badge: '总开关 · 动态省流',
        title: '社交动态（朋友圈 / VOOM / 动态）',
        body: '统一控制微信朋友圈、LINE VOOM 与 WhatsApp 动态。不需要时关掉就是 0 Token 消耗；开启后配图只在手动点 ✨ 时才生图，且动态卡片支持一键「👁 给正文看」。',
        padding: 4,
    }),
    Object.freeze({
        id: 'hub-dnd-sound',
        mode: 'comm',
        selector: '[data-comm-tour="hub-dnd-sound"]',
        badge: '沉浸体验 · 勿扰与轻音效',
        title: '勿扰静音 & 五端轻提示音',
        body: '想专注跑主线剧情？打开「勿扰静音模式」即可屏蔽所有震动描写与提示音（仍保留防全知隔离）；下方「五端轻提示音」默认关闭，点「试听」可体验 QQ/微信/LINE/WA/KT 各自专属音效。',
        interactiveHint: '框内开关可直接切换',
        padding: 4,
    }),
    Object.freeze({
        id: 'ai-api-preset',
        mode: 'comm_ai_context',
        selector: '[data-comm-tour="ai-api-preset"]',
        badge: '必做一步 · 五端共用',
        title: 'AI 接口与提示词预设',
        body: 'QQ、微信、LINE、WhatsApp、KakaoTalk 共用这里的接口。如果发消息没反应，第一步就是来这里确认选好 API 预设！',
        interactiveHint: '可直接在框内下拉切换',
        padding: 4,
    }),
    Object.freeze({
        id: 'proactive-trigger',
        mode: 'comm_proactive',
        selector: '[data-comm-tour="proactive-trigger"]',
        fallbackSelector: '#yuzi-comm-proactive-enabled',
        revealProactiveDetails: true,
        badge: '主动消息 · 频率节奏',
        title: '触发方式（二选一）',
        body: '「每轮概率」每轮正文都有机会收到角色主动消息，告别前几轮干等；「轮次区间」按 2～4 轮随机间隔触发。0 好友开局也会按正文地区自动帮你加新好友！',
        padding: 5,
    }),
    Object.freeze({
        id: 'proactive-platforms',
        mode: 'comm_proactive',
        selector: '[data-comm-tour="proactive-platforms"]',
        revealProactiveDetails: true,
        badge: '主动消息 · 按地区省流',
        title: '参与主动消息的软件（可直接勾选）',
        body: '按当前角色卡地区挑着用：中国日常选微信、日本选 LINE、韩国选 KakaoTalk、欧美选 WhatsApp。关掉的软件不入池省 Token，拉群也严格限制同软件且彼此相识的好友，绝不跨次元乱拉。',
        interactiveHint: '框内 5 个软件开关现在就能直接勾选',
        padding: 5,
    }),
    Object.freeze({
        id: 'wb-chat-prune',
        mode: 'comm_worldbook',
        selector: '[data-comm-tour="wb-chat-prune"]',
        badge: '世界书 · 省 Token 秘诀',
        title: '自动清理只清世界书，永不删手机记录',
        body: '调小这里（或下方动态保留楼层）点保存，会立刻把旧条目移出世界书省 Token——但手机 App 里的完整聊天记录与朋友圈永远保留！',
        padding: 4,
    }),
    Object.freeze({
        id: 'wb-live-status',
        mode: 'comm_worldbook',
        selector: '[data-comm-tour="wb-live-status"]',
        badge: '强沉浸 · 正文与手机联动',
        title: '手机实时状态与防全知隔离',
        body: '开启后蓝灯常驻 1 条总览（防在场角色读心 + 严禁抢戏 + 新消息仅震动 1 轮后自动降级静默），并在聊天条目内精准标出「已读 / 未读分界线」与 LINE/WA/KT 已读回执！',
        padding: 5,
    }),
    Object.freeze({
        id: 'hub-media-and-apps',
        mode: 'comm',
        selector: '[data-comm-entry="comm_media_library"]',
        badge: '5 个聊天 App 隐藏玩法',
        title: '共用素材库 & 「把手机递给对面看」',
        body: '聊天里长按/右键任意消息点「给正文看 / 多选给正文」，或朋友圈点「👁 给正文看」，就会安全追加到酒馆输入框（绝不覆盖草稿）让当面角色亲眼看到屏幕！此外还支持按软件独立换头像封面、TTS、按需 AI 生图和全屏通话。',
        padding: 4,
    }),
    Object.freeze({
        id: 'finish-presets',
        mode: 'comm',
        selector: '.phone-comm-nav-pill[data-comm-open-guide]',
        badge: '完成 · 一键起飞',
        title: '随时从右上角「指南」重看，先选套方案？',
        body: '点击下面任意推荐方案立刻生效（拟真沉浸流已默认连开实时状态与防全知隔离，且自动保留你勾选的参与软件和已有接口）：',
        showPresets: true,
        padding: 5,
    }),
]);

export function buildInlineTipButtonHtml(tipKey, ariaLabel = '查看说明') {
    if (!COMM_FIELD_TIPS[tipKey]) return '';
    return `<button type="button" class="phone-comm-help-btn" data-comm-tip-trigger="${attr(tipKey)}" aria-expanded="false" aria-label="${attr(ariaLabel)}" title="点击查看说明">?</button>`;
}

export function buildInlineTipPanelHtml(tipKey) {
    const text = COMM_FIELD_TIPS[tipKey];
    if (!text) return '';
    return `<div class="phone-comm-tip-panel" data-comm-tip-panel="${attr(tipKey)}" hidden>${esc(text)}</div>`;
}

export function bindInlineTipToggles(root, add) {
    if (!root) return;
    root.querySelectorAll('[data-comm-tip-trigger]').forEach((btn) => {
        add(btn, 'click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            const key = btn.dataset.commTipTrigger;
            const panel = root.querySelector(`[data-comm-tip-panel="${key}"]`);
            if (!panel) return;
            const nextOpen = panel.hidden;
            panel.hidden = !nextOpen;
            btn.classList.toggle('is-active', nextOpen);
            btn.setAttribute('aria-expanded', String(nextOpen));
        });
    });
}

function normalizeSelectedPlatforms(list) {
    const valid = Array.isArray(list)
        ? list.filter((id) => ALL_PLATFORM_IDS.includes(id))
        : [...ALL_PLATFORM_IDS];
    return [...new Set(valid)];
}

/**
 * 套用一套推荐场景方案（同时保留用户当前已勾选的参与软件与已有 API / 世界书目标）。
 */
export async function applyCommRecommendedPreset({
    presetId,
    enabledPlatforms,
    facade,
    scopeId = '',
} = {}) {
    const preset = COMM_RECOMMENDED_PRESETS.find((item) => item.id === presetId);
    if (!preset) return { ok: false, error: '未知推荐方案' };
    let platforms = Array.isArray(enabledPlatforms) ? normalizeSelectedPlatforms(enabledPlatforms) : null;
    if (!platforms) {
        try {
            const boot = await facade?.query?.bootstrap?.();
            const current = boot?.globalSettings?.proactive?.enabledPlatforms;
            platforms = Array.isArray(current) ? normalizeSelectedPlatforms(current) : [...ALL_PLATFORM_IDS];
        } catch {
            platforms = [...ALL_PLATFORM_IDS];
        }
    }
    updateGlobalUxSettings({
        ...preset.uxPatch,
        commGuideDismissed: true,
    });
    const res = await facade?.intent?.updateGlobalSettings?.({
        ...(scopeId ? { scopeId } : {}),
        settings: {
            proactive: {
                ...preset.proactivePatch,
                enabledPlatforms: platforms,
            },
            worldbook: {
                maxStoryTurns: preset.worldbookMaxStoryTurns,
            },
        },
    });
    if (res && !res.ok) {
        return { ok: false, error: res.error?.message || '应用方案失败' };
    }
    if (scopeId) {
        try {
            await syncSocialFeedWorldbookNow(scopeId, facade);
        } catch { /* non-blocking */ }
    }
    if (typeof facade?.intent?.syncLiveStatusWorldbook === 'function') {
        try {
            await facade.intent.syncLiveStatusWorldbook({ reconcileConversations: true });
        } catch { /* non-blocking */ }
    }
    return { ok: true, preset };
}

let activeTourCleanup = null;

export function stopActiveCommSpotlightTour() {
    if (typeof activeTourCleanup === 'function') {
        const fn = activeTourCleanup;
        activeTourCleanup = null;
        fn();
    }
}

function resolveTourHost(container) {
    const shellHost = getPhoneTemporaryLayerHost();
    if (shellHost && shellHost.parentElement?.contains(container)) {
        return { host: shellHost, searchRoot: shellHost.parentElement };
    }
    const screenHost = container?.closest?.('.phone-screen')
        || container?.closest?.('#yuzi-phone-standalone')
        || container
        || document.body;
    return { host: screenHost, searchRoot: screenHost };
}

function waitForTargetElement(searchRoot, step, isAlive) {
    return new Promise((resolve) => {
        const deadline = Date.now() + 2400;
        const tick = () => {
            if (!isAlive()) { resolve(null); return; }
            if (step.revealProactiveDetails) {
                const details = searchRoot.querySelector('[data-comm-proactive-details]');
                if (details && details.hidden) {
                    details.hidden = false;
                    details.dataset.commTourTempShown = '1';
                }
            }
            const el = searchRoot.querySelector(step.selector)
                || (step.fallbackSelector ? searchRoot.querySelector(step.fallbackSelector) : null);
            if (el) {
                const rect = el.getBoundingClientRect();
                if (rect.width > 0 && rect.height > 0) {
                    resolve(el);
                    return;
                }
            }
            if (Date.now() >= deadline) {
                resolve(el || null);
                return;
            }
            requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    });
}

function restoreTempRevealedDetails(searchRoot) {
    const details = searchRoot?.querySelector?.('[data-comm-proactive-details][data-comm-tour-temp-shown="1"]');
    if (!details) return;
    delete details.dataset.commTourTempShown;
    const enabledInput = searchRoot.querySelector('#yuzi-comm-proactive-enabled');
    if (enabledInput && !enabledInput.checked) {
        details.hidden = true;
    }
}

/**
 * 启动「通讯与社交」实景聚光灯框选式新手教程：
 * - 四周半透明暗幕 + 聚光灯高亮框精准框住当前讲解的真实按钮/控件；
 * - 框内保持可交互（玩家可直接顺手拨动开关/选软件），框外拦截误触；
 * - 自动在主菜单与各子页间平滑切换并自动滚动目标进视野；
 * - 最后一步框住右上角「指南」按钮并附带 3 套一键推荐方案。
 */
export function openCommOnboardingGuide({
    container,
    state = null,
    render = null,
    facade,
    scopeId = '',
    hasApiPreset = false,
    onOpenAiSettings = null,
    onCompleted = null,
    toast = null,
} = {}) {
    stopActiveCommSpotlightTour();

    const { host, searchRoot } = resolveTourHost(container);
    if (!host) return null;

    let stepIndex = 0;
    let alive = true;
    let saving = false;
    let appliedPresetId = '';
    let currentTarget = null;
    let rafReposition = null;

    const root = document.createElement('div');
    root.className = 'phone-comm-tour-layer';
    root.setAttribute('data-comm-guide-modal', '1');
    root.setAttribute('data-comm-tour-active', '1');
    root.innerHTML = `
        <div class="phone-comm-tour-scrim is-top" data-tour-scrim="top"></div>
        <div class="phone-comm-tour-scrim is-bottom" data-tour-scrim="bottom"></div>
        <div class="phone-comm-tour-scrim is-left" data-tour-scrim="left"></div>
        <div class="phone-comm-tour-scrim is-right" data-tour-scrim="right"></div>
        <div class="phone-comm-tour-frame" data-comm-tour-frame="1" aria-hidden="true"></div>
        <div class="phone-comm-tour-card" role="dialog" aria-modal="true" aria-label="通讯与社交新手教程" data-comm-tour-card="1">
            <div class="phone-comm-tour-arrow" data-comm-tour-arrow="1" aria-hidden="true"></div>
            <div class="phone-comm-tour-card-inner" data-comm-tour-card-inner="1"></div>
        </div>
    `;
    host.append(root);

    const scrimTop = root.querySelector('[data-tour-scrim="top"]');
    const scrimBottom = root.querySelector('[data-tour-scrim="bottom"]');
    const scrimLeft = root.querySelector('[data-tour-scrim="left"]');
    const scrimRight = root.querySelector('[data-tour-scrim="right"]');
    const frameEl = root.querySelector('[data-comm-tour-frame]');
    const cardEl = root.querySelector('[data-comm-tour-card]');
    const arrowEl = root.querySelector('[data-comm-tour-arrow]');
    const cardInner = root.querySelector('[data-comm-tour-card-inner]');

    const close = (markDismissed = true, runCompleted = true) => {
        if (!alive) return;
        alive = false;
        if (rafReposition) cancelAnimationFrame(rafReposition);
        restoreTempRevealedDetails(searchRoot);
        window.removeEventListener('resize', schedulePosition);
        document.removeEventListener('keydown', onKeyDown, true);
        searchRoot.removeEventListener('scroll', schedulePosition, true);
        root.remove();
        if (activeTourCleanup === cleanupOnly) activeTourCleanup = null;
        if (markDismissed) {
            updateGlobalUxSettings({ commGuideDismissed: true });
        }
        if (runCompleted) {
            onCompleted?.();
        }
    };

    const cleanupOnly = () => close(false, false);
    activeTourCleanup = cleanupOnly;

    const onKeyDown = (event) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close(true, true);
        }
    };
    document.addEventListener('keydown', onKeyDown, true);

    const applyGeometry = () => {
        if (!alive) return;
        const step = COMM_TOUR_STEPS[stepIndex];
        const hostRect = root.getBoundingClientRect();
        const hostW = hostRect.width || 375;
        const hostH = hostRect.height || 760;

        let boxLeft = 12;
        let boxTop = Math.round(hostH * 0.18);
        let boxW = hostW - 24;
        let boxH = 56;
        let hasValidTarget = false;

        if (currentTarget && currentTarget.isConnected) {
            const tr = currentTarget.getBoundingClientRect();
            if (tr.width > 0 && tr.height > 0) {
                const pad = step?.padding ?? 4;
                const rawLeft = tr.left - hostRect.left - pad;
                const rawTop = tr.top - hostRect.top - pad;
                const rawRight = tr.right - hostRect.left + pad;
                const rawBottom = tr.bottom - hostRect.top + pad;
                boxLeft = Math.max(6, Math.min(hostW - 24, rawLeft));
                boxTop = Math.max(6, Math.min(hostH - 24, rawTop));
                boxW = Math.max(24, Math.min(hostW - 6, rawRight) - boxLeft);
                boxH = Math.max(24, Math.min(hostH - 6, rawBottom) - boxTop);
                hasValidTarget = true;
            }
        }

        const boxRight = boxLeft + boxW;
        const boxBottom = boxTop + boxH;

        // 4 surrounding dark scrim panels leaving the highlighted control 100% crisp & interactive
        scrimTop.style.cssText = `top:0;left:0;right:0;height:${Math.max(0, boxTop)}px;`;
        scrimBottom.style.cssText = `top:${Math.min(hostH, boxBottom)}px;left:0;right:0;bottom:0;`;
        scrimLeft.style.cssText = `top:${boxTop}px;left:0;width:${Math.max(0, boxLeft)}px;height:${boxH}px;`;
        scrimRight.style.cssText = `top:${boxTop}px;left:${Math.min(hostW, boxRight)}px;right:0;height:${boxH}px;`;

        frameEl.style.left = `${boxLeft}px`;
        frameEl.style.top = `${boxTop}px`;
        frameEl.style.width = `${boxW}px`;
        frameEl.style.height = `${boxH}px`;
        frameEl.classList.toggle('is-hidden', !hasValidTarget);

        // Anchor tooltip bubble cleanly below or above the spotlight box without clipping
        const margin = 12;
        const gap = 12;
        const cardRect = cardEl.getBoundingClientRect();
        const cardH = Math.max(120, cardRect.height || 180);
        const spaceBelow = hostH - boxBottom - margin;
        const spaceAbove = boxTop - margin;
        const placeBelow = step?.showPresets
            ? true
            : (spaceBelow >= cardH + gap || spaceBelow >= spaceAbove);

        let cardTop;
        if (placeBelow) {
            cardTop = Math.min(hostH - cardH - margin, boxBottom + gap);
            cardEl.dataset.placement = 'below';
        } else {
            cardTop = Math.max(margin, boxTop - cardH - gap);
            cardEl.dataset.placement = 'above';
        }
        cardTop = Math.max(margin, Math.min(hostH - cardH - margin, cardTop));
        cardEl.style.top = `${Math.round(cardTop)}px`;

        // Align pointer arrow horizontally toward spotlight center
        const cardLeft = 12;
        const cardW = Math.max(200, hostW - 24);
        const targetCenterX = boxLeft + boxW / 2;
        const arrowX = Math.max(20, Math.min(cardW - 20, targetCenterX - cardLeft));
        arrowEl.style.left = `${Math.round(arrowX)}px`;
    };

    const schedulePosition = () => {
        if (!alive) return;
        if (rafReposition) cancelAnimationFrame(rafReposition);
        rafReposition = requestAnimationFrame(() => {
            rafReposition = null;
            applyGeometry();
        });
    };

    window.addEventListener('resize', schedulePosition);
    searchRoot.addEventListener('scroll', schedulePosition, true);

    const renderCardContent = () => {
        const step = COMM_TOUR_STEPS[stepIndex];
        const isFirst = stepIndex === 0;
        const isLast = stepIndex === COMM_TOUR_STEPS.length - 1;
        cardInner.innerHTML = `
            <div class="phone-comm-tour-top">
                <span class="phone-comm-tour-step-pill">${stepIndex + 1} / ${COMM_TOUR_STEPS.length} · ${esc(step.badge)}</span>
                <button type="button" class="phone-comm-tour-skip" data-tour-skip="1">${isLast ? '关闭' : '跳过'}</button>
            </div>
            <h3 class="phone-comm-tour-title">${esc(step.title)}</h3>
            <p class="phone-comm-tour-body">${esc(step.body)}</p>
            ${step.interactiveHint ? `<div class="phone-comm-tour-hint">👆 ${esc(step.interactiveHint)}</div>` : ''}
            ${step.showPresets ? `
                <div class="phone-comm-guide-preset-list phone-comm-tour-presets">
                    ${COMM_RECOMMENDED_PRESETS.map((preset) => `
                        <button type="button" class="phone-comm-guide-preset-card${appliedPresetId === preset.id ? ' is-applied' : ''}" data-guide-preset="${attr(preset.id)}" ${saving ? 'disabled' : ''}>
                            <div class="phone-comm-guide-preset-top">
                                <span class="phone-comm-guide-preset-name">${esc(preset.icon)} ${esc(preset.name)}</span>
                                <span class="phone-comm-guide-preset-tag${preset.id === 'immersive' ? ' is-rec' : ''}">${appliedPresetId === preset.id ? '已套用 ✓' : esc(preset.badge)}</span>
                            </div>
                            <p class="phone-comm-guide-preset-desc">${esc(preset.desc)}</p>
                        </button>
                    `).join('')}
                </div>
                ${!hasApiPreset ? `
                    <button type="button" class="phone-comm-guide-api-cta" data-guide-goto-api="1">
                        <span>⚠️ 还没选 AI 接口预设，点此去配好（必做）</span>
                        <span aria-hidden="true">›</span>
                    </button>
                ` : ''}
            ` : ''}
            <div class="phone-comm-tour-actions">
                ${isFirst
                    ? '<button type="button" class="phone-comm-guide-btn is-ghost" data-tour-skip="1">稍后再看</button>'
                    : '<button type="button" class="phone-comm-guide-btn is-ghost" data-tour-prev="1">上一步</button>'}
                ${isLast
                    ? '<button type="button" class="phone-comm-guide-btn is-primary" data-tour-finish="1">保持当前设置并完成</button>'
                    : '<button type="button" class="phone-comm-guide-btn is-primary" data-tour-next="1">下一步</button>'}
            </div>
        `;

        cardInner.querySelectorAll('[data-tour-skip]').forEach((btn) => {
            btn.addEventListener('click', () => close(true, true));
        });
        cardInner.querySelector('[data-tour-prev]')?.addEventListener('click', () => {
            if (stepIndex > 0) {
                stepIndex -= 1;
                void activateCurrentStep();
            }
        });
        cardInner.querySelector('[data-tour-next]')?.addEventListener('click', () => {
            if (stepIndex < COMM_TOUR_STEPS.length - 1) {
                stepIndex += 1;
                void activateCurrentStep();
            }
        });
        cardInner.querySelector('[data-tour-finish]')?.addEventListener('click', () => {
            toast?.('引导已完成，随时可点右上角「指南」重新回看');
            close(true, true);
        });
        cardInner.querySelectorAll('[data-guide-preset]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                if (saving) return;
                const presetId = btn.dataset.guidePreset;
                saving = true;
                renderCardContent();
                schedulePosition();
                try {
                    const res = await applyCommRecommendedPreset({
                        presetId,
                        facade,
                        scopeId,
                    });
                    if (!res.ok) {
                        toast?.(res.error || '应用推荐方案失败', true);
                        saving = false;
                        renderCardContent();
                        schedulePosition();
                        return;
                    }
                    appliedPresetId = presetId;
                    toast?.(`已一键套用「${res.preset.name}」`);
                    if (hasApiPreset) {
                        close(true, true);
                    } else {
                        saving = false;
                        renderCardContent();
                        schedulePosition();
                    }
                } catch (error) {
                    toast?.(error?.message || '应用推荐方案失败', true);
                    saving = false;
                    renderCardContent();
                    schedulePosition();
                }
            });
        });
        cardInner.querySelector('[data-guide-goto-api]')?.addEventListener('click', () => {
            close(true, false);
            onOpenAiSettings?.();
        });
    };

    const activateCurrentStep = async () => {
        if (!alive) return;
        const step = COMM_TOUR_STEPS[stepIndex];
        restoreTempRevealedDetails(searchRoot);
        if (state && typeof render === 'function' && step.mode && state.mode !== step.mode) {
            state.mode = step.mode;
            render();
        }
        renderCardContent();
        const target = await waitForTargetElement(searchRoot, step, () => alive);
        if (!alive) return;
        currentTarget = target;
        if (target && typeof target.scrollIntoView === 'function') {
            try {
                target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
            } catch {
                target.scrollIntoView(false);
            }
        }
        // Double rAF so layout & scroll settle before measuring exact rect
        requestAnimationFrame(() => {
            if (!alive) return;
            applyGeometry();
            root.classList.add('is-visible');
            requestAnimationFrame(() => applyGeometry());
        });
    };

    void activateCurrentStep();
    return { close: () => close(true, true) };
}
