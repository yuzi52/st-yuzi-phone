import { setCssVars } from './renderer-kit.js';

const SIZE_SCALES = Object.freeze({ compact: 0.86, normal: 1, large: 1.16 });

function parseHexRgb(hex) {
    const value = String(hex || '#FFFFFF').replace('#', '');
    return [
        Number.parseInt(value.slice(0, 2), 16),
        Number.parseInt(value.slice(2, 4), 16),
        Number.parseInt(value.slice(4, 6), 16),
    ];
}

function applyCardStyle(element, settings, viewport) {
    const scale = SIZE_SCALES[settings.sizePreset] || 1;
    const [r, g, b] = parseHexRgb(settings.backgroundColor);
    const textColor = ((r * 299) + (g * 587) + (b * 114)) / 1000 >= 150 ? '#1F1F1F' : '#FFFFFF';
    setCssVars(element, {
        '--yuzi-phone-fullscreen-overlay-popup-width': `${Math.min(viewport.width * 0.88, 560) * scale}px`,
        '--yuzi-phone-fullscreen-overlay-popup-columns': settings.columnCount,
        '--yuzi-phone-fullscreen-overlay-popup-radius': `${settings.borderRadiusPx * scale}px`,
        '--yuzi-phone-fullscreen-overlay-popup-background': `rgba(${r}, ${g}, ${b}, ${settings.opacity})`,
        '--yuzi-phone-fullscreen-overlay-popup-color': textColor,
        '--yuzi-phone-fullscreen-overlay-popup-label-size': `${11 * scale}px`,
        '--yuzi-phone-fullscreen-overlay-popup-value-size': `${14 * scale}px`,
        '--yuzi-phone-fullscreen-overlay-popup-padding': `${14 * scale}px`,
        '--yuzi-phone-fullscreen-overlay-popup-gap': `${8 * scale}px`,
        '--yuzi-phone-fullscreen-overlay-notification-avatar-size': `${48 * scale}px`,
        '--yuzi-phone-fullscreen-overlay-notification-font-size': `${15 * scale}px`,
        '--yuzi-phone-fullscreen-overlay-popup-duration': `${settings.durationMs}ms`,
        '--yuzi-phone-fullscreen-overlay-popup-transform-origin': settings.placementMode === 'center' ? 'center center' : 'top left',
    });
    return scale;
}

function createNode(documentRef, tag, className, textContent = '') {
    const node = documentRef.createElement(tag);
    node.className = className;
    if (textContent !== '') node.textContent = textContent;
    return node;
}

export function createTablePopupCard(documentRef, item, settings, viewport) {
    const element = createNode(documentRef, 'div', 'yuzi-phone-fullscreen-overlay-table-popup');
    const scale = applyCardStyle(element, settings, viewport);
    if (item.kind === 'message-notification') {
        element.className += ' yuzi-phone-fullscreen-overlay-message-notification';
        element.style.setProperty('--yuzi-phone-fullscreen-overlay-popup-width', `${Math.min(viewport.width * 0.88, 460) * scale}px`);
        const avatar = createNode(documentRef, 'span', 'yuzi-phone-fullscreen-overlay-message-notification-avatar', Array.from(item.senderName)[0] || 'Q');
        const text = createNode(documentRef, 'span', 'yuzi-phone-fullscreen-overlay-message-notification-text', item.text);
        element.appendChild(avatar);
        element.appendChild(text);
        return { element, avatar };
    }
    for (const cell of item.cells) {
        const field = createNode(documentRef, 'div', 'yuzi-phone-fullscreen-overlay-table-popup-cell');
        field.appendChild(createNode(documentRef, 'span', 'yuzi-phone-fullscreen-overlay-table-popup-label', cell.label));
        field.appendChild(createNode(documentRef, 'span', 'yuzi-phone-fullscreen-overlay-table-popup-value', cell.value === '' ? '—' : cell.value));
        element.appendChild(field);
    }
    return { element, avatar: null };
}
