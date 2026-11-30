import { shouldHideLeadingPlaceholderColumn, shouldSkipAutoManagedColumn, toVisibleDataColumnIndex } from '../utils/table-column-metadata.js';
import { getDdlFieldMetadataForIndex } from './ddl-field-metadata.js';
import { getRowEntryTitle, shouldPreferFullRowField } from './row-view-model.js';

export function buildGenericDetailPagerInfo(options = {}) {
    const {
        rowIndex = -1,
        rowsCount = 0,
        rowOrder,
        saving = false,
    } = options;

    const currentIndex = rowOrder ? rowOrder.indexOf(Number(rowIndex)) : Number(rowIndex);
    const total = rowOrder?.length ?? Number(rowsCount);
    const disabled = !!saving
        || !Number.isInteger(currentIndex)
        || !Number.isInteger(total)
        || currentIndex < 0
        || total <= 1
        || currentIndex >= total;

    if (disabled) {
        return {
            disabled: true,
            prevIndex: -1,
            nextIndex: -1,
        };
    }

    const prev = (currentIndex + total - 1) % total;
    const next = (currentIndex + 1) % total;
    return { disabled: false, prevIndex: rowOrder?.[prev] ?? prev, nextIndex: rowOrder?.[next] ?? next };
}

export function buildGenericDetailRowPayload(options = {}) {
    const {
        row,
        state,
        headers = [],
        rawHeaders = [],
        fieldBindings = {},
        ddlFieldMetadata,
        sheetKey,
        rowsCount = 0,
        rowOrder,
        saving = false,
        isTableRowLocked,
        isTableCellLocked,
    } = options;

    const title = getRowEntryTitle(row, headers, rawHeaders, fieldBindings);
    const rowIndexForLock = Number.isInteger(Number(state.rowIndex)) && Number(state.rowIndex) >= 0
        ? Number(state.rowIndex)
        : -1;
    const rowLocked = rowIndexForLock >= 0 && isTableRowLocked(sheetKey, rowIndexForLock);

    const shouldHideLeadingPlaceholder = shouldHideLeadingPlaceholderColumn(rawHeaders, row);
    const shouldSkipColumn = rawColIndex => shouldSkipAutoManagedColumn({
        headers,
        rawHeaders,
        colIndex: rawColIndex,
        row,
        hideLeadingPlaceholder: shouldHideLeadingPlaceholder,
    });

    const toLockColIndex = rawColIndex => toVisibleDataColumnIndex(rawColIndex, headers, rawHeaders, row);

    const pagerInfo = buildGenericDetailPagerInfo({
        rowIndex: state.rowIndex,
        rowsCount,
        rowOrder,
        saving,
    });

    const kvPairs = headers
        .map((header, rawColIndex) => {
            const rawValue = row?.[rawColIndex];
            const originValue = rawValue === undefined || rawValue === null ? '' : String(rawValue);
            const draftValue = Object.prototype.hasOwnProperty.call(state.draftValues, rawColIndex)
                ? String(state.draftValues[rawColIndex] ?? '')
                : originValue;
            if (shouldSkipColumn(rawColIndex)) return null;

            const lockColIndex = toLockColIndex(rawColIndex);
            const cellLocked = lockColIndex >= 0 && isTableCellLocked(sheetKey, rowIndexForLock, lockColIndex);

            return {
                key: header,
                value: draftValue,
                originValue,
                rawColIndex,
                lockColIndex,
                isLocked: rowLocked || cellLocked,
                cellLocked,
                fieldMetadata: getDdlFieldMetadataForIndex(ddlFieldMetadata, rawColIndex),
                preferFullRow: shouldPreferFullRowField({
                    key: header,
                    value: draftValue,
                }),
            };
        })
        .filter(Boolean);

    return {
        title,
        rowIndexForLock,
        rowLocked,
        shouldHideLeadingPlaceholder,
        shouldSkipColumn,
        toLockColIndex,
        kvPairs,
        pagerInfo,
    };
}
