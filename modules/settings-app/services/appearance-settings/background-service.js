import { t } from '../../../i18n/index.js';
import { savePhoneSetting } from '../../../settings.js';
import { CACHE_STORES, cacheRemove } from '../../../cache-manager.js';
import { Logger } from '../../../error-handler.js';
import { STORAGE_BUDGETS } from '../../constants.js';
import { estimateBase64Bytes, pickImageFile } from '../media-upload.js';
import { showToast } from '../../ui/toast.js';
import { showConfirmDialog } from '../../ui/confirm-dialog.js';
import { createCleanupBag } from '../../ui/page-helpers.js';

const logger = Logger.withScope({ scope: 'settings-app/services/appearance-settings/background-service', feature: 'settings-app' });

export function setupBgUpload(container, options = {}) {
    const cachedKey = 'background-image';
    const safeOptions = options && typeof options === 'object' ? options : {};
    const runtime = safeOptions.runtime || safeOptions.pageRuntime || null;
    const bag = createCleanupBag({ logger, label: 'background cleanup' });
    let disposed = false;

    bag.bind(container.querySelector('#phone-upload-bg'), 'click', () => {
        pickImageFile(async (dataUrl) => {
            if (disposed) return;
            if (estimateBase64Bytes(dataUrl) > STORAGE_BUDGETS.backgroundImageBytes) {
                showToast(container, t("背景图过大，请缩小裁剪范围或选择更小图片"), true);
                return;
            }
            const saved = savePhoneSetting('backgroundImage', dataUrl);
            if (saved !== true) {
                showToast(container, t("背景保存失败，请稍后重试"), true);
                return;
            }
            cacheRemove(CACHE_STORES.images, cachedKey).catch(() => {});
            showToast(container, t("背景已更新"));
        }, {
            runtime,
            maxSizeMB: 12,
            compress: false,
            cropTitle: t("裁剪背景图"),
            cropDescription: t("可自由调整背景可见区域，确认后再保存。"),
            cropPreset: 'background',
            onError: msg => { if (!disposed) showToast(container, msg || t("背景图片上传失败"), true); },
        });
    });

    bag.bind(container.querySelector('#phone-clear-bg'), 'click', () => {
        showConfirmDialog(
            container, t("清除背景图？"), t("首页将恢复默认背景，已上传的图片会从本地移除。"),
            () => {
                if (disposed) return;
                savePhoneSetting('backgroundImage', null);
                cacheRemove(CACHE_STORES.images, cachedKey).catch(() => {});
                showToast(container, t("背景已清除"));
            }, t("清除"), t("取消"), runtime,
        );
    });

    return () => { disposed = true; bag.dispose(); };
}
