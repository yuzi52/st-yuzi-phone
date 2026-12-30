import { Logger } from '../error-handler.js';
import { createGenericTableViewerRuntime } from './generic-runtime.js';

const logger = Logger.withScope({ scope: 'table-viewer/generic-viewer', feature: 'table-viewer' });

export function renderGenericTableViewer(container, context, hooks = {}) {
    const ctx = { sheetKey: String(context?.sheetKey || ''), tableName: String(context?.tableName || '') };
    if (!(container instanceof HTMLElement)) {
        logger.warn({ action: 'render.skip', message: '通用表渲染跳过：container 无效', context: ctx });
        return;
    }
    const runtime = createGenericTableViewerRuntime(container, context, hooks);
    if (!runtime) {
        logger.warn({ action: 'runtime.create.failed', message: '通用表 runtime 创建失败', context: ctx });
        return;
    }
    runtime.start();
}
