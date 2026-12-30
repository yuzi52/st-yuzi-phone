import { t } from '../../i18n/index.js';
import { escapeHtml as esc, escapeHtmlAttr as attr } from '../../utils/dom-escape.js';
import { getQQV2Facade } from '../../qq-v2/runtime/default-runtime.js';
import { createVoicePlaybackController } from '../../qq-v2/voice/playback.js';
import { QQ_VOICE_CATEGORIES, QQ_VOICE_PACK_TYPE, QQ_VOICE_PACK_VERSION } from '../../qq-v2/voice/library.js';
import { normalizeQQVoiceSettings } from '../../qq-v2/voice/settings.js';
import { QQ_VOICE_VOLUME, normalizeQQVoiceVolume } from '../../qq-v2/voice/speech-controls.js';
import { buildSettingsPageFrame } from '../layout/primitives.js';
import { downloadTextFile } from '../services/media-upload/download.js';
import { showSettingsSheet, showSettingsActionSheet, showSettingsOptionSheet } from '../ui/settings-layer.js';
import { bindSettingsGroupedControls } from '../ui/settings-controls.js';
import { createScrollPreserver } from '../ui/settings-scroll-binding.js';
import { showConfirmDialog } from '../ui/confirm-dialog.js';
import { showToast } from '../ui/toast.js';
import { iosActionRow, iosEntryRow, iosGroup, iosInputRow, iosMiniBtn, iosSegRow, iosStepperRow, iosSwitchRow } from '../ui/ios-builders.js';

const field = (name, label, value, type = 'text', required = false) => iosInputRow({ name, label, value, type, required, block: true, autocomplete: 'off' });
const action = (name, label, danger = false) => iosEntryRow({ label, className: danger ? 'is-danger' : '', attrs: `data-tts-action="${attr(name)}"` });
const selection = (name, label, value, hidden = false) => iosEntryRow({ label, value, hidden, attrs: `data-tts-action="${attr(name)}" aria-haspopup="dialog"` });
const createDraft = (preset = {}) => ({ ...normalizeQQVoiceSettings(preset), presetId: preset.presetId || '', name: preset.name || '', apiKey: '' });

export function createTtsPage({ container, state, render: renderSettings, pageRuntime }) {
    const facade = getQQV2Facade();
    let disposed = false, busy = false, presets = [], selectedPresetId = '', entries = [];
    let draft = null, models = [], modelStatus = '', modelError = false, modelController = null;
    let previewDraft = { voiceId: '', text: '你好，很高兴认识你。' };

    const q = sel => container.querySelector(sel);
    const draftPreset = () => presets.find(p => p.presetId === draft?.presetId);
    const keyStatus = () => (draftPreset()?.apiKeySaved ? t('密钥已保存；留空保留原密钥。') : t('接口需兼容 Fish 请求格式。'));
    const toast = (msg, err = false) => { if (!disposed) showToast(container, msg, err, pageRuntime); };
    const playback = createVoicePlaybackController({ report: () => toast(t('试听失败'), true) });
    const checked = (result) => {
        if (!result?.ok) throw Object.assign(new Error(result?.error?.message || t('操作失败')), { code: result?.error?.code });
        return result;
    };
    const capture = () => {
        const form = q('[data-tts-connection]');
        if (form) draft = { ...draft, name: form.elements.name.value, baseUrl: form.elements.baseUrl.value, model: form.elements.model.value, apiKey: form.elements.apiKey.value, directFetch: form.elements.directFetch.checked };
        const preview = q('[data-tts-preview]');
        if (preview) previewDraft = { voiceId: preview.elements.voiceId.value, text: preview.elements.text.value };
    };
    const applyPresets = (config) => {
        presets = config.presets; selectedPresetId = config.selectedPresetId;
        draft ||= createDraft(presets.find(p => p.presetId === selectedPresetId));
    };
    const resetModels = () => { models = []; modelStatus = ''; modelError = false; };
    const syncBusyControls = () => {
        if (disposed) return;
        container.querySelectorAll('.phone-app-body input, .phone-app-body button').forEach(el => { el.disabled = busy || (el.dataset.ttsAction === 'delete-preset' && !draft?.presetId); });
        q('[data-tts-connection]')?.setAttribute('aria-busy', String(busy));
    };
    const syncPreviewVoice = () => {
        const entry = entries.find(i => i.voiceId === previewDraft.voiceId.trim());
        const selector = q('[data-tts-action="select-preview-voice"] .phone-ios-row-value-text');
        if (selector) selector.textContent = entry?.name || t('请选择');
        const volume = q('[data-tts-preview-volume]');
        if (volume) volume.textContent = entry ? t`音量 ${entry.volume} dB · 跟随音色仓库`
            : previewDraft.voiceId.trim() ? t('仓库外音色 · 音量 0 dB') : t('选择仓库音色，或手动输入音色 ID。');
    };
    const syncModelControls = () => {
        if (disposed) return;
        const button = q('[data-tts-action="load-models"]'), list = q('[data-tts-action="select-model"]'), status = q('[data-tts-model-status]');
        const model = q('[data-tts-connection]')?.elements.model.value ?? draft.model;
        button.disabled = busy; button.setAttribute('aria-busy', String(busy));
        list.hidden = !models.length; list.disabled = busy;
        list.querySelector('.phone-ios-row-value-text').textContent = models.includes(model) ? model : t('请选择模型');
        status.hidden = !modelStatus; status.classList.toggle('phone-api-preset-error', modelError);
        status.setAttribute('role', modelError ? 'alert' : 'status'); status.textContent = modelStatus;
    };
    const syncConnectionControls = () => {
        const form = q('[data-tts-connection]');
        ['name', 'baseUrl', 'model', 'apiKey'].forEach(n => { form.elements[n].value = form.elements[n].defaultValue = draft[n]; });
        form.elements.directFetch.checked = draft.directFetch;
        q('[data-tts-action="select-preset"] .phone-ios-row-value-text').textContent = presets.find(p => p.presetId === selectedPresetId)?.name || t('未配置');
        q('[data-tts-section="connection"]').textContent = draft.presetId ? t('编辑 TTS 预设') : t('新建 TTS 预设');
        q('[data-tts-key-status]').textContent = keyStatus();
        q('[data-tts-preview-status]').textContent = '';
        syncModelControls();
    };
    const pickOption = ({ title, options, footer = '', onSelect }) => showSettingsOptionSheet({
        title, runtime: pageRuntime, className: 'phone-settings-page', footer, groups: [{ options }],
        onSelect: value => { if (!disposed && !busy) onSelect(value); },
    });

    const load = async () => {
        const [config, library] = await Promise.all([facade.query.voicePresets(), facade.query.voiceLibrary()]);
        checked(config); checked(library);
        if (disposed) return;
        applyPresets(config); entries = library.entries; render();
    };
    const run = async (operation, success = t('已保存')) => {
        if (busy || disposed) return;
        capture(); busy = true; syncBusyControls();
        let message = success, failed = false;
        try {
            const result = checked(await operation());
            if (disposed) return;
            if (Array.isArray(result.presets)) { applyPresets(result); syncConnectionControls(); }
            else if (result.entry) {
                const saved = result.entry;
                entries = entries.some(e => e.entryId === saved.entryId) ? entries.map(e => (e.entryId === saved.entryId ? saved : e)) : [...entries, saved];
                render();
            } else await load();
        } catch (error) { message = error?.message || t('操作失败'); failed = true; }
        finally { busy = false; syncBusyControls(); }
        if (message) toast(message, failed);
    };
    const loadModels = async () => {
        if (busy || disposed) return;
        capture(); busy = true; modelError = false; modelStatus = t('正在加载模型...');
        modelController = new AbortController(); syncModelControls();
        try {
            const result = checked(await facade.intent.loadVoiceModels({ draft, signal: modelController.signal }));
            if (disposed) return;
            models = result.models;
            modelStatus = result.source === 'official' ? t('官方模型名单；当前密钥是否可用，以试听结果为准。') : t`已加载 ${models.length} 个模型`;
        } catch (error) { if (disposed) return; modelError = true; modelStatus = error.message; }
        finally { modelController = null; busy = false; syncModelControls(); }
    };

    const editEntry = (entry = {}) => {
        capture();
        const catOptions = ['', ...Object.keys(QQ_VOICE_CATEGORIES)].map(value => ({ value, label: t(QQ_VOICE_CATEGORIES[value] || '未分类') }));
        let unbind = () => {}, alive = true;
        const sheet = showSettingsSheet({
            title: entry.entryId ? t('编辑音色') : t('新增音色'), runtime: pageRuntime, className: 'phone-settings-page', doneText: t('保存'),
            onDone: overlay => { overlay.querySelector('form').requestSubmit(); return false; },
            onClose: () => { alive = false; unbind(); },
            bodyHtml: `<form data-tts-entry-editor><div class="phone-ios-group">
                ${field('name', t('名称'), entry.name || '', 'text', true)}
                ${field('voiceId', t('音色 ID'), entry.voiceId || '', 'text', true)}
                ${iosStepperRow({ inputId: 'tts-entry-volume', label: t('音量'), value: normalizeQQVoiceVolume(entry.volume), min: QQ_VOICE_VOLUME.min, max: QQ_VOICE_VOLUME.max, step: QQ_VOICE_VOLUME.step, inputStep: QQ_VOICE_VOLUME.step, unit: ' dB', valueTag: 'span', inputAttrs: 'name="volume"', decLabel: t('降低音量'), incLabel: t('提高音量') })}
                ${iosSegRow({ selectId: 'tts-entry-category', label: t('分类'), value: entry.category || '', options: catOptions, block: true, selectClass: '', selectAttrs: 'name="category"' })}
                ${field('note', t('备注'), entry.note || '')}
            </div></form>`,
        });
        if (!sheet) return;
        unbind = bindSettingsGroupedControls(sheet.overlay, null, () => alive && !disposed && !busy);
        sheet.bind(sheet.overlay.querySelector('form'), 'submit', (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            if (!alive || disposed || busy || !form.reportValidity()) return;
            const controls = [...sheet.overlay.querySelectorAll('button, input, select')];
            controls.forEach(c => { c.disabled = true; });
            void run(async () => {
                const res = checked(await facade.intent.saveVoiceEntry({
                    entry: { ...(entry.entryId ? { entryId: entry.entryId } : {}), name: form.elements.name.value, voiceId: form.elements.voiceId.value, category: form.elements.category.value, note: form.elements.note.value, volume: normalizeQQVoiceVolume(Number(form.elements.volume.value)) },
                }));
                if (!disposed) {
                    if (previewDraft.voiceId.trim() === entry.voiceId) previewDraft.voiceId = res.entry.voiceId;
                    if (previewDraft.voiceId.trim() === res.entry.voiceId) playback.stop();
                    sheet.close();
                }
                return res;
            }).finally(() => {
                if (!alive || disposed) return;
                controls.forEach(c => { c.disabled = false; });
                form.elements.volume.dispatchEvent(new Event('input', { bubbles: true }));
            });
        });
    };

    const preview = async () => {
        if (busy || disposed) return;
        capture();
        const status = q('[data-tts-preview-status]');
        if (!previewDraft.voiceId.trim() || !previewDraft.text.trim()) { status.textContent = t('请填写音色 ID 和试听文字'); return; }
        const saved = draftPreset();
        if (!saved || draft.presetId !== selectedPresetId || draft.apiKey.trim() || ['name', 'baseUrl', 'model', 'directFetch'].some(k => draft[k] !== saved[k])) {
            status.textContent = t('请先保存预设后再试听'); return;
        }
        if (!saved.apiKeySaved) { status.textContent = t('请先填写并保存密钥'); return; }
        busy = true; syncBusyControls(); status.textContent = t('试听中…'); playback.stop();
        try {
            const res = checked(await facade.intent.previewVoice(previewDraft));
            const release = () => void facade.intent.releaseVoicePreview({ leaseId: res.render.leaseId });
            if (disposed) { release(); return; }
            await playback.play({ key: res.render.leaseId, url: res.render.url, release });
            status.textContent = t('试听成功');
        } catch { if (!disposed) status.textContent = t('试听失败'); }
        finally { busy = false; syncBusyControls(); }
    };

    const renderPage = () => {
        if (disposed) return;
        container.innerHTML = buildSettingsPageFrame({
            title: 'TTS',
            bodyClass: 'phone-app-body phone-settings-scroll phone-ios-grouped-page',
            bodyHtml: draft ? [
                iosGroup({ header: t('TTS 预设'), body: selection('select-preset', t('选择预设'), presets.find(p => p.presetId === selectedPresetId)?.name || t('未配置')) + iosActionRow({ label: t('新建 TTS 预设'), attrs: 'data-tts-action="new-preset"' }) }),
                iosGroup({
                    header: draft.presetId ? t('编辑 TTS 预设') : t('新建 TTS 预设'), headerAttrs: 'data-tts-section="connection"',
                    body: `<form data-tts-connection>${field('name', t('名称'), draft.name, 'text', true)}${field('baseUrl', t('服务地址'), draft.baseUrl, 'url', true)}${field('apiKey', t('密钥'), draft.apiKey, 'password')}${field('model', t('模型'), draft.model, 'text', true)}${selection('select-model', t('模型列表'), models.includes(draft.model) ? draft.model : t('请选择模型'), !models.length)}${iosSwitchRow({ name: 'directFetch', label: t('前端直连（不走酒馆代理）'), role: 'switch', ariaLabel: t('前端直连（不走酒馆代理）'), checked: draft.directFetch })}<p class="phone-ios-group-footer">${t('建议关闭直连，通过酒馆转发；需启用 enableCorsProxy 并重启酒馆。')}</p>${iosActionRow({ label: t('加载模型'), attrs: 'data-tts-action="load-models"' })}<button type="submit" class="phone-ios-row is-action">${t('保存预设')}</button>${iosActionRow({ label: t('删除预设'), danger: true, disabled: !draft.presetId, attrs: 'data-tts-action="delete-preset"' })}<p class="phone-ios-group-footer" data-tts-key-status>${keyStatus()}</p><p class="phone-ios-group-footer${modelError ? ' phone-api-preset-error' : ''}" data-tts-model-status role="${modelError ? 'alert' : 'status'}"${modelStatus ? '' : ' hidden'}>${esc(modelStatus)}</p></form>`,
                }),
                iosGroup({ header: t('音色仓库'), body: entries.map(e => action(`entry:${e.entryId}`, e.name)).join('') + (entries.length ? '' : `<p class="phone-ios-group-footer">${t('仓库暂无音色')}</p>`) + action('add', t('新增音色')) }),
                iosGroup({ header: t('导入与导出'), body: action('import', t('导入音色仓库')) + action('export', t('导出音色仓库')) }),
                iosGroup({
                    header: t('试听'),
                    body: `<form data-tts-preview>${selection('select-preview-voice', t('从音色仓库选择'), '')}${field('voiceId', t('音色 ID'), previewDraft.voiceId)}<p class="phone-ios-group-footer" data-tts-preview-volume></p>${field('text', t('试听文字'), previewDraft.text)}<div class="phone-ios-row">${iosMiniBtn({ type: 'submit', label: t('试听'), attrs: 'data-tts-action="preview"' })}</div><p class="phone-ios-group-footer" data-tts-preview-status role="status" aria-live="polite"></p></form>`,
                }),
            ].join('') : '',
        });
        q('[data-tts-connection]')?.addEventListener('submit', (e) => {
            e.preventDefault();
            if (e.currentTarget.reportValidity()) void run(async () => { const res = checked(await facade.intent.saveVoicePreset({ preset: draft })); if (!disposed) draft = null; return res; }, t('预设已保存'));
        });
        q('[data-tts-preview]')?.addEventListener('submit', (e) => { e.preventDefault(); void preview(); });
        syncPreviewVoice(); syncBusyControls();
    };

    const renderWithScroll = createScrollPreserver(container, state, undefined, pageRuntime).createRerenderWithScroll('ttsScrollTop', renderPage);
    const render = () => { if (!disposed) renderWithScroll(); };

    const onClick = (event) => {
        if (event.target.closest('.phone-nav-back')) { state.mode = 'home'; renderSettings(); return; }
        const value = event.target.closest('[data-tts-action]')?.dataset.ttsAction;
        if (!value || value === 'preview' || busy) return;
        capture();
        if (value.startsWith('entry:')) {
            const entry = entries.find(i => i.entryId === value.slice(6));
            if (entry) showSettingsActionSheet({
                title: entry.name, runtime: pageRuntime, actions: [
                    { label: t('编辑'), onSelect: () => editEntry(entry) },
                    { label: t('删除'), danger: true, onSelect: () => void run(() => facade.intent.deleteVoiceEntry({ entryId: entry.entryId }), t('已删除')) },
                ],
            });
            return;
        }
        ({
            'select-preset': () => pickOption({
                title: t('选择 TTS 预设'), footer: presets.length ? '' : t('暂无预设，请先新建并保存'),
                options: presets.map(p => ({ value: p.presetId, label: p.name, selected: p.presetId === selectedPresetId })),
                onSelect: presetId => void run(async () => { const res = checked(await facade.intent.selectVoicePreset({ presetId })); if (!disposed) { draft = null; resetModels(); playback.stop(); } return res; }, t('已切换预设')),
            }),
            'select-preview-voice': () => pickOption({
                title: t('选择试听音色'), footer: entries.length ? '' : t('仓库暂无音色，可手动输入音色 ID'),
                options: entries.map(e => ({ value: e.voiceId, label: e.name, sub: t`音量 ${e.volume} dB`, selected: e.voiceId === previewDraft.voiceId.trim() })),
                onSelect: (voiceId) => { capture(); previewDraft.voiceId = voiceId; q('[data-tts-preview]').elements.voiceId.value = voiceId; playback.stop(); q('[data-tts-preview-status]').textContent = ''; syncPreviewVoice(); },
            }),
            'select-model': () => pickOption({
                title: t('选择模型'), options: models.map(m => ({ value: m, label: m, selected: m === draft.model })),
                onSelect: (model) => { draft.model = model; q('[data-tts-connection]').elements.model.value = model; syncModelControls(); },
            }),
            'new-preset': () => { draft = createDraft(); resetModels(); render(); },
            'delete-preset': () => {
                const presetId = draft.presetId;
                showConfirmDialog(container, t('删除 TTS 预设'), t('删除当前预设后需重新选择。音色仓库和已生成的音频不受影响。'), () => void run(async () => {
                    const res = checked(await facade.intent.deleteVoicePreset({ presetId }));
                    if (!disposed) { draft = null; resetModels(); playback.stop(); }
                    return res;
                }, t('已删除')), t('删除'), t('取消'), pageRuntime);
            },
            'load-models': () => void loadModels(),
            add: () => editEntry(),
            import: () => {
                const input = document.createElement('input');
                input.type = 'file'; input.accept = '.json,application/json';
                input.addEventListener('change', () => {
                    const file = input.files?.[0];
                    if (file && !disposed) void run(async () => facade.intent.importVoicePack({ source: JSON.parse(await file.text()), applySettings: false }), t('已导入'));
                }, { once: true });
                input.click();
            },
            export: () => { capture(); downloadTextFile('tts-voices.json', JSON.stringify({ type: QQ_VOICE_PACK_TYPE, version: QQ_VOICE_PACK_VERSION, library: entries }, null, 2), 'application/json'); },
        })[value]?.();
    };

    return {
        mount() {
            pageRuntime.addEventListener(container, 'click', onClick);
            renderPage();
            pageRuntime.addEventListener(container, 'input', (e) => {
                if (e.target.name === 'voiceId' && e.target.closest('[data-tts-preview]')) {
                    capture(); playback.stop(); syncPreviewVoice(); q('[data-tts-preview-status]').textContent = '';
                }
            });
            void load().catch(() => toast(t('读取 TTS 设置失败'), true));
        },
        dispose() { disposed = true; modelController?.abort(); playback.stop(); draft = null; },
    };
}
