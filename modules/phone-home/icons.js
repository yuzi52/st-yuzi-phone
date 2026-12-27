import { escapeHtml, escapeHtmlAttr } from '../utils/dom-escape.js';

function resolveExtensionAssetUrl(assetPath) {
    const moduleUrl = String(import.meta.url || '');
    const extensionRoot = moduleUrl.includes('/dist/')
        ? new URL('../', moduleUrl)
        : new URL('../../', moduleUrl);
    return new URL(assetPath, extensionRoot).href;
}

const PHONE_STATUS_SIGNAL_ICON = resolveExtensionAssetUrl('assets/phone-status-signal.svg');
const PHONE_STATUS_WIFI_ICON = resolveExtensionAssetUrl('assets/phone-status-wifi.svg');
const PHONE_STATUS_BATTERY_ICON = resolveExtensionAssetUrl('assets/phone-status-battery.svg');

export const PHONE_NAV_ICON_PATHS = Object.freeze({
    back: 'M16 19L8 12L16 5',
    forward: 'M8 19L16 12L8 5',
});

function buildPhoneNavIcon(pathData) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${pathData}"/></svg>`;
}

function buildAppIcon(content, colorA, colorB) {
    return `<div class="phone-dock-text-icon" style="--yuzi-phone-dock-text-icon-start:${escapeHtmlAttr(colorA)};--yuzi-phone-dock-text-icon-end:${escapeHtmlAttr(colorB)};">${content}</div>`;
}

export function getQQAppIcon(customIcon = '') {
    if (customIcon) return `<img src="${escapeHtmlAttr(customIcon)}" class="phone-app-icon-img" alt="QQ">`;
    return `<div class="phone-app-icon-svg">${getTextIcon(
        'Q',
        'var(--yuzi-phone-home-qq-icon-start)',
        'var(--yuzi-phone-home-qq-icon-end)',
    )}</div>`;
}

export function getWeChatAppIcon(customIcon = '') {
    if (customIcon) return `<img src="${escapeHtmlAttr(customIcon)}" class="phone-app-icon-img" alt="微信">`;
    const svg = '<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">'
        + '<path d="M20.2 12C13.4 12 8 16.5 8 22.1c0 3.1 1.7 5.9 4.4 7.7l-1.1 3.7 4-2c1.5.4 3.2.7 4.9.7 6.8 0 12.2-4.5 12.2-10.1S27 12 20.2 12Z" fill="#FFFFFF"/>'
        + '<circle cx="16.1" cy="19.6" r="1.5" fill="#07C160"/><circle cx="23.9" cy="19.6" r="1.5" fill="#07C160"/>'
        + '<path d="M30.4 20.4c-5.4 0-9.6 3.5-9.6 7.9s4.2 7.9 9.6 7.9c1.3 0 2.5-.2 3.7-.6l3.2 1.6-.9-3c2.1-1.5 3.6-3.6 3.6-5.9 0-4.4-4.2-7.9-9.6-7.9Z" fill="#FFFFFF" stroke="#07C160" stroke-width="1.2"/>'
        + '<circle cx="27.3" cy="26.8" r="1.2" fill="#07C160"/><circle cx="33.5" cy="26.8" r="1.2" fill="#07C160"/>'
        + '</svg>';
    return `<div class="phone-app-icon-svg">${buildAppIcon(svg, '#09CA65', '#07C160')}</div>`;
}

export function getLineAppIcon(customIcon = '') {
    if (customIcon) return `<img src="${escapeHtmlAttr(customIcon)}" class="phone-app-icon-img" alt="LINE">`;
    const svg = '<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">'
        + '<path d="M24 10.5C15.5 10.5 8.6 16.1 8.6 23c0 6.2 5.5 11.4 12.9 12.4.5.1 1.2.3 1.4.8.1.4.1 1.1.1 1.5l-.2 1.3c-.1.4-.3 1.5 1.3.8 1.6-.7 8.5-5 11.6-8.6 2.2-2.4 3.7-5.1 3.7-8.2 0-6.9-6.9-12.5-15.4-12.5Z" fill="#FFFFFF"/>'
        + '<text x="24" y="26.1" text-anchor="middle" fill="#06C755" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="9.4" font-weight="900" letter-spacing="0.2">LINE</text>'
        + '</svg>';
    return `<div class="phone-app-icon-svg">${buildAppIcon(svg, '#06D15A', '#06C755')}</div>`;
}

export function getWhatsAppAppIcon(customIcon = '') {
    if (customIcon) return `<img src="${escapeHtmlAttr(customIcon)}" class="phone-app-icon-img" alt="WhatsApp">`;
    const svg = '<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">'
        + '<path d="M24.2 9.5c-7.8 0-14.2 6.3-14.2 14.1 0 2.6.7 5.2 2.1 7.4l-2.2 8 8.2-2.1c2.1 1.1 4.4 1.7 6.8 1.7h.1c7.8 0 14.2-6.3 14.2-14.1 0-3.8-1.5-7.3-4.2-10-2.7-2.7-6.3-4.2-10.8-5Z" fill="#FFFFFF"/>'
        + '<path d="M24.2 12.1c-6.4 0-11.6 5.2-11.6 11.5 0 2.3.7 4.6 2 6.5l.3.5-1.3 4.7 4.8-1.3.5.3c1.8 1.1 3.9 1.7 6 1.7 6.4 0 11.6-5.2 11.6-11.5 0-3.1-1.2-6-3.4-8.1-2.2-2.2-5.1-3.4-8.9-4.3Z" fill="#25D366"/>'
        + '<path d="M20.4 17.8c-.3-.6-.6-.6-.9-.6h-.7c-.3 0-.7.1-1 .5-.4.4-1.4 1.3-1.4 3.2s1.4 3.7 1.6 4c.2.3 2.7 4.3 6.7 5.8 3.3 1.3 4 1 4.7 1 .7-.1 2.3-.9 2.6-1.8.3-.9.3-1.7.2-1.8-.1-.2-.4-.3-.8-.5s-2.3-1.1-2.6-1.3c-.4-.1-.6-.2-.9.2-.3.4-1 1.3-1.2 1.5-.2.3-.4.3-.8.1-.4-.2-1.6-.6-3.1-1.9-1.1-1-1.9-2.3-2.1-2.7-.2-.4 0-.6.2-.8.2-.2.4-.5.6-.7.2-.2.3-.4.4-.7.1-.3.1-.5 0-.7-.1-.2-.9-2.1-1.2-2.9Z" fill="#FFFFFF"/>'
        + '</svg>';
    return `<div class="phone-app-icon-svg">${buildAppIcon(svg, '#4CF076', '#25D366')}</div>`;
}

export function getKakaoTalkAppIcon(customIcon = '') {
    if (customIcon) return `<img src="${escapeHtmlAttr(customIcon)}" class="phone-app-icon-img" alt="KakaoTalk">`;
    const svg = '<svg viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">'
        + '<path d="M24 10.5C15.5 10.5 8.6 15.8 8.6 22.3c0 4.2 2.8 7.9 7 10l-1.5 5.4c-.1.5.4.9.9.6l6.4-4.2c.8.1 1.7.2 2.6.2 8.5 0 15.4-5.3 15.4-11.8S32.5 10.5 24 10.5Z" fill="#3C1E1E"/>'
        + '<text x="24" y="25.2" text-anchor="middle" fill="#FEE500" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="8.6" font-weight="900" letter-spacing="0.2">TALK</text>'
        + '</svg>';
    return `<div class="phone-app-icon-svg">${buildAppIcon(svg, '#FFEB00', '#FEE500')}</div>`;
}

function buildDockIcon(name, shapes) {
    return buildAppIcon(
        `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${shapes}</svg>`,
        `var(--yuzi-phone-home-dock-${name}-start)`,
        `var(--yuzi-phone-home-dock-${name}-end)`,
    );
}

export const PHONE_ICONS = {
    signal: `<img class="phone-status-icon" src="${PHONE_STATUS_SIGNAL_ICON}" alt="" aria-hidden="true">`,
    wifi: `<img class="phone-status-icon" src="${PHONE_STATUS_WIFI_ICON}" alt="" aria-hidden="true">`,
    battery: `<img class="phone-status-icon" src="${PHONE_STATUS_BATTERY_ICON}" alt="" aria-hidden="true">`,
    back: buildPhoneNavIcon(PHONE_NAV_ICON_PATHS.back),
    forward: buildPhoneNavIcon(PHONE_NAV_ICON_PATHS.forward),
    edit: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 20H5a1 1 0 0 1-1-1v-7 M16.5 3.5a2.1 2.1 0 0 1 3 3L10 16l-6 1 1-4Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    editCancel: buildPhoneNavIcon('m6 6 12 12M6 18 18 6'),
    editSave: buildPhoneNavIcon('m5 12 4 4L19 6'),
    gear: buildDockIcon('settings', '<path d="M21 10h6l1 4 3 2 4-1 3 5-3 3v3l3 3-3 5-4-1-3 2-1 4h-6l-1-4-3-2-4 1-3-5 3-3v-3l-3-3 3-5 4 1 3-2z"/><circle cx="24" cy="24.5" r="6"/>'),
    visualizer: buildDockIcon('visualizer', '<rect x="11" y="12" width="26" height="20" rx="4" fill="currentColor" fill-opacity=".12"/><path d="M11 19h26M21 19v13M16 37h16"/><path d="m26 27 3-3 3 3"/>'),
    database: buildDockIcon('database', '<ellipse cx="24" cy="13" rx="12" ry="5" fill="currentColor" fill-opacity=".16"/><path d="M12 13v22c0 2.8 5.4 5 12 5s12-2.2 12-5V13M12 24c0 2.8 5.4 5 12 5s12-2.2 12-5"/>'),
    refresh: `<svg viewBox="0 0 48 48" fill="none"><defs><linearGradient id="grefresh" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#4DB6AC"/><stop offset="100%" stop-color="#00695C"/></linearGradient></defs><rect x="4" y="4" width="40" height="40" rx="10" fill="url(#grefresh)"/><path d="M16 17a10 10 0 0117 2" stroke="white" stroke-width="3" stroke-linecap="round" fill="none"/><path d="M33 14v6h-6" stroke="white" stroke-width="2.5" stroke-linecap="round" fill="none"/><path d="M32 31a10 10 0 01-17-2" stroke="white" stroke-width="3" stroke-linecap="round" fill="none"/><path d="M15 34v-6h6" stroke="white" stroke-width="2.5" stroke-linecap="round" fill="none"/></svg>`,
    puzzle: buildDockIcon('fusion', '<path d="M12 17h8v-3a4 4 0 0 1 8 0v3h8v9h-3a4 4 0 0 0 0 8h3v4H12v-9h3a4 4 0 0 0 0-8h-3z" fill="currentColor" fill-opacity=".16"/>'),
    upload: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 16V4M12 4l-4 4M12 4l4 4"/><path d="M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2"/></svg>`,
    phone: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2" width="12" height="20" rx="3"/><line x1="10" y1="18" x2="14" y2="18"/></svg>`,
};

const ICON_COLORS = [
    ['#FF5E3A', '#FF2A68'],
    ['#FF9500', '#FF5E3A'],
    ['#4CD964', '#5AC8FA'],
    ['#1AD6FD', '#1D62F0'],
    ['#54C7FC', '#007AFF'],
    ['#FF0054', '#D02090'],
    ['#E42A58', '#E65636'],
];

function getHashColorPair(str) {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        hash = str.charCodeAt(i) + ((hash << 5) - hash);
    }
    const index = Math.abs(hash) % ICON_COLORS.length;
    return ICON_COLORS[index];
}

export function getIconForSheet(sheetName) {
    const name = (sheetName || '表').trim();
    const firstChar = name.charAt(0).toUpperCase();
    const colors = getHashColorPair(name);

    return getTextIcon(firstChar, ...colors);
}

export function getTextIcon(letter, colorA, colorB) {
    const text = String(letter || '').trim().charAt(0) || 'A';
    return buildAppIcon(
        `<span class="phone-dock-text-icon-glyph-wrap"><span class="phone-dock-text-icon-glyph">${escapeHtml(text)}</span></span>`,
        colorA,
        colorB,
    );
}
