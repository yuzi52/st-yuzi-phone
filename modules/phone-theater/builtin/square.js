import { buildBuiltinTheaterNav } from './navigation.js';
import { createRuntimeScope } from '../../runtime-manager.js';
import { showConfirmDialog } from '../../settings-app/ui/confirm-dialog.js';
// Adapted from 0813-exclusive.yuzi-beautify.json; built-in only, no workshop binding.
// pages/yuzi-theater-square/mount.js
var FIELDS = ["帖子ID", "发帖账号名", "账号标签", "帖子标题", "帖子正文", "话题/附加信息", "图片描述", "视频描述", "评论串", "互动数据", "时间文本"];
var ACTIONS = { back: "返回上一层", previousTable: "上一张表", nextTable: "下一张表", editCurrentTable: "编辑当前表" };
var BACKGROUND_KEY = "background";
var avatarSlot = (name) => `character-avatar-${encodeURIComponent(clean(name) || "unnamed")}`;
var icon = (path) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
var clean = (value) => String(value ?? "").normalize("NFKC").trim();
const BACKGROUND_MENU = `
  <details class="yuzi-theater-square-appearance">
    <summary class="phone-nav-icon-button" aria-label="更多：广场外观" title="广场外观">${icon('M5 12h.01 M12 12h.01 M19 12h.01')}</summary>
    <div class="phone-ios-group yuzi-theater-square-background-menu" role="group" aria-label="广场外观">
      <button type="button" class="phone-ios-row is-action" data-square-pick>${icon('M4 5h16v14H4z M8 13l3-3 6 6 M15 9h.01')}更换背景</button>
      <button type="button" class="phone-ios-row is-action is-danger" data-square-clear>${icon('M4 7h16 M9 7V4h6v3 M6 7l1 14h10l1-14 M10 11v6 M14 11v6')}清除背景</button>
    </div>
  </details>
  <input type="file" accept="image/*" data-square-background-file hidden>`;
const TEMPLATE = `<section class="yuzi-theater-square">${buildBuiltinTheaterNav('square', '广场表', BACKGROUND_MENU)}<main class="yuzi-theater-square-content"><section id="yuzi-theater-square-list"></section></main></section>`;
function records(state) {
  const map = new Map((state?.headers || []).map((header, index) => [clean(header), index]));
  return (state?.rows || []).map((row, index) => ({ index, ...Object.fromEntries(FIELDS.map((field) => [field, clean(row[map.get(field)] ?? "")])) }));
}
function splitComments(value) {
  return clean(value).split(";").map(clean).filter(Boolean);
}
function isPresent(value) {
  return value && !/^(none|null|无|没有)$/i.test(clean(value));
}
function initials(name) {
  const source = clean(name).split(/[\s·•_-]+/).filter(Boolean)[0] || "";
  return [...source][0] || "人";
}
function renderPost(record) {
  const post = document.createElement("article");
  post.className = "yuzi-theater-square-post";
  const head = document.createElement("header");
  head.className = "yuzi-theater-square-post-head";
  const avatar = document.createElement("span");
  avatar.className = "yuzi-theater-square-mini-avatar";
  avatar.textContent = initials(record["发帖账号名"]);
  const author = document.createElement("div");
  author.className = "yuzi-theater-square-post-author";
  author.append(Object.assign(document.createElement("strong"), { textContent: record["发帖账号名"] || "未命名账号" }), Object.assign(document.createElement("span"), { textContent: record["账号标签"] || "动态" }));
  const more = document.createElement("button");
  more.className = "yuzi-theater-square-more";
  more.type = "button";
  more.setAttribute("aria-label", "更多操作");
  more.title = "更多操作";
  more.innerHTML = icon("M5 12h.01 M12 12h.01 M19 12h.01");
  head.append(avatar, author, more);
  const body = document.createElement("div");
  body.className = "yuzi-theater-square-post-body";
  if (record["帖子标题"]) body.append(Object.assign(document.createElement("h4"), { className: "yuzi-theater-square-post-title", textContent: record["帖子标题"] }));
  body.append(Object.assign(document.createElement("p"), { className: "yuzi-theater-square-post-copy", textContent: record["帖子正文"] || "暂无动态内容" }));
  if (record["话题/附加信息"]) body.append(Object.assign(document.createElement("p"), { className: "yuzi-theater-square-topic", textContent: record["话题/附加信息"].split(";").filter(Boolean).map((value) => value.startsWith("#") ? value : `#${value}`).join("  ") }));
  const media = [["image", record["图片描述"]], ["video", record["视频描述"]]].filter(([, value]) => isPresent(value));
  if (media.length) {
    const mediaBox = document.createElement("div");
    mediaBox.className = "yuzi-theater-square-media";
    mediaBox.dataset.count = String(Math.min(media.length, 3));
    media.forEach(([canvas, value]) => {
      const frame = Object.assign(document.createElement('div'), { className:'yuzi-theater-square-media-item', textContent:value });
      frame.dataset.imageCanvas=canvas; frame.dataset.recordIndex=String(record.index); mediaBox.append(frame);
    });
    body.append(mediaBox);
  }
  post.append(head, body);
  const foot = document.createElement("footer");
  foot.className = "yuzi-theater-square-post-foot";
  foot.append(Object.assign(document.createElement("time"), { textContent: record["时间文本"] || "时间未记录" }));
  const actions = document.createElement("div");
  actions.className = "yuzi-theater-square-actions";
  [["点赞", "M12 21s-7-4.35-7-9.5A4.5 4.5 0 0 1 12 8a4.5 4.5 0 0 1 7 3.5C19 16.65 12 21 12 21Z"], ["评论", "M4 5h16v11H8l-4 4Z"], ["分享", "M4 12h13 M13 6l6 6-6 6"]].forEach(([label, path]) => {
    const button = document.createElement("button");
    button.className = "yuzi-theater-square-action";
    button.type = "button";
    button.setAttribute("aria-label", label);
    button.title = label;
    button.innerHTML = icon(path);
    actions.append(button);
  });
  foot.append(actions);
  post.append(foot);
  if (record["互动数据"]) {
    const likes = document.createElement("div");
    likes.className = "yuzi-theater-square-likes";
    likes.innerHTML = `${icon("M7 10v10 M4 10h3v10H4z M7 10l3-7a2 2 0 0 1 2 2v3h5a2 2 0 0 1 2 2l-1 7a2 2 0 0 1-2 2H7")}`;
    likes.append(document.createTextNode(record["互动数据"]));
    post.append(likes);
  }
  const comments = splitComments(record["评论串"]);
  if (comments.length) {
    const box = document.createElement("div");
    box.className = "yuzi-theater-square-comments";
    comments.forEach((comment) => {
      const match = comment.match(/^([^：:]{1,24})[：:](.*)$/s);
      const line = document.createElement("span");
      line.className = "yuzi-theater-square-comment";
      if (match) line.append(Object.assign(document.createElement("strong"), { textContent: `${match[1]}：` }), document.createTextNode(match[2]));
      else line.textContent = comment;
      box.append(line);
    });
    post.append(box);
  }
  const input = document.createElement("div");
  input.className = "yuzi-theater-square-comment-box";
  input.innerHTML = `${icon("M4 5h16v11H8l-4 4Z")}<span>说点什么吧...</span>`;
  post.append(input);
  return post;
}
function bindBackgroundMenu(page, context, runtime) {
  const menu = page.querySelector('.yuzi-theater-square-appearance');
  const input = page.querySelector('[data-square-background-file]');
  const clear = menu.querySelector('[data-square-clear]');
  const active = () => !runtime.isDisposed() && context.isCurrent();
  const showBackground = value => {
    page.style.backgroundImage = value ? `url("${value}")` : '';
    clear.disabled = !value;
  };
  showBackground(context.profile.get(BACKGROUND_KEY, ''));

  let revision = 0;
  async function saveBackground(file) {
    const current = ++revision;
    try {
      const value = file ? await context.importImage(file) : '';
      if (!active() || current !== revision) return;
      await context.profile.set(BACKGROUND_KEY, value);
    } catch (error) {
      if (active() && current === revision) context.notify?.(error.message);
    }
    if (active()) showBackground(context.profile.get(BACKGROUND_KEY, ''));
  }
  const close = () => {
    menu.open = false;
    menu.querySelector('summary').focus({ preventScroll: true });
  };
  runtime.addEventListener(menu.querySelector('[data-square-pick]'), 'click', () => { close(); input.click(); });
  runtime.addEventListener(input, 'change', () => {
    const file = input.files?.[0];
    input.value = '';
    if (file) void saveBackground(file);
  });
  runtime.addEventListener(clear, 'click', () => {
    close();
    showConfirmDialog(page, '清除广场背景？', '将恢复默认背景，不影响动态配图。', () => saveBackground(null), '清除', '取消', runtime);
  });
  runtime.addEventListener(page.ownerDocument, 'pointerdown', event => {
    if (menu.open && !event.composedPath().includes(menu)) menu.open = false;
  });
  runtime.addEventListener(menu, 'focusout', event => {
    if (event.relatedTarget && !menu.contains(event.relatedTarget)) menu.open = false;
  });
  runtime.addEventListener(menu, 'keydown', event => {
    if (event.key !== 'Escape' || !menu.open) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  });
}

export function mount(context) {
  const root = context.root;
  root.innerHTML = TEMPLATE;
  const page = root.querySelector('.yuzi-theater-square');
  const list = page.querySelector('#yuzi-theater-square-list');
  const runtime = createRuntimeScope('theater-square');
  runtime.addEventListener(context.signal, 'abort', runtime.dispose, { once: true });
  page.dataset.theme = context.theme.mode;
  bindBackgroundMenu(page, context, runtime);
  const hydratePostAvatars = () => root.querySelectorAll(".yuzi-theater-square-post").forEach((post) => {
    const avatar = post.querySelector(".yuzi-theater-square-mini-avatar");
    const name = clean(post.querySelector(".yuzi-theater-square-post-author strong")?.textContent);
    if (!avatar) return;
    avatar.dataset.hasImage = "false";
    avatar.style.backgroundImage = "";
    avatar.textContent = initials(name);
    if (!name) return;
    context.presetAssets.getUrl(avatarSlot(name)).then((url) => {
      if (runtime.isDisposed() || !avatar.isConnected) return;
      avatar.dataset.hasImage = url ? "true" : "false";
      avatar.style.backgroundImage = url ? `url("${url}")` : "";
      avatar.textContent = url ? "" : initials(name);
    }).catch(() => {
    });
  });
  const refreshAvatars = () => {
    hydratePostAvatars();
    context.mountImages();
  };
  const render = (state = context.getState()) => {
    if (runtime.isDisposed() || !state) return;
    root.querySelector("#yuzi-theater-square-prev").disabled = !state.canPrevious;
    root.querySelector("#yuzi-theater-square-next").disabled = !state.canNext;
    const data = records(state);
    list.replaceChildren(...data.length ? data.map(renderPost) : [Object.assign(document.createElement("p"), { className: "yuzi-theater-square-empty", textContent: "暂无动态" })]);
    hydratePostAvatars();
  };
  const run = async (action) => {
    try {
      const result = await context.actions[action]();
      if (!result?.ok && !runtime.isDisposed()) list.setAttribute("data-error", result?.message || `${ACTIONS[action]}失败`);
    } catch {
    }
  };
  runtime.addEventListener(page, 'click', event => {
    const action = event.target.closest?.("[data-action]");
    if (action && !action.disabled) void run(action.dataset.action);
  });
  runtime.registerCleanup(context.subscribe(render));
  runtime.addEventListener(globalThis, 'yuzi-character-avatar-change', refreshAvatars);
  runtime.addEventListener(globalThis, 'focus', refreshAvatars);
  render();
  context.mountImages();
  return runtime.dispose;
}
