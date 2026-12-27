/**
 * Concise prompt rules injected into QQ v2 private reply prompt when `pacingEnabled` is true.
 * Centralized under `modules/qq-v2/prompt/` alongside all other prompt templates.
 */
export const REALISTIC_PACING_PROMPT_RULE = [
    '【拟真回复节奏（本轮额外允许的协议扩展）】',
    '在遵循上述 <qq> 格式的前提下，本轮私聊额外支持以下节奏指令（请结合故事时间、人物性格与当下处境选择）：',
    '- 秒回（正看着手机/热恋/急事）：首行可写 [pace|instant] 后再写消息；',
    '- 日常随手回（6~15秒）：首行可写 [pace|normal]（或省略）后再写消息；',
    '- 手头在忙稍后回（20~45秒，如洗澡/结账/开小差）：首行可写 [pace|busy|状态短语] 后再写消息；',
    '- 此刻没看手机 / 离线（睡觉、上课、开会、工作无法看手机）：<qq> 块内只输出一行 [unread|状态短语|延后正文轮数(1或2)]，例如 [unread|睡觉中|2] 或 [unread|开会中|1]，不要发送消息文本，用于代替普通回复；',
    '- 已读不回（看了消息但不想回/生气）：<qq> 块内只输出一行 [read]。',
].join('\n');

export const REALISTIC_PACING_ACTIVE_CHAT_RULE = [
    '【拟真回复节奏 · 当前正在实时热聊中（本轮额外允许的协议扩展）】',
    '对方刚刚才在线回复过你（或刚结束通话），此刻正拿着手机在聊天框里和你实时对话：',
    '- 请保持在线连贯回复，优先在消息前使用 [pace|instant] 或 [pace|normal]；手头偶有小事可用 [pace|busy|状态短语]；',
    '- 严禁无征兆突然输出 [unread|...] 失联；若剧情上临时真有急事必须离开，请先发一条自然的告别消息（如“老师来了先不聊了”）再结束本轮；',
    '- 若因剧情被惹生气想已读不回，仍可单行输出 [read]。',
].join('\n');
