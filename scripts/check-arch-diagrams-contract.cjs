const fs = require('node:fs');
const path = require('node:path');

const ROOT = process.cwd();
const ARCH_DIR = path.join(ROOT, '.arch');
const CONTEXT_REL = 'context.mmd';
const HEADER_PATTERN = /^(flowchart|graph|sequenceDiagram|stateDiagram-v2|stateDiagram|classDiagram|erDiagram)\b/;
const CLICK_LINE_PATTERN = /^\s*click\s+([A-Za-z0-9_-]+)\b(.*)$/;
const CLICK_HREF_PATTERN = /^\s*click\s+([A-Za-z0-9_-]+)\s+href\s+"([^"]+)"(?:\s+"[^"]*")?\s*$/;
const CODE_LEAK_PATTERN = /^\s*(?:import|export|const|let|var|function)\s+[A-Za-z_$]/;
const NOTE_MMD_REF_PATTERN = /(?:\.\/|\.\.\/|[A-Za-z0-9_-]+\/)[A-Za-z0-9_./-]+\.mmd\b/g;

function normalizeRel(filePath) {
    return filePath.split(path.sep).join('/');
}

function listArchFiles(dir, baseDir = dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
        if (entry.isDirectory()) {
            if (entry.name === '.evolve') continue;
            files.push(...listArchFiles(path.join(dir, entry.name), baseDir));
        } else if (entry.isFile()) {
            files.push(normalizeRel(path.relative(baseDir, path.join(dir, entry.name))));
        }
    }
    return files.sort((a, b) => a.localeCompare(b, 'en'));
}

function resolveArchTarget(fromRel, rawTarget) {
    const cleaned = String(rawTarget || '').trim();
    if (!cleaned || cleaned.startsWith('/') || /^[A-Za-z]:/.test(cleaned)) {
        return { ok: false, reason: '不允许绝对路径' };
    }
    const resolvedAbs = path.resolve(ARCH_DIR, path.dirname(fromRel), cleaned);
    const relFromArch = normalizeRel(path.relative(ARCH_DIR, resolvedAbs));
    if (!relFromArch || relFromArch.startsWith('..') || path.isAbsolute(relFromArch)) {
        return { ok: false, reason: '目标路径越出 .arch/ 根目录' };
    }
    if (!relFromArch.endsWith('.mmd')) {
        return { ok: false, reason: '目标路径必须指向 .mmd 图谱' };
    }
    if (!fs.existsSync(resolvedAbs) || !fs.statSync(resolvedAbs).isFile()) {
        return { ok: false, reason: `目标图谱不存在：.arch/${relFromArch}` };
    }
    return { ok: true, rel: relFromArch };
}

function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function validateDiagram(relPath, content) {
    const failures = [];
    const outgoing = new Set();
    const lines = content.split(/\r?\n/);
    const activeLines = [];

    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('%%')) continue;
        activeLines.push({ lineNo: i + 1, raw: line, trimmed });
    }

    if (activeLines.length === 0) {
        failures.push('图谱内容为空');
        return { failures, outgoing };
    }

    const headerMatch = activeLines[0].trimmed.match(HEADER_PATTERN);
    if (!headerMatch) {
        failures.push(`第 ${activeLines[0].lineNo} 行缺少合法 Mermaid 图种声明（${activeLines[0].trimmed}）`);
        return { failures, outgoing };
    }
    const diagramKind = headerMatch[1];

    const nonClickBody = activeLines
        .filter(({ trimmed }) => !CLICK_LINE_PATTERN.test(trimmed))
        .map(({ trimmed }) => trimmed)
        .join('\n');

    let blockDepth = 0;
    let braceDepth = 0;

    for (const { lineNo, trimmed } of activeLines) {
        if (!CLICK_LINE_PATTERN.test(trimmed)) {
            if (CODE_LEAK_PATTERN.test(trimmed) || trimmed.includes('=>')) {
                failures.push(`第 ${lineNo} 行疑似混入代码语法，违反语言无关约束`);
            }
        }

        if (diagramKind === 'flowchart' || diagramKind === 'graph') {
            if (/^subgraph\b/.test(trimmed)) blockDepth += 1;
            else if (/^end$/.test(trimmed)) blockDepth -= 1;
        } else if (diagramKind === 'sequenceDiagram') {
            if (/^(?:alt|opt|loop|par|critical|break|rect)\b/.test(trimmed)) blockDepth += 1;
            else if (/^end$/.test(trimmed)) blockDepth -= 1;
        } else if (diagramKind === 'stateDiagram-v2' || diagramKind === 'stateDiagram') {
            const unquoted = trimmed.replace(/"[^"]*"/g, '');
            for (const ch of unquoted) {
                if (ch === '{') braceDepth += 1;
                if (ch === '}') braceDepth -= 1;
            }
        }

        if (blockDepth < 0) {
            failures.push(`第 ${lineNo} 行出现多余的 end`);
            blockDepth = 0;
        }
        if (braceDepth < 0) {
            failures.push(`第 ${lineNo} 行出现多余的 }`);
            braceDepth = 0;
        }

        if (CLICK_LINE_PATTERN.test(trimmed)) {
            const hrefMatch = trimmed.match(CLICK_HREF_PATTERN);
            if (!hrefMatch) {
                failures.push(`第 ${lineNo} 行 click 跳转必须使用标准 click <NodeId> href "<相对路径>" 语法`);
                continue;
            }
            const [, nodeId, rawTarget] = hrefMatch;
            const nodePattern = new RegExp(`(^|[^A-Za-z0-9_-])${escapeRegExp(nodeId)}([^A-Za-z0-9_-]|$)`, 'm');
            if (!nodePattern.test(nonClickBody)) {
                failures.push(`第 ${lineNo} 行 click 绑定的节点 ${nodeId} 未在当前图谱中定义`);
            }
            const target = resolveArchTarget(relPath, rawTarget);
            if (!target.ok) {
                failures.push(`第 ${lineNo} 行 click 链接无效（${rawTarget}）：${target.reason}`);
            } else {
                outgoing.add(target.rel);
            }
            continue;
        }

        if (/^note\b/i.test(trimmed) || trimmed.includes('.mmd')) {
            const refs = trimmed.match(NOTE_MMD_REF_PATTERN) || [];
            for (const rawRef of refs) {
                const target = resolveArchTarget(relPath, rawRef);
                if (!target.ok) {
                    failures.push(`第 ${lineNo} 行注释引用无效（${rawRef}）：${target.reason}`);
                } else {
                    outgoing.add(target.rel);
                }
            }
        }
    }

    if (blockDepth !== 0) {
        failures.push(`块级语法未闭合（剩余未闭合层级 ${blockDepth}）`);
    }
    if (braceDepth !== 0) {
        failures.push(`状态块花括号未闭合（剩余层级 ${braceDepth}）`);
    }

    return { failures, outgoing };
}

function main() {
    const errors = [];

    if (!fs.existsSync(ARCH_DIR) || !fs.statSync(ARCH_DIR).isDirectory()) {
        console.error('[arch-diagrams-contract] 缺少 .arch/ 目录');
        process.exitCode = 1;
        return;
    }

    const allFiles = listArchFiles(ARCH_DIR);
    const nonMmdFiles = allFiles.filter((rel) => !rel.endsWith('.mmd'));
    for (const rel of nonMmdFiles) {
        errors.push(`.arch/${rel}: .arch/ 根目录与子目录只允许存放纯 .mmd 图谱文件`);
    }

    const mmdFiles = allFiles.filter((rel) => rel.endsWith('.mmd'));
    if (!mmdFiles.includes(CONTEXT_REL)) {
        errors.push('缺少全景入口图 .arch/context.mmd');
    }

    const graph = new Map();
    for (const rel of mmdFiles) {
        const content = fs.readFileSync(path.join(ARCH_DIR, rel), 'utf8');
        const { failures, outgoing } = validateDiagram(rel, content);
        graph.set(rel, outgoing);
        for (const failure of failures) {
            errors.push(`.arch/${rel}: ${failure}`);
        }
    }

    if (graph.has(CONTEXT_REL)) {
        const visited = new Set([CONTEXT_REL]);
        const queue = [CONTEXT_REL];
        while (queue.length > 0) {
            const current = queue.shift();
            for (const next of graph.get(current) || []) {
                if (!visited.has(next)) {
                    visited.add(next);
                    queue.push(next);
                }
            }
        }
        for (const rel of mmdFiles) {
            if (!visited.has(rel)) {
                errors.push(`.arch/${rel}: 孤立图谱，未从 .arch/context.mmd 经 click href 或注释下钻可达`);
            }
        }
    }

    const guideDoc = fs.readFileSync(path.join(ROOT, 'docs/architecture-guide.md'), 'utf8');
    const docsReadme = fs.readFileSync(path.join(ROOT, 'docs/README.md'), 'utf8');
    for (const rel of mmdFiles) {
        const expectedLink = `.arch/${rel}`;
        if (!guideDoc.includes(expectedLink)) {
            errors.push(`docs/architecture-guide.md: 缺少架构图索引 ${expectedLink}`);
        }
        if (!docsReadme.includes(expectedLink)) {
            errors.push(`docs/README.md: 缺少架构图入口 ${expectedLink}`);
        }
    }

    if (errors.length > 0) {
        console.error('[arch-diagrams-contract] 检查失败：');
        for (const error of errors) {
            console.error(`- ${error}`);
        }
        process.exitCode = 1;
        return;
    }

    console.log(`[arch-diagrams-contract] 检查通过（共校验 ${mmdFiles.length} 张 .arch 图谱，链接与索引完整自洽）`);
}

main();
