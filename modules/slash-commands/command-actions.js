import { t } from '../i18n/index.js';
import { Logger, handleError } from '../error-handler.js';
import { showNotification } from '../integration/toast-bridge.js';
import { hasFallbackSlashCommands } from './host-adapter.js';
import { getCommandHandler, getRegisteredCommandsSnapshot } from './state.js';

export function resolveSlashCommandArgs(firstArg, secondArg) {
    if (typeof secondArg === 'string') {
        return secondArg;
    }
    if (firstArg && typeof firstArg === 'object') {
        return secondArg == null ? '' : String(secondArg);
    }
    return firstArg == null ? '' : String(firstArg);
}

export function handlePhoneCommand(args, unnamedArgs) {
    const action = resolveSlashCommandArgs(args, unnamedArgs).trim().toLowerCase();

    switch (action) {
        case 'open':
            executePhoneAction('open');
            break;
        case 'close':
            executePhoneAction('close');
            break;
        case 'toggle':
            executePhoneAction('toggle');
            break;
        case 'reset':
            executePhoneAction('reset');
            break;
        case 'status':
            showPhoneStatus();
            break;
        case 'help':
            showPhoneHelp();
            break;
        case '':
            executePhoneAction('toggle');
            break;
        default:
            showNotification(`未知命令: ${action}，使用 /yuziphone help 查看帮助`, 'warning');
    }
}

function executePhoneAction(action) {
    try {
        const handler = getCommandHandler('phone-action');
        if (handler) {
            handler(action);
            return;
        }

        const container = typeof document !== 'undefined'
            ? document.getElementById('yuzi-phone-standalone')
            : null;
        const toggle = typeof document !== 'undefined'
            ? document.getElementById('yuzi-phone-toggle')
            : null;

        switch (action) {
            case 'open':
                if (container) {
                    container.classList.add('visible');
                    showNotification('手机已打开', 'success');
                }
                break;
            case 'close':
                if (container) {
                    container.classList.remove('visible');
                    showNotification('手机已关闭', 'success');
                }
                break;
            case 'toggle':
                if (container) {
                    container.classList.toggle('visible');
                    const isVisible = container.classList.contains('visible');
                    showNotification(isVisible ? '手机已打开' : '手机已关闭', 'info');
                }
                break;
            case 'reset':
                if (toggle && typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('yuzi-phone-toggle-position-reset'));
                    showNotification('手机位置已重置', 'success');
                }
                break;
        }
    } catch (error) {
        handleError(error, t`执行手机操作失败: ${action}`);
    }
}

function getPhoneStatusSnapshot() {
    const container = typeof document !== 'undefined'
        ? document.getElementById('yuzi-phone-standalone')
        : null;
    const toggle = typeof document !== 'undefined'
        ? document.getElementById('yuzi-phone-toggle')
        : null;

    return {
        hasContainer: !!container,
        isVisible: !!(container && container.classList.contains('visible')),
        hasToggle: !!toggle,
        position: toggle ? {
            left: toggle.style.left || t("默认"),
            top: toggle.style.top || t("默认"),
        } : null,
        size: container ? {
            width: container.style.width || t("自动"),
            height: container.style.height || t("自动"),
        } : null,
        registeredCommands: getRegisteredCommandsSnapshot(),
        hasFallbackCommands: hasFallbackSlashCommands(),
    };
}

function showPhoneStatus() {
    try {
        const snapshot = getPhoneStatusSnapshot();
        Logger.info('[玉子手机] Slash 状态详情:', snapshot);

        const summary = snapshot.isVisible
            ? t("玉子手机当前已打开，详细状态已输出到控制台")
            : t("玉子手机当前已关闭，详细状态已输出到控制台");

        showNotification(summary, 'info');
    } catch (error) {
        handleError(error, t("获取手机状态失败"));
    }
}

function showPhoneHelp() {
    Logger.info('[玉子手机] Slash 命令帮助:\n/yuziphone\n/yuziphone open\n/yuziphone close\n/yuziphone toggle\n/yuziphone reset\n/yuziphone status\n/yuziphone help\n/yuziphone-table <表名>\n/yuziphone-tables\n/yuziphone-settings reset\n/yuziphone-settings export\n/yuziphone-settings import <JSON>');
    showNotification(t("Slash 命令帮助已输出到控制台"), 'info');
}

function parseSettingsCommandArgs(args) {
    const raw = String(args ?? '').trim();
    if (!raw) {
        return { action: '', payload: '' };
    }

    const firstWhitespaceIndex = raw.search(/\s/);
    if (firstWhitespaceIndex < 0) {
        return {
            action: raw.toLowerCase(),
            payload: '',
        };
    }

    const action = raw.slice(0, firstWhitespaceIndex).trim().toLowerCase();
    const payload = raw.slice(firstWhitespaceIndex).trim();
    return { action, payload };
}

function normalizeCommandResult(result, defaultSuccessMessage = t("操作已完成")) {
    if (result && typeof result === 'object' && !Array.isArray(result)) {
        return {
            ok: result.ok === true,
            message: String(result.message || defaultSuccessMessage),
        };
    }

    if (result === true) {
        return { ok: true, message: defaultSuccessMessage };
    }

    if (result === false) {
        return { ok: false, message: t("操作失败") };
    }

    return { ok: true, message: defaultSuccessMessage };
}

export function handleTableCommand(args, unnamedArgs) {
    const tableName = resolveSlashCommandArgs(args, unnamedArgs).trim();

    if (!tableName) {
        showNotification('请指定表格名称: /yuziphone-table <表名或sheetKey>', 'warning');
        return;
    }

    try {
        const handler = getCommandHandler('open-table');
        if (handler) {
            const result = normalizeCommandResult(handler(tableName), t`已打开表格「${tableName}」`);
            showNotification(result.message, result.ok ? 'success' : 'warning');
        } else {
            showNotification(t("表格打开功能暂不可用"), 'warning');
        }
    } catch (error) {
        handleError(error, t`打开表格失败: ${tableName}`);
    }
}

export function handleListTablesCommand() {
    try {
        const handler = getCommandHandler('list-tables');
        if (handler) {
            const tables = handler();
            if (Array.isArray(tables) && tables.length > 0) {
                const message = [t("📋 可用表格列表"), '─'.repeat(20), ...tables.map(tableName => `• ${tableName}`)].join('\n');
                showNotification(message, 'info');
            } else {
                showNotification(t("暂无可用表格"), 'info');
            }
        } else {
            showNotification(t("表格列表功能暂不可用"), 'warning');
        }
    } catch (error) {
        handleError(error, t("获取表格列表失败"));
    }
}

export async function handleSettingsCommand(args, unnamedArgs) {
    const { action, payload } = parseSettingsCommandArgs(resolveSlashCommandArgs(args, unnamedArgs));

    switch (action) {
        case 'reset':
            await resetPhoneSettings();
            break;
        case 'export':
            exportPhoneSettings();
            break;
        case 'import':
            importPhoneSettings(payload);
            break;
        case '':
        case 'help':
            showNotification(
                '设置命令:\n/yuziphone-settings reset - 重置设置\n/yuziphone-settings export - 导出设置\n/yuziphone-settings import <JSON> - 导入设置',
                'info'
            );
            break;
        default:
            showNotification(`未知设置命令: ${action}，使用 /yuziphone-settings help 查看帮助`, 'warning');
    }
}

async function resetPhoneSettings() {
    try {
        const handler = getCommandHandler('reset-settings');
        if (handler) {
            const result = normalizeCommandResult(await handler(), t("设置已重置"));
            showNotification(result.message, result.ok ? 'success' : 'warning');
        } else {
            showNotification(t("未检测到设置重置处理器，无法安全重置扩展设置"), 'warning');
        }
    } catch (error) {
        handleError(error, t("重置设置失败"));
    }
}

function exportPhoneSettings() {
    try {
        const handler = getCommandHandler('export-settings');
        if (handler) {
            const settings = handler();
            const json = JSON.stringify(settings, null, 2);
            copyToClipboard(json);
            showNotification(t("设置已复制到剪贴板"), 'success');
        } else {
            showNotification(t("未检测到设置导出处理器，无法导出扩展设置"), 'warning');
        }
    } catch (error) {
        handleError(error, t("导出设置失败"));
    }
}

function importPhoneSettings(rawPayload = '') {
    const payload = String(rawPayload ?? '').trim();
    if (!payload) {
        showNotification('请使用 /yuziphone-settings import <JSON> 导入设置', 'warning');
        return;
    }

    try {
        const handler = getCommandHandler('import-settings');
        if (!handler) {
            showNotification(t("未检测到设置导入处理器，无法导入扩展设置"), 'warning');
            return;
        }

        const result = normalizeCommandResult(handler(payload), t("设置已导入"));
        showNotification(result.message, result.ok ? 'success' : 'warning');
    } catch (error) {
        handleError(error, t("导入设置失败"));
    }
}

function copyToClipboard(text) {
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text);
        return;
    }

    if (typeof document === 'undefined') {
        return;
    }

    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    document.body.removeChild(textarea);
}

export function createFallbackSlashCommands() {
    return {
        yuziphone: handlePhoneCommand,
        'yuziphone-open': () => executePhoneAction('open'),
        'yuziphone-close': () => executePhoneAction('close'),
        'yuziphone-toggle': () => executePhoneAction('toggle'),
        'yuziphone-table': handleTableCommand,
        'yuziphone-tables': handleListTablesCommand,
        'yuziphone-settings': handleSettingsCommand,
    };
}
