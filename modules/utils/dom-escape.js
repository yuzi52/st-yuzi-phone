// HTML 模板中的文本和带引号的属性共用实体表，不需要创建 DOM 节点。
const HTML_ESCAPE_MAP = Object.freeze({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
    '\u00a0': '&nbsp;',
    '\r': '&#13;',
});
const toHtmlEntity = char => HTML_ESCAPE_MAP[char];

function toSafeString(value) {
    return String(value ?? '');
}

export function escapeHtml(value) {
    return toSafeString(value).replace(/[&<>"'\u00a0]/g, toHtmlEntity);
}

export function escapeHtmlAttr(value) {
    // 属性中的回车若写成原文，HTML 解析后读回的会是换行。
    return toSafeString(value).replace(/[&<>"'\u00a0\r]/g, toHtmlEntity);
}

/**
 * 安全转换为字符串
 * @param {any} value - 要转换的值
 * @returns {string} 字符串
 */
export function safeText(value) {
    return toSafeString(value);
}

/**
 * 安全去除首尾空格
 * @param {any} value - 要处理的值
 * @returns {string} 处理后的字符串
 */
export function safeTrim(value) {
    return String(value ?? '').trim();
}

/**
 * HTML 安全净化（兼容别名，内部使用 escapeHtml）
 * @param {string} input - 原始字符串
 * @returns {string}
 */
export function sanitizeHTML(input) {
    return escapeHtml(input);
}
