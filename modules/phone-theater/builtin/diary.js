import { buildBuiltinTheaterNav } from './navigation.js';
import { clean, el, extractRecords, hydrateCharacterAvatars, icon, initials } from './shared.js';

const FIELDS = ['日期', '角色', '内容'];
const TEMPLATE = `<section class="yuzi-theater-diary">${buildBuiltinTheaterNav('diary', '小日记表')}<main class="yuzi-theater-diary-content"><section id="yuzi-theater-diary-list" class="yuzi-theater-diary-list"></section></main></section>`;

function parseContent(value) {
    const source = clean(value);
    const matches = [...source.matchAll(/(?<![A-Za-z])(PS|PPS)\s*[:：]\s*/gi)];
    if (!matches.length) return { body: source, postscripts: [] };
    return {
        body: source.slice(0, matches[0].index).trim(),
        postscripts: matches.map((m, i) => ({
            label: m[1].toUpperCase(),
            value: source.slice(m.index + m[0].length, matches[i + 1]?.index ?? source.length).trim(),
        })).filter(item => item.value),
    };
}

function appendRichText(parent, value) {
    clean(value).split(/(~~.*?~~)/g).filter(Boolean).forEach((part) => {
        parent.append(part.startsWith('~~') && part.endsWith('~~')
            ? el('del', { textContent: part.slice(2, -2) })
            : document.createTextNode(part));
    });
}

function card(record, key, liked, saved) {
    const parsed = parseContent(record['内容']);
    const node = el('article', { className: 'yuzi-theater-diary-card' },
        el('header', { className: 'yuzi-theater-diary-card-header', textContent: 'Whispers of Time' }),
    );
    Object.assign(node.dataset, { diaryKey: key, bindBody: '{{内容}}', bindTime: '{{日期}}', bindAuthor: '{{角色}}' });

    const avatar = el('span', { className: 'yuzi-theater-diary-avatar', role: 'img', ariaLabel: record['角色'] || '角色头像', textContent: initials(record['角色']) });
    avatar.dataset.avatarName = clean(record['角色']);
    avatar.dataset.hasImage = 'false';

    const body = el('div', { className: 'yuzi-theater-diary-body' });
    appendRichText(body, parsed.body);
    const time = el('time', { className: 'yuzi-theater-diary-time', innerHTML: icon('M12 7v5l3 2 M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z') }, document.createTextNode(record['日期'] || '今日'));
    const copy = el('div', { className: 'yuzi-theater-diary-copy' },
        el('strong', { className: 'yuzi-theater-diary-author', textContent: record['角色'] || '匿名' }),
        body,
        time,
    );
    const content = el('div', { className: 'yuzi-theater-diary-card-content' }, avatar, copy);
    if (parsed.postscripts.length) {
        content.append(el('section', { className: 'yuzi-theater-diary-postscripts' }, ...parsed.postscripts.map(item => el(
            'div', { className: 'yuzi-theater-diary-postscript' },
            el('strong', { textContent: `${item.label}:` }),
            el('span', { textContent: item.value }),
        ))));
    }

    const footer = el('footer', {
        className: 'yuzi-theater-diary-card-footer',
        innerHTML: `<button class="yuzi-theater-diary-footer-button" type="button" data-local-action="like">${icon('M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z')}<span>喜欢</span></button><span class="yuzi-theater-diary-footer-separator"></span><button class="yuzi-theater-diary-footer-button" type="button" data-local-action="save">${icon('M12 17.3l-6.2 3.3 1.2-7-5-4.9 7-1 3-6.3 3.1 6.3 7 1-5 4.9 1.2 7Z')}<span>收藏</span></button><button class="yuzi-theater-diary-footer-button yuzi-theater-diary-more" type="button" data-local-action="more" aria-label="更多" title="更多">···</button>`,
    });
    const likeBtn = footer.querySelector('[data-local-action="like"]');
    const saveBtn = footer.querySelector('[data-local-action="save"]');
    likeBtn.classList.toggle('is-active', liked);
    saveBtn.classList.toggle('is-active', saved);
    likeBtn.setAttribute('aria-pressed', String(liked));
    saveBtn.setAttribute('aria-pressed', String(saved));
    if (saved) saveBtn.querySelector('span').textContent = '已置顶';
    node.append(content, footer);
    return node;
}

export function mount(context) {
    const { root } = context;
    root.innerHTML = TEMPLATE;
    const page = root.querySelector('.yuzi-theater-diary');
    const list = root.querySelector('#yuzi-theater-diary-list');
    let disposed = false;
    const liked = new Set();
    const saved = new Set();
    page.dataset.theme = context.theme.mode;

    const hydrateAvatars = () => hydrateCharacterAvatars(
        root.querySelectorAll('.yuzi-theater-diary-avatar'),
        avatar => avatar.dataset.avatarName,
        '人',
        slot => context.presetAssets.getUrl(slot),
        () => disposed,
    );

    const render = (state = context.getState()) => {
        if (disposed || !state) return;
        root.querySelector('#yuzi-theater-diary-prev').disabled = !state.canPrevious;
        root.querySelector('#yuzi-theater-diary-next').disabled = !state.canNext;
        const ordered = extractRecords(state, FIELDS, { includeIndex: false })
            .filter(r => r['内容'])
            .map((record, i) => ({ record, key: `${clean(record['角色']) || '匿名'}|${clean(record['日期']) || '无日期'}|${clean(record['内容'])}|${i}` }))
            .sort((a, b) => Number(saved.has(b.key)) - Number(saved.has(a.key)));

        list.replaceChildren();
        if (!ordered.length) {
            list.append(el('p', { className: 'yuzi-theater-diary-empty', textContent: '暂无小日记内容' }));
        } else {
            const groups = new Map();
            ordered.forEach((item) => {
                const name = clean(item.record['角色']) || '匿名';
                if (!groups.has(name)) groups.set(name, []);
                groups.get(name).push(item);
            });
            groups.forEach((items, name) => {
                const group = el('section', { className: 'yuzi-theater-diary-person-group' },
                    el('h2', { className: 'yuzi-theater-diary-person-title', textContent: `${name}的小日记` }),
                    ...items.map(item => card(item.record, item.key, liked.has(item.key), saved.has(item.key))),
                );
                group.dataset.diaryPerson = name;
                list.append(group);
            });
        }
        hydrateAvatars();
    };

    const click = (event) => {
        const action = event.target.closest?.('[data-action]');
        if (action && !action.disabled) void context.actions[action.dataset.action]?.();
    };
    page.addEventListener('click', click);
    globalThis.addEventListener?.('yuzi-character-avatar-change', hydrateAvatars);
    globalThis.addEventListener?.('focus', hydrateAvatars);
    const unsubscribe = context.subscribe(render);
    render();

    const dispose = () => {
        if (disposed) return;
        disposed = true;
        page.removeEventListener('click', click);
        globalThis.removeEventListener?.('yuzi-character-avatar-change', hydrateAvatars);
        globalThis.removeEventListener?.('focus', hydrateAvatars);
        context.signal.removeEventListener('abort', dispose);
        unsubscribe();
    };
    context.signal.addEventListener('abort', dispose, { once: true });
    return dispose;
}
