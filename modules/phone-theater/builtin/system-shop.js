import { getTableData, getTableLockState, isTableCellLocked, updateTableRow } from '../../phone-core/data-api.js';
import { toVisibleDataColumnIndex } from '../../utils/table-column-metadata.js';
import { t } from '../../i18n/index.js';
import { showConfirmDialog, showAlertDialog } from '../../settings-app/ui/confirm-dialog.js';
import { createRuntimeScope } from '../../runtime-manager.js';
import { Logger } from '../../error-handler.js';
import { buildBuiltinTheaterNav } from './navigation.js';
import { renderShopContent } from './system-shop-view.js';
import { SHOP_NAME, FIELDS, TIERS, REFRESH_COST, firstInt, readShopRow, buildShopViewModel, parseStatus, parseShop, refreshPending, serializeShop, appendBag } from './system-shop-model.js';

export function mount(context) {
    const { root, signal } = context;
    const runtime = createRuntimeScope('theater-system-shop');
    const { sheetKey } = context.getState();
    let displayed = null;
    let rowSignature;
    let saving = false;

    root.innerHTML = `<section class="yuzi-theater-shop" data-phone-bottom-bar="docked">${buildBuiltinTheaterNav('systemShop', context.getState().tableName || SHOP_NAME)}<main class="yuzi-theater-shop-scroll"><div class="yuzi-theater-shop-content"></div><p class="yuzi-theater-shop-notice">填表过程中不要购买东西哦~亲~</p></main></section>`;
    const page = root.firstElementChild;
    const content = root.querySelector('.yuzi-theater-shop-content');
    const scroll = root.querySelector('.yuzi-theater-shop-scroll');
    page.dataset.theme = context.theme.mode;
    const active = () => !signal.aborted && context.isCurrent();
    const confirm = (title, msg, cb, label = '确认') => showConfirmDialog(root, title, msg, () => { if (active()) cb(); }, label, '取消', runtime);

    const readCurrent = () => {
        const table = getTableData()?.[sheetKey];
        const values = table?.content?.[1];
        if (!values) return null;
        return { tableName: table.name, row: readShopRow(Object.fromEntries(table.content[0].map((h, i) => [String(h).trim(), values[i]]))) };
    };

    const locked = (keys) => {
        const locks = getTableLockState(sheetKey);
        if (!locks) return false;
        const [headers = [], row = []] = getTableData()?.[sheetKey]?.content || [];
        const blocked = locks.rows.includes(0) || keys.some(key => {
            const index = headers.findIndex(h => String(h).trim() === FIELDS[key]);
            return index >= 0 && isTableCellLocked(sheetKey, 0, toVisibleDataColumnIndex(index, headers, headers, row), locks);
        });
        if (blocked) context.notify(keys.includes('shop') ? t('当前商店已锁定，暂时无法购买') : t('当前商店已锁定，暂时无法操作'));
        return blocked;
    };

    const renderRow = (row) => {
        if (!active()) return;
        const signature = JSON.stringify(row);
        if (signature === rowSignature) return;
        rowSignature = signature;
        const previousTier = displayed?.title.tier;
        displayed = buildShopViewModel(row);
        const { scrollTop } = scroll;
        content.innerHTML = renderShopContent(displayed);
        scroll.scrollTop = scrollTop;
        const tier = displayed?.title.tier;
        if (previousTier !== undefined && tier > previousTier) {
            showAlertDialog(root, '称号晋升', `晋升为「${TIERS[tier].name}」！系统商店为你解锁了更多「${TIERS[tier].grade}」级商品。`, '收下这份荣耀', runtime);
        }
    };

    const render = (state = context.getState()) => {
        if (!active()) return;
        root.querySelector('#yuzi-theater-systemShop-prev').disabled = context.readOnly || !state.canPrevious;
        root.querySelector('#yuzi-theater-systemShop-next').disabled = context.readOnly || !state.canNext;
        root.querySelector('[data-action="editCurrentTable"]').disabled = context.readOnly;
        renderRow(readShopRow(state.records.find(entry => entry.rowIndex === 0)?.fields));
    };

    async function commit(change) {
        if (!active() || saving) return;
        const current = readCurrent();
        const patch = current ? change(current.row) : null;
        if (!patch || locked(Object.keys(patch))) return;
        saving = true;
        try {
            const data = Object.fromEntries(Object.entries(patch).map(([k, v]) => [FIELDS[k], v]));
            const result = await updateTableRow(current.tableName, 1, data, { isCurrent: active });
            if (active() && result?.ok) {
                const latest = readCurrent();
                if (latest) renderRow(latest.row);
            } else if (active()) context.notify(t('商店保存失败，请稍后重试'));
        } catch (error) {
            if (active()) context.notify(t('商店保存失败，请稍后重试'));
            Logger.warn({ action: 'system-shop.save', message: '系统商店保存失败', error });
        } finally { saving = false; }
    }

    const actions = {
        buy(index) {
            const selected = displayed?.items[index];
            if (!selected || selected.soldOut || locked(['points', 'shop', 'bag'])) return;
            confirm(`购买「${selected.name}」？`, `花费 ${selected.price} 点，购买后放进我的背包。`, () => {
                void commit((row) => {
                    const items = parseShop(row.shop);
                    const item = items[index];
                    const points = firstInt(row.points);
                    if (!item || item.soldOut || item.raw !== selected.raw || points < item.price) return null;
                    item.soldOut = true;
                    return { points: String(points - item.price), bag: appendBag(row.bag, item), shop: serializeShop(items) };
                });
            }, '购买');
        },
        refresh() {
            confirm('刷新货架？', `花费 ${REFRESH_COST} 点，下回合玉子会把整个货架换新。`, () => {
                void commit((row) => {
                    const points = firstInt(row.points);
                    return refreshPending(row.refresh) || points < REFRESH_COST ? null : { points: String(points - REFRESH_COST), refresh: '已刷新' };
                });
            }, '刷新');
        },
        abandon() {
            const task = displayed?.row.task;
            confirm('放弃当前委托？', '放弃不扣点数，但也拿不到奖励。下回合玉子会发布新委托。', () => {
                void commit(row => (row.task === task && parseStatus(row.status) === 'active' ? { status: '已放弃' } : null));
            }, '放弃');
        },
        bag(index) {
            const item = displayed?.bag[index];
            if (!item) return;
            const tier = TIERS[item.rarity];
            confirm(item.name, `${tier.zh}·${tier.grade}${item.world ? ` · ${item.world}` : ''}\n\n${item.description || '（没有记录效果）'}`, () => {
                const composer = document.getElementById('send_textarea');
                if (!composer) return;
                const text = `使用【${item.name}】：${item.description || '（未记录效果）'}`;
                composer.value = composer.value ? `${composer.value.replace(/\s+$/, '')}\n${text}` : text;
                composer.dispatchEvent(new Event('input', { bubbles: true }));
                composer.focus();
            }, '使用');
        },
    };

    page.addEventListener('click', (event) => {
        const button = event.target.closest('button');
        if (!button || button.disabled || !active()) return;
        if (button.dataset.action) return void context.actions[button.dataset.action]?.();
        actions[button.dataset.shopAction]?.(Number(button.dataset.index));
    }, { signal });
    const unsubscribe = context.subscribe(render);
    render();
    return () => { unsubscribe(); runtime.dispose(); };
}
