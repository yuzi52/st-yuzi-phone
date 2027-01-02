import { escapeHtml } from '../../utils/dom-escape.js';
import { buildPhoneNavBar, buildPhoneBackButton, buildPhoneSwitchButton } from '../../phone-core/navigation-ui.js';
import { clean, el, escapeRecord, extractRecords, icon, split } from './shared.js';

const FIELDS = ['分区/版面名', '发帖账号名', '账号标签', '帖子标题', '帖子正文', '附加信息', '评论串', '热度/回应数据', '时间文本'];
const CATEGORIES = ['推荐', '视频', '直播', '短剧', '游戏', '情感', '穿搭', '美食', '音乐'];
const initials = value => [...clean(value)][0] || '匿';
const interaction = value => clean(value).match(/\d+(?:\.\d+)?[wk万千]?/i)?.[0] || '0';

const FEED_NAV = buildPhoneNavBar({
    className: 'yuzi-phone-theater-nav yuzi-theater-forum-feed-nav',
    leadingHtml: buildPhoneBackButton({ action: 'back', label: '返回上一层' }),
    centerHtml: `<nav class="yuzi-theater-forum-tabs">${
        buildPhoneSwitchButton('previous', { action: 'previousTable', label: '上一张表', attributes: { id: 'yuzi-theater-forum-prev' } })
    }<button class="yuzi-theater-forum-tab is-active" data-feed-tab type="button">发现</button><button class="yuzi-theater-forum-tab" data-feed-tab type="button">关注</button>${
        buildPhoneSwitchButton('next', { action: 'nextTable', label: '下一张表', attributes: { id: 'yuzi-theater-forum-next' } })
    }</nav>`,
    trailingHtml: `<div class="yuzi-theater-forum-actions"><button class="yuzi-theater-forum-icon" data-action="editCurrentTable" type="button" aria-label="编辑当前表">${icon('M12 20H4v-8 M16 4l4 4-9 9-4 1 1-4Z')}</button><button class="yuzi-theater-forum-icon" data-local-action type="button" aria-label="搜索">${icon('M11 4a7 7 0 1 0 0 14a7 7 0 0 0 0-14Z M16 16l4 4')}</button></div>`,
});
const TEMPLATE = `<section class="yuzi-theater-forum"><section id="yuzi-theater-forum-feed" class="yuzi-theater-forum-feed"><header class="yuzi-theater-forum-top">${FEED_NAV}<div class="yuzi-theater-forum-categories">${
    CATEGORIES.map((label, i) => `<button class="yuzi-theater-forum-category${i === 0 ? ' is-active' : ''}" data-category type="button">${label}</button>`).join('')
}</div></header><main class="yuzi-theater-forum-main"><section id="yuzi-theater-forum-grid" class="yuzi-theater-forum-grid"></section></main><nav class="yuzi-theater-forum-bottom"><button class="yuzi-theater-forum-bottom-item is-active" data-local-action type="button">${icon('M3 11l9-7 9 7v9h-6v-6H9v6H3z')}<span>首页</span></button><button class="yuzi-theater-forum-bottom-item" data-local-action type="button">${icon('M4 7h16l-1 13H5z M8 7V4h8v3')}<span>市集</span></button><button class="yuzi-theater-forum-bottom-item" data-local-action type="button"><span class="yuzi-theater-forum-add">${icon('M12 6v12 M6 12h12')}</span></button><button class="yuzi-theater-forum-bottom-item" data-local-action type="button">${icon('M4 5h16v12H8l-4 3z')}<span>消息</span></button><button class="yuzi-theater-forum-bottom-item" data-local-action type="button">${icon('M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 21a8 8 0 0 1 16 0')}<span>我</span></button></nav></section><section id="yuzi-theater-forum-detail" class="yuzi-theater-forum-detail" hidden></section></section>`;

function comments(value) {
    return split(value).map((item) => {
        const point = item.search(/[:：]/);
        return point < 0 ? { author: '网友', body: item } : { author: clean(item.slice(0, point)) || '网友', body: clean(item.slice(point + 1)) || '...' };
    });
}

function renderCard(rawRecord) {
    const record = escapeRecord(rawRecord);
    const authorInitial = escapeHtml(initials(rawRecord['发帖账号名']));
    const likeCount = escapeHtml(interaction(rawRecord['热度/回应数据']));
    const card = el('article', {
        tabIndex: 0,
        className: 'yuzi-theater-forum-card',
        type: 'button',
        innerHTML: `<div class="yuzi-theater-forum-cover" data-image-canvas="cover" data-record-index="${record.index}">${record['分区/版面名'] || 'DISCOVER'}</div><h2 class="yuzi-theater-forum-card-title">${record['帖子标题'] || '未命名帖子'}</h2><div class="yuzi-theater-forum-card-meta"><span class="yuzi-theater-forum-avatar">${authorInitial}</span><span class="yuzi-theater-forum-author">${record['发帖账号名'] || '匿名用户'}</span><span class="yuzi-theater-forum-like">${icon('M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z')}${likeCount}</span></div>`,
    });
    card.setAttribute('role', 'button');
    card.dataset.postIndex = String(record.index);
    return card;
}

function detailMarkup(rawRecord) {
    const record = escapeRecord(rawRecord);
    const authorInitial = escapeHtml(initials(rawRecord['发帖账号名']));
    const likeCount = escapeHtml(interaction(rawRecord['热度/回应数据']));
    const replies = comments(rawRecord['评论串']);
    const topics = split(rawRecord['附加信息']).map(v => `<span class="yuzi-theater-forum-topic">${escapeHtml(v.startsWith('#') ? v : `#${v}`)}</span>`).join('');
    const commentList = replies.map(r => `<article class="yuzi-theater-forum-comment"><span class="yuzi-theater-forum-avatar">${escapeHtml(initials(r.author))}</span><div><strong>${escapeHtml(r.author)}</strong><p>${escapeHtml(r.body)}</p></div></article>`).join('');
    const nav = buildPhoneNavBar({
        className: 'yuzi-phone-theater-nav yuzi-theater-forum-detail-nav',
        leadingHtml: buildPhoneBackButton({ label: '返回帖子列表', attributes: { 'data-detail-back': '' } }),
        centerHtml: `<div class="yuzi-theater-forum-detail-author"><span class="yuzi-theater-forum-avatar">${authorInitial}</span><span class="yuzi-theater-forum-detail-name"><strong>${record['发帖账号名'] || '匿名用户'}</strong><span>${record['账号标签'] || record['时间文本'] || '论坛用户'}</span></span></div>`,
        trailingHtml: '<button class="yuzi-theater-forum-follow" data-local-action type="button">关注</button>',
    });
    return `${nav}<div class="yuzi-theater-forum-hero" data-image-canvas="cover" data-record-index="${record.index}">${record['分区/版面名'] || '图文主图'}</div><article class="yuzi-theater-forum-article"><h1 class="yuzi-theater-forum-detail-title">${record['帖子标题'] || '未命名帖子'}</h1><p class="yuzi-theater-forum-detail-body">${record['帖子正文'] || '暂无正文内容'}</p><div class="yuzi-theater-forum-topics">${topics}</div><p class="yuzi-theater-forum-detail-stats">${[record['热度/回应数据'], record['时间文本']].filter(Boolean).join(' · ')}</p></article><section class="yuzi-theater-forum-comments"><h3>评论 ${replies.length}</h3><div class="yuzi-theater-forum-comment-list">${commentList}</div></section><footer class="yuzi-theater-forum-detail-bottom"><button class="yuzi-theater-forum-comment-input" data-detail-action="comment" type="button">${icon('M12 20h9 M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z')}<span>说点什么</span></button><div class="yuzi-theater-forum-detail-social"><button class="yuzi-theater-forum-social-button" data-detail-action="like" type="button" aria-label="点赞">${icon('M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z')}<span data-social-count>${likeCount}</span></button><button class="yuzi-theater-forum-social-button" data-detail-action="collect" type="button" aria-label="收藏">${icon('M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9Z')}<span>收藏</span></button><button class="yuzi-theater-forum-social-button" data-detail-action="comment" type="button" aria-label="评论">${icon('M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4Z')}<span>${replies.length}</span></button></div></footer>`;
}

export function mount(context) {
    const { root } = context;
    root.innerHTML = TEMPLATE;
    const page = root.querySelector('.yuzi-theater-forum');
    const feed = root.querySelector('#yuzi-theater-forum-feed');
    const detail = root.querySelector('#yuzi-theater-forum-detail');
    const grid = root.querySelector('#yuzi-theater-forum-grid');
    let data = [];
    let disposed = false;
    page.dataset.theme = context.theme.mode;

    const showFeed = () => {
        detail.hidden = true;
        detail.replaceChildren();
        feed.hidden = false;
        context.mountImages();
    };

    const render = (state = context.getState()) => {
        if (disposed || !state) return;
        data = extractRecords(state, FIELDS);
        root.querySelector('#yuzi-theater-forum-prev').disabled = !state.canPrevious;
        root.querySelector('#yuzi-theater-forum-next').disabled = !state.canNext;
        grid.replaceChildren(...(data.length ? data.map(renderCard) : [el('p', { className: 'yuzi-theater-forum-empty', textContent: '暂无论坛帖子' })]));
        showFeed();
    };

    const toggleActiveGroup = (selector, activeNode) => page.querySelectorAll(selector).forEach(item => item.classList.toggle('is-active', item === activeNode));

    const click = (event) => {
        const action = event.target.closest?.('[data-action]');
        if (action && !action.disabled) return void context.actions[action.dataset.action]?.();
        const tab = event.target.closest?.('[data-feed-tab]');
        if (tab) return toggleActiveGroup('[data-feed-tab]', tab);
        const category = event.target.closest?.('[data-category]');
        if (category) return toggleActiveGroup('[data-category]', category);
        const card = event.target.closest?.('[data-post-index]');
        if (card) {
            const record = data.find(item => item.index === Number(card.dataset.postIndex));
            if (record) {
                detail.innerHTML = detailMarkup(record);
                feed.hidden = true;
                detail.hidden = false;
                detail.scrollTop = 0;
                context.mountImages();
            }
            return;
        }
        if (event.target.closest?.('[data-detail-back]')) showFeed();
    };
    const keydown = (event) => {
        if (event.key === 'Enter' && event.target.matches('[data-post-index]')) {
            event.preventDefault();
            event.target.click();
        }
    };

    page.addEventListener('keydown', keydown);
    page.addEventListener('click', click);
    const unsubscribe = context.subscribe(render);
    render();

    const dispose = () => {
        if (disposed) return;
        disposed = true;
        page.removeEventListener('keydown', keydown);
        page.removeEventListener('click', click);
        context.signal.removeEventListener('abort', dispose);
        unsubscribe();
    };
    context.signal.addEventListener('abort', dispose, { once: true });
    return dispose;
}
