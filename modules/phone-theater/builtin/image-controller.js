import { getBuiltinImageCanvases } from './model.js';
import { el } from './shared.js';

export function createBuiltinImageController(options) {
    const { root, service, sceneId, signal, getLatestSnapshot, getChatScope } = options;
    const states = new Map();
    const frames = new Map();
    const chatScope = getChatScope();
    let disposed = false;
    const active = () => !disposed && !signal.aborted && options.isCurrent() && getChatScope() === chatScope;
    const enabled = () => {
        const s = options.getSettings()?.imageGeneration;
        return s?.enabled === true && s?.theaterEnabled?.[sceneId] === true;
    };

    const sourceInput = (canvas, record) => ({
        canvas,
        rowValues: record.fields,
        candidateRows: getLatestSnapshot().records.map(row => row.fields),
        chatScope,
        requestContext: {
            isStillCurrent() {
                if (getChatScope() !== chatScope) return false;
                const matches = getLatestSnapshot().records.filter(row => canvas.stableIdentityFields.every(f => row.fields[f] === record.fields[f]));
                return matches.length === 1 && canvas.promptFields.every(f => matches[0].fields[f] === record.fields[f]);
            },
        },
    });

    const notifyFailure = (result) => {
        if (!result || result.ok || result.status === 'stale') return;
        options.notify?.(result.reason === 'identity-duplicate'
            ? '记录标识重复，无法安全关联图片'
            : `图片生成失败，已保留原图：${result.reason || result.status || '未知错误'}`);
    };

    async function refreshState(state) {
        const revision = ++state.revision;
        state.busy = service.getState(state.input).busy;
        repaint(state);
        try {
            const saved = await service.read(state.input);
            if (active() && revision === state.revision) {
                state.imagePath = saved?.imagePath || '';
                repaint(state);
            }
        } catch {}
    }

    function paint(frame, binding, generationEnabled) {
        const { state, button, description, image, canvas } = binding;
        const imagePath = binding.validIdentity ? state.imagePath : '';
        button.hidden = !generationEnabled;
        button.disabled = state.busy || !binding.validIdentity;
        const label = state.busy ? '生成中…' : (imagePath ? '重新生成图片' : '生成图片');
        button.title = binding.validIdentity ? label : '记录标识重复，无法安全关联图片';
        button.setAttribute('aria-label', button.title);
        button.setAttribute('aria-busy', String(state.busy));
        button.classList.toggle('is-loading', state.busy);
        button.firstElementChild.className = `fa-solid fa-${imagePath ? 'rotate' : 'wand-magic-sparkles'}`;
        frame.dataset.hasImage = String(Boolean(imagePath));
        image.hidden = !imagePath;
        if (imagePath && image.getAttribute('src') !== imagePath) image.src = imagePath;
        description.hidden = Boolean(imagePath);
        if (canvas.canvas === 'background') {
            root.querySelector('.yuzi-theater-live')?.setAttribute('data-has-generated-image', String(Boolean(imagePath)));
        }
    }

    function repaint(changedState = null) {
        if (!active()) return;
        const generationEnabled = enabled();
        for (const frame of changedState?.frames || frames.keys()) {
            const binding = frames.get(frame);
            if (!root.contains(frame)) { binding.dispose(); frames.delete(frame); continue; }
            paint(frame, binding, generationEnabled);
        }
    }

    // 画布索引属于本次显示的行。只有提交生图和核对结果时才重读数据库。
    function mount(snapshot) {
        if (!active()) return;
        let countsByFields;
        root.querySelectorAll('[data-image-canvas]').forEach((frame) => {
            const record = snapshot.records[Number(frame.dataset.recordIndex)];
            const canvas = record && getBuiltinImageCanvases(snapshot, record).find(c => c.canvas === frame.dataset.imageCanvas);
            if (!canvas) return;
            const previous = frames.get(frame);
            if (previous?.record === record) return;
            previous?.dispose();
            frames.delete(frame);

            const frameController = new AbortController();

            countsByFields ||= new Map();
            let counts = countsByFields.get(canvas.stableIdentityFields);
            if (!counts) {
                counts = new Map();
                for (const row of snapshot.records) {
                    const id = JSON.stringify(canvas.stableIdentityFields.map(f => row.fields[f]));
                    counts.set(id, (counts.get(id) || 0) + 1);
                }
                countsByFields.set(canvas.stableIdentityFields, counts);
            }
            const validIdentity = counts.get(JSON.stringify(canvas.stableIdentityFields.map(f => record.fields[f]))) === 1;
            const input = { canvas, rowValues: record.fields, chatScope };
            const { key } = service.getState(input);
            let state = states.get(key);
            if (!state) {
                state = { input, busy: false, imagePath: '', revision: 0, submitted: false, frames: new Set() };
                states.set(key, state);
            }

            const imageDescription = canvas.promptFields.filter(f => f !== '发帖账号名').map(f => record.fields[f]).filter(Boolean).join('\n');
            const description = el('span', { className: 'yuzi-phone-theater-image-note', textContent: sceneId === 'forum' ? (record.fields['分区/版面名'] || '图文主图') : imageDescription });
            const image = el('img', { className: 'yuzi-phone-theater-generated-image', alt: imageDescription, hidden: true, tabIndex: 0 });
            image.setAttribute('role', 'button');
            const iconNode = el('i');
            iconNode.setAttribute('aria-hidden', 'true');
            const button = el('button', { type: 'button', className: 'yuzi-phone-theater-image-button' }, iconNode);
            button.dataset.theaterGenerate = canvas.canvas;
            if (canvas.canvas === 'background') {
                frame.append(image);
                root.querySelector('.yuzi-theater-live').append(button);
            } else frame.replaceChildren(image, description, button);

            state.frames.add(frame);
            frames.set(frame, {
                state, button, description, image, canvas, record, validIdentity,
                dispose() {
                    frameController.abort();
                    state.frames.delete(frame);
                    if (canvas.canvas === 'background') { button.remove(); image.remove(); }
                },
            });
            if (validIdentity && state.revision === 0) void refreshState(state);

            const frameOpts = { signal: frameController.signal };
            button.addEventListener('click', async (event) => {
                event.preventDefault();
                event.stopPropagation();
                if (!active() || !enabled() || state.busy || !validIdentity) return;
                state.submitted = true;
                try {
                    const reqCanvas = { ...canvas };
                    if (canvas.canvas === 'background') {
                        const rect = frame.getBoundingClientRect();
                        if (rect.width > 0 && rect.height > 0) {
                            reqCanvas.promptSuffix = `画布尺寸为 ${Math.round(rect.width)}×${Math.round(rect.height)}，宽高比为 ${Math.round(rect.width)}:${Math.round(rect.height)}，主体完整呈现。`;
                        }
                    }
                    const result = await service.generate(sourceInput(reqCanvas, record));
                    if (active()) notifyFailure(result);
                } catch (error) {
                    if (active()) options.notify?.(error.message || '图片生成失败');
                } finally { state.submitted = false; }
            }, frameOpts);

            const view = (event) => {
                if (frame.closest('[data-post-index]')) return;
                event.stopPropagation();
                if (active() && state.imagePath) options.showImage?.(state.imagePath, imageDescription);
            };
            image.addEventListener('click', view, frameOpts);
            image.addEventListener('keydown', (e) => { if (e.key === 'Enter') view(e); }, frameOpts);
        });
        repaint();
    }

    const unsubscribe = service.subscribe((detail) => {
        if (!active()) return;
        const state = states.get(detail.target.key);
        if (!state) return;
        if (!state.submitted) notifyFailure(detail.result);
        void refreshState(state);
    });
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        unsubscribe();
        for (const binding of frames.values()) binding.dispose();
        frames.clear();
        states.clear();
    };
    signal.addEventListener('abort', dispose, { once: true });
    return { mount, updateSettings: () => repaint(), dispose };
}
