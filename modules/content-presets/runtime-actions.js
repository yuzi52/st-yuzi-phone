import { navigateBack, navigateTo } from '../phone-core/routing.js';
import { requestTableNavigationSwitch } from '../table-navigation/controls.js';

const result = (action, status, fromRoute, extra = {}) => Object.freeze({ ok: status === 'navigated', action, status, fromRoute, ...extra });

export function createContentPresetActions(options = {}) {
    const sheetKey = String(options.sheetKey || '').trim();
    const getRoute = typeof options.getRoute === 'function' ? options.getRoute : () => '';
    const isCurrent = typeof options.isCurrent === 'function' ? options.isCurrent : () => false;
    const back = options.navigateBack || navigateBack;
    const navigate = options.navigateTo || navigateTo;
    const switchTable = options.requestTableNavigationSwitch || requestTableNavigationSwitch;
    const pending = new Map();

    const run = (action, execute) => {
        if (pending.has(action)) return pending.get(action);
        const promise = Promise.resolve().then(() => {
            const fromRoute = String(getRoute() || '');
            if (!isCurrent()) return result(action, 'stale', fromRoute);
            if (options.disabled) return result(action, 'unavailable', fromRoute);
            return execute(fromRoute);
        }).catch(error => result(action, 'failed', String(getRoute() || ''), { errorCode: 'navigation_failed', message: String(error?.message || error) }))
            .finally(() => pending.delete(action));
        pending.set(action, promise);
        return promise;
    };

    const switchDir = (action, direction) => run(action, (fromRoute) => {
        const res = switchTable(sheetKey, direction, { isActive: isCurrent });
        return res?.navigated
            ? result(action, 'navigated', fromRoute, { targetRoute: res.target.route })
            : result(action, res?.reason === 'inactive' ? 'stale' : 'unavailable', fromRoute);
    });

    return Object.freeze({
        back: () => run('back', fromRoute => result('back', 'navigated', fromRoute, { targetRoute: back() })),
        previousTable: () => switchDir('previousTable', 'previous'),
        nextTable: () => switchDir('nextTable', 'next'),
        editCurrentTable: () => run('editCurrentTable', (fromRoute) => {
            const targetRoute = `table-generic:${sheetKey}`;
            navigate(targetRoute);
            return result('editCurrentTable', 'navigated', fromRoute, { targetRoute });
        }),
    });
}
