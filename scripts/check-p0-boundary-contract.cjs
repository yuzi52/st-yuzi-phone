const fs = require('fs');
const path = require('path');

const ROOT = process.cwd();
const MODULES_DIR = path.join(ROOT, 'modules');

const ALLOWED_DIRECT_CONTEXT_ACCESS_FILES = new Set([
    'modules/integration/context-bridge.js',
]);

const ALLOWED_DIRECT_SILLYTAVERN_GLOBAL_FILES = new Set([
    'modules/integration/context-bridge.js',
    'modules/integration/event-bridge.js',
]);

const DIRECT_CONTEXT_ACCESS_PATTERNS = [
    /\b(?:window|globalThis)?\??\.?SillyTavern\b\s*\??\.\s*getContext\b/g,
    /\b(?:window|globalThis)\??\.\s*(?:window\??\.\s*)?getContext\b/g,
];

const DIRECT_SILLYTAVERN_GLOBAL_PATTERNS = [
    /\b(?:window|globalThis)\??\.\s*SillyTavern\b/g,
    /\b(?:window|globalThis)\s*\[\s*['"]SillyTavern['"]\s*\]/g,
];

const REGEX_PRECEDING_KEYWORDS = new Set([
    'return', 'case', 'throw', 'in', 'of', 'typeof', 'void', 'delete',
    'new', 'yield', 'await', 'else', 'do', 'instanceof',
]);

const FILES = {
    contextBridge: 'modules/integration/context-bridge.js',
    settingsContext: 'modules/settings/context.js',
    slashHostAdapter: 'modules/slash-commands/host-adapter.js',
    qqUxStateStore: 'modules/qq-v2/storage/ux-state-store.js',
    dbBridge: 'modules/phone-core/db-bridge.js',
    tableRepository: 'modules/phone-core/data-api/table-repository.js',
    lockRepository: 'modules/phone-core/data-api/lock-repository.js',
    dataApiFacade: 'modules/phone-core/data-api.js',
    rowDeleteController: 'modules/table-viewer/row-delete-controller.js',
};

function read(relativePath) {
    return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

function has(content, snippet) {
    return content.includes(snippet);
}

function listJsFiles(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            files.push(...listJsFiles(fullPath));
        } else if (entry.isFile() && entry.name.endsWith('.js')) {
            files.push(fullPath);
        }
    }
    return files;
}

function toRelative(filePath) {
    return path.relative(ROOT, filePath).replace(/\\/g, '/');
}

function canStartRegex(prevToken) {
    if (!prevToken) return true;
    if (REGEX_PRECEDING_KEYWORDS.has(prevToken)) return true;
    return /^[({\[,;:=!?&|+\-*~^%<>]$/.test(prevToken);
}

function stripJsComments(source) {
    let out = '';
    let i = 0;
    const len = source.length;
    let quote = null;
    const templateBraceDepths = [];
    let prevToken = '';
    while (i < len) {
        const ch = source[i];
        const next = source[i + 1];
        if (quote) {
            out += ch;
            if (ch === '\\' && i + 1 < len) {
                out += next;
                i += 2;
                continue;
            }
            if (quote === '`' && ch === '$' && next === '{') {
                out += next;
                templateBraceDepths.push(1);
                quote = null;
                prevToken = '{';
                i += 2;
                continue;
            }
            if (ch === quote || ((quote === "'" || quote === '"') && ch === '\n')) {
                quote = null;
                prevToken = '"';
            }
            i += 1;
            continue;
        }
        if (templateBraceDepths.length > 0) {
            if (ch === '{') {
                templateBraceDepths[templateBraceDepths.length - 1] += 1;
            } else if (ch === '}') {
                templateBraceDepths[templateBraceDepths.length - 1] -= 1;
                if (templateBraceDepths[templateBraceDepths.length - 1] === 0) {
                    templateBraceDepths.pop();
                    out += ch;
                    quote = '`';
                    i += 1;
                    continue;
                }
            }
        }
        if (ch === "'" || ch === '"' || ch === '`') {
            quote = ch;
            out += ch;
            i += 1;
            continue;
        }
        if (ch === '/' && next === '/') {
            i += 2;
            while (i < len && source[i] !== '\n') i += 1;
            continue;
        }
        if (ch === '/' && next === '*') {
            i += 2;
            while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
                if (source[i] === '\n') out += '\n';
                i += 1;
            }
            i += 2;
            continue;
        }
        if (ch === '/' && canStartRegex(prevToken)) {
            out += ch;
            i += 1;
            let inClass = false;
            while (i < len && source[i] !== '\n') {
                const rc = source[i];
                out += rc;
                if (rc === '\\' && i + 1 < len) {
                    out += source[i + 1];
                    i += 2;
                    continue;
                }
                if (rc === '[') inClass = true;
                else if (rc === ']') inClass = false;
                else if (rc === '/' && !inClass) {
                    i += 1;
                    break;
                }
                i += 1;
            }
            prevToken = '/';
            continue;
        }
        if (/[A-Za-z0-9_$]/.test(ch)) {
            const start = i;
            while (i < len && /[A-Za-z0-9_$]/.test(source[i])) {
                out += source[i];
                i += 1;
            }
            prevToken = source.slice(start, i);
            continue;
        }
        out += ch;
        if (!/\s/.test(ch)) prevToken = ch;
        i += 1;
    }
    return out;
}

function collectPatternMatches(code, patterns) {
    const matches = [];
    for (const pattern of patterns) {
        for (const match of code.matchAll(pattern)) {
            matches.push(match[0]);
        }
    }
    return matches;
}

function scanModulesHostBoundary() {
    const contextViolations = [];
    const globalViolations = [];
    const moduleFiles = listJsFiles(MODULES_DIR);

    for (const filePath of moduleFiles) {
        const relativePath = toRelative(filePath);
        const code = stripJsComments(fs.readFileSync(filePath, 'utf8'));

        const contextMatches = collectPatternMatches(code, DIRECT_CONTEXT_ACCESS_PATTERNS);
        if (contextMatches.length > 0 && !ALLOWED_DIRECT_CONTEXT_ACCESS_FILES.has(relativePath)) {
            contextViolations.push({ relativePath, matches: contextMatches });
        }

        const globalMatches = collectPatternMatches(code, DIRECT_SILLYTAVERN_GLOBAL_PATTERNS);
        if (globalMatches.length > 0 && !ALLOWED_DIRECT_SILLYTAVERN_GLOBAL_FILES.has(relativePath)) {
            globalViolations.push({ relativePath, matches: globalMatches });
        }
    }

    return {
        scannedCount: moduleFiles.length,
        contextViolations,
        globalViolations,
    };
}

function check(results, fileKey, description, ok) {
    results.push({ file: FILES[fileKey], description, ok });
}

function main() {
    const contents = Object.fromEntries(
        Object.entries(FILES).map(([key, relativePath]) => [key, read(relativePath)])
    );

    const results = [];
    results.push({
        file: 'modules/phone-core/chat-support/ai-runtime.js',
        description: '旧消息记录表 AI runtime 已删除，QQ 使用独立运行时',
        ok: !fs.existsSync(path.join(ROOT, 'modules/phone-core/chat-support/ai-runtime.js')),
    });
    for (const relativePath of [
        'modules/phone-core/data-api/config-repository.js',
        'modules/phone-core/data-api/preset-repository.js',
    ]) {
        results.push({
            file: relativePath,
            description: '旧数据库设置仓库已删除',
            ok: !fs.existsSync(path.join(ROOT, relativePath)),
        });
    }

    check(results, 'contextBridge', 'integration context bridge 暴露 getSillyTavernContext()', has(contents.contextBridge, 'export function getSillyTavernContext('));
    check(results, 'contextBridge', 'integration context bridge 暴露 getFreshSillyTavernContext()', has(contents.contextBridge, 'export function getFreshSillyTavernContext('));
    check(results, 'contextBridge', 'integration context bridge 支持 globalThis.SillyTavern 回退', has(contents.contextBridge, 'globalThis.SillyTavern'));
    check(results, 'settingsContext', 'settings context 复用 integration context bridge', has(contents.settingsContext, "from '../integration/context-bridge.js';"));
    check(results, 'settingsContext', 'settings context 不再直接访问 window.SillyTavern', !has(contents.settingsContext, 'window.SillyTavern'));
    check(results, 'settingsContext', 'settings context 不再直接调用 SillyTavern.getContext()', !has(contents.settingsContext, 'SillyTavern.getContext'));

    check(results, 'slashHostAdapter', 'slash host adapter 复用 integration context bridge', has(contents.slashHostAdapter, "from '../integration/context-bridge.js';"));
    check(results, 'slashHostAdapter', 'slash host adapter 不再直接访问 window.SillyTavern', !has(contents.slashHostAdapter, 'window.SillyTavern'));
    check(results, 'slashHostAdapter', 'slash host adapter 不再直接调用 window.getContext()', !has(contents.slashHostAdapter, 'window.getContext'));

    check(results, 'qqUxStateStore', 'qq ux-state-store 复用 integration context bridge', has(contents.qqUxStateStore, "from '../../integration/context-bridge.js';"));
    check(results, 'qqUxStateStore', 'qq ux-state-store 通过 getFreshSillyTavernContext() 获取上下文', has(contents.qqUxStateStore, 'getFreshSillyTavernContext()'));
    check(results, 'qqUxStateStore', 'qq ux-state-store 不再直接访问 SillyTavern 或 window.getContext', !has(contents.qqUxStateStore, 'SillyTavern.getContext') && !has(contents.qqUxStateStore, 'globalThis.SillyTavern') && !has(contents.qqUxStateStore, 'window.getContext') && !has(contents.qqUxStateStore, 'window?.getContext'));

    const hostScan = scanModulesHostBoundary();
    if (hostScan.contextViolations.length === 0) {
        results.push({
            file: 'modules/**/*.js',
            description: `全量扫描 (${hostScan.scannedCount} 个模块)：直接 SillyTavern.getContext / window|globalThis.getContext 访问仅限白名单 (${[...ALLOWED_DIRECT_CONTEXT_ACCESS_FILES].join(', ')})`,
            ok: true,
        });
    } else {
        for (const item of hostScan.contextViolations) {
            results.push({
                file: item.relativePath,
                description: `禁止直接访问 SillyTavern.getContext / window|globalThis.getContext（请改用 modules/integration/context-bridge.js），命中: ${[...new Set(item.matches)].join(', ')}`,
                ok: false,
            });
        }
    }

    if (hostScan.globalViolations.length === 0) {
        results.push({
            file: 'modules/**/*.js',
            description: `全量扫描 (${hostScan.scannedCount} 个模块)：直接 window/globalThis.SillyTavern 访问仅限白名单 (${[...ALLOWED_DIRECT_SILLYTAVERN_GLOBAL_FILES].join(', ')})`,
            ok: true,
        });
    } else {
        for (const item of hostScan.globalViolations) {
            results.push({
                file: item.relativePath,
                description: `禁止直接访问 window/globalThis.SillyTavern（请改用 modules/integration/ 桥接层），命中: ${[...new Set(item.matches)].join(', ')}`,
                ok: false,
            });
        }
    }

    check(results, 'dbBridge', 'db bridge 暴露严格布尔成功判定', has(contents.dbBridge, 'export function isDbBooleanSuccess(value)'));
    check(results, 'dbBridge', 'db bridge 布尔成功判定只接受 true', has(contents.dbBridge, 'return value === true;'));
    check(results, 'dbBridge', 'db bridge 暴露插入行号归一化', has(contents.dbBridge, 'export function normalizeDbInsertedRowIndex(value)'));

    check(results, 'tableRepository', 'table repository 使用 db bridge 严格布尔判定', has(contents.tableRepository, 'isDbBooleanSuccess'));
    check(results, 'tableRepository', 'table repository 使用 db bridge 插入行号归一化', has(contents.tableRepository, 'normalizeDbInsertedRowIndex'));
    check(results, 'tableRepository', 'table repository 不再保留 isApiBooleanSuccess 调用', !has(contents.tableRepository, 'isApiBooleanSuccess'));
    check(results, 'tableRepository', 'table repository 不再保留本地 normalizeInsertedRowIndex', !has(contents.tableRepository, 'normalizeInsertedRowIndex'));

    check(results, 'lockRepository', 'lock repository 使用严格布尔锁写入判定', has(contents.lockRepository, 'isLockWriteSuccess(value)'));
    check(results, 'lockRepository', 'lock repository 暴露删除后锁状态重排出口', has(contents.lockRepository, 'export function remapTableLockStateAfterRowDelete('));
    check(results, 'dataApiFacade', 'data-api facade 导出删除后锁状态重排出口', has(contents.dataApiFacade, 'remapTableLockStateAfterRowDelete'));

    check(results, 'rowDeleteController', 'row delete controller 通过 data-api 调用锁状态重排', has(contents.rowDeleteController, "from '../phone-core/data-api.js';"));
    check(results, 'rowDeleteController', 'row delete controller 不再直接访问 AutoCardUpdaterAPI', !has(contents.rowDeleteController, 'AutoCardUpdaterAPI'));
    check(results, 'rowDeleteController', 'row delete controller 不再定义本地 getRuntimeApi()', !has(contents.rowDeleteController, 'function getRuntimeApi'));
    check(results, 'rowDeleteController', 'row delete controller 不再直接调用 getTableLockState()', !has(contents.rowDeleteController, 'api.getTableLockState'));
    check(results, 'rowDeleteController', 'row delete controller 不再直接调用 setTableLockState()', !has(contents.rowDeleteController, 'api.setTableLockState'));

    const failed = results.filter(item => !item.ok);
    if (failed.length > 0) {
        console.error('[p0-boundary-contract-check] 检查失败：');
        for (const item of failed) {
            console.error(`- ${item.file}: ${item.description}`);
        }
        process.exitCode = 1;
        return;
    }

    console.log('[p0-boundary-contract-check] 检查通过');
    for (const item of results) {
        console.log(`- OK | ${item.file} | ${item.description}`);
    }
}

main();
