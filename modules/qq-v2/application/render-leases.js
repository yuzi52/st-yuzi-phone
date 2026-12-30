import { t } from '../../i18n/index.js';
import { asText, resolveObjectUrlApi, safeRead } from './runtime-helpers.js';

/**
 * Manages object URL render leases across scope media, voice assets,
 * voice previews, and shared stickers, guaranteeing best-effort revocation
 * on release, missing-asset reconciliation, scope change, and runtime destroy.
 */
export function createQQV2RenderLeaseManager({
    objectUrlApi,
    createObjectURL,
    revokeObjectURL,
    cryptoApi,
    repository,
} = {}) {
    const resolvedObjectUrlApi = (typeof createObjectURL === 'function' && typeof revokeObjectURL === 'function')
        ? { createObjectURL, revokeObjectURL }
        : resolveObjectUrlApi(objectUrlApi);

    const mediaRenderLeases = new Map();
    const stickerRenderLeases = new Map();
    const previewRenderLeases = new Map();
    const counters = { 'media-render': 0, 'sticker-render': 0, 'voice-render': 0, 'voice-preview': 0 };

    const nextLeaseId = (prefix) => {
        const generated = asText(safeRead(() => cryptoApi?.randomUUID?.(), ''), 128);
        if (generated) return `${prefix}-${generated}`;
        counters[prefix] = (counters[prefix] || 0) + 1;
        return `${prefix}-${counters[prefix]}`;
    };

    const assertUrlApiAvailable = (message, code) => {
        if (resolvedObjectUrlApi) return;
        const error = new Error(message);
        error.code = code;
        throw error;
    };

    const createLeaseUrl = (blob, unavailableMessage, failedMessage, code) => {
        assertUrlApiAvailable(unavailableMessage, code);
        try {
            return resolvedObjectUrlApi.createObjectURL(blob);
        } catch (cause) {
            const error = new Error(failedMessage);
            error.code = code;
            error.cause = cause;
            throw error;
        }
    };

    const revokeFrom = (map, leaseId, countOnlyOnSuccess = false) => {
        const lease = map.get(leaseId);
        if (!lease) return false;
        map.delete(leaseId);
        try {
            resolvedObjectUrlApi?.revokeObjectURL(lease.url);
            return true;
        } catch {
            // Revocation is best effort: the lease must never survive a failed host call.
            return !countOnlyOnSuccess;
        }
    };

    const revokeMatching = (map, predicate = () => true, countOnlyOnSuccess = false) => {
        let revoked = 0;
        for (const [leaseId, lease] of map) {
            if (predicate(lease) && revokeFrom(map, leaseId, countOnlyOnSuccess)) revoked += 1;
        }
        return revoked;
    };

    const revokeMediaLeases = (predicate) => revokeMatching(mediaRenderLeases, predicate);
    const revokeMediaLeasesForScope = (scopeId) => {
        const normalizedScopeId = asText(scopeId, 512);
        return normalizedScopeId ? revokeMediaLeases((lease) => lease.scopeId === normalizedScopeId) : 0;
    };
    const revokeAllMediaLeases = () => revokeMatching(mediaRenderLeases);
    const revokeAllStickerLeases = () => revokeMatching(stickerRenderLeases);
    const revokeAllPreviewLeases = () => revokeMatching(previewRenderLeases, () => true, true);

    const revokeMissingMediaLeases = async (scopeId) => {
        const normalizedScopeId = asText(scopeId, 512);
        if (!normalizedScopeId) return 0;
        const scopeLeases = [...mediaRenderLeases.values()].filter((lease) => lease.scopeId === normalizedScopeId);
        if (scopeLeases.length === 0) return 0;
        const references = scopeLeases.map((lease) => ({
            kind: lease.kind === 'voice' ? 'voice' : 'media',
            assetId: lease.assetId,
        }));
        const existingAssets = typeof repository?.listExistingMediaAssets === 'function'
            ? await repository.listExistingMediaAssets(normalizedScopeId, references)
            : (await Promise.all(references.map(async (ref) => {
                const asset = ref.kind === 'voice'
                    ? await repository?.getVoiceAsset?.(normalizedScopeId, ref.assetId)
                    : await repository?.getMediaAsset?.(normalizedScopeId, ref.assetId);
                return asset ? ref : null;
            }))).filter(Boolean);
        const assetKey = (asset) => `${asset.kind === 'voice' ? 'voice' : 'media'}:${asset.assetId}`;
        const existingKeys = new Set(existingAssets.map(assetKey));
        return revokeMediaLeases((lease) => lease.scopeId === normalizedScopeId && !existingKeys.has(assetKey(lease)));
    };

    const acquireScopedMedia = (prefix, { scopeId, assetId, blob, kind }, unavailableMsg, failedMsg, code) => {
        const url = createLeaseUrl(blob, unavailableMsg, failedMsg, code);
        const leaseId = nextLeaseId(prefix);
        mediaRenderLeases.set(leaseId, {
            scopeId: asText(scopeId, 512),
            assetId: asText(assetId, 256),
            ...(kind ? { kind } : {}),
            url,
        });
        return { leaseId, url };
    };

    const assertVoicePreviewAvailable = () => assertUrlApiAvailable(t('QQ 语音渲染地址在当前运行环境不可用'), 'voice_render_unavailable');
    const assertStickerRenderAvailable = () => assertUrlApiAvailable('QQ sticker render URL is unavailable in the current runtime', 'sticker_render_unavailable');

    return Object.freeze({
        acquireMediaLease: (input) => acquireScopedMedia(
            'media-render', input, t('QQ 媒体渲染地址在当前运行环境不可用'), t('QQ 媒体渲染地址创建失败'), 'media_render_unavailable',
        ),
        acquireVoiceLease: (input) => acquireScopedMedia(
            'voice-render', { ...input, kind: 'voice' }, t('QQ 语音渲染地址在当前运行环境不可用'), t('QQ 语音渲染地址创建失败'), 'voice_render_unavailable',
        ),
        assertVoicePreviewAvailable,
        acquirePreviewLease(blob) {
            const url = createLeaseUrl(blob, t('QQ 语音渲染地址在当前运行环境不可用'), t('QQ 语音渲染地址创建失败'), 'voice_render_unavailable');
            const leaseId = nextLeaseId('voice-preview');
            previewRenderLeases.set(leaseId, { url });
            return { leaseId, url };
        },
        assertStickerRenderAvailable,
        acquireStickerLease({ stickerId, blob }) {
            const normalizedStickerId = asText(stickerId, 256);
            assertStickerRenderAvailable();
            const url = resolvedObjectUrlApi.createObjectURL(blob);
            const leaseId = nextLeaseId('sticker-render');
            stickerRenderLeases.set(leaseId, { stickerId: normalizedStickerId, url });
            return { stickerId: normalizedStickerId, leaseId, url };
        },
        releaseMediaLease(leaseId, filter = null) {
            const normalizedLeaseId = asText(leaseId, 256);
            const lease = mediaRenderLeases.get(normalizedLeaseId);
            if (!lease) return false;
            if (filter && Object.hasOwn(filter, 'scopeId') && lease.scopeId !== asText(filter.scopeId, 512)) return false;
            if (filter && Object.hasOwn(filter, 'kind') && lease.kind !== filter.kind) return false;
            return revokeFrom(mediaRenderLeases, normalizedLeaseId);
        },
        releaseStickerLease: (leaseId) => revokeFrom(stickerRenderLeases, asText(leaseId, 256)),
        releasePreviewLease: (leaseId) => revokeFrom(previewRenderLeases, asText(leaseId, 256)),
        revokeMediaLeases,
        revokeMediaLeasesForScope,
        revokeAllMediaLeases,
        revokeAllStickerLeases,
        revokeAllPreviewLeases,
        revokeMissingMediaLeases,
        disposeAll: () => ({
            media: revokeAllMediaLeases(),
            stickers: revokeAllStickerLeases(),
            previews: revokeAllPreviewLeases(),
        }),
    });
}
