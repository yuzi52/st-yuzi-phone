import { t } from '../i18n/index.js';
import { buildTableNavigationCatalog } from '../table-navigation/catalog.js';
import { normalizeMatchText } from './matcher.js';
import { createTableSnapshot } from './snapshot.js';

const NOOP = () => {};
const ALLOWED_IMAGE_MIME = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const text = value => String(value ?? '').trim();
const identityText = value => String(value ?? '').normalize('NFKC').trim();
const result = (ok, status, extra = {}) => Object.freeze({ ok, status, ...extra });

function canvasByName(declaration, name) {
    const canvasName = text(name);
    return (Array.isArray(declaration?.imageGeneration?.canvases) ? declaration.imageGeneration.canvases : [])
        .find(canvas => text(canvas?.canvas) === canvasName) || null;
}

function rowsForSnapshot(snapshot) {
    const headers = Array.isArray(snapshot?.rawHeaders) ? snapshot.rawHeaders.map(text) : [];
    return (Array.isArray(snapshot?.rows) ? snapshot.rows : [])
        .map(row => Object.freeze(Object.fromEntries(headers.map((h, i) => [h, row?.[i]]))));
}

function tableForCanvas(rawData, canvas, { includeRows = true } = {}) {
    const expectedName = normalizeMatchText(canvas?.tableName);
    const expectedFields = [...new Set([...(canvas?.stableIdentityFields || []), ...(canvas?.promptFields || [])].map(normalizeMatchText))];
    const matches = buildTableNavigationCatalog(rawData)
        .filter(({ sheetKey }) => {
            const key = String(sheetKey ?? '').trim();
            return normalizeMatchText(String(rawData?.[key]?.name || key).trim() || key) === expectedName;
        })
        .map(entry => ({ sheetKey: entry.sheetKey, snapshot: createTableSnapshot(rawData, entry.sheetKey, { includeRows: false }) }))
        .filter(({ snapshot }) => {
            if (!snapshot) return false;
            const actual = new Set(snapshot.headers.map(normalizeMatchText));
            return expectedFields.every(field => actual.has(field));
        });
    const table = matches.length === 1 ? matches[0] : null;
    if (table && includeRows) table.snapshot = createTableSnapshot(rawData, table.sheetKey);
    return table;
}

function identityValues(rowValues, fields) {
    if (!rowValues || typeof rowValues !== 'object' || Array.isArray(rowValues)) return null;
    const values = fields.map(field => identityText(rowValues[field]));
    return values.some(v => !v) ? null : values;
}

function hasUniqueCurrentIdentity(rowValues, candidateRows, fields) {
    const current = identityValues(rowValues, fields);
    if (!current) return false;
    return candidateRows.filter(row => identityValues(row, fields)?.every((v, i) => v === current[i])).length === 1;
}

function physicalCanvas(canvas, sheetKey) {
    return Object.freeze({
        id: text(canvas?.canvas),
        tableName: text(sheetKey),
        stableIdentityFields: Object.freeze([...(canvas?.stableIdentityFields || [])]),
        promptFields: Object.freeze([...(canvas?.promptFields || [])]),
        ...(canvas?.promptSuffix !== undefined ? { promptSuffix: text(canvas.promptSuffix) } : {}),
    });
}

export function createContentPresetImageActions(options = {}) {
    const declaration = options.declaration || {};
    const source = Object.freeze({ ...(options.source || {}) });
    const getRawData = typeof options.getRawData === 'function' ? options.getRawData : () => ({});
    const getChatScope = typeof options.getChatScope === 'function' ? options.getChatScope : () => '';
    const isSourceActive = typeof options.isSourceActive === 'function' ? options.isSourceActive : async () => false;
    const isCurrent = typeof options.isCurrent === 'function' ? options.isCurrent : () => false;
    const isImageGenerationEnabled = typeof options.isImageGenerationEnabled === 'function' ? options.isImageGenerationEnabled : async () => true;
    const isTableEnabled = typeof options.isTableEnabled === 'function' ? options.isTableEnabled : async () => false;
    const subscribeSettings = typeof options.subscribeSettings === 'function' ? options.subscribeSettings : () => NOOP;
    const getSourceGeneration = options.getSourceGeneration || (() => 0);
    const service = options.imageGenerationService;
    if (!service || typeof service.generate !== 'function' || typeof service.read !== 'function') {
        throw new TypeError(t("内容预设生图动作需要 generate/read 服务"));
    }

    async function resolve(canvasName, rowValues, { requireEnabled = true, requireIdentity = true } = {}) {
        const fail = (status, reason) => ({ ok: false, result: result(false, status, { reason }) });
        if (!isCurrent()) return fail('stale', 'instance-inactive');
        if (!await isSourceActive({ source, declaration })) return fail('stale', 'source-inactive');
        const canvas = canvasByName(declaration, canvasName);
        if (!canvas) return fail('invalid-input', 'canvas-not-found');
        if (requireEnabled && !await isImageGenerationEnabled({ canvas, source })) return fail('disabled', 'image-generation-disabled');

        const table = tableForCanvas(getRawData() || {}, canvas, { includeRows: requireIdentity });
        if (!table?.snapshot) return fail('stale', 'table-unavailable');
        const candidateRows = requireIdentity ? rowsForSnapshot(table.snapshot) : [];
        if (requireIdentity && !hasUniqueCurrentIdentity(rowValues, candidateRows, canvas.stableIdentityFields || [])) {
            return fail('invalid-target', 'identity-not-unique');
        }
        if (requireEnabled && !await isTableEnabled({ sheetKey: table.sheetKey, tableName: table.snapshot.tableName, canvas, source })) {
            return fail('disabled', 'table-disabled');
        }
        const chatScope = text(getChatScope());
        if (!chatScope) return fail('unavailable', 'chat-unavailable');
        return { ok: true, canvas, physicalCanvas: physicalCanvas(canvas, table.sheetKey), chatScope, rowValues, candidateRows, sheetKey: table.sheetKey };
    }

    async function isStillCurrent(context, target) {
        if ((!context.allowDetached && !isCurrent()) || text(getChatScope()) !== text(target?.chatScope)) return false;
        if (!await isSourceActive({ source, declaration, context })) return false;
        if (context.sourceGeneration !== undefined && getSourceGeneration(context.sheetKey) !== context.sourceGeneration) return false;
        const canvas = canvasByName(declaration, context?.canvasName);
        const table = canvas ? tableForCanvas(getRawData() || {}, canvas) : null;
        return !!table && table.sheetKey === text(target?.physicalTable)
            && hasUniqueCurrentIdentity(context?.rowValues, rowsForSnapshot(table.snapshot), canvas.stableIdentityFields || []);
    }

    async function generateImage(canvasName, rowValues) {
        const signal = options.getSessionSignal?.();
        const clonedRow = rowValues && !Array.isArray(rowValues) && typeof rowValues === 'object' ? { ...rowValues } : rowValues;
        const context = await resolve(canvasName, clonedRow);
        if (!context.ok) return context.result;
        if (signal?.aborted) return result(false, 'stale', { reason: 'ticket-invalid' });
        const sourceGeneration = getSourceGeneration(context.sheetKey);
        return service.generate({
            ...(signal ? { signal } : {}),
            canvas: context.physicalCanvas, chatScope: context.chatScope, rowValues: context.rowValues, candidateRows: context.candidateRows,
            requestContext: Object.freeze({
                source, canvasName: text(canvasName), rowValues: context.rowValues, sheetKey: context.sheetKey,
                isStillCurrent: target => isStillCurrent({
                    canvasName: text(canvasName), rowValues: context.rowValues, sheetKey: context.sheetKey, sourceGeneration, allowDetached: true,
                }, target),
            }),
        });
    }

    async function readImage(canvasName, rowValues) {
        const context = await resolve(canvasName, rowValues, { requireEnabled: false });
        if (!context.ok) return context.result;
        const record = await service.read({ canvas: context.physicalCanvas, chatScope: context.chatScope, rowValues: context.rowValues });
        const imagePath = text(record?.imagePath);
        return imagePath ? result(true, 'ready', { imagePath, record }) : result(true, 'empty', { cleared: Boolean(record) });
    }

    async function mutateImage(method, canvasName, rowValues, image) {
        const signal = options.getSessionSignal?.();
        const context = await resolve(canvasName, rowValues, { requireEnabled: false });
        if (!context.ok) return context.result;
        if (signal?.aborted) return result(false, 'stale', { reason: 'ticket-invalid' });
        if (typeof service[method] !== 'function') return result(false, 'unavailable', { reason: 'image-storage-unavailable' });
        if (method === 'save' && (!(image instanceof Blob) || !ALLOWED_IMAGE_MIME.includes(image.type) || image.size === 0 || image.size > 8 * 1024 * 1024)) {
            return result(false, 'invalid-input', { reason: 'invalid-image' });
        }
        return service[method]({
            ...(signal ? { signal } : {}),
            canvas: context.physicalCanvas, chatScope: context.chatScope, rowValues: context.rowValues, candidateRows: context.candidateRows, image,
            requestContext: Object.freeze({ isStillCurrent: target => isStillCurrent({ canvasName, rowValues }, target) }),
        });
    }

    async function getImageGenerationState(canvasName, rowValues) {
        const context = await resolve(canvasName, rowValues, { requireIdentity: rowValues !== undefined });
        if (!context.ok) return Object.freeze({ available: false, ...context.result, canvasName: text(canvasName) });
        return Object.freeze({
            available: true,
            status: 'ready',
            canvasName: text(canvasName),
            sheetKey: context.sheetKey,
            ...(rowValues !== undefined ? { generating: service.getState?.({ canvas: context.physicalCanvas, chatScope: context.chatScope, rowValues })?.generating === true } : {}),
        });
    }

    function subscribeImageGeneration(listener) {
        if (typeof listener !== 'function') return NOOP;
        let active = true;
        const unsubscribers = [];
        const notify = (detail) => { if (active && isCurrent()) { try { listener(detail || {}); } catch {} } };
        const addSub = (fn) => { try { const u = fn(); if (typeof u === 'function') unsubscribers.push(u); } catch {} };
        addSub(() => subscribeSettings(notify));
        addSub(() => service.subscribe?.((detail) => {
            if (!active || !isCurrent() || text(getChatScope()) !== detail.target.chatScope) return;
            const canvas = declaration.imageGeneration?.canvases?.find(c => text(c.canvas) === detail.target.canvas
                && tableForCanvas(getRawData() || {}, c, { includeRows: false })?.sheetKey === detail.target.physicalTable);
            if (canvas) notify({ key: 'imageGeneration', reason: 'task', canvasName: text(canvas.canvas), generating: detail.generating, status: detail.result?.status || 'started' });
        }));
        return () => {
            if (!active) return;
            active = false;
            unsubscribers.forEach((u) => { try { u(); } catch {} });
        };
    }

    return Object.freeze({
        generateImage,
        saveImage: (canvasName, rowValues, image) => mutateImage('save', canvasName, rowValues, image),
        deleteImage: (canvasName, rowValues) => mutateImage('delete', canvasName, rowValues),
        readImage,
        getImageGenerationState,
        subscribeImageGeneration,
    });
}
