import { t } from '../../i18n/index.js';
import { escapeHtml as esc, escapeHtmlAttr as attr } from '../../utils/dom-escape.js';
import { buildSettingsPageFrame } from '../layout/primitives.js';
import { bindSettingsGroupedControls } from '../ui/settings-controls.js';
import { showSettingsSheet, showSettingsActionSheet } from '../ui/settings-layer.js';
import { showConfirmDialog } from '../ui/confirm-dialog.js';
import { showToast } from '../ui/toast.js';
import { pickImageFiles } from '../services/media-upload/raw-picker.js';
import { bodyDialogueService as service } from '../../body-dialogue/runtime.js';
import { bodyDialogueDefaultPrompts, BODY_DIALOGUE_NUMBERS, composeBodyDialoguePrompt, hasBodyDialogueFeatures, normalizeBodyDialogueColor, normalizeBodyDialogueLanguage } from '../../body-dialogue/config.js';
import { createDialogueImages, createDialogueView } from '../../body-dialogue/renderer.js';
import { readDialogueLibrary, copyDialogueAsset, randomDialogueAppearance } from '../../body-dialogue/resources.js';
import { bodyDialogueRepository } from '../../body-dialogue/repository.js';
import { BODY_DIALOGUE_PACK_BYTES, readBodyDialoguePeoplePack } from '../../body-dialogue/people-pack.js';
import { pickJsonPackFile } from '../../qq-v2/ui/json-pack-actions.js';
import { downloadTextFile } from '../services/media-upload/download.js';
import { createBodyModuleSettings } from './body-modules.js';
import { BODY_DIALOGUE_EMOTIONS } from '../../body-dialogue/emotions.js';
import { normalizeQQContactVoice } from '../../qq-v2/voice/contact-voice.js';

const chevron = '<span class="phone-ios-row-chevron" aria-hidden="true">›</span>';
const searchIcon = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20L16.5 16.5"/></svg>';
const starIcon = (filled, size = 18) => filled
    ? `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.8l2.82 5.72 6.31.92-4.57 4.45 1.08 6.29L12 17.2l-5.64 2.98 1.08-6.29-4.57-4.45 6.31-.92L12 2.8z"/></svg>`
    : `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.2l2.68 5.44 6 .87-4.34 4.23 1.03 5.98L12 16.9l-5.37 2.82 1.03-5.98-4.34-4.23 6-.87L12 3.2z"/></svg>`;
const checkIcon = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg>';
const switchControl = (key, checked, label, disabled = false) => `<span class="phone-ios-switch"><input type="checkbox" role="switch" data-body-setting="${key}" aria-label="${attr(label)}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}><span class="phone-ios-switch-track" aria-hidden="true"></span></span>`;
const section = (label, html) => `<h2 class="phone-ios-group-header">${esc(label)}</h2><section class="phone-ios-group">${html}</section>`;
const action = (id, label, danger = false) => `<button type="button" class="phone-ios-row is-action${danger ? ' is-danger' : ''}" data-body-action="${id}">${esc(label)}</button>`;
const selects = {
    align: ['用户对白位置', { left: '靠左', right: '靠右' }],
    avatarShape: ['头像形状', { round: '圆形', rounded: '圆角方形', square: '方形' }],
    quote: ['装饰引号', { tail: '末尾 ”', pair: '两侧「」' }],
};

export function createBodyDialoguePage({ container, state, render, pageRuntime }) {
    let config = service.readConfig(), drafts = { ...config.prompts }, people = [], scope = service.getScope();
    let disposed = false, busy = false, loadVersion = 0, groupedCleanup = () => {}, previewViews = [], previewFrame = null;
    let peopleImages = createDialogueImages();
    const personAvatarUrls = new Map();
    let peopleQuery = '', peopleFilter = 'all', peopleSelecting = false, composingPeopleSearch = false;
    const selectedPeopleIds = new Set();
    let backgroundImages = createDialogueImages(), backgroundValue = null, backgroundMediaId = '', backgroundVersion = 0;
    let sheet = null, personDraft = null, personCard = '', personVersion = 0;
    let cancelPackPick = () => {};
    let confirmation = null;
    const expanded = new Set();
    let hiddenSelects = '';
    let styleRows = {}, activeStyleRows = [];
    const q = selector => container.querySelector(selector);
    const toast = (message, error = false) => { if (!disposed) showToast(container, message, error, pageRuntime); };
    const validPerson = token => !disposed && token === personVersion && service.getScope().card === personCard;
    const handleError = error => toast(error?.message || '操作失败，请重试', true);
    const moduleSettings = createBodyModuleSettings({ container, pageRuntime, onChange: () => { if (!disposed) updateInjection(); } });
    const canUseStrictNamed = () => config.base && (config.avatar || config.voice);
    const promptEditor = (key, owner) => {
        const dirty = drafts[key] !== config.prompts[key];
        const id = `yuzi-body-prompt-${owner}`;
        const label = { name: '姓名规则 · 头像与朗读共用', emotion: '情绪提示词', anonymousRole: '未知人物与路人提示词', base: '基础提示词', bilingual: '双语提示词', tone: '语气标记提示词',
            prosody: '语速与表现力提示词', punctuation: '标点表达提示词' }[key];
        return `<div class="yuzi-body-prompt-editor"><label class="phone-ios-field-label" for="${id}">${label}</label>
            <textarea class="phone-ios-field" id="${id}" data-body-prompt="${key}">${esc(drafts[key])}</textarea>
            <div class="yuzi-body-prompt-actions"><button type="button" class="phone-ios-mini-btn" data-body-restore="${key}">恢复默认</button>
                <span class="phone-ios-badge is-danger" data-body-dirty="${key}" ${dirty ? '' : 'hidden'}>未保存</span>
                <button type="button" class="phone-ios-mini-btn" data-body-save="${key}" ${dirty && !busy ? '' : 'disabled'}>保存</button></div></div>`;
    };
    const disclosure = (id, title, content, toggle = '') => `<div class="yuzi-body-module">
        <div class="yuzi-body-module-head"><button type="button" class="phone-ios-row is-tappable" data-body-expand="${id}" aria-expanded="${expanded.has(id)}" aria-controls="yuzi-body-panel-${id}"><span class="phone-ios-row-label">${esc(title)}</span>${chevron}</button>
        ${toggle ? switchControl(toggle, config[toggle], title) : ''}</div>
        <div class="yuzi-body-module-content" id="yuzi-body-panel-${id}" ${expanded.has(id) ? '' : 'hidden'}>${content}</div></div>`;
    const numberRow = key => {
        const [label, min, max, step, unit] = BODY_DIALOGUE_NUMBERS[key], id = `yuzi-body-${key}`;
        return `<div class="phone-ios-row"><span class="phone-ios-row-label">${label}</span>
            <div class="phone-ios-stepper" data-settings-stepper="${id}" data-settings-repeat data-step="${step}" data-unit="${unit}">
                <button type="button" class="phone-ios-stepper-btn" data-direction="-1" aria-label="减少${label}" ${config[key] <= min ? 'disabled' : ''}>−</button>
                <button type="button" class="phone-ios-stepper-value is-editable" data-body-number="${key}" aria-label="设置${label}">${config[key]}${unit}</button>
                <button type="button" class="phone-ios-stepper-btn" data-direction="1" aria-label="增加${label}" ${config[key] >= max ? 'disabled' : ''}>+</button></div>
            <input id="${id}" type="number" data-body-setting="${key}" min="${min}" max="${max}" step="${step}" value="${config[key]}" hidden></div>`;
    };
    const selectRow = key => {
        const [label, options] = selects[key], id = `yuzi-body-${key}`;
        const control = `<div class="phone-ios-row yuzi-body-segment-row"><span class="phone-ios-row-label">${label}</span><div class="phone-ios-seg" role="group" aria-label="${label}" data-settings-seg="${id}">${Object.entries(options).map(([value, text]) => `<button type="button" class="phone-ios-seg-item" data-value="${value}" aria-pressed="${config[key] === value}">${text}</button>`).join('')}</div></div>`;
        hiddenSelects += `<select id="${id}" data-body-setting="${key}" hidden>${Object.entries(options).map(([value, text]) => `<option value="${value}" ${config[key] === value ? 'selected' : ''}>${text}</option>`).join('')}</select>`;
        return control;
    };
    const colorRow = (key, label, fallback) => `<label class="phone-ios-row"><span class="phone-ios-row-label">${label}</span><input class="yuzi-body-color" type="color" data-body-setting="${key}" value="${attr(config[key] || fallback)}" aria-label="${label}"></label>`;
    function updateStatus() {
        const status = service.getStatus(), node = q('[data-body-status]');
        if (!node) return;
        node.textContent = status.message;
        node.classList.toggle('is-danger', status.state === 'error');
    }
    function updateDrafts() {
        container.querySelectorAll('[data-body-prompt]').forEach(input => { if (input.value !== drafts[input.dataset.bodyPrompt]) input.value = drafts[input.dataset.bodyPrompt]; });
        container.querySelectorAll('[data-body-dirty]').forEach(node => { node.hidden = drafts[node.dataset.bodyDirty] === config.prompts[node.dataset.bodyDirty]; });
        container.querySelectorAll('[data-body-save]').forEach(button => { button.disabled = busy || drafts[button.dataset.bodySave] === config.prompts[button.dataset.bodySave]; });
    }
    function resetPeopleImages() {
        peopleImages.dispose();
        peopleImages = createDialogueImages();
        personAvatarUrls.clear();
    }
    function resetPeopleControls() {
        peopleQuery = '';
        peopleFilter = 'all';
        peopleSelecting = false;
        selectedPeopleIds.clear();
        const search = q('[data-body-people-search]');
        if (search) search.value = '';
    }
    function getVisiblePeople() {
        const keyword = peopleQuery.trim().toLocaleLowerCase();
        return people.filter(person => {
            if (peopleFilter === 'favorite' && !person.favorite) return false;
            if (keyword && !person.name.toLocaleLowerCase().includes(keyword)) return false;
            return true;
        });
    }
    function updatePeople({ resetImages = false } = {}) {
        if (resetImages) resetPeopleImages();
        const images = peopleImages;
        const panel = q('#yuzi-body-panel-people');
        if (!panel) return;
        const existingIds = new Set(people.map(person => person.id));
        for (const id of [...selectedPeopleIds]) if (!existingIds.has(id)) selectedPeopleIds.delete(id);
        const hasCard = Boolean(scope.card), hasPeople = hasCard && people.length > 0;
        if (!hasPeople) { peopleSelecting = false; selectedPeopleIds.clear(); }

        const tools = q('[data-body-people-tools]');
        const list = q('[data-body-people-list]');
        const normalActions = q('[data-body-people-normal-actions]');
        const batchActions = q('[data-body-people-batch-actions]');
        if (tools) tools.hidden = !hasPeople;

        const search = q('[data-body-people-search]');
        if (search && search.value !== peopleQuery) search.value = peopleQuery;
        const clearBtn = q('[data-body-action="clear-people-search"]');
        if (clearBtn) clearBtn.hidden = !peopleQuery;

        const favCount = people.filter(person => person.favorite).length;
        const allCountEl = q('[data-body-people-count="all"]');
        const favCountEl = q('[data-body-people-count="favorite"]');
        if (allCountEl) allCountEl.textContent = String(people.length);
        if (favCountEl) favCountEl.textContent = String(favCount);
        container.querySelectorAll('[data-body-people-filter]').forEach(button => {
            button.setAttribute('aria-pressed', String(button.dataset.bodyPeopleFilter === peopleFilter));
        });

        const toggleSelectBtn = q('[data-body-action="toggle-people-select"]');
        if (toggleSelectBtn) {
            toggleSelectBtn.textContent = peopleSelecting ? '完成' : '多选';
            toggleSelectBtn.classList.toggle('is-active', peopleSelecting);
        }

        const visible = hasPeople ? getVisiblePeople() : [];
        const selectBar = q('[data-body-people-select-bar]');
        if (selectBar) selectBar.hidden = !hasPeople || !peopleSelecting;
        if (peopleSelecting && hasPeople) {
            const visibleIds = new Set(visible.map(person => person.id));
            const allVisibleSelected = visible.length > 0 && visible.every(person => selectedPeopleIds.has(person.id));
            const selectAllBtn = q('[data-body-action="toggle-people-select-all"]');
            if (selectAllBtn) {
                selectAllBtn.textContent = allVisibleSelected ? '取消全选' : '全选';
                selectAllBtn.disabled = visible.length === 0;
            }
            const hiddenSelected = [...selectedPeopleIds].filter(id => !visibleIds.has(id)).length;
            const meta = q('[data-body-people-select-meta]');
            if (meta) {
                meta.textContent = hiddenSelected > 0
                    ? `已选 ${selectedPeopleIds.size} 人（另含 ${hiddenSelected}）`
                    : `已选 ${selectedPeopleIds.size} 人`;
            }
        }

        if (list) {
            if (!hasCard) {
                list.innerHTML = '<p class="phone-ios-row-empty">请先打开一张角色卡</p>';
            } else if (!people.length) {
                list.innerHTML = '<p class="phone-ios-row-empty">尚未创建人物</p>';
            } else if (!visible.length) {
                const keyword = peopleQuery.trim();
                const emptyText = keyword
                    ? (peopleFilter === 'favorite' ? `收藏中未找到“${keyword}”` : `未找到名为“${keyword}”的人物`)
                    : '还没有收藏的人物，点列表右侧星标即可收藏';
                list.innerHTML = `<p class="phone-ios-row-empty">${esc(emptyText)}</p>`;
            } else {
                list.innerHTML = visible.map(person => {
                    const cachedUrl = person.avatar?.mediaId ? personAvatarUrls.get(person.avatar.mediaId) : '';
                    const avatarHtml = cachedUrl
                        ? `<img class="phone-ios-thumb" src="${attr(cachedUrl)}" alt="">`
                        : `<span class="yuzi-body-person-initial" data-body-avatar-person="${attr(person.id)}">${esc(Array.from(person.name)[0] || '?')}</span>`;
                    if (peopleSelecting) {
                        const checked = selectedPeopleIds.has(person.id);
                        return `<div class="yuzi-body-person-item">
                            <button type="button" class="phone-ios-row is-tappable yuzi-body-person-main" data-body-person-select="${attr(person.id)}" aria-pressed="${checked}">
                                <span class="yuzi-body-person-check${checked ? ' is-checked' : ''}" aria-hidden="true">${checked ? checkIcon : ''}</span>
                                ${avatarHtml}
                                <span class="phone-ios-row-label yuzi-body-person-name-wrap">
                                    <span class="phone-ios-row-title">${esc(person.name)}</span>
                                    ${person.favorite ? `<span class="yuzi-body-star-mark is-inline" aria-label="已收藏">${starIcon(true, 14)}</span>` : ''}
                                </span>
                            </button>
                        </div>`;
                    }
                    return `<div class="yuzi-body-person-item">
                        <button type="button" class="phone-ios-row is-tappable yuzi-body-person-main" data-body-person="${attr(person.id)}">
                            ${avatarHtml}
                            <span class="phone-ios-row-label phone-ios-row-title">${esc(person.name)}</span>
                        </button>
                        <button type="button" class="yuzi-body-person-fav${person.favorite ? ' is-favorite' : ''}" data-body-person-fav="${attr(person.id)}" aria-label="${attr(`${person.favorite ? '取消收藏' : '收藏'}${person.name}`)}" aria-pressed="${Boolean(person.favorite)}">${starIcon(Boolean(person.favorite), 18)}</button>
                        ${chevron}
                    </div>`;
                }).join('');

                const byId = new Map(visible.map(person => [person.id, person]));
                list.querySelectorAll('[data-body-avatar-person]').forEach(avatar => {
                    const person = byId.get(avatar.dataset.bodyAvatarPerson);
                    if (!person?.avatar) return;
                    const mediaId = person.avatar.mediaId;
                    void images.load(person.avatar).then(url => {
                        if (disposed || images !== peopleImages || !url) return;
                        if (mediaId) personAvatarUrls.set(mediaId, url);
                        if (!container.contains(avatar)) return;
                        const image = document.createElement('img');
                        image.className = 'phone-ios-thumb'; image.alt = '';
                        image.onload = () => { if (!disposed && container.contains(avatar)) avatar.replaceWith(image); };
                        image.src = url;
                    }).catch(() => { /* Keep the initial when the stored avatar cannot be read. */ });
                });
            }
        }

        if (normalActions) normalActions.hidden = !hasCard || peopleSelecting;
        if (batchActions) batchActions.hidden = !hasCard || !peopleSelecting;
        const deleteSelectedBtn = q('[data-body-action="delete-selected-people"]');
        if (deleteSelectedBtn) {
            const count = selectedPeopleIds.size;
            deleteSelectedBtn.disabled = busy || count === 0;
            deleteSelectedBtn.textContent = count > 0 ? `删除所选 (${count})` : '删除所选';
        }

        const scopeNode = q('[data-body-scope]');
        if (scopeNode) scopeNode.textContent = (scope.name || '未选择角色卡') + (scope.card ? ' · 同一卡不同聊天共用' : '');
        updateInjection();
    }
    function updateInjection() {
        const preview = q('.yuzi-body-injection');
        if (preview) preview.textContent = composeBodyDialoguePrompt(config, people, service.getModulePrompt())
            || (config.enabled ? t('没有需要写入的提示词，不注入任何内容。') : '总开关已关闭，不注入任何内容。');
    }
    function paintPreview() {
        cancelAnimationFrame(previewFrame); previewFrame = null;
        previewViews.splice(0).forEach(view => view.dispose());
        const preview = q('[data-body-preview]');
        preview.replaceChildren();
        const narration = document.createElement('p'); narration.className = 'yuzi-body-preview-narration'; narration.textContent = '傍晚，门口传来轻轻的脚步声。'; preview.append(narration);
        const renderDialogue = hasBodyDialogueFeatures(config);
        for (const dialogue of [{ name: '小玉', emotion: '开心', text: '你终于来了。', originalText: config.bilingual ? 'やっと来てくれたんだね。' : '' },
            { name: scope.userName || '旅人', emotion: '平静', text: '嗯，让你久等了。', originalText: config.bilingual ? 'うん、待たせちゃったね。' : '' }]) {
            if (!renderDialogue) {
                const line = document.createElement('p'); line.textContent = `「${dialogue.text}」`; preview.append(line);
                continue;
            }
            const view = createDialogueView({ dialogue, config, userName: scope.userName || '旅人', onPlay: () => toast('这是样式预览，不会调用语音服务') });
            preview.append(view.node); previewViews.push(view);
        }
    }
    function updatePreview(next = config) {
        cancelAnimationFrame(previewFrame);
        previewFrame = requestAnimationFrame(() => {
            previewFrame = null;
            if (!disposed) previewViews.forEach(view => view.updateStyle(next));
        });
    }
    function updateBubbleBackground() {
        const value = q('[data-body-background-value]'), asset = config.bubbleBackground;
        if (value === backgroundValue && (asset?.mediaId || '') === backgroundMediaId) return;
        backgroundImages.dispose();
        const images = backgroundImages = createDialogueImages();
        backgroundValue = value; backgroundMediaId = asset?.mediaId || '';
        if (!value) return;
        value.innerHTML = `${asset ? '<img class="phone-ios-thumb" alt="通用气泡背景">' : '未设置'}${chevron}`;
        const image = value.querySelector('img');
        if (image) void images.load(asset).then(url => {
            if (!disposed && value.contains(image) && url) image.src = url;
        }).catch(handleError);
    }
    function updateControls() {
        updateStyleRows();
        container.querySelectorAll('[data-body-setting]').forEach(input => {
            const value = config[input.dataset.bodySetting];
            if (input.type === 'checkbox') input.checked = value;
            else if (input.value !== String(value)) {
                // Empty colors intentionally display the existing fallback swatch.
                if (input.type === 'color' && !value) return;
                input.value = value;
                input.dispatchEvent(new Event('input', { bubbles: true }));
            }
        });
        const strictEnabled = canUseStrictNamed();
        const strictSwitch = q('[data-body-setting="strictNamed"]');
        strictSwitch.disabled = !strictEnabled;
        strictSwitch.closest('.phone-ios-row').classList.toggle('is-disabled', !strictEnabled);
        const originalSwitch = q('[data-body-setting="readOriginal"]');
        originalSwitch.disabled = !config.bilingual;
        originalSwitch.closest('.phone-ios-row').classList.toggle('is-disabled', !config.bilingual);
        updateInjection();
        updateDrafts(); updateStatus(); updateBubbleBackground();
    }
    function updateStyleRows() {
        const rows = styleRows[config.bubble ? 'bubble' : 'quote'];
        if (rows === activeStyleRows) return;
        // Direct row siblings keep the shared separators and last-row rules intact.
        activeStyleRows.forEach(row => row.remove());
        q('#yuzi-body-panel-style').append(...rows);
        activeStyleRows = rows;
    }
    function paint() {
        if (disposed) return;
        const scrollTop = q('.phone-settings-scroll')?.scrollTop || 0;
        hiddenSelects = '';
        groupedCleanup();
        const style = `<label class="phone-ios-row"><span class="phone-ios-row-label">气泡样式</span>${switchControl('bubble', config.bubble, '气泡样式')}</label>
            ${selectRow('align')}${numberRow('nameSize')}${colorRow('nameColor', '姓名强调色', '#aa526c')}
            ${numberRow('fontSize')}${numberRow('lineHeight')}${colorRow('textColor', '对白文字色', '#253047')}
            ${numberRow('width')}${numberRow('spacing')}${numberRow('avatarSize')}${selectRow('avatarShape')}`;
        styleRows = Object.fromEntries([
            ['bubble', colorRow('bubbleColor', '通用气泡底色', '#ffffff')
                + `<button type="button" class="phone-ios-row is-tappable" data-body-action="bubble-background"><span class="phone-ios-row-label">通用气泡背景</span><span class="phone-ios-row-value" data-body-background-value></span></button>`
                + numberRow('radius') + numberRow('paddingInline')],
            ['quote', selectRow('quote') + numberRow('quoteSize') + colorRow('quoteColor', '引号颜色', '#aa526c')],
        ].map(([mode, html]) => {
            const template = document.createElement('template'); template.innerHTML = html;
            return [mode, [...template.content.children]];
        }));
        activeStyleRows = [];
        container.innerHTML = buildSettingsPageFrame({ title: '正文对话气泡', bodyClass: 'phone-app-body phone-settings-scroll phone-ios-grouped-page yuzi-body-settings', bodyHtml: `
            <section class="phone-ios-group"><label class="phone-ios-row"><span class="phone-ios-row-label">启用正文对话气泡</span>${switchControl('enabled', config.enabled, '启用正文对话气泡')}</label>${numberRow('layers')}</section>
            <p class="phone-ios-group-footer">${t("总开关开启后，仅启用模块的提示词会写入当前角色绑定的主世界书。")}</p>
            ${section('正文美化模块', disclosure('base', '基础格式', promptEditor('base', 'base')
                    + `<label class="phone-ios-row${canUseStrictNamed() ? '' : ' is-disabled'}"><span class="phone-ios-row-label">仅匹配带姓名对白</span>${switchControl('strictNamed', config.strictNamed, '仅匹配带姓名对白', !canUseStrictNamed())}</label>`, 'base')
                + disclosure('avatar', '头像与姓名', promptEditor('name', 'avatar')
                    + disclosure('anonymousRole', '未知人物与路人规则', promptEditor('anonymousRole', 'anonymousRole'), 'anonymousRole')
                    + disclosure('emotion', '情绪', promptEditor('emotion', 'emotion'), 'emotion'), 'avatar')
                + disclosure('bilingual', '双语模式', promptEditor('bilingual', 'bilingual'), 'bilingual')
                + disclosure('voice', '正文朗读', promptEditor('name', 'voice')
                    + `<label class="phone-ios-row"><span class="phone-ios-row-label">语音预生成</span>${switchControl('preGenerate', config.preGenerate, '语音预生成')}</label><p class="phone-ios-group-footer">正文生成完成后，按顺序提前生成最新一楼的对白语音，仅缓存，不自动播放。</p>`
                    + `<label class="phone-ios-row"><span class="phone-ios-row-label">重roll</span>${switchControl('reroll', config.reroll, '重roll')}</label><p class="phone-ios-group-footer">已有语音时，在播放键旁显示重roll按钮；重新生成后播放，成功替换旧语音，失败保留。</p>`
                    + `<label class="phone-ios-row${config.bilingual ? '' : ' is-disabled'}"><span class="phone-ios-row-label">朗读双语</span>${switchControl('readOriginal', config.readOriginal, '朗读双语', !config.bilingual)}</label><p class="phone-ios-group-footer">开启读上方原文，关闭读下方译文。</p>`
                    + disclosure('tone', '语气标记', promptEditor('tone', 'tone'), 'tone')
                    + disclosure('prosody', '语速与表现力', promptEditor('prosody', 'prosody'), 'prosody')
                    + disclosure('punctuation', '标点表达', promptEditor('punctuation', 'punctuation'), 'punctuation')
                    + '<p class="phone-ios-group-footer">共用设置 → TTS 的当前连接，点击对白尾部播放。</p>', 'voice')
                + '<div data-body-module-list></div>')}
            ${section('人物', disclosure('people', '人物管理', `
                <div class="yuzi-body-people-tools" data-body-people-tools hidden>
                    <div class="yuzi-body-people-search">
                        <span class="yuzi-body-people-search-icon" aria-hidden="true">${searchIcon}</span>
                        <input type="search" class="phone-ios-field yuzi-body-people-search-input" data-body-people-search value="${attr(peopleQuery)}" placeholder="搜索人物名字" aria-label="搜索人物名字" autocomplete="off">
                        <button type="button" class="yuzi-body-people-search-clear" data-body-action="clear-people-search" aria-label="清空搜索" ${peopleQuery ? '' : 'hidden'}>×</button>
                    </div>
                    <div class="yuzi-body-people-bar">
                        <div class="phone-ios-seg" role="group" aria-label="人物筛选">
                            <button type="button" class="phone-ios-seg-item yuzi-body-people-tab" data-body-people-filter="all" aria-pressed="${peopleFilter === 'all'}"><span>全部</span><span class="yuzi-body-people-count" data-body-people-count="all">0</span></button>
                            <button type="button" class="phone-ios-seg-item yuzi-body-people-tab" data-body-people-filter="favorite" aria-pressed="${peopleFilter === 'favorite'}"><span class="yuzi-body-star-mark" aria-hidden="true">★</span><span>收藏</span><span class="yuzi-body-people-count" data-body-people-count="favorite">0</span></button>
                        </div>
                        <button type="button" class="phone-ios-mini-btn yuzi-body-people-select-toggle" data-body-action="toggle-people-select">多选</button>
                    </div>
                    <div class="yuzi-body-people-select-bar" data-body-people-select-bar hidden>
                        <button type="button" class="phone-ios-mini-btn yuzi-body-people-select-all" data-body-action="toggle-people-select-all">全选</button>
                        <span class="yuzi-body-people-select-meta" data-body-people-select-meta aria-live="polite">已选 0 人</span>
                    </div>
                </div>
                <div class="yuzi-body-people-list" data-body-people-list></div>
                <div class="yuzi-body-people-actions" data-body-people-normal-actions hidden>${action('new-person', '新建人物')}${action('import-people', '导入人物配置')}${action('export-people', '导出全部人物配置')}</div>
                <div class="yuzi-body-people-actions" data-body-people-batch-actions hidden><button type="button" class="phone-ios-row is-action is-danger" data-body-action="delete-selected-people" disabled>删除所选</button></div>`))}
            <p class="phone-ios-group-footer" data-body-scope></p>
            ${section('美化', '<div class="yuzi-body-preview" data-body-preview></div>' + disclosure('style', '美化参数', style))}
            <section class="phone-ios-group">${disclosure('injection', t("查看写入内容"),
                `<p class="phone-ios-group-footer">${t("角色卡主世界书 · D0 · 顺序 999 · 蓝灯")}</p><pre class="yuzi-body-injection"></pre>`)}</section>
            <p class="phone-ios-group-footer" data-body-status role="status"></p>
            <section class="phone-ios-group">${action('sync', '重新同步世界书')}</section>${hiddenSelects}` });
        updateStyleRows(); moduleSettings.mount(q('[data-body-module-list]'));
        paintPreview(); updatePeople(); updateBubbleBackground();
        groupedCleanup = bindSettingsGroupedControls(container, pageRuntime, () => !busy && !disposed);
        q('.phone-settings-scroll').scrollTop = scrollTop;
        updateStatus();
    }
    async function loadPeople() {
        const token = ++loadVersion, nextScope = service.getScope();
        const records = await service.listPeople();
        if (disposed || token !== loadVersion || nextScope.card !== service.getScope().card) return;
        scope = nextScope; people = records; updatePeople({ resetImages: true });
    }
    async function save(next, promptKey = '') {
        if (busy || disposed) return;
        const previous = config;
        busy = true; updateDrafts();
        try {
            const status = await service.saveConfig(next);
            if (disposed) return;
            config = service.readConfig();
            if (promptKey && drafts[promptKey] === next.prompts[promptKey]) drafts[promptKey] = config.prompts[promptKey];
            if (status?.state === 'error') toast(`设置已保存；${status.message}`, true);
        } catch (error) { handleError(error); }
        finally {
            config = service.readConfig(); busy = false;
            for (const key of Object.keys(drafts)) if (drafts[key] === previous.prompts[key]) drafts[key] = config.prompts[key];
            if (!disposed) {
                updateControls();
                if (['base', 'bubble', 'avatar', 'emotion', 'voice', 'bilingual'].some(key => previous[key] !== config[key])) paintPreview();
                else updatePreview();
            }
        }
    }
    function closeSheet() { sheet?.close(); sheet = null; }
    function closeConfirmation() { confirmation?.close(); confirmation = null; }
    async function exportPeople() {
        const card = service.getScope().card;
        busy = true;
        try {
            const pack = await service.exportPeople(card);
            if (disposed || service.getScope().card !== card) return;
            downloadTextFile('玉子手机-正文人物配置.json', JSON.stringify(pack), 'application/json');
            toast(`已导出全部 ${pack.people.length} 位人物`);
        } catch (error) { handleError(error); }
        finally { busy = false; }
    }
    function importPeople() {
        cancelPackPick();
        personCard = service.getScope().card;
        const card = personCard, token = ++personVersion;
        cancelPackPick = pickJsonPackFile(async source => {
            if (!validPerson(token)) return;
            busy = true;
            let incoming, existing;
            try {
                incoming = await readBodyDialoguePeoplePack(source, () => validPerson(token));
                existing = await service.listPeople();
            } finally { busy = false; }
            if (!validPerson(token)) return;
            const names = new Set(existing.map(person => person.name));
            const duplicates = incoming.filter(person => names.has(person.name)).length;
            const favorites = incoming.filter(person => person.favorite).length;
            closeSheet(); closeConfirmation();
            const content = duplicates ? document.createElement('label') : null;
            if (content) {
                content.className = 'phone-ios-row';
                content.innerHTML = '<span class="phone-ios-row-label">覆盖同名人物</span><span class="phone-ios-switch"><input type="checkbox" role="switch" data-people-overwrite aria-label="覆盖同名人物"><span class="phone-ios-switch-track" aria-hidden="true"></span></span>';
            }
            const message = `将导入当前角色卡「${service.getScope().name}」的 ${incoming.length} 位人物${favorites ? `（含 ${favorites} 位收藏）` : ''}。`
                + (duplicates ? `\n其中 ${duplicates} 位与本地同名，默认保留本地；开启覆盖将替换其整套配置（含收藏状态），其他人物不受影响。` : '')
                + '\n音色使用你的 TTS 连接；不导入密钥，也不自动开启正文模块。';
            confirmation = showConfirmDialog(container, '导入人物配置', message, () => {
                if (busy || !validPerson(token)) return;
                busy = true;
                const overwrite = content?.querySelector('[data-people-overwrite]')?.checked === true;
                void service.importPeople(card, incoming, overwrite, () => validPerson(token)).then(async counts => {
                    if (!validPerson(token)) return;
                    await loadPeople();
                    toast(`已新增 ${counts.added} 位，覆盖 ${counts.replaced} 位，保留 ${counts.skipped} 位同名人物`);
                }).catch(handleError).finally(() => { busy = false; });
            }, '导入', '取消', pageRuntime, { content });
        }, { runtime: pageRuntime, maxBytes: BODY_DIALOGUE_PACK_BYTES,
            onError: message => { if (validPerson(token)) toast(message, true); } });
    }
    async function togglePersonFavorite(id) {
        const card = service.getScope().card;
        if (!card || busy) return;
        const index = people.findIndex(person => person.id === id);
        if (index < 0) return;
        const target = people[index], nextFavorite = !target.favorite;
        personCard = card; const token = ++personVersion;
        busy = true;
        try {
            const saved = await service.setPersonFavorite(card, id, nextFavorite);
            if (!validPerson(token)) return;
            const currentIndex = people.findIndex(person => person.id === saved.id);
            if (currentIndex >= 0) people[currentIndex] = saved;
            updatePeople();
            toast(saved.favorite ? `已收藏“${saved.name}”` : `已取消收藏“${saved.name}”`);
        } catch (error) { handleError(error); }
        finally { busy = false; if (!disposed) updatePeople(); }
    }
    function deleteSelectedPeople() {
        const card = service.getScope().card;
        if (!card || busy || !selectedPeopleIds.size) return;
        const targets = people.filter(person => selectedPeopleIds.has(person.id));
        if (!targets.length) return;
        personCard = card; const token = ++personVersion;
        closeSheet(); closeConfirmation();
        const previewNames = targets.length <= 5 ? `\n包括：${targets.map(person => person.name).join('、')}` : '';
        confirmation = showConfirmDialog(container, '删除选中人物',
            `确定删除选中的 ${targets.length} 位人物资料？不会删除 QQ 仓库的原素材。${previewNames}`, () => {
                if (busy || !validPerson(token)) return;
                busy = true; updatePeople();
                void service.deletePeople(card, targets.map(person => person.id)).then(async removed => {
                    if (!validPerson(token)) return;
                    peopleSelecting = false; selectedPeopleIds.clear();
                    await loadPeople();
                    toast(`已删除 ${removed.length} 位人物`);
                }).catch(handleError).finally(() => { busy = false; if (!disposed) updatePeople(); });
            }, `删除 (${targets.length})`, '取消', pageRuntime);
    }
    async function editPerson(person) {
        if (!service.getScope().card || busy) return;
        personCard = service.getScope().card; const token = ++personVersion;
        personDraft = person ? { ...structuredClone(person), favorite: Boolean(person.favorite) }
            : { name: '', favorite: false, language: '', avatar: null, frame: null, bubble: null, voice: null };
        personDraft.emotionAvatars ||= {};
        if (!person) {
            busy = true;
            try { Object.assign(personDraft, await randomDialogueAppearance()); }
            catch (error) { handleError(error); }
            finally { busy = false; }
        }
        if (validPerson(token)) showPerson();
    }
    function showPerson() {
        if (!validPerson(personVersion)) return;
        const draft = personDraft, token = personVersion;
        closeSheet();
        const urls = []; let alive = true;
        const release = () => { alive = false; urls.splice(0).forEach(url => URL.revokeObjectURL(url)); };
        const slots = [['avatar', '默认头像'], ...(config.emotion ? [['emotions', '情绪头像']] : []), ['frame', '头像框'], ['bubble', '气泡'], ['voice', '音色']];
        sheet = showSettingsSheet({ title: draft.id ? '编辑人物' : '新建人物', runtime: pageRuntime, onClose: release, className: 'phone-settings-page',
            doneText: '保存', onDone: overlay => {
                if (busy || !alive || !validPerson(token)) return false;
                busy = true;
                const controls = [...overlay.querySelectorAll('button, input')];
                controls.forEach(control => { control.disabled = true; });
                void service.savePerson(personCard, draft).then(async saved => {
                    if (!alive || !validPerson(token)) return;
                    closeSheet();
                    const index = people.findIndex(person => person.id === saved.id), previous = people[index];
                    if (previous && previous.name === saved.name && previous.avatar?.mediaId === saved.avatar?.mediaId
                        && !(draft.avatar?.blob instanceof Blob)) {
                        people[index] = saved; updatePeople();
                    } else await loadPeople();
                    toast('人物已保存');
                }).catch(handleError).finally(() => { busy = false; controls.forEach(control => { control.disabled = false; }); if (alive) updatePersonColor(); });
                return false;
            },
            bodyHtml: `<section class="phone-ios-group">
                    <label class="phone-ios-row is-block"><span class="phone-ios-field-label">姓名</span><input class="phone-ios-field" data-person-name value="${attr(draft.name)}" placeholder="填写正文中的姓名" autocomplete="off"></label>
                    <label class="phone-ios-row"><span class="phone-ios-row-label">收藏此人物</span><span class="phone-ios-switch"><input type="checkbox" role="switch" data-person-favorite aria-label="收藏此人物" ${draft.favorite ? 'checked' : ''}><span class="phone-ios-switch-track" aria-hidden="true"></span></span></label>
                </section>
                ${section('形象与声音', slots.map(([key, label]) => `<button type="button" class="phone-ios-row is-tappable" data-person-slot="${key}"><span class="phone-ios-row-label">${label}</span><span class="phone-ios-row-value" data-person-slot-value="${key}">${key === 'emotions' ? `${BODY_DIALOGUE_EMOTIONS.filter(({ id }) => draft.emotionAvatars[id]).length} / ${BODY_DIALOGUE_EMOTIONS.length}` : key === 'voice' ? esc(draft.voice?.name || '未设置') : draft[key] ? `<img class="phone-ios-thumb" alt="${label}" data-person-thumb="${key}">` : '未设置'}${chevron}</span></button>`).join('')
                    + `<label class="phone-ios-row"><span class="phone-ios-row-label">语言</span><input class="phone-ios-inline-input" type="text" data-person-language aria-label="语言" value="${attr(normalizeBodyDialogueLanguage(draft.language))}" placeholder="默认" autocomplete="off"></label>
                    <div class="phone-ios-row"><span class="phone-ios-row-label">对白文字色</span><div class="phone-ios-row-actions">
                        <input class="yuzi-body-color" type="color" data-person-color aria-label="人物对白文字色">
                        <button type="button" class="phone-ios-mini-btn" data-body-action="reset-person-color">恢复默认</button>
                    </div></div>`)}
                <p class="phone-ios-group-footer">头像上传保留原图；仓库素材选取后独立保存。对白文字色默认跟随美化参数，单独设置后固定。</p>
                ${draft.id ? `<section class="phone-ios-group">${action('delete-person', '删除人物', true)}</section>` : ''}` });
        if (!sheet) return;
        const name = sheet.overlay.querySelector('[data-person-name]');
        sheet.bind(name, 'input', () => { draft.name = name.value; });
        const favorite = sheet.overlay.querySelector('[data-person-favorite]');
        sheet.bind(favorite, 'change', () => { draft.favorite = favorite.checked; });
        const language = sheet.overlay.querySelector('[data-person-language]');
        sheet.bind(language, 'input', () => { draft.language = language.value; });
        const color = sheet.overlay.querySelector('[data-person-color]');
        const resetColor = sheet.overlay.querySelector('[data-body-action="reset-person-color"]');
        const updatePersonColor = () => {
            const custom = normalizeBodyDialogueColor(draft.textColor);
            color.value = custom || service.readConfig().textColor || getComputedStyle(container).getPropertyValue('--yuzi-body-default-text').trim();
            resetColor.disabled = !custom;
            resetColor.textContent = custom ? '恢复默认' : '跟随默认';
        };
        updatePersonColor();
        sheet.bind(color, 'input', () => {
            if (busy || !alive || !validPerson(token)) return;
            draft.textColor = color.value; updatePersonColor();
        });
        sheet.bind(sheet.overlay, 'click', event => {
            if (busy) return;
            const slot = event.target.closest('[data-person-slot]')?.dataset.personSlot;
            if (slot === 'emotions') { showEmotionAvatars(); return; }
            if (slot) { void selectAsset(slot).catch(handleError); return; }
            const actionId = event.target.closest('[data-body-action]')?.dataset.bodyAction;
            if (actionId === 'reset-person-color' && validPerson(token)) { draft.textColor = ''; updatePersonColor(); return; }
            if (actionId === 'delete-person') {
                if (!validPerson(token)) return;
                closeSheet(); closeConfirmation();
                confirmation = showConfirmDialog(container, '删除人物', `删除“${draft.name}”的正文人物资料？不会删除 QQ 仓库的原素材。`, () => {
                    if (busy || !validPerson(token)) return;
                    busy = true;
                    void service.deletePerson(personCard, draft.id).then(async () => { if (validPerson(token)) await loadPeople(); })
                        .catch(error => { if (validPerson(token)) showPerson(); handleError(error); }).finally(() => { busy = false; });
                }, '删除', '取消', pageRuntime, { onCancel: () => { if (validPerson(token)) showPerson(); } });
            }
        });
        for (const [slot] of slots.filter(([key]) => key !== 'voice')) {
            const asset = draft[slot], image = sheet.overlay.querySelector(`[data-person-thumb="${slot}"]`);
            if (!asset || !image) continue;
            void (asset.blob ? Promise.resolve(asset) : bodyDialogueRepository.getMedia(asset.mediaId)).then(media => {
                if (!alive || !validPerson(token) || !image.isConnected || !media?.blob) return;
                const url = URL.createObjectURL(media.blob); urls.push(url); image.src = url;
            }).catch(handleError);
        }
    }
    function showEmotionAvatars() {
        if (!validPerson(personVersion) || !config.emotion) return;
        closeSheet();
        const draft = personDraft, token = personVersion, urls = new Map();
        let alive = true;
        const release = () => { alive = false; urls.forEach(url => URL.revokeObjectURL(url)); urls.clear(); };
        sheet = showSettingsSheet({ title: '情绪头像', runtime: pageRuntime, className: 'phone-settings-page', onClose: release,
            doneText: '返回', onDone: () => { showPerson(); return false; },
            bodyHtml: `<section class="phone-ios-group"><div class="phone-ios-icon-grid yuzi-body-emotion-grid">${BODY_DIALOGUE_EMOTIONS.map(({ id, label }) => `
                <div class="yuzi-body-emotion-slot">
                    <button type="button" class="phone-ios-icon-cell" data-person-emotion="${id}" aria-label="上传${label}头像">
                        <span class="phone-ios-icon-cell-art"><span data-emotion-placeholder aria-hidden="true">＋</span><img data-emotion-image alt="" hidden></span>
                        <span class="phone-ios-icon-cell-label">${label}</span>
                    </button>
                    <button type="button" class="phone-ios-mini-btn is-danger" data-clear-emotion="${id}" aria-label="清空${label}头像" hidden>清空</button>
                </div>`).join('')}</div></section>`,
            footer: '点按头像上传或替换，圆点表示已设置；未设置时使用默认头像。返回后点“保存”生效。' });
        if (!sheet) return;
        const overlay = sheet.overlay;
        const paintEmotion = id => {
            const asset = draft.emotionAvatars[id], button = overlay.querySelector(`[data-person-emotion="${id}"]`);
            const image = button.querySelector('[data-emotion-image]'), placeholder = button.querySelector('[data-emotion-placeholder]');
            if (urls.has(id)) { URL.revokeObjectURL(urls.get(id)); urls.delete(id); }
            button.classList.toggle('is-custom', Boolean(asset));
            overlay.querySelector(`[data-clear-emotion="${id}"]`).hidden = !asset;
            image.onload = image.onerror = null;
            image.hidden = true; image.removeAttribute('src'); placeholder.hidden = false;
            if (!asset) return;
            void (asset.blob ? Promise.resolve(asset) : bodyDialogueRepository.getMedia(asset.mediaId)).then(media => {
                if (!alive || !validPerson(token) || draft.emotionAvatars[id] !== asset || !media?.blob) return;
                const url = URL.createObjectURL(media.blob); urls.set(id, url);
                image.onload = () => { if (alive) { image.hidden = false; placeholder.hidden = true; } };
                image.onerror = () => { image.hidden = true; placeholder.hidden = false; };
                image.src = url;
            }).catch(handleError);
        };
        BODY_DIALOGUE_EMOTIONS.forEach(({ id }) => paintEmotion(id));
        sheet.bind(overlay, 'click', event => {
            if (busy || !alive || !validPerson(token)) return;
            const upload = event.target.closest('[data-person-emotion]');
            if (upload) {
                const id = upload.dataset.personEmotion;
                pickImageFiles(([selected]) => {
                    if (!alive || !validPerson(token)) return;
                    draft.emotionAvatars[id] = { blob: selected.file }; paintEmotion(id);
                }, { runtime: pageRuntime, multiple: false, maxSizeMB: 8, onError: message => { if (alive && validPerson(token)) toast(message, true); } });
            }
            const clear = event.target.closest('[data-clear-emotion]');
            if (clear) {
                const id = clear.dataset.clearEmotion;
                draft.emotionAvatars[id] = null; paintEmotion(id);
                overlay.querySelector(`[data-person-emotion="${id}"]`).focus({ preventScroll: true });
            }
        });
    }
    async function selectAsset(slot) {
        const token = personVersion, library = await readDialogueLibrary({ images: slot !== 'voice', voices: slot === 'voice' });
        if (!validPerson(token)) return;
        closeSheet();
        if (slot === 'voice') {
            const entries = [null, ...library.voices];
            sheet = showSettingsSheet({ title: '音色仓库', runtime: pageRuntime, doneText: '返回', onDone: () => { showPerson(); return false; },
                bodyHtml: `<section class="phone-ios-group" role="listbox" aria-label="音色仓库">${entries.map((entry, index) => `<button type="button" class="phone-ios-row phone-ios-option" role="option" aria-selected="${(entry?.voiceId || '') === (personDraft.voice?.voiceId || '')}" data-body-voice-index="${index}"><span class="phone-ios-row-label">${esc(entry?.name || '未设置')}</span><span class="phone-ios-option-check" aria-hidden="true">✓</span></button>`).join('')}</section>` });
            if (sheet) sheet.bind(sheet.overlay, 'click', event => {
                const button = event.target.closest('[data-body-voice-index]');
                if (!button || !validPerson(token)) return;
                const selected = entries[Number(button.dataset.bodyVoiceIndex)];
                personDraft.voice = normalizeQQContactVoice(selected); showPerson();
            });
            return;
        }
        showImageLibrary({
            assets: library.assets.filter(asset => asset.library === { avatar: 'avatar', frame: 'avatar-frame', bubble: 'bubble' }[slot]),
            headerHtml: action('unset', '不使用此素材') + (slot === 'avatar' ? action('upload', '上传头像') : ''),
            isCurrent: () => validPerson(token), onReturn: showPerson,
            onSelect: asset => { personDraft[slot] = asset; showPerson(); },
            onAction: (actionId, isCurrent) => {
                if (actionId === 'unset') { personDraft[slot] = null; showPerson(); }
                if (actionId === 'upload') {
                    pickImageFiles(([selected]) => {
                        if (isCurrent()) { personDraft.avatar = { blob: selected.file }; showPerson(); }
                    }, { runtime: pageRuntime, multiple: false, maxSizeMB: 8, onError: message => { if (isCurrent()) toast(message, true); } });
                }
            },
        });
    }
    function showImageLibrary({ assets, headerHtml = '', isCurrent, onReturn, onSelect, onAction }) {
        closeSheet();
        const urls = []; let alive = true, active = 0; const pending = []; let observer;
        const release = () => { alive = false; observer?.disconnect(); urls.splice(0).forEach(url => URL.revokeObjectURL(url)); };
        const current = () => alive && isCurrent();
        sheet = showSettingsSheet({ title: '图片资料', runtime: pageRuntime, onClose: release, doneText: '返回', onDone: onReturn ? () => { onReturn(); return false; } : null,
            bodyHtml: `${headerHtml ? `<section class="phone-ios-group">${headerHtml}</section>` : ''}
                <section class="phone-ios-group"><div class="phone-ios-icon-grid yuzi-body-library">${assets.map((_asset, index) => `<button type="button" class="phone-ios-icon-cell" data-body-asset-index="${index}" aria-label="选择素材 ${index + 1}"><img class="phone-ios-thumb" alt="素材 ${index + 1}"></button>`).join('')}</div>${assets.length ? '' : '<p class="phone-ios-row-empty">仓库暂无素材</p>'}</section>` });
        if (!sheet) return;
        const run = () => {
            while (alive && active < 4 && pending.length) {
                const button = pending.shift(); active++;
                void copyDialogueAsset(assets[Number(button.dataset.bodyAssetIndex)]).then(asset => {
                    if (!alive || !button.isConnected) return;
                    const url = URL.createObjectURL(asset.blob); urls.push(url); button.querySelector('img').src = url;
                }).catch(() => {}).finally(() => { active--; run(); });
            }
        };
        const buttons = [...sheet.overlay.querySelectorAll('[data-body-asset-index]')];
        observer = new IntersectionObserver(entries => {
            for (const entry of entries) if (entry.isIntersecting) { observer.unobserve(entry.target); pending.push(entry.target); }
            run();
        }, { root: sheet.overlay.querySelector('.phone-ios-sheet-body'), rootMargin: '100px' });
        buttons.forEach(button => observer.observe(button));
        sheet.bind(sheet.overlay, 'click', event => {
            const button = event.target.closest('button'); if (!button || busy || !current()) return;
            const index = button.dataset.bodyAssetIndex, actionId = button.dataset.bodyAction;
            if (index !== undefined) {
                busy = true;
                void copyDialogueAsset(assets[Number(index)]).then(asset => { if (current()) return onSelect(asset); }).catch(handleError).finally(() => { busy = false; });
            }
            if (actionId) onAction?.(actionId, current);
        });
    }
    async function saveBubbleBackground(asset) {
        if (disposed) return;
        busy = true; updateDrafts();
        try {
            await service.saveBubbleBackground(asset);
            if (disposed) return;
            config = service.readConfig();
            closeSheet(); updateControls(); updatePreview();
        } catch (error) { handleError(error); }
        finally { busy = false; if (!disposed) updateDrafts(); }
    }
    function showBubbleBackgroundMenu() {
        closeSheet();
        const token = ++backgroundVersion, current = () => !disposed && token === backgroundVersion;
        const choose = async () => {
            busy = true;
            try {
                const library = await readDialogueLibrary({ voices: false });
                if (!current()) return;
                showImageLibrary({ assets: library.assets.filter(asset => asset.library === 'bubble'), isCurrent: current,
                    onSelect: saveBubbleBackground });
            } finally { busy = false; }
        };
        const close = showSettingsActionSheet({ title: '通用气泡背景', runtime: pageRuntime, actions: [
            { label: '从图片资料选择', onSelect: () => void choose().catch(handleError) },
            { label: '从本地上传', onSelect: () => pickImageFiles(([selected]) => {
                if (current() && !busy) return saveBubbleBackground({ blob: selected.file });
            }, { runtime: pageRuntime, multiple: false, maxSizeMB: 8, onError: message => { if (current()) toast(message, true); } }) },
            config.bubbleBackground && { label: '清除图片', danger: true, onSelect: () => { if (current() && !busy) void saveBubbleBackground(null); } },
        ] });
        if (close) sheet = { close };
    }
    const click = event => {
        const button = event.target.closest('button'); if (!button || !container.contains(button)) return;
        if (button.classList.contains('phone-nav-back')) { state.mode = 'home'; render(); return; }
        if (button.dataset.bodyExpand) {
            const key = button.dataset.bodyExpand; if (expanded.has(key)) expanded.delete(key); else expanded.add(key);
            button.setAttribute('aria-expanded', String(expanded.has(key))); q(`#yuzi-body-panel-${key}`).hidden = !expanded.has(key); return;
        }
        if (button.dataset.bodyRestore) { drafts[button.dataset.bodyRestore] = bodyDialogueDefaultPrompts(config)[button.dataset.bodyRestore]; updateDrafts(); return; }
        if (button.dataset.bodySave) { const key = button.dataset.bodySave; void save({ ...config, prompts: { ...config.prompts, [key]: drafts[key] } }, key); return; }
        if (button.dataset.bodyPeopleFilter) {
            const nextFilter = button.dataset.bodyPeopleFilter === 'favorite' ? 'favorite' : 'all';
            if (peopleFilter !== nextFilter) { peopleFilter = nextFilter; updatePeople(); }
            return;
        }
        if (button.dataset.bodyAction === 'clear-people-search') {
            peopleQuery = '';
            const search = q('[data-body-people-search]');
            if (search) { search.value = ''; search.focus(); }
            updatePeople(); return;
        }
        if (button.dataset.bodyAction === 'toggle-people-select') {
            peopleSelecting = !peopleSelecting;
            if (!peopleSelecting) selectedPeopleIds.clear();
            updatePeople(); return;
        }
        if (button.dataset.bodyAction === 'toggle-people-select-all') {
            const visible = getVisiblePeople();
            if (!visible.length) return;
            const allSelected = visible.every(person => selectedPeopleIds.has(person.id));
            if (allSelected) visible.forEach(person => selectedPeopleIds.delete(person.id));
            else visible.forEach(person => selectedPeopleIds.add(person.id));
            updatePeople(); return;
        }
        if (button.dataset.bodyPersonSelect) {
            const id = button.dataset.bodyPersonSelect;
            if (selectedPeopleIds.has(id)) selectedPeopleIds.delete(id); else selectedPeopleIds.add(id);
            updatePeople(); return;
        }
        if (busy) return;
        if (button.dataset.bodyPersonFav) { void togglePersonFavorite(button.dataset.bodyPersonFav); return; }
        if (button.dataset.bodyAction === 'delete-selected-people') { deleteSelectedPeople(); return; }
        if (button.dataset.bodyAction === 'bubble-background') showBubbleBackgroundMenu();
        if (button.dataset.bodyNumber) {
            const key = button.dataset.bodyNumber, [title, min, max, step] = BODY_DIALOGUE_NUMBERS[key];
            sheet = showSettingsSheet({ title, runtime: pageRuntime, className: 'phone-settings-page', doneText: '保存', bodyHtml: `<section class="phone-ios-group"><label class="phone-ios-row is-block"><span class="phone-ios-field-label">${title}</span><input class="phone-ios-field" type="number" min="${min}" max="${max}" step="${step}" value="${config[key]}" required></label></section>`,
                onDone: overlay => { const input = overlay.querySelector('input'); if (!input.reportValidity()) return false; void save({ ...config, [key]: Number(input.value) }); } });
        }
        if (button.dataset.bodyPerson) void editPerson(people.find(person => person.id === button.dataset.bodyPerson)).catch(handleError);
        if (button.dataset.bodyAction === 'new-person') void editPerson(null).catch(handleError);
        if (button.dataset.bodyAction === 'import-people') importPeople();
        if (button.dataset.bodyAction === 'export-people') void exportPeople();
        if (button.dataset.bodyAction === 'sync') void service.sync().then(updateStatus).catch(handleError);
    };
    return {
        mount() {
            paint(); void loadPeople().catch(handleError);
            pageRuntime.addEventListener(container, 'click', click);
            pageRuntime.addEventListener(container, 'compositionstart', event => {
                if (event.target.matches?.('[data-body-people-search]')) composingPeopleSearch = true;
            });
            pageRuntime.addEventListener(container, 'compositionend', event => {
                if (!event.target.matches?.('[data-body-people-search]')) return;
                composingPeopleSearch = false;
                peopleQuery = event.target.value;
                updatePeople();
            });
            pageRuntime.addEventListener(container, 'input', event => {
                if (event.target.matches?.('[data-body-people-search]')) {
                    if (composingPeopleSearch || event.isComposing) return;
                    peopleQuery = event.target.value; updatePeople(); return;
                }
                const key = event.target.dataset.bodyPrompt;
                if (key) { drafts[key] = event.target.value; updateDrafts(); }
                const setting = event.target.dataset.bodySetting;
                if (setting && event.target.type === 'number') updatePreview({ ...config, [setting]: Number(event.target.value) });
            });
            pageRuntime.addEventListener(container, 'change', event => {
                const key = event.target.dataset.bodySetting;
                if (key) {
                    if (busy) { updateControls(); return; }
                    void save({ ...config, [key]: event.target.type === 'checkbox' ? event.target.checked : event.target.type === 'number' ? Number(event.target.value) : event.target.value });
                }
            });
            pageRuntime.registerCleanup(service.subscribe(() => {
                if (disposed) return;
                const background = service.readConfig().bubbleBackground;
                if (JSON.stringify(background) !== JSON.stringify(config.bubbleBackground)) {
                    config = { ...config, bubbleBackground: background };
                    updateBubbleBackground(); updatePreview();
                }
                const current = service.getScope();
                if (current.card !== scope.card) {
                    personVersion++; backgroundVersion++; cancelPackPick(); closeSheet(); closeConfirmation();
                    resetPeopleControls(); scope = current; people = []; updatePeople({ resetImages: true }); paintPreview();
                    void loadPeople().catch(handleError);
                } else if (current.userName !== scope.userName) { scope = current; paintPreview(); }
                updateStatus();
            }));
        },
        dispose() { groupedCleanup(); disposed = true; resetPeopleImages(); backgroundImages.dispose(); moduleSettings.dispose(); personVersion++; backgroundVersion++; cancelPackPick(); closeSheet(); closeConfirmation(); cancelAnimationFrame(previewFrame); previewViews.splice(0).forEach(view => view.dispose()); styleRows = {}; activeStyleRows = []; },
    };
}
