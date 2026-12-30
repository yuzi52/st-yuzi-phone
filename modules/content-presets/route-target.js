import { resolveTableNavigationTarget } from '../table-navigation/catalog.js';

export function resolveContentPresetRouteTarget(route, rawData, options = {}) {
    const value = String(route ?? '').trim();
    if (value.startsWith('table:')) {
        const sheetKey = value.slice('table:'.length).trim();
        const catalogEntry = options.catalogEntry?.sheetKey === sheetKey
            ? options.catalogEntry
            : resolveTableNavigationTarget(rawData, sheetKey, options);
        return Object.freeze({ bypass: !catalogEntry, route: value, sheetKey, catalogEntry });
    }
    return Object.freeze({ bypass: true, route: value, sheetKey: '' });
}
