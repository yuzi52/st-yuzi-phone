import { savePhoneSetting, getPhoneSettings } from '../settings.js';
import { isManagedTauriTavernChatSurface } from '../integration/tauritavern-chat-surface.js';

// 导航与覆盖面板分开：flow 导航留在文档流，面板永远不参与聊天高度。
export function createBottomLayout(scope, root, close, resizeEditFields) {
    const edgeBackground = root.querySelector('.yuzi-bottom-edge-background');
    const panel = root.querySelector('.yuzi-bottom-panel');
    const dock = root.querySelector('.yuzi-bottom-dock');
    const nav = dock.querySelector('.yuzi-bottom-nav');
    const content = panel.querySelector('.yuzi-bottom-content');
    const anchor = document.createElement('div');
    anchor.className = 'yuzi-bottom-anchor';
    scope.registerCleanup(() => { dock.remove(); anchor.remove(); });
    let config, measureFrame = null, flow = null, releaseScroll = null, observedMessage = null;
    const set = (node, property, value) => { if (node.style[property] !== value) node.style[property] = value; };
    const data = (node, key, value) => { if (node.dataset[key] !== value) node.dataset[key] = value; };
    const box = (node, x, y, w, h) => {
        set(node, 'left', `${x}px`); set(node, 'top', `${y}px`);
        set(node, 'width', `${Math.max(0, w)}px`); set(node, 'height', `${Math.max(0, h)}px`);
    };
    function resolveRegion(layoutConfig, shellRect) {
        if (layoutConfig.position === 'edge') return 'edge';
        if (innerWidth < 768) return 'chat';
        if (layoutConfig.region !== 'side') return layoutConfig.region;

        if (!shellRect) return 'chat';
        const sideWidth = layoutConfig.side === 'left' ? shellRect.left : innerWidth - shellRect.right;
        return sideWidth < 220 ? 'chat' : 'side';
    }
    function resolveLayoutConfig(value) {
        if (!value) return value;
        if (value.position === 'flow' && isManagedTauriTavernChatSurface()) {
            return { ...value, position: 'fixed' };
        }
        return value;
    }
    // 滚动热路径只读 scrollTop，写合成位移/裁切；不量尺寸、不改正文、不重建 DOM。
    function followScroll() {
        if (!flow) return;
        const delta = flow.chat.scrollTop - flow.scrollTop;
        const y = flow.y - delta;
        set(panel, 'transform', `translateY(${-delta}px)`);
        set(panel, 'clipPath', `inset(${Math.max(0, flow.min - y)}px 0 ${Math.max(0, y + flow.height - flow.max)}px 0)`);
    }
    function measure() {
        if (!config || scope.isDisposed()) return;
        const managedChatSurface = isManagedTauriTavernChatSurface();
        const layoutConfig = resolveLayoutConfig(config);
        const chat = document.querySelector('#chat');
        const previousScrollChat = flow?.chat;
        flow = null;
        if (!chat) {
            releaseScroll?.(); releaseScroll = null;
            anchor.remove();
            root.hidden = true; dock.hidden = true; edgeBackground.hidden = true;
            return;
        }
        root.hidden = false;
        const edge = layoutConfig.position === 'edge';
        dock.hidden = edge && nav.hidden;
        edgeBackground.hidden = !edge || nav.hidden;
        const isFlow = layoutConfig.position === 'flow';
        const needsChatAnchor = !edge && !managedChatSurface;
        if (needsChatAnchor) {
            if (anchor.parentElement !== chat || chat.lastElementChild !== anchor) chat.append(anchor);
        } else {
            anchor.remove();
        }
        const parent = isFlow ? anchor : root;
        if (dock.parentElement !== parent) parent.append(dock);
        for (const surface of [root, dock]) {
            data(surface, 'position', layoutConfig.position);
            data(surface, 'side', layoutConfig.position === 'edge' ? layoutConfig.edgeSide : layoutConfig.side);
            data(surface, 'desktopNav', layoutConfig.desktopNav);
        }
        if (isFlow) {
            set(dock, 'left', ''); set(dock, 'top', ''); set(dock, 'bottom', '');
            set(dock, 'width', ''); set(dock, 'height', ''); set(anchor, 'height', 'auto');
        }
        const view = window.visualViewport;
        const top = Math.max(view?.offsetTop || 0, document.querySelector('#top-bar')?.getBoundingClientRect().bottom || 0);
        const bottom = (view?.offsetTop || 0) + (view?.height || innerHeight);
        const width = document.documentElement.clientWidth || innerWidth;
        const shellRect = edge ? null : document.querySelector('#sheld')?.getBoundingClientRect();
        const chatRect = edge ? null : chat.getBoundingClientRect();
        const composerTop = edge ? 0 : (document.querySelector('#form_sheld')?.getBoundingClientRect().top || chatRect.bottom);
        const rootBottom = (edge || isFlow) ? 0 : root.getBoundingClientRect().bottom;
        const rect = shellRect ?? chatRect;
        const area = resolveRegion(layoutConfig, shellRect);
        const regionChanged = panel.dataset.region && panel.dataset.region !== area;
        data(panel, 'region', area);
        panel.querySelector('[data-action="resize"]')?.toggleAttribute('hidden', area === 'side' || area === 'edge');
        const horizontal = content.dataset.review !== 'true' && content.dataset.beautified !== 'true' && layoutConfig.layout === 'horizontal';
        content.classList.toggle('is-horizontal', horizontal);
        content.classList.toggle('is-vertical', !horizontal);
        set(panel, 'transform', ''); set(panel, 'clipPath', '');
        if (edge) {
            set(anchor, 'height', '0px');
            const rail = dock.classList.contains('is-rail-collapsed') ? 38 : Math.min(112, Math.max(72, width * .12));
            const left = layoutConfig.edgeSide === 'left', h = Math.max(0, bottom - top - 8);
            set(dock, 'bottom', 'auto');
            box(edgeBackground, 0, top, width, h);
            box(dock, left ? 0 : width - rail, top, rail, h);
            box(panel, left ? rail : 8, top, width - rail - 8, h);
        } else {
            const base = Math.min(bottom, composerTop, chatRect.bottom);
            if (!isFlow) {
                set(dock, 'left', `${rect.left}px`); set(dock, 'width', `${rect.width}px`);
                // root 的 inset:0 覆盖实际 fixed 定位参照；宿主 html 有 transform 时不能假定底边是 innerHeight。
                set(dock, 'top', 'auto'); set(dock, 'bottom', `${rootBottom - base + 4}px`); set(dock, 'height', 'auto');
            }
            const dockRect = (!isFlow || !panel.hidden) ? dock.getBoundingClientRect() : null;
            // 固定导航只给自身留空间；面板开关和调高不改变它。
            if (!isFlow && needsChatAnchor) set(anchor, 'height', `${dockRect.height + 8}px`);
            if (area === 'side') {
                const left = config.side === 'left';
                box(panel, left ? 0 : rect.right, top, left ? rect.left : width - rect.right, bottom - top - 8);
            } else if (!panel.hidden) {
                const min = Math.max(top, chatRect.top);
                const requested = innerHeight * layoutConfig.height / 100;
                const above = Math.max(0, dockRect.top - min - 8), below = Math.max(0, base - dockRect.bottom - 8);
                // 短正文上方没有空间时向下覆盖，不能压住导航或把标题/关闭按钮裁掉。
                const downward = isFlow && above < Math.min(requested, 160) && below > above;
                const height = Math.min(requested, downward ? below : above);
                const y = downward ? dockRect.bottom + 8 : Math.max(min, dockRect.top - height - 8);
                box(panel, area === 'viewport' ? 0 : rect.left, y, area === 'viewport' ? width : rect.width, height);
                if (isFlow) {
                    flow = { chat, scrollTop: chat.scrollTop, y, height, min, max: base };
                    followScroll();
                }
            }
        }
        if (flow?.chat !== previousScrollChat) {
            releaseScroll?.();
            releaseScroll = flow ? scope.addEventListener(flow.chat, 'scroll', followScroll, { passive: true }) : null;
        }
        // 流式回复增高最后一条消息也会移动导航；不观察整个消息树的每次文本变更。
        const message = anchor.previousElementSibling;
        if (message !== observedMessage) {
            if (observedMessage) resize.unobserve(observedMessage);
            observedMessage = message;
            if (message) resize.observe(message);
        }
        // 换区后文字可能重新折行，只调整现有编辑框，不重建卡片。
        if (regionChanged) resizeEditFields();
    }
    function schedule() {
        if (measureFrame !== null) return;
        measureFrame = scope.requestAnimationFrame(() => { measureFrame = null; measure(); });
    }
    scope.addEventListener(window, 'resize', schedule);
    if (window.visualViewport) {
        scope.addEventListener(window.visualViewport, 'resize', schedule);
        scope.addEventListener(window.visualViewport, 'scroll', schedule);
    }
    const resize = new ResizeObserver(schedule);
    for (const node of [dock, document.querySelector('#sheld'), document.querySelector('#chat'), document.querySelector('#form_sheld')]) if (node) resize.observe(node);
    scope.registerCleanup(() => { releaseScroll?.(); resize.disconnect(); });
    const observer = new MutationObserver(schedule);
    const chatNode = document.querySelector('#chat');
    const sheldNode = document.querySelector('#sheld');
    if (chatNode) observer.observe(chatNode, { childList: true });
    if (sheldNode) observer.observe(sheldNode, { childList: true, attributes: true, attributeFilter: ['style', 'class'] });
    scope.registerCleanup(() => observer.disconnect());
    const drawers = new MutationObserver(records => {
        if (records.some(record => record.target.classList.contains('openDrawer'))) close();
    });
    for (const node of document.querySelectorAll('.drawer-content, #left-nav-panel, #right-nav-panel')) drawers.observe(node, { attributes: true, attributeFilter: ['class'] });
    scope.registerCleanup(() => drawers.disconnect());
    let hold = null, drag = null;
    scope.addEventListener(panel, 'pointerdown', event => {
        const handle = event.target.closest('[data-action="resize"]');
        if (!handle || handle.hidden || event.button !== 0) return;
        const y = event.clientY, height = config.height;
        handle.setPointerCapture(event.pointerId);
        hold = scope.setTimeout(() => { drag = { y, height }; root.classList.add('is-resizing'); }, 350);
    });
    scope.addEventListener(panel, 'pointermove', event => {
        if (!drag) return;
        const nextHeight = Math.max(25, Math.min(85, Math.round(drag.height + (drag.y - event.clientY) / innerHeight * 100)));
        if (nextHeight === config.height) return;
        config = { ...config, height: nextHeight };
        schedule();
    });
    const release = () => {
        scope.clearTimeout(hold); hold = null;
        if (drag) { drag = null; savePhoneSetting('bottomVisualization', { ...getPhoneSettings().bottomVisualization, height: config.height }); }
        root.classList.remove('is-resizing');
    };
    scope.addEventListener(panel, 'pointerup', release);
    scope.addEventListener(panel, 'pointercancel', release);
    scope.addEventListener(panel, 'keydown', event => {
        if (!event.target.matches('[data-action="resize"]') || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        savePhoneSetting('bottomVisualization', { ...config, height: config.height + (event.key === 'ArrowUp' ? 5 : -5) });
    });
    return {
        update(value) {
            config = value;
            scope.cancelAnimationFrame(measureFrame);
            measureFrame = null;
            measure();
        },
    };
}
