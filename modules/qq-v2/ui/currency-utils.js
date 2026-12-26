/**
 * Shared multi-platform currency defaults, picker helper, and unambiguous formatting
 * across QQ / 微信 / LINE / WhatsApp / KakaoTalk so Story AI, Chat AI, and UI always
 * agree on the exact currency unit.
 */

const ISO_TO_LABEL = Object.freeze({
    CNY: '人民币',
    RMB: '人民币',
    元: '人民币',
    JPY: '日元',
    円: '日元',
    USD: '美元',
    KRW: '韩元',
    WON: '韩元',
    EUR: '欧元',
    GBP: '英镑',
    TWD: '新台币',
    NTD: '新台币',
    HKD: '港币',
});

const CURRENCY_STYLE = Object.freeze({
    人民币: { symbol: '¥', integer: false, tag: '人民币' },
    日元: { symbol: '¥', integer: true, tag: '日元' },
    美元: { symbol: '$', integer: false, tag: '' },
    韩元: { symbol: '₩', integer: true, tag: '' },
    欧元: { symbol: '€', integer: false, tag: '' },
    英镑: { symbol: '£', integer: false, tag: '' },
    新台币: { symbol: 'NT$', integer: true, tag: '' },
    港币: { symbol: 'HK$', integer: false, tag: '' },
});

export const PLATFORM_CURRENCY_CONFIG = Object.freeze({
    qq: Object.freeze({
        defaultCurrency: '人民币',
        presets: Object.freeze(['人民币', '日元', '美元', '韩元', '欧元', '英镑']),
        sampleAmount: '520',
    }),
    wechat: Object.freeze({
        defaultCurrency: '人民币',
        presets: Object.freeze(['人民币', '日元', '美元', '韩元', '港币', '新台币']),
        sampleAmount: '520',
    }),
    line: Object.freeze({
        defaultCurrency: '日元',
        presets: Object.freeze(['日元', '人民币', '新台币', '美元', '韩元']),
        sampleAmount: '12000',
    }),
    whatsapp: Object.freeze({
        defaultCurrency: '美元',
        presets: Object.freeze(['美元', '欧元', '英镑', '日元', '人民币', '韩元']),
        sampleAmount: '100',
    }),
    kakaotalk: Object.freeze({
        defaultCurrency: '韩元',
        presets: Object.freeze(['韩元', '人民币', '日元', '美元']),
        sampleAmount: '35000',
    }),
});

export function getPlatformCurrencyConfig(platform = 'qq') {
    const key = String(platform || 'qq').trim().toLowerCase();
    return PLATFORM_CURRENCY_CONFIG[key] || PLATFORM_CURRENCY_CONFIG.qq;
}

export function normalizeCurrencyUnit(rawCurrency, fallback = '人民币') {
    const raw = String(rawCurrency ?? '').trim();
    if (!raw) return fallback;
    const upper = raw.toUpperCase();
    if (ISO_TO_LABEL[upper]) return ISO_TO_LABEL[upper];
    if (ISO_TO_LABEL[raw]) return ISO_TO_LABEL[raw];
    return raw;
}

function splitEmbeddedUnit(rawAmount) {
    const text = String(rawAmount ?? '').trim();
    if (!text) return { numeric: NaN, cleanRaw: '', embeddedUnit: '' };
    const strippedPrefix = text.replace(/^(?:NT\$|HK\$|[¥￥$₩€£])\s*/u, '');
    const m = /^([0-9][0-9,]*(?:\.[0-9]+)?)\s*(.*)$/u.exec(strippedPrefix);
    if (!m) return { numeric: NaN, cleanRaw: text, embeddedUnit: '' };
    const num = Number(m[1].replaceAll(',', ''));
    const embedded = m[2].trim();
    return { numeric: num, cleanRaw: m[1], embeddedUnit: embedded };
}

export function resolveTransferNumericAndUnit(transfer = {}, defaultCurrency = '人民币') {
    const { numeric, cleanRaw, embeddedUnit } = splitEmbeddedUnit(transfer?.amount);
    const explicitCurrency = String(transfer?.currency ?? '').trim();
    const unit = explicitCurrency
        ? normalizeCurrencyUnit(explicitCurrency, defaultCurrency)
        : embeddedUnit
            ? normalizeCurrencyUnit(embeddedUnit, defaultCurrency)
            : normalizeCurrencyUnit('', defaultCurrency);
    return { numeric, cleanRaw, unit };
}

/**
 * Format a transfer amount with unambiguous currency symbol / unit label.
 */
export function formatPlatformMoney(amount, currency, defaultCurrency = '人民币') {
    const { numeric, cleanRaw, unit } = resolveTransferNumericAndUnit(
        { amount, currency },
        defaultCurrency,
    );
    const style = CURRENCY_STYLE[unit];
    if (!Number.isFinite(numeric)) {
        const raw = String(amount ?? '').trim() || '0';
        return unit && !raw.includes(unit) ? `${raw} ${unit}` : raw;
    }
    if (!style) {
        return `${cleanRaw || String(numeric)} ${unit}`.trim();
    }
    const formattedNum = style.integer
        ? Math.round(numeric).toLocaleString('en-US')
        : (unit === '人民币' ? numeric.toFixed(2) : (Number.isInteger(numeric) ? numeric.toLocaleString('en-US') : numeric.toFixed(2)));
    // Disambiguate ¥ between 人民币 and 日元 whenever shown outside native default or for JPY
    if (unit === '日元') {
        return `${style.symbol}${formattedNum} 日元`;
    }
    if (unit === '人民币' && defaultCurrency !== '人民币') {
        return `${style.symbol}${formattedNum} 人民币`;
    }
    return `${style.symbol}${formattedNum}`;
}

/**
 * Summarize received/sent totals grouped by currency so mixed-currency ledgers stay accurate.
 */
export function summarizeTransfersByCurrency(messages = [], defaultCurrency = '人民币') {
    const received = new Map();
    const sent = new Map();
    let count = 0;
    for (const msg of Array.isArray(messages) ? messages : []) {
        if (msg?.type !== 'transfer' || msg?.deleted) continue;
        const { numeric, unit } = resolveTransferNumericAndUnit(msg.transfer, defaultCurrency);
        if (!Number.isFinite(numeric)) continue;
        count += 1;
        const target = msg.senderType === 'self' ? sent : received;
        target.set(unit, (target.get(unit) || 0) + numeric);
    }
    const formatMap = (map) => {
        if (!map.size) return formatPlatformMoney(0, defaultCurrency, defaultCurrency);
        return [...map.entries()]
            .map(([unit, total]) => formatPlatformMoney(total, unit, defaultCurrency))
            .join(' · ');
    };
    return {
        count,
        receivedMap: received,
        sentMap: sent,
        receivedText: formatMap(received),
        sentText: formatMap(sent),
    };
}

/**
 * Create a lightweight currency select + optional custom currency text input for transfer dialogs.
 */
export function createCurrencyPicker({ platform = 'qq', selectClass = '', inputClass = '' } = {}) {
    const cfg = getPlatformCurrencyConfig(platform);
    const wrap = document.createElement('div');
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.gap = '6px';
    wrap.style.marginTop = '8px';

    const select = document.createElement('select');
    if (selectClass) select.className = selectClass;
    select.setAttribute('aria-label', '货币单位');
    select.setAttribute('data-yuzi-currency-select', platform);
    cfg.presets.forEach((unit) => {
        const opt = document.createElement('option');
        opt.value = unit;
        opt.textContent = unit === cfg.defaultCurrency ? `${unit}（默认）` : unit;
        select.append(opt);
    });
    const customOpt = document.createElement('option');
    customOpt.value = '__custom__';
    customOpt.textContent = '自定义货币…';
    select.append(customOpt);
    select.value = cfg.defaultCurrency;

    const customInput = document.createElement('input');
    if (inputClass) customInput.className = inputClass;
    customInput.type = 'text';
    customInput.placeholder = '输入自定义货币（如：金币、灵石、信用点）';
    customInput.setAttribute('aria-label', '自定义货币');
    customInput.hidden = true;

    select.addEventListener('change', () => {
        customInput.hidden = select.value !== '__custom__';
        if (!customInput.hidden) customInput.focus();
    });

    wrap.append(select, customInput);

    return {
        element: wrap,
        select,
        customInput,
        getCurrency() {
            if (select.value === '__custom__') {
                return String(customInput.value || '').trim() || cfg.defaultCurrency;
            }
            return select.value || cfg.defaultCurrency;
        },
    };
}
