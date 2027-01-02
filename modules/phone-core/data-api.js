import { Logger } from '../error-handler.js';
import { getDB } from './db-bridge.js';

export {
    getTableData,
    getTableDataAsync,
    getTableAvailabilityViaApi,
    processTableData,
    getSheetKeys,
    updateTableCell,
    updateTableRow,
    insertTableRow,
    insertTableRowsBatch,
    deleteTableRowViaApi,
    deleteTableRowsBatch,
} from './data-api/table-repository.js';

export {
    querySqlViaApi,
    queryTableRowsViaApi,
    executeSqlMutationViaApi,
} from './data-api/sql-repository.js';

export {
    getTableLockState,
    remapTableLockStateAfterRowDelete,
    remapTableLockStateAfterRowsDelete,
    setTableCellLock,
    setTableRowLock,
    isTableRowLocked,
    isTableCellLocked,
    toggleTableRowLock,
    toggleTableCellLock,
    toggleTableColLock,
} from './data-api/lock-repository.js';

export {
    openVisualizerWithStatus,
    openDatabaseUiWithStatus,
    openDatabaseSettingsWithStatus,
} from './data-api/panel-actions.js';

export {
    exportDatabaseSnapshotViaApi,
    importTemplateFromDataViaApi,
    refreshDatabaseProjectionViaApi,
} from './data-api/import-export-repository.js';

const debugLogger = Logger.withScope({ scope: 'phone-core/data-api', feature: 'db-api' });

export function debugCheckAPI() {
    if (!window.__YUZI_PHONE_DEBUG) return;

    const api = getDB();
    if (!api) {
        debugLogger.info({
            action: 'api.debug',
            message: 'AutoCardUpdaterAPI 不可用（数据库脚本未加载）',
        });
        return;
    }

    const data = api.exportTableAsJson?.();
    const sheetKeys = data ? Object.keys(data).filter((key) => key.startsWith('sheet_')) : [];
    const sheetSummaries = sheetKeys.map((key) => `${key} (${data[key]?.name})`);

    debugLogger.info({
        action: 'api.debug',
        message: '数据库 API 调试快照',
        context: {
            apiAvailable: true,
            dataAvailable: !!data,
            sheetCount: sheetKeys.length,
            sheetSummaries,
            methods: Object.keys(api),
        },
    });
}
