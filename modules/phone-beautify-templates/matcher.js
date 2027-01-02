import {
    DEFAULT_GENERIC_MIN_SCORE,
    PHONE_TEMPLATE_TYPE_GENERIC,
} from './constants.js';
import {
    clampNumber,
    normalizeString,
} from './core.js';
import { getGenericTemplateSelection } from './repository.js';
import { createBeautifyUserTemplateWriteDisabledResult } from './policy.js';

function scoreTemplateMatcher(matcher, tableName, headerSet) {
    const m = matcher || {};
    const normalizedTableName = normalizeString(tableName, 80);

    let score = 0;

    if (m.tableNameExact?.some(name => normalizeString(name, 80) === normalizedTableName)) {
        score += 60;
    }

    if (m.tableNameIncludes?.some(keyword => {
        const text = normalizeString(keyword, 40);
        return text && normalizedTableName.includes(text);
    })) {
        score += 22;
    }

    const requiredHeaders = Array.isArray(m.requiredHeaders) ? m.requiredHeaders : [];
    if (requiredHeaders.length > 0) {
        const matchedCount = requiredHeaders.reduce((acc, header) => {
            return acc + (headerSet.has(normalizeString(header, 80)) ? 1 : 0);
        }, 0);

        score += Math.round((matchedCount / requiredHeaders.length) * 34);
        if (matchedCount < requiredHeaders.length) {
            score -= (requiredHeaders.length - matchedCount) * 18;
        }
    }

    const optionalHeaders = Array.isArray(m.optionalHeaders) ? m.optionalHeaders : [];
    optionalHeaders.forEach((header) => {
        if (headerSet.has(normalizeString(header, 80))) {
            score += 4;
        }
    });

    return clampNumber(score, -999, 999, 0);
}

function normalizeHeadersSet(headers = []) {
    const set = new Set();
    if (!Array.isArray(headers)) return set;

    headers.forEach((header) => {
        const text = normalizeString(header, 80);
        if (text) set.add(text);
    });

    return set;
}

// 候选模板和按 ID 读取的模板都是本次调用的副本，命中后可直接返回。
export function detectGenericTemplateForTable({ sheetKey, tableName, headers = [] } = /** @type {any} */ ({}) ) {
    const safeSheetKey = normalizeString(sheetKey, 80);
    if (!safeSheetKey) return null;

    const safeTableName = normalizeString(tableName, 80);

    const { sourceRuntime, boundTemplate } = getGenericTemplateSelection({ sheetKey: safeSheetKey });
    const genericTemplates = sourceRuntime.templates;

    if (genericTemplates.length <= 0) return null;

    if (boundTemplate?.enabled !== false
        && boundTemplate?.templateType === PHONE_TEMPLATE_TYPE_GENERIC
        && boundTemplate?.render?.rendererKey === 'generic_table') {
        return {
            sheetKey: safeSheetKey,
            tableName: safeTableName,
            template: boundTemplate,
            score: 999,
            reason: 'manual_binding',
        };
    }

    // active_template 模式的候选列表里只有已选模板。
    if (sourceRuntime.effectiveMode === 'active_template') {
        return {
            sheetKey: safeSheetKey,
            tableName: safeTableName,
            template: genericTemplates[0],
            score: 999,
            threshold: 0,
            reason: 'active_template',
            sourceMode: sourceRuntime.effectiveMode,
            sourceModePreferred: sourceRuntime.preferredMode,
            sourceModeFallbackApplied: sourceRuntime.fallbackApplied,
        };
    }

    const headerSet = normalizeHeadersSet(headers);
    const scored = [];

    genericTemplates.forEach((template) => {
        if (template?.render?.rendererKey !== 'generic_table') return;

        const score = scoreTemplateMatcher(template.matcher, safeTableName, headerSet);
        const threshold = clampNumber(
            template.matcher?.minScore,
            0,
            100,
            DEFAULT_GENERIC_MIN_SCORE,
        );

        if (score < threshold) return;

        scored.push({
            template,
            score,
            threshold,
            sourcePriority: template.source === 'user' ? 2 : 1,
            updatedAt: Number(template.meta?.updatedAt || 0),
        });
    });

    if (scored.length <= 0) return null;

    scored.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (b.sourcePriority !== a.sourcePriority) return b.sourcePriority - a.sourcePriority;
        return b.updatedAt - a.updatedAt;
    });

    const best = scored[0];
    return {
        sheetKey: safeSheetKey,
        tableName: safeTableName,
        template: best.template,
        score: best.score,
        threshold: best.threshold,
        reason: sourceRuntime.fallbackApplied ? 'matcher_builtin_fallback' : 'matcher',
        sourceMode: sourceRuntime.effectiveMode,
        sourceModePreferred: sourceRuntime.preferredMode,
        sourceModeFallbackApplied: sourceRuntime.fallbackApplied,
    };
}

export function bindSheetToBeautifyTemplate(sheetKey, templateId) {
    void sheetKey;
    void templateId;
    return createBeautifyUserTemplateWriteDisabledResult();
}

export function clearSheetBeautifyBinding(sheetKey) {
    void sheetKey;
    return createBeautifyUserTemplateWriteDisabledResult();
}
