/**
 * Unified Fullscreen Voice & Video Call Overlay across WeChat / LINE / WhatsApp / KakaoTalk.
 *
 * - Authentically styled per platform (WeChat dark frost, LINE green, WhatsApp dark teal, KakaoTalk charcoal-yellow).
 * - Ringing phase (3-5s): integrates with realistic pacing engine to attempt waking up offline/deferred contacts!
 * - Live Call phase: running timer, mute/speaker/camera toggle, rolling subtitle dialogue stream,
 *   bottom quick-speak input bar, optional TTS playback via facade voice synthesis, and hangup summary.
 * - On Hangup / Miss: persists call record + transcript into `client-store` and appends a real
 *   interactive `[语音通话 · 02:14]` / `[语音通话 · 未接听]` bubble into conversation history (silently, zero double-trigger).
 */

import {
    addCallRecord,
    getCallRecordById,
    getConversationPresence,
    patchConversationPresence,
} from './client-store.js';
import { recordActiveOnlineTouch } from './pacing-engine.js';

function el(tag, className = '', attrs = {}) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && v !== null) node.setAttribute(k, String(v));
    }
    return node;
}

function asText(v, max = 0) {
    const s = String(v ?? '').trim();
    return max > 0 ? s.slice(0, max) : s;
}

export function formatCallDuration(sec = 0) {
    const total = Math.max(0, Math.trunc(Number(sec) || 0));
    const mm = String(Math.floor(total / 60)).padStart(2, '0');
    const ss = String(total % 60).padStart(2, '0');
    return `${mm}:${ss}`;
}

export function parseCallBubbleMessage(content = '') {
    const raw = asText(content);
    const match = /^\[(语音通话|视频通话)\s*[·|]\s*([^\]|]+)(?:\s*\|\s*id:([a-zA-Z0-9_-]+))?\]$/u.exec(raw);
    if (!match) return null;
    const mode = match[1] === '视频通话' ? 'video' : 'voice';
    const detail = asText(match[2]);
    const callId = asText(match[3]);
    const isMissed = /未接|拒接|忙线|取消/.test(detail);
    return { mode, label: match[1], detail, callId, isMissed };
}

function nowClock() {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const PLATFORM_CALL_THEME = Object.freeze({
    wechat: { name: '微信通话', cls: 'is-wechat', accent: '#07C160', ringLabel: '正在等待对方接受邀请…' },
    line: { name: 'LINE 免费通话', cls: 'is-line', accent: '#06C755', ringLabel: '正在呼叫对方…' },
    whatsapp: { name: '端到端加密通话', cls: 'is-whatsapp', accent: '#25D366', ringLabel: '正在响铃…' },
    kakaotalk: { name: 'Voice Talk', cls: 'is-kakaotalk', accent: '#FEE500', ringLabel: '正在呼叫 Voice Talk…' },
    qq: { name: 'QQ 通话', cls: 'is-qq', accent: '#0099FF', ringLabel: '正在等待对方接听…' },
});

/**
 * Ask AI (via existing facade aux prompt or intelligent fallback) whether an offline/online character answers the call.
 */
async function judgeCallAnswer({ facade, conversationId, contactName, mode, presence, storyTime }) {
    const modeLabel = mode === 'video' ? '视频通话' : '语音通话';
    const wasOffline = Boolean(presence?.deferred) || presence?.status === 'offline' || presence?.status === 'busy';
    const statusHint = presence?.deferred?.statusText || presence?.statusText || (wasOffline ? '忙碌中' : '在线');

    if (typeof facade?.intent?.runAuxPrompt === 'function') {
        try {
            const prompt = [
                `用户此刻正在向「${contactName}」拨打一通${modeLabel}。`,
                `角色当前状态：${statusHint}${storyTime ? `（故事时间：${storyTime}）` : ''}。`,
                '请严格按人物性格、与用户关系及当下处境判断 ta 是否接听这通电话：',
                '- 如果接听（包括被手机铃声吵醒、抽空接起）：第一行输出 ANSWER，第二行输出 ta 接起电话说的第一句自然口语（不要动作旁白；视频通话可在第三行用 CAM: 一句话简述镜头里的样子）。',
                '- 如果实在没接到或拒接（真睡死、手机静音、在开会/上课不方便接、生气不想接）：第一行输出 MISS，第二行输出简短原因（8字以内，如「正在开会」或「睡着没听见」）。',
            ].join('\n');
            const res = await facade.intent.runAuxPrompt({
                conversationId,
                purpose: 'call-ring',
                userPrompt: prompt,
            });
            const text = asText(res?.text || res?.content);
            if (text) {
                const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
                const head = (lines[0] || '').toUpperCase();
                if (head.startsWith('MISS') || head.startsWith('DECLINE')) {
                    return { answered: false, reason: asText(lines[1], 32) || '对方暂时无人接听' };
                }
                const spoken = asText(lines[1] || lines[0].replace(/^ANSWER[:：\s]*/i, ''), 300) || '喂？怎么啦？';
                const camLine = lines.find((l) => /^CAM[:：]/i.test(l));
                return {
                    answered: true,
                    openingLine: spoken,
                    cameraNote: camLine ? asText(camLine.replace(/^CAM[:：]\s*/i, ''), 120) : '',
                };
            }
        } catch { /* fall back gracefully */ }
    }

    // Preview / offline mock fallback: realistic wake-up simulation
    if (wasOffline && /睡死|关机|静音/.test(statusHint)) {
        return { answered: false, reason: statusHint };
    }
    return {
        answered: true,
        openingLine: wasOffline
            ? `喂…？刚刚没看手机，听到铃声响才接的，怎么啦？`
            : (mode === 'video' ? '喂～画面还清楚吗？找我什么事呀？' : '喂，听到吗？怎么突然打电话过来了？'),
        cameraNote: mode === 'video' ? `${contactName} 举着手机调整了下镜头角度，画面光线柔和` : '',
    };
}

/**
 * Generate one spoken reply line during an active voice/video call using the same chat API.
 */
async function generateLiveCallReply({ facade, conversationId, contactName, mode, transcript, userLine, storyTime }) {
    const modeLabel = mode === 'video' ? '视频通话' : '语音通话';
    if (typeof facade?.intent?.runAuxPrompt === 'function') {
        try {
            const recent = transcript.slice(-8).map((l) => `${l.isSelf ? '用户' : contactName}：${l.text}`).join('\n');
            const prompt = [
                `当前你正在以「${contactName}」的身份和用户进行实时${modeLabel}${storyTime ? `（${storyTime}）` : ''}。`,
                recent ? `刚才电话里聊到：\n${recent}` : '',
                `用户刚在电话里说：${userLine}`,
                '请只回复 1~2 句极其自然的口语对白（像真在打电话，不要加引号、不要写括号动作旁白）。',
                ...(mode === 'video' ? ['如果画面有明显变化，可在第二行加一句 CAM: 镜头里的简短神态。'] : []),
            ].filter(Boolean).join('\n\n');
            const res = await facade.intent.runAuxPrompt({
                conversationId,
                purpose: 'call-turn',
                userPrompt: prompt,
            });
            const text = asText(res?.text || res?.content);
            if (text) {
                const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
                const camLine = lines.find((l) => /^CAM[:：]/i.test(l));
                const spoken = lines.filter((l) => !/^CAM[:：]/i.test(l)).join(' ').slice(0, 400);
                return {
                    text: spoken || '嗯嗯，我在听呢。',
                    cameraNote: camLine ? asText(camLine.replace(/^CAM[:：]\s*/i, ''), 120) : '',
                };
            }
        } catch { /* fall back gracefully */ }
    }
    return {
        text: `嗯，听清楚了——你刚才说“${userLine.slice(0, 18)}${userLine.length > 18 ? '…' : ''}”，那我们回头细聊？`,
        cameraNote: mode === 'video' ? `${contactName} 轻轻点了点头，目光看着镜头` : '',
    };
}

/**
 * Open a modal reviewing a past call's saved subtitle transcript.
 */
export function openCallTranscriptModal({ hostEl, scopeId, callId, fallbackLabel = '通话记录' }) {
    if (!hostEl) return;
    hostEl.querySelector('.yuzi-ux-modal-backdrop')?.remove();
    const record = callId ? getCallRecordById(scopeId, callId) : null;

    const backdrop = el('div', 'yuzi-ux-modal-backdrop', { 'data-ux-call-transcript': '1' });
    const card = el('div', 'yuzi-ux-modal-card');
    const head = el('div', 'yuzi-ux-modal-head');
    const title = el('h3', 'yuzi-ux-modal-title');
    title.textContent = record
        ? `${record.mode === 'video' ? '视频通话' : '语音通话'} · ${record.contactName}`
        : fallbackLabel;
    const closeBtn = el('button', 'yuzi-ux-modal-close', { type: 'button', 'aria-label': '关闭' });
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => backdrop.remove());
    head.append(title, closeBtn);

    const meta = el('div', 'yuzi-ux-modal-sub');
    if (record) {
        meta.textContent = record.status === 'answered'
            ? `通话时长 ${formatCallDuration(record.durationSec)}${record.storyTime ? ` · ${record.storyTime}` : ''}`
            : `未接听${record.storyTime ? ` · ${record.storyTime}` : ''}`;
    } else {
        meta.textContent = '暂无保存的通话字幕记录';
    }

    const body = el('div', 'yuzi-ux-transcript-list');
    if (!record || !record.transcript.length) {
        const empty = el('div', 'yuzi-ux-empty-tip');
        empty.textContent = record?.status === 'answered' ? '本次通话未产生文字记录' : '对方未接听此次通话';
        body.append(empty);
    } else {
        record.transcript.forEach((line) => {
            const item = el('div', `yuzi-ux-transcript-item${line.isSelf ? ' is-self' : ''}`);
            const who = el('div', 'yuzi-ux-transcript-who');
            who.textContent = `${line.isSelf ? '我' : line.sender} · ${line.time || ''}`;
            const txt = el('div', 'yuzi-ux-transcript-txt');
            txt.textContent = line.text;
            item.append(who, txt);
            body.append(item);
        });
    }

    card.append(head, meta, body);
    backdrop.append(card);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) backdrop.remove(); });
    hostEl.append(backdrop);
}

/**
 * Launch fullscreen Voice / Video Call overlay!
 */
export function launchVoiceVideoCall({
    hostEl,
    platform = 'wechat',
    scopeId,
    conversation,
    mode = 'voice',
    avatarNode = null,
    facade,
    storyTime = '',
    onFinished = () => {},
} = {}) {
    if (!hostEl || !conversation?.conversationId) return;
    hostEl.querySelector('.yuzi-ux-call-overlay')?.remove();

    const theme = PLATFORM_CALL_THEME[platform] || PLATFORM_CALL_THEME.wechat;
    const contactName = asText(conversation.title || conversation.formalName || '联系人');
    const isVideo = mode === 'video';
    const presence = getConversationPresence(scopeId, conversation.conversationId);

    let phase = 'ringing'; // 'ringing' | 'active' | 'ended'
    let elapsedSec = 0;
    let tickTimer = null;
    let ringTimer = null;
    let muted = false;
    let speaker = isVideo;
    let cameraOn = isVideo;
    let busyTurn = false;
    const transcript = [];
    let cameraNote = '';

    const overlay = el('div', `yuzi-ux-call-overlay ${theme.cls}${isVideo ? ' is-video' : ''}`, {
        'data-ux-call-overlay': '1',
        'data-ux-call-platform': platform,
        'data-ux-call-mode': mode,
    });

    const topBar = el('div', 'yuzi-ux-call-top');
    const badge = el('span', 'yuzi-ux-call-badge');
    badge.textContent = isVideo ? `${theme.name} · 视频` : theme.name;
    topBar.append(badge);

    const hero = el('div', 'yuzi-ux-call-hero');
    const avatarSlot = el('div', 'yuzi-ux-call-avatar-ring is-ringing');
    if (avatarNode) avatarSlot.append(avatarNode.cloneNode(true));
    else {
        const fallbackAv = el('div', 'yuzi-ux-call-avatar-fallback');
        fallbackAv.textContent = contactName.slice(0, 1) || '友';
        avatarSlot.append(fallbackAv);
    }
    const nameEl = el('div', 'yuzi-ux-call-name');
    nameEl.textContent = contactName;
    const statusEl = el('div', 'yuzi-ux-call-status');
    statusEl.textContent = theme.ringLabel;
    const camNoteEl = el('div', 'yuzi-ux-call-cam-note');
    camNoteEl.hidden = true;
    hero.append(avatarSlot, nameEl, statusEl, camNoteEl);

    const transcriptBox = el('div', 'yuzi-ux-call-subtitles');
    transcriptBox.hidden = true;

    const speakBar = el('form', 'yuzi-ux-call-speak-bar');
    speakBar.hidden = true;
    const speakInput = el('input', 'yuzi-ux-call-speak-input', {
        type: 'text',
        placeholder: isVideo ? '在视频里说一句话…' : '在电话里说一句话…',
        'data-ux-call-input': '1',
    });
    const speakSend = el('button', 'yuzi-ux-call-speak-send', { type: 'submit', 'data-ux-call-send': '1' });
    speakSend.textContent = '说';
    speakBar.append(speakInput, speakSend);

    const controls = el('div', 'yuzi-ux-call-controls');
    const makeCtrl = (label, iconChar, onClick, extraCls = '') => {
        const b = el('button', `yuzi-ux-call-ctrl ${extraCls}`.trim(), { type: 'button', 'aria-label': label });
        const cir = el('span', 'yuzi-ux-call-ctrl-circle');
        cir.textContent = iconChar;
        const lb = el('span', 'yuzi-ux-call-ctrl-label');
        lb.textContent = label;
        b.append(cir, lb);
        b.addEventListener('click', onClick);
        return b;
    };

    const muteBtn = makeCtrl('静音', '🎙', () => {
        muted = !muted;
        muteBtn.classList.toggle('is-active', muted);
    });
    const spkBtn = makeCtrl(isVideo ? '镜头' : '免提', isVideo ? '📷' : '🔊', () => {
        if (isVideo) {
            cameraOn = !cameraOn;
            spkBtn.classList.toggle('is-active', !cameraOn);
        } else {
            speaker = !speaker;
            spkBtn.classList.toggle('is-active', speaker);
        }
    });
    const hangupBtn = makeCtrl('挂断', '📞', () => {
        void finishCall(phase === 'active' ? 'answered' : 'missed');
    }, 'is-hangup');
    hangupBtn.setAttribute('data-ux-call-hangup', '1');
    controls.append(muteBtn, hangupBtn, spkBtn);

    overlay.append(topBar, hero, transcriptBox, speakBar, controls);
    hostEl.append(overlay);

    const appendSubtitle = (sender, text, isSelf = false) => {
        const time = nowClock();
        transcript.push({ sender, isSelf, text, time });
        const row = el('div', `yuzi-ux-call-line${isSelf ? ' is-self' : ''}`);
        const who = el('span', 'yuzi-ux-call-line-who');
        who.textContent = isSelf ? '我' : sender;
        const body = el('span', 'yuzi-ux-call-line-text');
        body.textContent = text;
        row.append(who, body);
        transcriptBox.append(row);
        transcriptBox.scrollTop = transcriptBox.scrollHeight;
    };

    const updateCamNote = (note) => {
        cameraNote = asText(note, 140);
        if (cameraNote && isVideo) {
            camNoteEl.textContent = `📹 ${cameraNote}`;
            camNoteEl.hidden = false;
        }
    };

    const cleanup = () => {
        clearInterval(tickTimer);
        clearTimeout(ringTimer);
        tickTimer = null;
        ringTimer = null;
    };

    const finishCall = async (finalStatus, missReason = '') => {
        if (phase === 'ended') return;
        phase = 'ended';
        cleanup();
        avatarSlot.classList.remove('is-ringing');

        const record = addCallRecord(scopeId, {
            platform,
            conversationId: conversation.conversationId,
            contactName,
            mode,
            direction: 'outgoing',
            status: finalStatus,
            durationSec: finalStatus === 'answered' ? Math.max(1, elapsedSec) : 0,
            storyTime,
            transcript,
        });

        const modeLabel = isVideo ? '视频通话' : '语音通话';
        const summaryDetail = finalStatus === 'answered'
            ? `通话时长 ${formatCallDuration(record.durationSec)}`
            : (missReason ? `未接听 · ${missReason}` : '未接听');
        const bubbleText = `[${modeLabel} · ${summaryDetail}|id:${record.callId}]`;

        // Append call summary bubble silently into conversation so history & worldbook remember it!
        try {
            if (typeof facade?.intent?.sendText === 'function') {
                await facade.intent.sendText({
                    conversationId: conversation.conversationId,
                    content: bubbleText,
                    silent: true,
                });
            }
            if (finalStatus === 'answered') {
                patchConversationPresence(scopeId, conversation.conversationId, {
                    status: 'online',
                    statusText: '在线',
                    deferred: null,
                });
                recordActiveOnlineTouch(scopeId, conversation.conversationId);
            }
            if (typeof facade?.intent?.syncLiveStatusWorldbook === 'function') {
                void facade.intent.syncLiveStatusWorldbook({}).catch(() => {});
            }
        } catch { /* ignore */ }

        overlay.classList.add('is-closing');
        setTimeout(() => {
            overlay.remove();
            try { onFinished(record); } catch { /* ignore */ }
        }, 180);
    };

    speakBar.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (phase !== 'active' || busyTurn) return;
        const line = asText(speakInput.value, 500);
        if (!line) return;
        speakInput.value = '';
        appendSubtitle('我', line, true);
        busyTurn = true;
        speakSend.disabled = true;
        statusEl.textContent = `${formatCallDuration(elapsedSec)} · 对方正在说话…`;
        try {
            const reply = await generateLiveCallReply({
                facade,
                conversationId: conversation.conversationId,
                contactName,
                mode,
                transcript,
                userLine: line,
                storyTime,
            });
            if (phase !== 'active') return;
            appendSubtitle(contactName, reply.text, false);
            if (reply.cameraNote) updateCamNote(reply.cameraNote);
        } finally {
            busyTurn = false;
            speakSend.disabled = false;
            if (phase === 'active') statusEl.textContent = formatCallDuration(elapsedSec);
        }
    });

    // Ringing countdown -> judge whether character answers (wakes up!) or misses
    const ringMs = typeof globalThis.__YUZI_CALL_RING_MS__ === 'number'
        ? Math.max(150, globalThis.__YUZI_CALL_RING_MS__)
        : 2400;

    ringTimer = setTimeout(async () => {
        if (phase !== 'ringing') return;
        const verdict = await judgeCallAnswer({
            facade,
            conversationId: conversation.conversationId,
            contactName,
            mode,
            presence,
            storyTime,
        });
        if (phase !== 'ringing') return;
        if (!verdict.answered) {
            statusEl.textContent = verdict.reason || '对方暂时无人接听';
            avatarSlot.classList.remove('is-ringing');
            ringTimer = setTimeout(() => {
                void finishCall('missed', verdict.reason);
            }, 1200);
            return;
        }
        // Answered! Wake character up if previously deferred/offline!
        phase = 'active';
        avatarSlot.classList.remove('is-ringing');
        avatarSlot.classList.add('is-compact');
        hero.classList.add('is-connected');
        transcriptBox.hidden = false;
        speakBar.hidden = false;
        patchConversationPresence(scopeId, conversation.conversationId, {
            status: 'online',
            statusText: '通话中',
            deferred: null,
        });
        elapsedSec = 0;
        statusEl.textContent = '00:00';
        tickTimer = setInterval(() => {
            elapsedSec += 1;
            if (!busyTurn) statusEl.textContent = formatCallDuration(elapsedSec);
        }, 1000);
        if (verdict.openingLine) appendSubtitle(contactName, verdict.openingLine, false);
        if (verdict.cameraNote) updateCamNote(verdict.cameraNote);
        setTimeout(() => speakInput.focus(), 100);
    }, ringMs);
}
