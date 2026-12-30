import { t } from '../../i18n/index.js';
import { escapeHtml, escapeHtmlAttr } from '../../utils/dom-escape.js';
import { buildSettingsPageFrame } from '../layout/primitives.js';
import { createRuntimeScrollPreserver } from '../../ui-runtime/scroll-preserver-core.js';
import {
    iosActionRow,
    iosEmptyRow,
    iosGroup,
    iosMiniBtn,
    iosSearchRow,
    iosSwitchRow,
    iosTextareaRow,
} from '../ui/ios-builders.js';
import { asArray, asObject, asText, createCleanupBag } from '../ui/page-helpers.js';
import { buildWorldbookSourceGroup, createWorldbookSourcePicker } from './worldbook-source-picker.js';

const entryTitle = (entry) => {
    const value = asObject(entry?.value);
    return asText(value.comment ?? value.name) || t`条目 ${entry?.ref?.uid ?? ''}`;
};
function sourceLabel(role) {
    if (role === 'chat') return t('聊天世界书');
    if (role === 'custom') return t('自定义');
    return role === 'primary' ? t('主世界书') : t('附加世界书');
}
const matchesQuery = (entry, normalizedQuery) => !normalizedQuery || [entryTitle(entry), entry?.ref?.bookName, entry?.ref?.uid]
    .some(value => String(value ?? '').toLocaleLowerCase().includes(normalizedQuery));

function buildEntryHtml(entry, blockedKeywords, startsBook) {
    const bookName = asText(entry?.ref?.bookName);
    const title = entryTitle(entry);
    const uid = asText(entry?.ref?.uid);
    const enabled = entry?.enabled === true;
    const comment = String(entry?.value?.comment || entry?.value?.name || '');
    const badge = !enabled ? t("已禁用") : blockedKeywords.some(kw => comment.includes(kw)) ? t("已排除") : '';
    const bookHeader = startsBook
        ? `<h3 class="phone-ios-group-header phone-ios-row-label">${escapeHtml(`${bookName} · ${sourceLabel(entry?.sourceRole)}`)}</h3>`
        : '';
    return bookHeader + iosSwitchRow({
        label: title,
        labelClass: 'phone-ios-row-title',
        checked: enabled && entry?.selected === true,
        disabled: !enabled,
        inputClass: 'phone-worldbook-reading-entry-checkbox',
        ariaLabel: `${title} · ${bookName}`,
        trailingExtra: badge ? `<span class="phone-ios-badge is-muted">${escapeHtml(badge)}</span>` : '',
        inputAttrs: `data-worldbook="${escapeHtmlAttr(bookName)}" data-uid="${escapeHtmlAttr(uid)}"${badge ? ` aria-description="${escapeHtmlAttr(badge)}"` : ''}`,
    });
}

function buildWorldbookReadingView(pageState = {}) {
    const entries = asArray(pageState?.snapshot?.entries);
    const blockedKeywords = asArray(pageState?.snapshot?.blockedKeywords);
    const query = asText(pageState.query);
    const normalizedQuery = query.toLocaleLowerCase();
    const filteredEntries = normalizedQuery ? entries.filter(e => matchesQuery(e, normalizedQuery)) : entries;
    const enabledEntries = entries.filter(e => e?.enabled === true);
    const selectedCount = enabledEntries.filter(e => e?.selected === true).length;

    let entriesHtml;
    if (pageState.loading === true) {
        entriesHtml = iosEmptyRow(t('正在读取世界书…'), { className: 'phone-worldbook-loading', role: 'status' });
    } else if (asText(pageState.error)) {
        entriesHtml = iosEmptyRow(pageState.error, { danger: true, className: 'phone-worldbook-error', role: 'alert' });
    } else if (filteredEntries.length > 0) {
        entriesHtml = filteredEntries.map((entry, idx) => buildEntryHtml(entry, blockedKeywords, idx === 0 || entry?.ref?.bookName !== filteredEntries[idx - 1]?.ref?.bookName)).join('');
    } else {
        entriesHtml = iosEmptyRow(query ? t("未找到匹配的条目") : t('当前来源没有可读取的世界书条目'), { className: 'phone-worldbook-empty' });
    }
    return { query, entriesHtml, statusText: t`已选择 ${selectedCount}/${enabledEntries.length} 个未禁用条目` };
}

export function buildWorldbookReadingPageHtml(pageState = {}) {
    const { query, entriesHtml, statusText } = buildWorldbookReadingView(pageState);
    const bodyHtml = [
        buildWorldbookSourceGroup(pageState),
        iosGroup({
            header: t("自动排除关键词"),
            footer: t("条目 comment 包含任一关键词时自动取消勾选；不检查条目正文。每行一个关键词。"),
            body: iosTextareaRow({
                id: 'phone-worldbook-reading-blocked-keywords',
                label: t("关键词（每行一个）"),
                value: pageState.keywordDraft ?? asArray(pageState?.snapshot?.blockedKeywords).join('\n'),
                rows: 6,
                spellcheck: false,
                placeholder: t`例如：MVU`,
            }) + iosActionRow({ id: 'phone-worldbook-reading-blocked-keywords-save', label: t`保存排除词` }),
        }),
        `<h2 class="phone-ios-group-header">${t("条目范围")}</h2>`,
        iosSearchRow({
            id: 'phone-worldbook-reading-search', value: query,
            label: t('搜索条目'), placeholder: t('输入条目名、书名或 UID'),
        }),
        iosGroup({
            body: `<div class="phone-ios-row phone-worldbook-reading-summary">
                <span id="phone-worldbook-reading-status" class="phone-ios-row-label" aria-live="polite">${statusText}</span>
                <div class="phone-ios-row-actions">
                    ${iosMiniBtn({ id: 'phone-worldbook-reading-select-all', label: t`全选` })}
                    ${iosMiniBtn({ id: 'phone-worldbook-reading-deselect-all', label: t`取消全选` })}
                </div>
            </div>`,
        }),
        iosGroup({
            id: 'phone-worldbook-reading-entries',
            extraClass: 'is-scrollable',
            groupAttrs: `aria-label="${escapeHtmlAttr(t`世界书条目`)}"`,
            body: entriesHtml,
            footer: t('默认勾选未禁用、未被排除的条目。绿灯条目仍需匹配关键词。'),
        }),
    ].join('');

    return buildSettingsPageFrame({
        title: t("读取世界书"),
        bodyClass: 'phone-app-body phone-settings-scroll phone-settings-open phone-ios-grouped-page',
        rightActionHtml: `<button type="button" class="phone-settings-btn phone-settings-btn-ghost phone-settings-nav-action" id="phone-worldbook-reading-refresh">${t("刷新")}</button>`,
        bodyHtml,
    });
}

function createWorldbookReadingSession(ctx, paint, paintFilter) {
    const pageState = { query: '', loading: true, error: '', snapshot: { books: [], entries: [], issues: [] } };
    let active = false, loadGeneration = 0, lifecycleEpoch = 0, unsubscribe = null;
    const repaint = () => {
        if (!active) return;
        if (typeof ctx.rerenderWorldbookReadingKeepScroll === 'function') ctx.rerenderWorldbookReadingKeepScroll();
        else paint();
    };
    const load = async (showLoading = true) => {
        const token = ++loadGeneration;
        pageState.loading = true; pageState.error = '';
        if (showLoading) repaint();
        try {
            const snapshot = await ctx.worldbookReadingCatalog.load();
            if (!active || token !== loadGeneration) return false;
            pageState.snapshot = snapshot && typeof snapshot === 'object' ? snapshot : { books: [], entries: [], issues: [] };
            pageState.loading = false; repaint(); return true;
        } catch (error) {
            if (!active || token !== loadGeneration) return false;
            pageState.loading = false; pageState.error = String(error?.message || t("读取世界书失败")); repaint(); return false;
        }
    };
    let refreshPending = false;
    const picker = createWorldbookSourcePicker({
        runtime: ctx.pageRuntime, catalog: ctx.worldbookReadingCatalog,
        onClose() {
            if (active && refreshPending) { refreshPending = false; void load(false); }
        },
    });
    const runCatalogMutation = async (op, failFallback, showLoading = false) => {
        if (!active) return false;
        try { await op(); }
        catch (error) {
            if (!active) return false;
            pageState.error = String(error?.message || failFallback);
            repaint();
            return false;
        }
        return active ? load(showLoading) : false;
    };

    return {
        pageState,
        activate() { active = true; lifecycleEpoch += 1; },
        deactivate() { active = false; loadGeneration += 1; lifecycleEpoch += 1; unsubscribe?.(); unsubscribe = null; picker.close(); },
        load,
        chooseSource() {
            const { chatKey, readingSource } = pageState.snapshot;
            if (pageState.loading || !chatKey) return;
            picker.open(readingSource, choice => {
                refreshPending = false;
                void runCatalogMutation(async () => {
                    await ctx.worldbookReadingCatalog.setSource(chatKey, choice);
                    pageState.query = '';
                }, t('保存世界书读取来源失败'), true);
            });
        },
        setBlockedKeywords: value => runCatalogMutation(async () => {
            await ctx.worldbookReadingCatalog.setBlockedKeywords(value);
            pageState.keywordDraft = null;
        }, t("保存世界书自动排除关键词失败")),
        setSelected: (refs, selected) => runCatalogMutation(() => ctx.worldbookReadingCatalog.setSelected(refs, selected), t("保存世界书读取选择失败")),
        async subscribe() {
            const token = lifecycleEpoch;
            const dispose = await ctx.worldbookReadingCatalog.subscribe(event => {
                if (!active) return;
                if (event?.chatChanged) {
                    refreshPending = false;
                    picker.close();
                    pageState.query = '';
                    pageState.snapshot = {};
                    void load();
                } else if (picker.isOpen()) refreshPending = true;
                else void load(false);
            });
            if (!active || token !== lifecycleEpoch) { if (typeof dispose === 'function') dispose(); return; }
            unsubscribe = typeof dispose === 'function' ? dispose : null;
        },
        setQuery(query) { pageState.query = String(query ?? ''); paintFilter(); },
        visibleEnabledRefs() {
            const query = pageState.query.trim().toLocaleLowerCase();
            return asArray(pageState.snapshot?.entries)
                .filter(e => e?.enabled === true && matchesQuery(e, query))
                .map(e => ({ bookName: asText(e?.ref?.bookName), uid: asText(e?.ref?.uid) }))
                .filter(ref => ref.bookName && ref.uid);
        },
    };
}

export function createWorldbookReadingPage(ctx) {
    const bag = createCleanupBag({ runtime: ctx.pageRuntime });
    const entriesScrollPreserver = createRuntimeScrollPreserver(ctx.container, {}, '#phone-worldbook-reading-entries', ctx.pageRuntime);
    const entriesScrollKey = 'worldbookReadingEntriesScrollTop';
    const preserveEntriesScroll = (renderFn, { skipTransientCapture = false } = {}) => {
        if (typeof HTMLElement !== 'function' || !(ctx.container instanceof HTMLElement)) { renderFn(); return; }
        const html = String(ctx.container.querySelector('#phone-worldbook-reading-entries')?.innerHTML ?? '');
        if (!(skipTransientCapture && (html.includes('phone-worldbook-loading') || html.includes('phone-worldbook-error')))) {
            entriesScrollPreserver.captureScroll(entriesScrollKey);
        }
        try { renderFn(); } finally { entriesScrollPreserver.restoreScroll(entriesScrollKey); }
    };

    const bindPage = () => {
        bag.dispose();
        const q = sel => ctx.container.querySelector(sel);
        bag.bind(ctx.container, 'change', (e) => {
            const target = e.target;
            if (!target?.matches?.('.phone-worldbook-reading-entry-checkbox') || !ctx.container.contains(target)) return;
            void session.setSelected([{ bookName: asText(target.dataset?.worldbook), uid: asText(target.dataset?.uid) }], target.checked === true);
        });
        bag.bind(q('.phone-nav-back'), 'click', () => { ctx.state.mode = 'home'; ctx.render(); });
        bag.bind(q('#phone-worldbook-reading-refresh'), 'click', () => void session.load(false));
        bag.bind(q('#phone-worldbook-reading-source'), 'click', session.chooseSource);
        bag.bind(q('#phone-worldbook-reading-blocked-keywords'), 'input', e => { session.pageState.keywordDraft = e.currentTarget.value; });
        bag.bind(q('#phone-worldbook-reading-blocked-keywords-save'), 'click', () => {
            void session.setBlockedKeywords(String(q('#phone-worldbook-reading-blocked-keywords')?.value ?? '').split(/\r?\n/u));
        });
        bag.bind(q('#phone-worldbook-reading-search'), 'input', e => session.setQuery(e.currentTarget?.value));
        bag.bind(q('#phone-worldbook-reading-select-all'), 'click', () => void session.setSelected(session.visibleEnabledRefs(), true));
        bag.bind(q('#phone-worldbook-reading-deselect-all'), 'click', () => void session.setSelected(session.visibleEnabledRefs(), false));
    };

    const paint = () => preserveEntriesScroll(() => {
        ctx.container.innerHTML = buildWorldbookReadingPageHtml(session.pageState);
        bindPage();
    }, { skipTransientCapture: true });

    const paintFilter = () => {
        const entries = ctx.container.querySelector('#phone-worldbook-reading-entries');
        const status = ctx.container.querySelector('#phone-worldbook-reading-status');
        if (!entries || !status) { paint(); return; }
        preserveEntriesScroll(() => {
            const view = buildWorldbookReadingView(session.pageState);
            entries.innerHTML = view.entriesHtml;
            status.textContent = view.statusText;
        });
    };

    const session = createWorldbookReadingSession(ctx, paint, paintFilter);
    return {
        mount() { session.activate(); paint(); void session.load(false); void session.subscribe(); },
        update() { paint(); },
        dispose() { session.deactivate(); bag.dispose(); },
    };
}

export function renderWorldbookReadingPage(ctx) {
    createWorldbookReadingPage(ctx).mount();
}
