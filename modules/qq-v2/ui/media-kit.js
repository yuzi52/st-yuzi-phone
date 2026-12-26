/**
 * Shared rich-media & per-platform identity kit for QQ / 微信 / LINE / WhatsApp / KakaoTalk
 * and Social Feeds (朋友圈 / LINE VOOM / WhatsApp 动态).
 *
 * 1. Real Fish Audio TTS synthesis + audio playback via `facade.intent.synthesizeVoice`
 *    and `facade.query.voiceRender` (exact same pipeline as QQ).
 * 2. Real AI image generation / regeneration via `facade.intent.generateMessageImage`
 *    and `facade.intent.generateSocialPostImage`.
 * 3. Per-platform avatar & profile/moments cover resolution ("default shared + optional per-app override").
 */

import { createVoicePlaybackController } from '../voice/playback.js';
import { normalizeMessagingPlatform, resolveMessagingPlatformLabel } from '../platforms.js';
import { updateSocialPostImage } from './client-store.js';

function asText(value, maxLength = 0) {
    const s = String(value ?? '').trim();
    return maxLength > 0 ? s.slice(0, maxLength) : s;
}

function asObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

// =========================================================================
// 1. Per-Platform Avatar & Profile/Moments Cover Helpers
// =========================================================================

export function resolvePlatformAvatarAssetId(entity, platform) {
    const pf = normalizeMessagingPlatform(platform);
    const map = asObject(entity?.platformAvatars);
    return asText(map[pf], 256) || asText(entity?.avatarAssetId, 256);
}

export function resolvePlatformCoverAssetId(entity, platform) {
    const pf = normalizeMessagingPlatform(platform);
    const map = asObject(entity?.platformProfileBackgrounds);
    return asText(map[pf], 256) || asText(entity?.profileBackgroundAssetId, 256);
}

export function hasPlatformAvatarOverride(entity, platform) {
    const pf = normalizeMessagingPlatform(platform);
    return Boolean(asText(entity?.platformAvatars?.[pf], 256));
}

export function hasPlatformCoverOverride(entity, platform) {
    const pf = normalizeMessagingPlatform(platform);
    return Boolean(asText(entity?.platformProfileBackgrounds?.[pf], 256));
}

export function buildScopedProfileAssetPatch({
    fieldName = 'avatarAssetId',
    assetId = '',
    platform = 'qq',
    scope = 'shared', // 'platform' | 'shared' | 'clear-platform'
} = {}) {
    const pf = normalizeMessagingPlatform(platform);
    const id = asText(assetId, 256);
    if (fieldName === 'backgroundAssetId') {
        return { backgroundAssetId: id };
    }
    if (fieldName === 'profileBackgroundAssetId') {
        if (scope === 'platform') {
            return { platformProfileBackgroundPatch: { platform: pf, assetId: id } };
        }
        if (scope === 'clear-platform') {
            return { platformProfileBackgroundPatch: { platform: pf, assetId: '' } };
        }
        return {
            profileBackgroundAssetId: id,
            platformProfileBackgroundPatch: { platform: pf, assetId: '' },
        };
    }
    if (scope === 'platform') {
        return { platformAvatarPatch: { platform: pf, assetId: id } };
    }
    if (scope === 'clear-platform') {
        return { platformAvatarPatch: { platform: pf, assetId: '' } };
    }
    return {
        avatarAssetId: id,
        platformAvatarPatch: { platform: pf, assetId: '' },
    };
}

export function platformMediaScopeLabel(platform) {
    return resolveMessagingPlatformLabel(platform);
}

// =========================================================================
// 2. Real TTS Voice Synthesis & Playback Controller
// =========================================================================

export function createPlatformVoiceController({
    facade,
    onStateChange = () => {},
    onToast = () => {},
    reportError = () => {},
} = {}) {
    const playback = createVoicePlaybackController({ report: reportError });
    const loadingIds = new Set();
    let destroyed = false;

    const unsubscribe = playback.subscribe(() => {
        if (!destroyed) onStateChange();
    });

    const isPlaying = (messageId) => {
        const id = asText(messageId, 256);
        return Boolean(id) && playback.isPlaying(`voice:${id}`);
    };

    const isLoading = (messageId) => loadingIds.has(asText(messageId, 256));

    const togglePlay = async ({ conversationId, message, onFallbackTranscript } = {}) => {
        const cid = asText(conversationId, 256);
        const mid = asText(message?.messageId, 256);
        if (!cid || !mid || destroyed) return { status: 'ignored' };
        const key = `voice:${mid}`;
        if (playback.isPlaying(key)) {
            playback.pause();
            onStateChange();
            return { status: 'paused' };
        }
        if (loadingIds.has(mid)) return { status: 'loading' };

        let assetId = asText(message?.voice?.assetId, 256);
        if (!assetId) {
            if (typeof facade?.intent?.synthesizeVoice !== 'function') {
                onFallbackTranscript?.();
                return { status: 'unavailable' };
            }
            loadingIds.add(mid);
            onStateChange();
            try {
                const synth = await facade.intent.synthesizeVoice({ conversationId: cid, messageId: mid });
                if (destroyed) return { status: 'destroyed' };
                if (!synth?.ok) {
                    const code = asText(synth?.error?.code);
                    if (code === 'voice_id_missing') {
                        onToast('该角色尚未配置音色，请先在「设置 → TTS」中绑定音色', true);
                    } else if (code === 'voice_api_key_missing') {
                        onToast('尚未配置语音 API Key，请先在「设置 → TTS」中配置', true);
                    } else {
                        onToast(synth?.error?.message || '语音合成失败', true);
                    }
                    onFallbackTranscript?.();
                    return { status: 'failed' };
                }
                assetId = asText(synth.result?.message?.voice?.assetId, 256);
            } catch (error) {
                reportError(error);
                onToast('语音合成失败', true);
                onFallbackTranscript?.();
                return { status: 'failed' };
            } finally {
                loadingIds.delete(mid);
                if (!destroyed) onStateChange();
            }
        }

        if (!assetId || destroyed || typeof facade?.query?.voiceRender !== 'function') {
            onFallbackTranscript?.();
            return { status: 'unavailable' };
        }

        let leaseId = '';
        try {
            const rendered = await facade.query.voiceRender({ assetId });
            leaseId = asText(rendered?.render?.leaseId, 256);
            const release = () => {
                if (leaseId) void facade?.intent?.releaseVoiceRender?.({ leaseId });
            };
            if (destroyed) {
                release();
                return { status: 'destroyed' };
            }
            if (!rendered?.ok || !rendered?.render?.url) {
                release();
                onToast('语音读取失败', true);
                onFallbackTranscript?.();
                return { status: 'failed' };
            }
            await playback.play({ key, url: rendered.render.url, release });
            if (!destroyed) onStateChange();
            return { status: 'playing' };
        } catch (error) {
            if (leaseId) void facade?.intent?.releaseVoiceRender?.({ leaseId });
            reportError(error);
            onToast('语音播放失败', true);
            onFallbackTranscript?.();
            return { status: 'failed' };
        }
    };

    return Object.freeze({
        isPlaying,
        isLoading,
        togglePlay,
        stop: () => playback.stop(),
        destroy() {
            destroyed = true;
            loadingIds.clear();
            unsubscribe();
            playback.stop();
        },
    });
}

// =========================================================================
// 3. Real AI Image Generation Controller (Chat Messages + Social Feeds)
// =========================================================================

export function isPlatformImageGenEnabled(getSettings) {
    try {
        const config = asObject(typeof getSettings === 'function' ? getSettings() : {}).imageGeneration;
        return config?.enabled === true && config?.qqEnabled !== false;
    } catch {
        return false;
    }
}

export function createPlatformImageGenController({
    facade,
    getSettings,
    onStateChange = () => {},
    onSuccess = () => {},
    onToast = () => {},
    reportError = () => {},
} = {}) {
    const loadingIds = new Set();
    let destroyed = false;

    const isEnabled = () => isPlatformImageGenEnabled(getSettings);
    const isLoading = (id) => loadingIds.has(asText(id, 256));

    const generateMessageImage = async ({ conversationId, messageId } = {}) => {
        const cid = asText(conversationId, 256);
        const mid = asText(messageId, 256);
        if (!cid || !mid || destroyed || loadingIds.has(mid)) return { ok: false };
        if (typeof facade?.intent?.generateMessageImage !== 'function') {
            onToast('当前预览环境未连接生图接口', true);
            return { ok: false };
        }
        loadingIds.add(mid);
        onStateChange();
        try {
            const res = await facade.intent.generateMessageImage({ conversationId: cid, messageId: mid });
            if (destroyed) return { ok: false };
            if (!res?.ok) {
                onToast(res?.error?.message || '图片生成失败', true);
                return { ok: false, error: res?.error };
            }
            onToast('图片生成完成', false);
            await onSuccess({ conversationId: cid, messageId: mid, result: res.result });
            return { ok: true, result: res.result };
        } catch (error) {
            reportError(error);
            onToast(error?.message || '图片生成失败', true);
            return { ok: false };
        } finally {
            loadingIds.delete(mid);
            if (!destroyed) onStateChange();
        }
    };

    const generateSocialPostImage = async ({ scopeId, post } = {}) => {
        const pid = asText(post?.postId, 128);
        if (!pid || destroyed || loadingIds.has(pid)) return { ok: false };
        if (typeof facade?.intent?.generateSocialPostImage !== 'function') {
            onToast('当前环境暂未连接动态生图接口', true);
            return { ok: false };
        }
        loadingIds.add(pid);
        onStateChange();
        try {
            const res = await facade.intent.generateSocialPostImage({
                postId: pid,
                authorName: asText(post?.authorName, 120),
                isSelf: post?.isSelf === true,
                description: asText(post?.imageDesc, 2000),
            });
            if (destroyed) return { ok: false };
            if (!res?.ok || !res?.result?.path) {
                onToast(res?.error?.message || '动态配图生成失败', true);
                return { ok: false, error: res?.error };
            }
            updateSocialPostImage(scopeId, pid, res.result.path);
            onToast('动态配图生成完成', false);
            await onSuccess({ postId: pid, path: res.result.path });
            return { ok: true, path: res.result.path };
        } catch (error) {
            reportError(error);
            onToast(error?.message || '动态配图生成失败', true);
            return { ok: false };
        } finally {
            loadingIds.delete(pid);
            if (!destroyed) onStateChange();
        }
    };

    return Object.freeze({
        isEnabled,
        isLoading,
        generateMessageImage,
        generateSocialPostImage,
        destroy() {
            destroyed = true;
            loadingIds.clear();
        },
    });
}

export function buildImageGenButton({ hasImage = false, loading = false, label = '', onClick, attrs = {} } = {}) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `yuzi-ux-imggen-btn${hasImage ? ' is-regen' : ''}${loading ? ' is-loading' : ''}`;
    button.disabled = loading;
    button.title = hasImage ? '重新生成图片' : 'AI 生成图片';
    button.setAttribute('aria-label', button.title);
    for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && v !== null) button.setAttribute(k, String(v));
    }
    button.textContent = loading
        ? '⏳ 生成中…'
        : (label || (hasImage ? '🔄 重生成' : '✨ 生成图片'));
    ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'contextmenu'].forEach((evt) => {
        button.addEventListener(evt, (e) => e.stopPropagation());
    });
    button.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick?.(e);
    });
    return button;
}
