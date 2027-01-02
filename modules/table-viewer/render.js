import { Logger } from '../error-handler.js';
import { navigateBack } from '../phone-core/routing.js';
import { detectGenericTemplateForTable } from '../phone-beautify-templates/matcher.js';
import { buildTableNavigationContext } from '../table-navigation/catalog.js';
import { renderTableViewerLoadError, resolveTableViewerContext } from './context.js';
import { createViewerRuntime } from './runtime.js';
import { createGenericTableViewerRuntime } from './generic-runtime.js';

const logger = Logger.withScope({ scope: 'table-viewer/render', feature: 'table-viewer' });

export function renderTableViewer(container, sheetKey, options = {}) {
    if (!(container instanceof HTMLElement)) {
        logger.warn({ action: 'render.skip', message: '表格查看器渲染跳过：container 无效', context: { sheetKey: String(sheetKey || '') } });
        return;
    }

    const viewerRuntime = createViewerRuntime({
        container,
        sheetKey,
        addRowModalId: 'phone-add-row-modal',
        rerenderViewer: (nextContainer, nextSheetKey) => renderTableViewer(nextContainer, nextSheetKey, {
            ...options, initialTableData: undefined, initialNavigationContext: undefined,
        }),
    });
    if (!viewerRuntime) {
        logger.warn({ action: 'runtime.create.failed', message: '表格查看器 runtime 创建失败', context: { sheetKey: String(sheetKey || '') } });
        return;
    }

    const viewerContext = resolveTableViewerContext(sheetKey, { initialTableData: options.initialTableData });
    if (!viewerContext) {
        logger.warn({ action: 'context.resolve.failed', message: '表格上下文解析失败', context: { sheetKey: String(sheetKey || '') } });
        viewerRuntime.dispose();
        renderTableViewerLoadError(container, {
            sheetKey,
            title: sheetKey,
            navigateBack,
            runtime: viewerRuntime,
        });
        return;
    }

    viewerRuntime.startViewerSession();
    const { rawData, sheet, rawHeaders, headers, rows, tableName } = viewerContext;
    const genericRuntime = createGenericTableViewerRuntime(container, {
        sheetKey,
        sheet,
        rawData,
        navigationContext: options.initialNavigationContext || buildTableNavigationContext(rawData),
        navigationSheetKey: String(options?.navigationSheetKey || sheetKey || '').trim(),
        tableName,
        headers,
        rawHeaders,
        rows,
        genericMatch: detectGenericTemplateForTable({ sheetKey, tableName, headers }),
    }, {
        viewerRuntime,
        forceListMode: options?.forceGenericList === true,
        reviewNavigationAttemptId: options.reviewNavigationAttemptId,
    });
    if (!genericRuntime) {
        logger.warn({
            action: 'generic-runtime.create.failed',
            message: '通用表 runtime 创建失败',
            context: { sheetKey: String(sheetKey || ''), tableName: String(tableName || '') },
        });
        return;
    }
    genericRuntime.start();
}
