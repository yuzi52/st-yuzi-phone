import { getPhoneSettings, subscribePhoneSettingsUpdates } from '../settings.js';
import { createBottomVisualization } from './runtime.js';
import { isBottomVisualizationSetting } from './settings.js';

let releaseSettings = null;
let instance = null;
let suspended = false;
function refresh({ key } = {}) {
    // 侧栏收起是主面板自己的偏好，不需要刷新设置弹窗。
    if (!isBottomVisualizationSetting(key) && ![
        'bottomVisualizationRailCollapsed', 'enabled', 'yuziPhoneBeautifyTemplates', 'beautifyTemplateSourceModeGeneric', 'beautifyActiveTemplateIdGeneric',
    ].includes(key)) return;
    const settings = getPhoneSettings();
    if (suspended || settings.enabled === false || !settings.bottomVisualization.enabled) {
        instance?.dispose(); instance = null;
    } else if (!instance) instance = createBottomVisualization(settings);
    else instance.applySettings(settings, key);
}
export function startBottomVisualization() {
    if (typeof document === 'undefined') return;
    if (!releaseSettings) releaseSettings = subscribePhoneSettingsUpdates(refresh);
    refresh();
}
export function suspendBottomVisualization() {
    suspended = true;
    instance?.dispose(); instance = null;
}
export function resumeBottomVisualization() {
    suspended = false;
    if (releaseSettings) refresh();
}
export function stopBottomVisualization() {
    suspended = false;
    releaseSettings?.(); releaseSettings = null;
    instance?.dispose(); instance = null;
}
