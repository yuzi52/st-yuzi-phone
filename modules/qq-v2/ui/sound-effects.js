/**
 * Lightweight zero-asset WebAudio notification chimes tailored for the 5 messaging apps
 * (QQ / 微信 / LINE / WhatsApp / KakaoTalk).
 *
 * - Default OFF (`notificationSoundEnabled: false`).
 * - Automatically silenced when global Do Not Disturb (`dndMuted`) or per-chat `muted` is ON.
 * - Uses pure short WebAudio sine/triangle envelopes: zero audio files, zero network requests.
 */

import { normalizeMessagingPlatform } from '../platforms.js';
import { getConvPrefs, getGlobalUxSettings } from '../storage/ux-state-store.js';

let sharedAudioCtx = null;

const CHIME_RECIPES = Object.freeze({
    // QQ: crisp classic dual-pip ("dididi" inspired)
    qq: Object.freeze([
        { freq: 1175, delay: 0, dur: 0.065, gain: 0.08, type: 'triangle' },
        { freq: 1568, delay: 0.085, dur: 0.085, gain: 0.075, type: 'triangle' },
    ]),
    // 微信: soft warm two-note ding-dong
    wechat: Object.freeze([
        { freq: 880, delay: 0, dur: 0.09, gain: 0.075, type: 'sine' },
        { freq: 1175, delay: 0.095, dur: 0.14, gain: 0.065, type: 'sine' },
    ]),
    // LINE: bright clean Japanese chime ("du-lu")
    line: Object.freeze([
        { freq: 1046.5, delay: 0, dur: 0.07, gain: 0.075, type: 'sine' },
        { freq: 1318.5, delay: 0.075, dur: 0.075, gain: 0.075, type: 'sine' },
        { freq: 1568, delay: 0.15, dur: 0.13, gain: 0.06, type: 'sine' },
    ]),
    // WhatsApp: crisp minimal ascending two-tone pop
    whatsapp: Object.freeze([
        { freq: 784, delay: 0, dur: 0.07, gain: 0.07, type: 'sine' },
        { freq: 1046.5, delay: 0.08, dur: 0.11, gain: 0.07, type: 'sine' },
    ]),
    // KakaoTalk: bouncy snappy Korean two-beat pop ("ka-tok")
    kakaotalk: Object.freeze([
        { freq: 987.77, delay: 0, dur: 0.055, gain: 0.08, type: 'triangle' },
        { freq: 1480, delay: 0.07, dur: 0.09, gain: 0.07, type: 'sine' },
    ]),
});

function getAudioContext() {
    if (sharedAudioCtx && sharedAudioCtx.state !== 'closed') return sharedAudioCtx;
    const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (typeof Ctor !== 'function') return null;
    try {
        sharedAudioCtx = new Ctor();
        return sharedAudioCtx;
    } catch {
        return null;
    }
}

export function canPlayNotificationChime(options = {}) {
    const safe = options && typeof options === 'object' ? options : {};
    if (safe.forcePreview === true) return true;
    const ux = getGlobalUxSettings();
    if (ux.notificationSoundEnabled !== true) return false;
    if (ux.dndMuted === true) return false;
    if (safe.conversationMuted === true) return false;
    if (safe.scopeId && safe.conversationId && getConvPrefs(safe.scopeId, safe.conversationId).muted === true) {
        return false;
    }
    return true;
}

export function playPlatformNotificationChime(platform = 'wechat', options = {}) {
    if (!canPlayNotificationChime(options)) return false;
    const ctx = getAudioContext();
    if (!ctx) return false;
    try {
        if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
            void ctx.resume().catch(() => {});
        }
        const pf = normalizeMessagingPlatform(platform);
        const notes = CHIME_RECIPES[pf] || CHIME_RECIPES.wechat;
        const base = ctx.currentTime + 0.01;
        for (const note of notes) {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = note.type || 'sine';
            osc.frequency.setValueAtTime(note.freq, base + note.delay);
            gain.gain.setValueAtTime(0.0001, base + note.delay);
            gain.gain.exponentialRampToValueAtTime(note.gain, base + note.delay + 0.014);
            gain.gain.exponentialRampToValueAtTime(0.0001, base + note.delay + note.dur);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(base + note.delay);
            osc.stop(base + note.delay + note.dur + 0.02);
        }
        return true;
    } catch {
        return false;
    }
}
