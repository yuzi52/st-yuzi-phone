const { createMemoryStorage, installGlobals } = require('./test-env.cjs');

function dataAttrName(prop) {
    return 'data-' + String(prop).replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase());
}

function dataPropName(attr) {
    return attr.slice(5).replace(/-([a-z])/g, (_m, letter) => letter.toUpperCase());
}

function matchesSimpleSelector(element, rawSelector) {
    let sel = String(rawSelector || '').trim();
    if (!sel) return false;
    if (sel === '*') return true;

    const notMatches = [...sel.matchAll(/:not\(([^)]+)\)/g)];
    for (const match of notMatches) {
        if (matchesSimpleSelector(element, match[1])) return false;
    }
    sel = sel.replace(/:not\([^)]+\)/g, '');

    if (sel.includes(':checked')) {
        if (element.checked !== true) return false;
        sel = sel.replace(/:checked/g, '');
    }
    if (sel.includes(':disabled')) {
        if (!(element.disabled || element.hasAttribute('disabled'))) return false;
        sel = sel.replace(/:disabled/g, '');
    }

    const attrs = [...sel.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1]);
    sel = sel.replace(/\[[^\]]+\]/g, '');

    const ids = [...sel.matchAll(/#([\w-]+)/g)].map((m) => m[1]);
    sel = sel.replace(/#[\w-]+/g, '');

    const classes = [...sel.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
    sel = sel.replace(/\.[\w-]+/g, '').trim();

    if (sel && sel !== '*' && element.tagName.toLowerCase() !== sel.toLowerCase()) return false;
    if (!ids.every((id) => element.id === id)) return false;
    if (!classes.every((cls) => element.classList.contains(cls))) return false;

    return attrs.every((expr) => {
        const match = expr.match(/^([\w-]+)(?:([*^$]?=)(?:"([^"]*)"|'([^']*)'|([^\s\]]+)))?$/);
        if (!match) return false;
        const [, name, op, dq, sq, bare] = match;
        if (!element.hasAttribute(name)) return false;
        if (!op) return true;
        const expected = dq ?? sq ?? bare ?? '';
        const actual = element.getAttribute(name) ?? '';
        if (op === '=') return actual === expected;
        if (op === '*=') return actual.includes(expected);
        if (op === '^=') return actual.startsWith(expected);
        if (op === '$=') return actual.endsWith(expected);
        return false;
    });
}

function matchesSelector(element, selector) {
    const groups = String(selector || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (groups.length > 1) return groups.some((g) => matchesSelector(element, g));
    const expr = groups[0] || '';
    if (!expr) return false;

    // Support descendant ("a b") and direct child ("a > b") combinators
    const tokens = expr.replace(/\s*>\s*/g, ' > ').trim().split(/\s+/);
    if (tokens.length === 1) return matchesSimpleSelector(element, tokens[0]);

    let idx = tokens.length - 1;
    if (!matchesSimpleSelector(element, tokens[idx])) return false;
    idx -= 1;

    let cursor = element.parentNode;
    while (idx >= 0) {
        if (tokens[idx] === '>') {
            idx -= 1;
            if (!cursor || cursor.nodeType !== 1 || !matchesSimpleSelector(cursor, tokens[idx])) return false;
            cursor = cursor.parentNode;
            idx -= 1;
        } else {
            let matched = false;
            while (cursor && cursor.nodeType === 1) {
                if (matchesSimpleSelector(cursor, tokens[idx])) {
                    matched = true;
                    cursor = cursor.parentNode;
                    break;
                }
                cursor = cursor.parentNode;
            }
            if (!matched) return false;
            idx -= 1;
        }
    }
    return true;
}

class FakeStyle {
    constructor() {
        this._props = new Map();
    }
    setProperty(name, value) {
        this._props.set(String(name), String(value));
        this[name] = String(value);
    }
    removeProperty(name) {
        const key = String(name);
        const prev = this._props.get(key) || this[key] || '';
        this._props.delete(key);
        delete this[key];
        return prev;
    }
    getPropertyValue(name) {
        const key = String(name);
        return this._props.get(key) ?? (typeof this[key] === 'string' ? this[key] : '');
    }
    get cssText() {
        return [...this._props.entries()].map(([k, v]) => `${k}: ${v};`).join(' ');
    }
    set cssText(value) {
        this._props.clear();
        String(value || '').split(';').forEach((part) => {
            const idx = part.indexOf(':');
            if (idx > 0) this.setProperty(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
        });
    }
}

class FakeEvent {
    constructor(type, options = {}) {
        this.type = String(type);
        this.bubbles = options.bubbles !== false;
        this.cancelable = options.cancelable !== false;
        this.defaultPrevented = false;
        this.propagationStopped = false;
        this.immediatePropagationStopped = false;
        this.target = options.target ?? null;
        this.currentTarget = null;
        this.detail = options.detail;
        Object.assign(this, options);
    }
    preventDefault() {
        if (this.cancelable) this.defaultPrevented = true;
    }
    stopPropagation() {
        this.propagationStopped = true;
    }
    stopImmediatePropagation() {
        this.propagationStopped = true;
        this.immediatePropagationStopped = true;
    }
}

class FakeEventTarget {
    constructor() {
        this._listeners = new Map();
    }
    addEventListener(type, listener, options = {}) {
        if (typeof listener !== 'function') return;
        const once = typeof options === 'object' ? options?.once === true : false;
        const signal = typeof options === 'object' ? options?.signal : null;
        if (signal?.aborted) return;
        const key = String(type);
        if (!this._listeners.has(key)) this._listeners.set(key, []);
        const list = this._listeners.get(key);
        if (list.some((item) => item.listener === listener)) return;
        const entry = { listener, once };
        list.push(entry);
        if (signal && typeof signal.addEventListener === 'function') {
            signal.addEventListener('abort', () => this.removeEventListener(key, listener), { once: true });
        }
    }
    removeEventListener(type, listener) {
        const key = String(type);
        const list = this._listeners.get(key);
        if (!list) return;
        this._listeners.set(key, list.filter((item) => item.listener !== listener));
    }
    dispatchEvent(eventOrType) {
        const event = typeof eventOrType === 'string' ? new FakeEvent(eventOrType) : eventOrType;
        if (!event.target) event.target = this;
        let current = this;
        while (current) {
            event.currentTarget = current;
            const list = [...(current._listeners?.get(event.type) || [])];
            for (const entry of list) {
                if (entry.once) current.removeEventListener(event.type, entry.listener);
                entry.listener.call(current, event);
                if (event.immediatePropagationStopped) break;
            }
            if (event.propagationStopped || !event.bubbles) break;
            current = current.parentNode || null;
        }
        return !event.defaultPrevented;
    }
    listenerCount(type) {
        if (type) return (this._listeners.get(String(type)) || []).length;
        let total = 0;
        for (const list of this._listeners.values()) total += list.length;
        return total;
    }
}

class FakeNode extends FakeEventTarget {
    constructor(nodeType = 1) {
        super();
        this.nodeType = nodeType;
        this.childNodes = [];
        this.parentNode = null;
        this.ownerDocument = null;
        this._rootConnected = false;
    }
    get parentElement() {
        return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
    }
    get isConnected() {
        return this._rootConnected === true || this.parentNode?.isConnected === true;
    }
    get children() {
        return this.childNodes.filter((child) => child.nodeType === 1);
    }
    get firstChild() {
        return this.childNodes[0] || null;
    }
    get lastChild() {
        return this.childNodes[this.childNodes.length - 1] || null;
    }
    get firstElementChild() {
        return this.children[0] || null;
    }
    get lastElementChild() {
        const list = this.children;
        return list[list.length - 1] || null;
    }
    get nextElementSibling() {
        if (!this.parentNode) return null;
        const siblings = this.parentNode.children;
        const idx = siblings.indexOf(this);
        return idx >= 0 ? (siblings[idx + 1] || null) : null;
    }
    get previousElementSibling() {
        if (!this.parentNode) return null;
        const siblings = this.parentNode.children;
        const idx = siblings.indexOf(this);
        return idx > 0 ? siblings[idx - 1] : null;
    }
    appendChild(child) {
        if (!child) return child;
        if (child.nodeType === 11) {
            [...child.childNodes].forEach((node) => this.appendChild(node));
            return child;
        }
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        if (this.ownerDocument) child.ownerDocument = this.ownerDocument;
        this.childNodes.push(child);
        return child;
    }
    insertBefore(newNode, referenceNode) {
        if (!referenceNode) return this.appendChild(newNode);
        if (newNode.nodeType === 11) {
            [...newNode.childNodes].forEach((node) => this.insertBefore(node, referenceNode));
            return newNode;
        }
        if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
        const index = this.childNodes.indexOf(referenceNode);
        if (index < 0) return this.appendChild(newNode);
        newNode.parentNode = this;
        if (this.ownerDocument) newNode.ownerDocument = this.ownerDocument;
        this.childNodes.splice(index, 0, newNode);
        return newNode;
    }
    removeChild(child) {
        const index = this.childNodes.indexOf(child);
        if (index >= 0) this.childNodes.splice(index, 1);
        if (child.parentNode === this) child.parentNode = null;
        return child;
    }
    append(...nodes) {
        nodes.forEach((node) => {
            if (typeof node === 'string') {
                this.appendChild(new FakeTextNode(node, this.ownerDocument));
            } else if (node) {
                this.appendChild(node);
            }
        });
    }
    prepend(...nodes) {
        const first = this.childNodes[0] || null;
        nodes.forEach((node) => {
            const actual = typeof node === 'string' ? new FakeTextNode(node, this.ownerDocument) : node;
            if (actual) this.insertBefore(actual, first);
        });
    }
    replaceChildren(...nodes) {
        [...this.childNodes].forEach((child) => this.removeChild(child));
        this.append(...nodes);
    }
    replaceWith(...nodes) {
        const parent = this.parentNode;
        if (!parent) return;
        nodes.forEach((node) => {
            const actual = typeof node === 'string' ? new FakeTextNode(node, this.ownerDocument) : node;
            if (actual) parent.insertBefore(actual, this);
        });
        parent.removeChild(this);
    }
    remove() {
        this.parentNode?.removeChild(this);
    }
    contains(target) {
        for (let current = target; current; current = current.parentNode) {
            if (current === this) return true;
        }
        return false;
    }
}

class FakeTextNode extends FakeNode {
    constructor(text = '', ownerDocument = null) {
        super(3);
        this.textContent = String(text);
        this.nodeValue = this.textContent;
        this.ownerDocument = ownerDocument;
    }
}

class FakeDocumentFragment extends FakeNode {
    constructor(ownerDocument = null) {
        super(11);
        this.ownerDocument = ownerDocument;
    }
}

class FakeElement extends FakeNode {
    constructor(tagName = 'div', ownerDocument = null) {
        super(1);
        this.tagName = String(tagName).toUpperCase();
        this.nodeName = this.tagName;
        this.ownerDocument = ownerDocument;
        this._attributes = new Map();
        this._dataset = {};
        this.dataset = new Proxy(this._dataset, {
            get: (target, prop) => target[prop],
            set: (target, prop, value) => {
                const text = String(value);
                target[prop] = text;
                this._attributes.set(dataAttrName(prop), text);
                return true;
            },
            deleteProperty: (target, prop) => {
                delete target[prop];
                this._attributes.delete(dataAttrName(prop));
                return true;
            },
        });
        this._classes = new Set();
        this.classList = {
            add: (...names) => names.filter(Boolean).forEach((n) => this._classes.add(String(n))),
            remove: (...names) => names.filter(Boolean).forEach((n) => this._classes.delete(String(n))),
            contains: (n) => this._classes.has(String(n)),
            toggle: (n, force) => {
                const key = String(n);
                const next = force === undefined ? !this._classes.has(key) : Boolean(force);
                if (next) this._classes.add(key);
                else this._classes.delete(key);
                return next;
            },
            replace: (a, b) => {
                if (!this._classes.has(a)) return false;
                this._classes.delete(a);
                this._classes.add(b);
                return true;
            },
        };
        this.style = new FakeStyle();
        this._textContent = '';
        this._innerHTML = '';
        this.value = '';
        this.checked = false;
        this.disabled = false;
        this.selected = false;
        this.readOnly = false;
        this.hidden = false;
        this.type = '';
        this.name = '';
        this.placeholder = '';
        this.tabIndex = 0;
        this.scrollTop = 0;
        this.scrollLeft = 0;
        this.scrollHeight = 100;
        this.scrollWidth = 100;
        this.clientHeight = 100;
        this.clientWidth = 100;
        this.offsetHeight = 40;
        this.offsetWidth = 100;
        this.selectionStart = 0;
        this.selectionEnd = 0;
        this.files = [];
        this.options = [];
        this.selectedIndex = 0;
    }

    get id() {
        return this._attributes.get('id') || '';
    }
    set id(value) {
        const text = String(value ?? '');
        if (text) this._attributes.set('id', text);
        else this._attributes.delete('id');
    }

    get className() {
        return [...this._classes].join(' ');
    }
    set className(value) {
        this._classes = new Set(String(value || '').split(/\s+/).filter(Boolean));
        this._attributes.set('class', this.className);
    }

    get textContent() {
        if (this.childNodes.length > 0) {
            return this.childNodes.map((child) => child.textContent || '').join('');
        }
        return this._textContent;
    }
    set textContent(value) {
        [...this.childNodes].forEach((child) => this.removeChild(child));
        this._innerHTML = '';
        this._textContent = String(value ?? '');
    }

    get innerHTML() {
        return this._innerHTML;
    }
    set innerHTML(value) {
        [...this.childNodes].forEach((child) => this.removeChild(child));
        this._innerHTML = String(value ?? '');
        this._textContent = this._innerHTML.replace(/<[^>]*>/g, '');
    }

    setAttribute(name, value) {
        const attr = String(name);
        const text = String(value);
        this._attributes.set(attr, text);
        if (attr === 'class') this._classes = new Set(text.split(/\s+/).filter(Boolean));
        else if (attr === 'disabled') this.disabled = true;
        else if (attr === 'hidden') this.hidden = true;
        else if (attr === 'tabindex') this.tabIndex = Number(text);
        else if (attr === 'type') this.type = text;
        else if (attr === 'name') this.name = text;
        else if (attr === 'value') this.value = text;
        else if (attr.startsWith('data-')) this._dataset[dataPropName(attr)] = text;
    }
    getAttribute(name) {
        const attr = String(name);
        if (attr === 'class' && this._classes.size > 0) return this.className;
        return this._attributes.has(attr) ? this._attributes.get(attr) : null;
    }
    hasAttribute(name) {
        const attr = String(name);
        if (attr === 'disabled' && this.disabled) return true;
        return this._attributes.has(attr);
    }
    removeAttribute(name) {
        const attr = String(name);
        this._attributes.delete(attr);
        if (attr === 'class') this._classes.clear();
        else if (attr === 'disabled') this.disabled = false;
        else if (attr === 'hidden') this.hidden = false;
        else if (attr.startsWith('data-')) delete this._dataset[dataPropName(attr)];
    }

    matches(selector) {
        return matchesSelector(this, selector);
    }
    closest(selector) {
        for (let current = this; current && current.nodeType === 1; current = current.parentNode) {
            if (current.matches(selector)) return current;
        }
        return null;
    }
    querySelectorAll(selector) {
        const found = [];
        const visit = (node) => {
            for (const child of node.children) {
                if (child.matches(selector)) found.push(child);
                visit(child);
            }
        };
        visit(this);
        return found;
    }
    querySelector(selector) {
        return this.querySelectorAll(selector)[0] || null;
    }
    getElementById(id) {
        const target = String(id);
        let match = null;
        const visit = (node) => {
            for (const child of node.children) {
                if (match) return;
                if (child.id === target) {
                    match = child;
                    return;
                }
                visit(child);
            }
        };
        visit(this);
        return match;
    }

    click() {
        return this.dispatchEvent(new FakeEvent('click', { target: this, bubbles: true, cancelable: true }));
    }
    focus() {
        if (this.ownerDocument) this.ownerDocument.activeElement = this;
        else if (globalThis.document) globalThis.document.activeElement = this;
    }
    blur() {
        const doc = this.ownerDocument || globalThis.document;
        if (doc && doc.activeElement === this) doc.activeElement = null;
    }
    setSelectionRange(start, end) {
        this.selectionStart = start;
        this.selectionEnd = end;
    }
    getBoundingClientRect() {
        return { top: 0, left: 0, bottom: this.offsetHeight, right: this.offsetWidth, width: this.offsetWidth, height: this.offsetHeight };
    }
    getClientRects() {
        return [this.getBoundingClientRect()];
    }
    scrollIntoView() {}
}

class FakeDocument extends FakeEventTarget {
    constructor() {
        super();
        this.nodeType = 9;
        this.documentElement = new FakeElement('html', this);
        this.documentElement._rootConnected = true;
        this.head = new FakeElement('head', this);
        this.body = new FakeElement('body', this);
        this.documentElement.appendChild(this.head);
        this.documentElement.appendChild(this.body);
        this.activeElement = null;
        this.hidden = false;
        this.visibilityState = 'visible';
    }
    createElement(tagName) {
        return new FakeElement(tagName, this);
    }
    createTextNode(text) {
        return new FakeTextNode(text, this);
    }
    createDocumentFragment() {
        return new FakeDocumentFragment(this);
    }
    getElementById(id) {
        return this.documentElement.getElementById(id);
    }
    querySelector(selector) {
        return this.documentElement.querySelector(selector);
    }
    querySelectorAll(selector) {
        return this.documentElement.querySelectorAll(selector);
    }
    contains(node) {
        return this.documentElement.contains(node);
    }
}

class FakeMutationObserver {
    constructor(callback) {
        this.callback = callback;
        this.records = [];
        this.disconnected = false;
        FakeMutationObserver.instances.push(this);
    }
    observe(target, options = {}) {
        this.target = target;
        this.options = options;
        this.disconnected = false;
    }
    disconnect() {
        this.disconnected = true;
    }
    takeRecords() {
        return this.records.splice(0);
    }
    trigger(mutations = []) {
        if (!this.disconnected) this.callback(mutations, this);
    }
}
FakeMutationObserver.instances = [];

function createFakeDom({ innerWidth = 1280, innerHeight = 800 } = {}) {
    const document = new FakeDocument();
    const localStorage = createMemoryStorage();
    const sessionStorage = createMemoryStorage();
    const windowObj = new FakeEventTarget();
    Object.assign(windowObj, {
        document,
        localStorage,
        sessionStorage,
        innerWidth,
        innerHeight,
        devicePixelRatio: 1,
        location: { href: 'http://localhost/', origin: 'http://localhost', pathname: '/' },
        requestAnimationFrame: (cb) => {
            queueMicrotask(() => cb(Date.now()));
            return 1;
        },
        cancelAnimationFrame: () => {},
        getComputedStyle: () => ({
            minHeight: '40px',
            maxHeight: '120px',
            height: '40px',
            overflowY: 'hidden',
            color: 'rgb(30, 30, 30)',
            backgroundColor: 'rgb(255, 255, 255)',
            getPropertyValue: () => '',
        }),
        matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    });
    windowObj.window = windowObj;
    windowObj.self = windowObj;
    return { window: windowObj, document, localStorage, sessionStorage };
}

function installFakeDom(options = {}) {
    FakeMutationObserver.instances = [];
    const env = createFakeDom(options);
    const restore = installGlobals({
        window: env.window,
        document: env.document,
        localStorage: env.localStorage,
        sessionStorage: env.sessionStorage,
        Node: FakeNode,
        Element: FakeElement,
        HTMLElement: FakeElement,
        HTMLInputElement: FakeElement,
        HTMLTextAreaElement: FakeElement,
        HTMLSelectElement: FakeElement,
        HTMLButtonElement: FakeElement,
        Event: FakeEvent,
        CustomEvent: FakeEvent,
        KeyboardEvent: FakeEvent,
        MouseEvent: FakeEvent,
        MutationObserver: FakeMutationObserver,
        requestAnimationFrame: env.window.requestAnimationFrame,
        cancelAnimationFrame: env.window.cancelAnimationFrame,
        getComputedStyle: env.window.getComputedStyle,
        ...(options.globals || {}),
    });
    return { ...env, FakeElement, FakeEvent, FakeMutationObserver, restore };
}

module.exports = {
    FakeStyle,
    FakeEvent,
    FakeEventTarget,
    FakeNode,
    FakeTextNode,
    FakeDocumentFragment,
    FakeElement,
    FakeDocument,
    FakeMutationObserver,
    createFakeDom,
    installFakeDom,
};
