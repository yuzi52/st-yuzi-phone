function asText(value, maxLength = 0) {
    const text = String(value ?? '').trim();
    return maxLength > 0 ? text.slice(0, maxLength) : text;
}

export function buildCallRingMessages({
    contactName,
    userName = '用户',
    platformName = 'QQ',
    mode = 'voice',
    statusHint = '',
    storyTime = '',
    worldbookContent = '',
    storyContext = '',
    groupMemory = '',
    recentChatHistory = '',
} = {}) {
    const modeLabel = mode === 'video' ? '视频通话' : '语音通话';
    const systemParts = [
        `你要完全代入「${contactName}」，正在通过手机（${platformName}）接到「${userName}」打来的一通${modeLabel}。`,
        '严格坚守角色性格、当前处境与信息隔离：只知道自己亲历或被告知过的事，不读心、不替用户补写动作。',
        worldbookContent && worldbookContent !== '无' ? `【世界书与人物设定】\n${worldbookContent}` : '',
        groupMemory && groupMemory !== '无' ? `【共同群聊记忆】\n${groupMemory}` : '',
        recentChatHistory && recentChatHistory !== '无' ? `【你们刚才的私聊记录】\n${recentChatHistory}` : '',
        storyContext && storyContext !== '无' ? `【近期正文上下文】\n${storyContext}` : '',
        storyTime ? `【当前故事时间】${storyTime}` : '',
    ].filter(Boolean);

    const userParts = [
        `「${userName}」此刻在 ${platformName} 上向「${contactName}」拨打一通${modeLabel}。`,
        statusHint ? `你当前状态：${statusHint}。` : '',
        '请按人物性格、与对方的关系及当下处境判断是否接听：',
        '- 如果接听（包括抽空接起或被铃声吵醒）：第 1 行只写 ANSWER；第 2 行写接起电话说的第一句自然口语（不要引号、不要括号动作旁白）；'
            + (mode === 'video' ? '视频通话可在第 3 行用 CAM: 一句话简述镜头里对方看到的画面。' : ''),
        '- 如果没接到或不想接（睡死、开会/上课不便、生气拒接）：第 1 行只写 MISS；第 2 行写 8 字以内简短原因（如「正在开会」或「睡着没听见」）。',
    ].filter(Boolean);

    return Object.freeze([
        Object.freeze({ role: 'system', content: systemParts.join('\n\n') }),
        Object.freeze({ role: 'user', content: userParts.join('\n') }),
    ]);
}

export function buildCallTurnMessages({
    contactName,
    userName = '用户',
    platformName = 'QQ',
    mode = 'voice',
    storyTime = '',
    cameraOn = true,
    worldbookContent = '',
    storyContext = '',
    groupMemory = '',
    recentChatHistory = '',
    transcript = [],
    userLine = '',
} = {}) {
    const modeLabel = mode === 'video' ? '视频通话' : '语音通话';
    const systemParts = [
        `你现在就是「${contactName}」，正在 ${platformName} 上与「${userName}」进行实时${modeLabel}。`,
        '像真人打电话一样用自然口语聊天，只输出你对着话筒说出口的话（不要加引号、不要写括号动作旁白或心理独白）。',
        mode === 'video'
            ? (cameraOn
                ? '这是视频通话，双方镜头均已开启；若你的神态或画面有变化，可在最后另起一行写 CAM: 简短镜头画面。'
                : '这是视频通话，但对方此刻关闭了摄像头，你看不到对方画面，只能听见声音；若你的镜头画面有变化，可在最后另起一行写 CAM: 简短镜头画面。')
            : '',
        worldbookContent && worldbookContent !== '无' ? `【世界书与人物设定】\n${worldbookContent}` : '',
        groupMemory && groupMemory !== '无' ? `【共同群聊记忆】\n${groupMemory}` : '',
        recentChatHistory && recentChatHistory !== '无' ? `【通话前的私聊记录】\n${recentChatHistory}` : '',
        storyContext && storyContext !== '无' ? `【近期正文上下文】\n${storyContext}` : '',
        storyTime ? `【当前故事时间】${storyTime}` : '',
    ].filter(Boolean);

    const recentCall = (Array.isArray(transcript) ? transcript : [])
        .slice(-10)
        .map((line) => `${line.isSelf ? userName : contactName}：${asText(line.text, 400)}`)
        .filter(Boolean)
        .join('\n');

    const userParts = [
        recentCall ? `刚才电话里的对话：\n${recentCall}` : '',
        `${userName}刚在电话里说：${asText(userLine, 500)}`,
        '请用 1~2 句自然口语回复。',
    ].filter(Boolean);

    return Object.freeze([
        Object.freeze({ role: 'system', content: systemParts.join('\n\n') }),
        Object.freeze({ role: 'user', content: userParts.join('\n\n') }),
    ]);
}

export function parseCallRingResponse(rawText = '') {
    const text = asText(rawText, 2000);
    if (!text) return null;
    const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (!lines.length) return null;
    const head = lines[0];
    if (/^(?:MISS|DECLINE|REJECT)\b/i.test(head) || /^(?:未接|拒接|挂断)/.test(head)) {
        const inlineReason = head.replace(/^(?:MISS|DECLINE|REJECT|未接|拒接|挂断)[:：\s-]*/i, '').trim();
        const reason = asText(lines[1] || inlineReason, 32) || '对方暂时无人接听';
        return { answered: false, reason };
    }
    const camLine = lines.find((line) => /^CAM[:：]/i.test(line));
    const spokenLines = lines
        .filter((line, idx) => !(idx === 0 && /^ANSWER[:：\s-]*$/i.test(line)) && !/^CAM[:：]/i.test(line))
        .map((line, idx) => (idx === 0 ? line.replace(/^ANSWER[:：\s-]*/i, '').trim() : line))
        .filter(Boolean);
    const openingLine = asText(spokenLines.join(' '), 300) || '喂？怎么啦？';
    return {
        answered: true,
        openingLine,
        cameraNote: camLine ? asText(camLine.replace(/^CAM[:：]\s*/i, ''), 120) : '',
    };
}

export function parseCallTurnResponse(rawText = '') {
    const text = asText(rawText, 2000);
    if (!text) return null;
    const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const camLine = lines.find((line) => /^CAM[:：]/i.test(line));
    const spoken = asText(lines.filter((line) => !/^CAM[:：]/i.test(line)).join(' '), 400);
    if (!spoken) return null;
    return {
        text: spoken,
        cameraNote: camLine ? asText(camLine.replace(/^CAM[:：]\s*/i, ''), 120) : '',
    };
}
