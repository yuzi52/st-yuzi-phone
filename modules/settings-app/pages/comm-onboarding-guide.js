import { escapeHtml as esc, escapeHtmlAttr as attr } from '../../utils/dom-escape.js';
import { MESSAGING_PLATFORMS } from '../../qq-v2/platforms.js';
import { updateGlobalUxSettings } from '../../qq-v2/ui/client-store.js';
import { getPhoneTemporaryLayerHost } from '../../phone-core/shell-temporary-layer-host.js';

const ALL_PLATFORM_IDS = Object.freeze(MESSAGING_PLATFORMS.map(item => item.id));
const deepFreezeList = list => Object.freeze(list.map(item => Object.freeze(item)));

export const COMM_FIELD_TIPS = Object.freeze({
    proactiveInterval: '在最小～最大轮数之间随机抽取下次主动发消息的间隔（如 2～5 轮）；两格填相同数字（如 5～5）即固定每隔该轮数触发。',
    pacing: '关闭＝发完立刻秒回；开启＝角色按人设判断在线/离线：在线会像真人一样短暂延迟并逐条输入；忙碌离线时会延后 1～2 轮正文再看手机（期间连发消息静默不吵醒，微信/LINE/WA/KT 中发起语音或视频通话会响铃尝试叫醒）。',
    proactivePlatforms: '只勾选你当前角色卡会用到的软件（默认仅勾选 QQ；例如日本卡可勾选 LINE + 微信）。未勾选的软件不会打包进主动请求，既防 AI 串台又能直接省 Token。',
    channelName: '微信 / LINE / WhatsApp / KakaoTalk 会自动按真实软件名写入世界书；这里用于修改 QQ（及旧存档记录）在世界书里的叫法，例如玩修仙或赛博卡时可改成“传音玉简”或“终端通讯”。',
    dndMuted: '开启后：五端提示音立刻静音，且手机实时状态世界书会彻底屏蔽「新震动」，让正文 100% 专注主线不被打扰（防全知信息隔离和未读分界线仍正常生效）。',
    notificationSound: '默认关闭。开启后，收到非免打扰的主动消息时，使用 WebAudio 合成各软件专属的极轻短提示音（0 网络消耗）；开启勿扰静音时自动静音。',
    liveStatusWb: '蓝灯常驻 1 条总览（五端共用，含防全知信息隔离与防抢戏铁律），并在单会话世界书内标注精确「已读 / 未读分界线」及平台已读回执，让正文更活又不串台读心。',
    liveStatusQuietTurns: '新消息到达当轮仅亮 1 次「新震动」，下一轮自动降级为「静默未读」并在设定的回合数内保留，超时自动清出总览省 Token（单会话的已读/未读分界线会一直守到你点开）。',
    liveStatusUserChat: '默认关闭（0 记录 0 后台）。开启后，当你在正文间隙里打字或发语音聊天，仅在紧接着的下一轮正文向 AI 客观同步“主角刚使用过手机”及防读心边界，出完正文自动过期，兼容重刷（陪聊助手不计入）。',
    liveChatWindow: '同一轮正文内，对方刚在线回复、刚挂断通话或刚发完主动消息后，在设定的现实分钟数内继续聊天不会无征兆突然失联；正文推进新一轮或超时后自动恢复冷启动离线判定。填 0 代表关闭此保护。',
    socialFeed: '默认关闭，0 后台 0 消耗；开启后解锁微信朋友圈、LINE VOOM、WhatsApp 动态，严格按软件隔离，手动点刷新 / 发动态 / 评论才触发 AI，且同软件私聊 AI 能感知你刚点过的赞和评论。',
    socialFeedWorldbook: '默认关闭；开启后将近期动态汇总成单条世界书供正文参考，并附带防全知规则，避免未看过动态的角色凭空知情。',
    feedMaxCount: '世界书条目中最多保留最近多少条社交动态（默认 30 条），超出的较早动态会自动移出世界书以节省 Token，不影响手机本地浏览记录。',
});

export const COMM_RECOMMENDED_PRESETS = deepFreezeList([
    ['lite', '🍃', '省 Token', '轻量省钱流', '经典秒回 · 关实时状态总览 · 每 5 轮触发主动消息（私聊/群聊 50/50）', [false, false, 3], [5, 50]],
    ['immersive', '✨', '推荐', '拟真沉浸流', '拟真在线/离线节奏 · 开实时状态与防全知隔离（静默 3 轮）· 每 3 轮主动', [true, true, 3], [3, 50]],
    ['clingy', '⚡', '高互动', '高频粘人流', '拟真在线节奏 · 开实时状态与防全知（静默 4 轮）· 每 2 轮高频主动', [true, true, 4], [2, 60]],
].map(([id, icon, badge, name, desc, [pacingEnabled, liveStatusWorldbookEnabled, liveStatusQuietTurns], [everyTurns, privateWeight]]) => ({
    id, icon, badge, name, desc,
    uxPatch: Object.freeze({ pacingEnabled, liveStatusWorldbookEnabled, liveStatusQuietTurns }),
    proactivePatch: Object.freeze({ enabled: true, everyTurns, privateWeight }),
})));

export const COMM_TOUR_STEPS = deepFreezeList([
    { id: 'hub-pacing', mode: 'comm', selector: '[data-comm-tour="hub-pacing"]', revealAdvanced: true, padding: 4, badge: '高级选项 · 回复手感', title: '拟真在线与回复节奏（含热聊防失联）', body: '收在首页「高级选项」内，默认关闭＝经典秒回；开启后角色会按人设判断在线或忙碌离线，并在下方展开「热聊防失联时长」（默认 10 分钟可调，同轮正文内正在热聊或刚挂电话不会突然失联）。', interactiveHint: '已自动展开「高级选项」，框内开关可直接点击体验' },
    { id: 'hub-dnd-sound', mode: 'comm', selector: '[data-comm-tour="hub-dnd-sound"]', revealAdvanced: true, padding: 4, badge: '高级选项 · 勿扰与轻音效', title: '勿扰静音 & 轻提示音', body: '想专注跑主线剧情？打开「勿扰静音模式」即可屏蔽所有震动描写与提示音（仍保留防全知隔离）；下方「轻提示音」默认关闭，点「试听」可体验各软件专属短音效。', interactiveHint: '框内开关可直接切换' },
    { id: 'ai-api-preset', mode: 'comm_proactive', selector: '[data-comm-tour="ai-api-preset"]', padding: 4, badge: '必做一步 · 共用接口', title: 'AI 回复与主动消息 · API 预设', body: '点击这里即可从底部弹出选择单配置 API 预设与各场景提示词，修改即时生效，并与原版 QQ 设置实时同步。', interactiveHint: '点选后即刻生效' },
    { id: 'proactive-platforms', mode: 'comm_proactive', selector: '[data-comm-tour="proactive-platforms"]', fallbackSelector: '#yuzi-comm-proactive-enabled', revealProactiveDetails: true, padding: 5, badge: '主动消息 · 轮次与软件', title: '每隔多少轮 & 参与主动消息的软件', body: '开启「启用主动消息」后可设每隔多少轮、私聊/群聊占比以及参与软件（默认仅勾 QQ）。按当前角色卡地区挑着用：未勾选的软件不入池省 Token，拉群也严格限制同软件且彼此相识的好友。', interactiveHint: '框内 5 个软件开关现在就能直接勾选' },
    { id: 'wb-live-status', mode: 'comm_worldbook', selector: '[data-comm-tour="wb-live-status"]', padding: 5, badge: '强沉浸 · 正文与手机联动', title: '手机实时状态与防全知隔离', body: '开启后蓝灯常驻 1 条总览（防在场角色读心 + 严禁抢戏 + 新消息仅震动 1 轮后自动降级静默，并在下方可调静默保留轮数），同时在聊天条目内标出「已读 / 未读分界线」与已读回执。' },
    { id: 'hub-media-and-apps', mode: 'comm', selector: '[data-comm-entry="comm_media_library"]', padding: 4, badge: '五端共用 · 素材与联动', title: '共用图片资料库（支持头像框校准）', body: '六类图片与表情五端共用，支持批量管理（各分类全选/清空）、懒加载以及点击头像框直接校准位置与缩放。在微信 / LINE / WA / KT 聊天里长按消息还能「给正文看 / 多选给正文」，安全追加到酒馆输入框。' },
    { id: 'finish-presets', mode: 'comm', selector: '.phone-comm-nav-pill[data-comm-open-guide]', showPresets: true, padding: 5, badge: '完成 · 一键起飞', title: '随时从右上角「指南」重看，先选套方案？', body: '点击下面任意推荐方案立刻生效（自动保留你勾选的参与软件和已有 API / 世界书目标）：' },
]);

export const buildInlineTipButtonHtml = (tipKey, ariaLabel = '查看说明') => (
    COMM_FIELD_TIPS[tipKey] ? `<button type="button" class="phone-comm-help-btn" data-comm-tip-trigger="${attr(tipKey)}" aria-expanded="false" aria-label="${attr(ariaLabel)}" title="点击查看说明">?</button>` : ''
);
export const buildInlineTipPanelHtml = tipKey => (
    COMM_FIELD_TIPS[tipKey] ? `<div class="phone-comm-tip-panel" data-comm-tip-panel="${attr(tipKey)}" hidden>${esc(COMM_FIELD_TIPS[tipKey])}</div>` : ''
);

export function bindInlineTipToggles(root, add) {
    root?.querySelectorAll('[data-comm-tip-trigger]').forEach(btn => add(btn, 'click', (event) => {
        event.preventDefault(); event.stopPropagation();
        const panel = root.querySelector(`[data-comm-tip-panel="${btn.dataset.commTipTrigger}"]`);
        if (!panel) return;
        const nextOpen = panel.hidden;
        panel.hidden = !nextOpen; btn.classList.toggle('is-active', nextOpen); btn.setAttribute('aria-expanded', String(nextOpen));
    }));
}

const normalizeSelectedPlatforms = list => [...new Set(Array.isArray(list) ? list.filter(id => ALL_PLATFORM_IDS.includes(id)) : ['qq'])];

export async function applyCommRecommendedPreset({ presetId, enabledPlatforms, facade, scopeId = '' } = {}) {
    const preset = COMM_RECOMMENDED_PRESETS.find(item => item.id === presetId);
    if (!preset) return { ok: false, error: '未知推荐方案' };
    let platforms = Array.isArray(enabledPlatforms) ? normalizeSelectedPlatforms(enabledPlatforms) : null;
    if (!platforms) {
        try { platforms = normalizeSelectedPlatforms((await facade?.query?.bootstrap?.())?.globalSettings?.proactive?.enabledPlatforms); }
        catch { platforms = ['qq']; }
    }
    updateGlobalUxSettings({ ...preset.uxPatch, commGuideDismissed: true });
    const res = await facade?.intent?.updateGlobalSettings?.({
        ...(scopeId ? { scopeId } : {}),
        settings: { proactive: { ...preset.proactivePatch, enabledPlatforms: platforms } },
    });
    if (res && !res.ok) return { ok: false, error: res.error?.message || '应用方案失败' };
    try { await facade?.intent?.syncLiveStatusWorldbook?.({ reconcileConversations: true }); } catch {}
    return { ok: true, preset };
}

let activeTourCleanup = null;
export function stopActiveCommSpotlightTour() { const fn = activeTourCleanup; activeTourCleanup = null; fn?.(); }

function resolveTourHost(container) {
    const shellHost = getPhoneTemporaryLayerHost();
    const screenHost = container?.closest?.('.yuzi-phone-screen')
        || container?.closest?.('.phone-screen')
        || shellHost?.parentElement?.querySelector?.('.yuzi-phone-screen')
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
            if (step.revealAdvanced) {
                const adv = searchRoot.querySelector('details[data-comm-advanced]');
                if (adv && !adv.open) { adv.open = true; adv.dataset.commTourTempOpened = '1'; }
            }
            if (step.revealProactiveDetails) {
                searchRoot.querySelectorAll('[data-comm-proactive-details]').forEach(d => { if (d.hidden) { d.hidden = false; d.dataset.commTourTempShown = '1'; } });
            }
            const el = searchRoot.querySelector(step.selector) || (step.fallbackSelector ? searchRoot.querySelector(step.fallbackSelector) : null);
            const rect = el?.getBoundingClientRect();
            if ((rect && rect.width > 0 && rect.height > 0) || Date.now() >= deadline) { resolve(el || null); return; }
            requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    });
}

function restoreTempRevealedDetails(searchRoot, nextStep = null) {
    if (!nextStep?.revealProactiveDetails) {
        const enabledInput = searchRoot?.querySelector?.('#yuzi-comm-proactive-enabled');
        searchRoot?.querySelectorAll?.('[data-comm-proactive-details][data-comm-tour-temp-shown="1"]').forEach((d) => {
            delete d.dataset.commTourTempShown;
            if (enabledInput && !enabledInput.checked) d.hidden = true;
        });
    }
    if (!nextStep?.revealAdvanced) {
        const adv = searchRoot?.querySelector?.('details[data-comm-advanced][data-comm-tour-temp-opened="1"]');
        if (adv) { delete adv.dataset.commTourTempOpened; adv.open = false; }
    }
}

export function openCommOnboardingGuide({ container, state = null, render = null, facade, scopeId = '', hasApiPreset = false, onOpenAiSettings = null, onCompleted = null, toast = null, runtime = null, pageRuntime = null } = {}) {
    stopActiveCommSpotlightTour();
    const { host, searchRoot } = resolveTourHost(container);
    if (!host) return null;

    const activePageRuntime = pageRuntime || runtime || null;
    let stepIndex = 0, alive = true, saving = false, navigatingStep = false, appliedPresetId = '', currentTarget = null, rafReposition = null;
    let disposeLayer = () => {}, unregisterPageCleanup = () => {};
    const root = document.createElement('div');
    root.className = 'phone-comm-tour-layer';
    root.setAttribute('data-comm-guide-modal', '1');
    root.setAttribute('data-comm-tour-active', '1');
    root.innerHTML = ['top', 'bottom', 'left', 'right'].map(s => `<div class="phone-comm-tour-scrim is-${s}" data-tour-scrim="${s}"></div>`).join('')
        + `<div class="phone-comm-tour-frame" data-comm-tour-frame="1" aria-hidden="true"></div><div class="phone-comm-tour-card" role="dialog" aria-modal="true" aria-label="QQ、微信设置指南" data-comm-tour-card="1"><div class="phone-comm-tour-arrow" data-comm-tour-arrow="1" aria-hidden="true"></div><div class="phone-comm-tour-card-inner" data-comm-tour-card-inner="1"></div></div>`;

    const q = sel => root.querySelector(sel);
    const [scrimTop, scrimBottom, scrimLeft, scrimRight] = ['top', 'bottom', 'left', 'right'].map(s => q(`[data-tour-scrim="${s}"]`));
    const frameEl = q('[data-comm-tour-frame]'), cardEl = q('[data-comm-tour-card]'), arrowEl = q('[data-comm-tour-arrow]'), cardInner = q('[data-comm-tour-card-inner]');

    const applyGeometry = () => {
        if (!alive) return;
        const step = COMM_TOUR_STEPS[stepIndex], hostRect = root.getBoundingClientRect();
        const hostW = hostRect.width || 375, hostH = hostRect.height || 760;
        let boxLeft = 12, boxTop = Math.round(hostH * 0.18), boxW = hostW - 24, boxH = 56, hasValidTarget = false;
        if (currentTarget?.isConnected) {
            const tr = currentTarget.getBoundingClientRect();
            if (tr.width > 0 && tr.height > 0) {
                const pad = step?.padding ?? 4;
                boxLeft = Math.max(6, Math.min(hostW - 24, tr.left - hostRect.left - pad));
                boxTop = Math.max(6, Math.min(hostH - 24, tr.top - hostRect.top - pad));
                boxW = Math.max(24, Math.min(hostW - 6, tr.right - hostRect.left + pad) - boxLeft);
                boxH = Math.max(24, Math.min(hostH - 6, tr.bottom - hostRect.top + pad) - boxTop);
                hasValidTarget = true;
            }
        }
        const boxRight = boxLeft + boxW, boxBottom = boxTop + boxH;
        scrimTop.style.cssText = `top:0;left:0;right:0;height:${Math.max(0, boxTop)}px;`;
        scrimBottom.style.cssText = `top:${Math.min(hostH, boxBottom)}px;left:0;right:0;bottom:0;`;
        scrimLeft.style.cssText = `top:${boxTop}px;left:0;width:${Math.max(0, boxLeft)}px;height:${boxH}px;`;
        scrimRight.style.cssText = `top:${boxTop}px;left:${Math.min(hostW, boxRight)}px;right:0;height:${boxH}px;`;
        Object.assign(frameEl.style, { left: `${boxLeft}px`, top: `${boxTop}px`, width: `${boxW}px`, height: `${boxH}px` });
        frameEl.classList.toggle('is-hidden', !hasValidTarget);

        const margin = 12, gap = 12, cardH = Math.max(120, cardEl.getBoundingClientRect().height || 180);
        const spaceBelow = hostH - boxBottom - margin, spaceAbove = boxTop - margin;
        const placeBelow = step?.showPresets ? true : (spaceBelow >= cardH + gap || spaceBelow >= spaceAbove);
        cardEl.dataset.placement = placeBelow ? 'below' : 'above';
        cardEl.style.top = `${Math.round(Math.max(margin, Math.min(hostH - cardH - margin, placeBelow ? boxBottom + gap : boxTop - cardH - gap)))}px`;
        arrowEl.style.left = `${Math.round(Math.max(20, Math.min(Math.max(200, hostW - 24) - 20, boxLeft + boxW / 2 - 12)))}px`;
    };

    const schedulePosition = () => {
        if (!alive) return;
        if (rafReposition) cancelAnimationFrame(rafReposition);
        rafReposition = requestAnimationFrame(() => { rafReposition = null; applyGeometry(); });
    };
    const hasBlockingLayerOnTop = () => {
        const shellHost = getPhoneTemporaryLayerHost();
        if (shellHost && (shellHost.children?.length > 0 || shellHost.firstElementChild || shellHost.firstChild)) return true;
        if (searchRoot?.querySelector?.('.phone-ios-layer, .phone-confirm-dialog-overlay')) return true;
        return false;
    };
    const onKeyDown = (event) => {
        if (event.key !== 'Escape' || hasBlockingLayerOnTop()) return;
        event.preventDefault();
        event.stopPropagation();
        close(true, true);
    };
    const cleanup = (markDismissed = false, runCompleted = false) => {
        if (!alive) return;
        alive = false;
        unregisterPageCleanup();
        unregisterPageCleanup = () => {};
        if (rafReposition) { cancelAnimationFrame(rafReposition); rafReposition = null; }
        restoreTempRevealedDetails(searchRoot, null);
        window.removeEventListener('resize', schedulePosition);
        document.removeEventListener('keydown', onKeyDown, true);
        searchRoot?.removeEventListener?.('scroll', schedulePosition, true);
        if (activeTourCleanup === cleanupOnly) activeTourCleanup = null;
        const dispose = disposeLayer; disposeLayer = () => {}; dispose();
        root.remove?.();
        if (markDismissed) updateGlobalUxSettings({ commGuideDismissed: true });
        if (runCompleted) onCompleted?.();
    };
    const close = (markDismissed = true, runCompleted = true) => cleanup(markDismissed, runCompleted);
    const cleanupOnly = () => cleanup(false, false);
    const bindPageRuntimeCleanup = () => {
        unregisterPageCleanup();
        unregisterPageCleanup = () => {};
        if (!alive || typeof activePageRuntime?.registerCleanup !== 'function') return;
        const unregister = activePageRuntime.registerCleanup(() => {
            if (!navigatingStep) cleanup(false, false);
        });
        if (typeof unregister === 'function') unregisterPageCleanup = unregister;
    };
    activeTourCleanup = cleanupOnly;

    if (typeof host.append === 'function') host.append(root);
    else host.appendChild?.(root);
    disposeLayer = () => root.remove?.();
    bindPageRuntimeCleanup();
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', schedulePosition);
    searchRoot?.addEventListener?.('scroll', schedulePosition, true);

    const renderCardContent = () => {
        const step = COMM_TOUR_STEPS[stepIndex], isFirst = stepIndex === 0, isLast = stepIndex === COMM_TOUR_STEPS.length - 1;
        cardInner.innerHTML = `<div class="phone-comm-tour-top"><span class="phone-comm-tour-step-pill">${stepIndex + 1} / ${COMM_TOUR_STEPS.length} · ${esc(step.badge)}</span><button type="button" class="phone-comm-tour-skip" data-tour-skip="1">${isLast ? '关闭' : '跳过'}</button></div>
            <h3 class="phone-comm-tour-title">${esc(step.title)}</h3><p class="phone-comm-tour-body">${esc(step.body)}</p>
            ${step.interactiveHint ? `<div class="phone-comm-tour-hint">👆 ${esc(step.interactiveHint)}</div>` : ''}
            ${step.showPresets ? `<div class="phone-comm-guide-preset-list phone-comm-tour-presets">${COMM_RECOMMENDED_PRESETS.map(p => `<button type="button" class="phone-comm-guide-preset-card${appliedPresetId === p.id ? ' is-applied' : ''}" data-guide-preset="${attr(p.id)}"${saving ? ' disabled' : ''}><div class="phone-comm-guide-preset-top"><span class="phone-comm-guide-preset-name">${esc(p.icon)} ${esc(p.name)}</span><span class="phone-comm-guide-preset-tag${p.id === 'immersive' ? ' is-rec' : ''}">${appliedPresetId === p.id ? '已套用 ✓' : esc(p.badge)}</span></div><p class="phone-comm-guide-preset-desc">${esc(p.desc)}</p></button>`).join('')}</div>${hasApiPreset ? '' : '<button type="button" class="phone-comm-guide-api-cta" data-guide-goto-api="1"><span>⚠️ 还没选 AI 接口预设，点此去配好（必做）</span><span aria-hidden="true">›</span></button>'}` : ''}
            <div class="phone-comm-tour-actions">${isFirst ? '<button type="button" class="phone-comm-guide-btn is-ghost" data-tour-skip="1">稍后再看</button>' : '<button type="button" class="phone-comm-guide-btn is-ghost" data-tour-prev="1">上一步</button>'}${isLast ? '<button type="button" class="phone-comm-guide-btn is-primary" data-tour-finish="1">保持当前设置并完成</button>' : '<button type="button" class="phone-comm-guide-btn is-primary" data-tour-next="1">下一步</button>'}</div>`;
    };

    cardInner.addEventListener('click', async (event) => {
        const btn = event.target.closest('button');
        if (!btn) return;
        if (btn.dataset.tourSkip) { close(true, true); return; }
        if (btn.dataset.tourPrev && stepIndex > 0) { stepIndex -= 1; void activateCurrentStep(); return; }
        if (btn.dataset.tourNext && stepIndex < COMM_TOUR_STEPS.length - 1) { stepIndex += 1; void activateCurrentStep(); return; }
        if (btn.dataset.tourFinish) { toast?.('引导已完成，随时可点右上角「指南」重新回看'); close(true, true); return; }
        if (btn.dataset.guideGotoApi) { close(true, false); onOpenAiSettings?.(); return; }
        if (btn.dataset.guidePreset && !saving) {
            const presetId = btn.dataset.guidePreset;
            saving = true; renderCardContent(); schedulePosition();
            try {
                const res = await applyCommRecommendedPreset({ presetId, facade, scopeId });
                if (!res.ok) throw new Error(res.error || '应用推荐方案失败');
                appliedPresetId = presetId; toast?.(`已一键套用「${res.preset.name}」`);
                if (hasApiPreset) { close(true, true); return; }
            } catch (error) { toast?.(error?.message || '应用推荐方案失败', true); }
            saving = false; renderCardContent(); schedulePosition();
        }
    });

    const activateCurrentStep = async () => {
        if (!alive) return;
        const step = COMM_TOUR_STEPS[stepIndex];
        restoreTempRevealedDetails(searchRoot, step);
        if (state && typeof render === 'function' && step.mode && state.mode !== step.mode) {
            navigatingStep = true;
            try { state.mode = step.mode; render(); }
            finally { navigatingStep = false; }
            bindPageRuntimeCleanup();
        }
        renderCardContent();
        const target = await waitForTargetElement(searchRoot, step, () => alive);
        if (!alive) return;
        currentTarget = target;
        if (target?.scrollIntoView) {
            try { target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); }
            catch { target.scrollIntoView(false); }
        }
        requestAnimationFrame(() => {
            if (!alive) return;
            applyGeometry(); root.classList.add('is-visible');
            requestAnimationFrame(() => applyGeometry());
        });
    };

    void activateCurrentStep();
    return { close: () => close(true, true) };
}
