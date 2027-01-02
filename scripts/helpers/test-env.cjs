const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..', '..');
let freshCounter = 0;

function toModuleUrl(relativePath, query = '') {
    const base = pathToFileURL(path.join(ROOT, relativePath)).href;
    return query ? `${base}?${query}` : base;
}

function importModule(relativePath) {
    return import(toModuleUrl(relativePath));
}

function importFresh(relativePath, tag = '') {
    freshCounter += 1;
    const suffix = tag ? `${encodeURIComponent(tag)}_${freshCounter}` : `fresh_${freshCounter}`;
    return import(toModuleUrl(relativePath, `t=${suffix}`));
}

function readSource(relativePath) {
    return fs.readFileSync(path.join(ROOT, relativePath), 'utf8').replace(/\r\n/g, '\n');
}

async function flushMicrotasks(turns = 6) {
    for (let index = 0; index < turns; index += 1) {
        await Promise.resolve();
    }
}

async function waitUntil(predicate, { timeoutMs = 500, stepMs = 0, message = 'waitUntil timed out' } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (true) {
        const result = await predicate();
        if (result) return result;
        if (Date.now() >= deadline) {
            throw new Error(message);
        }
        await new Promise((resolve) => setTimeout(resolve, stepMs));
    }
}

function createMemoryStorage(initial = {}) {
    const store = new Map(Object.entries(initial).map(([key, value]) => [String(key), String(value)]));
    return {
        get length() {
            return store.size;
        },
        key(index) {
            return [...store.keys()][index] ?? null;
        },
        getItem(key) {
            const k = String(key);
            return store.has(k) ? store.get(k) : null;
        },
        setItem(key, value) {
            store.set(String(key), String(value));
        },
        removeItem(key) {
            store.delete(String(key));
        },
        clear() {
            store.clear();
        },
        dump() {
            return Object.fromEntries(store.entries());
        },
    };
}

function createFakeEventSource() {
    const listeners = new Map();
    return {
        on(event, listener) {
            if (!listeners.has(event)) listeners.set(event, new Set());
            listeners.get(event).add(listener);
        },
        once(event, listener) {
            const wrapped = (...args) => {
                this.off(event, wrapped);
                return listener(...args);
            };
            this.on(event, wrapped);
        },
        off(event, listener) {
            listeners.get(event)?.delete(listener);
        },
        removeListener(event, listener) {
            listeners.get(event)?.delete(listener);
        },
        emit(event, ...args) {
            const list = [...(listeners.get(event) || [])];
            list.forEach((listener) => listener(...args));
        },
        async emitAsync(event, ...args) {
            const list = [...(listeners.get(event) || [])];
            for (const listener of list) {
                await listener(...args);
            }
        },
        listenerCount(event) {
            return listeners.get(event)?.size || 0;
        },
        clear() {
            listeners.clear();
        },
    };
}

function createFakeClock(startNow = 1000) {
    let now = startNow;
    let nextId = 1;
    const timers = new Map();

    const clock = {
        get now() {
            return now;
        },
        setNow(value) {
            now = Number(value);
        },
        setTimeout(callback, delay = 0, ...args) {
            const id = nextId++;
            timers.set(id, {
                id,
                callback,
                args,
                dueAt: now + Math.max(0, Number(delay) || 0),
                interval: null,
            });
            return id;
        },
        clearTimeout(id) {
            timers.delete(id);
        },
        setInterval(callback, interval = 0, ...args) {
            const step = Math.max(1, Number(interval) || 1);
            const id = nextId++;
            timers.set(id, {
                id,
                callback,
                args,
                dueAt: now + step,
                interval: step,
            });
            return id;
        },
        clearInterval(id) {
            timers.delete(id);
        },
        pendingCount() {
            return timers.size;
        },
        advance(ms) {
            const target = now + Math.max(0, Number(ms) || 0);
            while (true) {
                let nextEntry = null;
                for (const entry of timers.values()) {
                    if (entry.dueAt <= target && (!nextEntry || entry.dueAt < nextEntry.dueAt || (entry.dueAt === nextEntry.dueAt && entry.id < nextEntry.id))) {
                        nextEntry = entry;
                    }
                }
                if (!nextEntry) break;
                now = nextEntry.dueAt;
                if (nextEntry.interval !== null) {
                    nextEntry.dueAt = now + nextEntry.interval;
                } else {
                    timers.delete(nextEntry.id);
                }
                nextEntry.callback(...nextEntry.args);
            }
            now = target;
        },
        async advanceAsync(ms, microtaskTurns = 4) {
            const target = now + Math.max(0, Number(ms) || 0);
            while (true) {
                let nextEntry = null;
                for (const entry of timers.values()) {
                    if (entry.dueAt <= target && (!nextEntry || entry.dueAt < nextEntry.dueAt || (entry.dueAt === nextEntry.dueAt && entry.id < nextEntry.id))) {
                        nextEntry = entry;
                    }
                }
                if (!nextEntry) break;
                now = nextEntry.dueAt;
                if (nextEntry.interval !== null) {
                    nextEntry.dueAt = now + nextEntry.interval;
                } else {
                    timers.delete(nextEntry.id);
                }
                await nextEntry.callback(...nextEntry.args);
                await flushMicrotasks(microtaskTurns);
            }
            now = target;
        },
        runAll(maxSteps = 500) {
            let steps = 0;
            while (timers.size > 0 && steps < maxSteps) {
                let nextEntry = null;
                for (const entry of timers.values()) {
                    if (!nextEntry || entry.dueAt < nextEntry.dueAt || (entry.dueAt === nextEntry.dueAt && entry.id < nextEntry.id)) {
                        nextEntry = entry;
                    }
                }
                if (!nextEntry) break;
                now = Math.max(now, nextEntry.dueAt);
                timers.delete(nextEntry.id);
                nextEntry.callback(...nextEntry.args);
                steps += 1;
            }
        },
        install({ patchDateNow = false } = {}) {
            const restoreGlobals = installGlobals({
                setTimeout: clock.setTimeout,
                clearTimeout: clock.clearTimeout,
                setInterval: clock.setInterval,
                clearInterval: clock.clearInterval,
            });
            const originalDateNow = Date.now;
            if (patchDateNow) {
                Date.now = () => now;
            }
            return () => {
                if (patchDateNow) Date.now = originalDateNow;
                restoreGlobals();
            };
        },
    };
    return clock;
}

function installGlobals(overrides = {}) {
    const saved = new Map();
    for (const [key, value] of Object.entries(overrides)) {
        const hasOwn = Object.prototype.hasOwnProperty.call(globalThis, key);
        const descriptor = hasOwn ? Object.getOwnPropertyDescriptor(globalThis, key) : null;
        saved.set(key, { hasOwn, descriptor });
        if (value === undefined) {
            try {
                delete globalThis[key];
            } catch {
                Object.defineProperty(globalThis, key, { value: undefined, writable: true, configurable: true, enumerable: true });
            }
        } else {
            Object.defineProperty(globalThis, key, {
                value,
                writable: true,
                configurable: true,
                enumerable: true,
            });
        }
    }
    return function restoreGlobals() {
        for (const [key, record] of saved.entries()) {
            if (record.hasOwn && record.descriptor) {
                Object.defineProperty(globalThis, key, record.descriptor);
            } else {
                try {
                    delete globalThis[key];
                } catch {
                    Object.defineProperty(globalThis, key, { value: undefined, writable: true, configurable: true, enumerable: true });
                }
            }
        }
    };
}

async function withGlobals(overrides, fn) {
    const restore = installGlobals(overrides);
    try {
        return await fn();
    } finally {
        restore();
    }
}

async function runSuite(label, cases) {
    const failed = [];
    for (const entry of cases) {
        const [name, fn] = Array.isArray(entry) ? entry : [entry.name || 'case', entry];
        try {
            await fn();
        } catch (error) {
            failed.push({ name, error });
        }
    }
    if (failed.length > 0) {
        console.error(`[${label}] 失败 (${failed.length}/${cases.length}):`);
        for (const item of failed) {
            console.error(`- ${item.name}:`, item.error?.stack || item.error);
        }
        process.exitCode = 1;
        return false;
    }
    console.log(`[${label}] 通过 (${cases.length} 项)`);
    return true;
}

module.exports = {
    assert,
    ROOT,
    toModuleUrl,
    importModule,
    importFresh,
    readSource,
    flushMicrotasks,
    waitUntil,
    createMemoryStorage,
    createFakeEventSource,
    createFakeClock,
    installGlobals,
    withGlobals,
    runSuite,
};
