import { asArray } from '../../utils/value-coercion.js';
import { asText } from './qq-elements.js';

export const EMPTY_PAGE = Object.freeze({ items: [], hasMore: false, nextBeforeSequence: null });

export function replaceMessageInPage(page = EMPTY_PAGE, replacement = {}) {
    const messageId = asText(replacement?.messageId);
    if (!messageId) return page;
    let replaced = false;
    const items = asArray(page?.items).map((message) => {
        if (asText(message?.messageId) !== messageId) return message;
        replaced = true;
        return replacement;
    });
    if (!replaced) return page;
    return Object.freeze({
        ...page,
        items: Object.freeze(items),
    });
}

const GENERATED_IMAGE_EXTENSIONS = new Set(['bmp', 'gif', 'jfif', 'jpeg', 'jpg', 'png', 'webp']);

export function normalizeGeneratedImagePath(value) {
    const imagePath = asText(value);
    if (!imagePath
        || imagePath.length > 2048
        || imagePath.startsWith('/')
        || imagePath.includes('\\')
        || /[%:?#\u0000-\u001f\u007f]/u.test(imagePath)) {
        return '';
    }
    const segments = imagePath.split('/');
    if (segments.length < 3
        || segments[0] !== 'user'
        || segments[1] !== 'images'
        || segments.some((segment) => !segment || segment === '.' || segment === '..')) {
        return '';
    }
    const extension = segments.at(-1).split('.').at(-1).toLowerCase();
    return GENERATED_IMAGE_EXTENSIONS.has(extension) ? imagePath : '';
}

function createMessageTask({
    tasks = new Map(), request, readPage = () => EMPTY_PAGE, writePage = () => {},
    render = async () => {}, notifyFailure = () => {}, reportError = () => {},
    isConversationVisible = () => true,
}, action, shouldNotify) {
    if (typeof request !== 'function') throw new TypeError('Message task needs a request function');

    const refresh = async () => {
        try {
            await render({ refreshMessages: false });
        } catch (error) {
            reportError(error);
        }
    };

    const run = async (input = {}) => {
        const conversationId = asText(input.conversationId);
        const messageId = asText(input.messageId);
        if (!conversationId || !messageId) return Object.freeze({ ok: false, status: 'invalid' });
        if (tasks.has(messageId)) return Object.freeze({ ok: false, status: 'busy' });

        tasks.set(messageId, Object.freeze({ conversationId }));
        let result;
        let updated = false;
        try {
            await refresh();
            result = await request({ conversationId, messageId });
            const message = result?.result?.message;
            if (result?.ok === true && asText(message?.messageId) === messageId) {
                writePage(conversationId, replaceMessageInPage(readPage(conversationId), message));
                updated = true;
            }
        } catch (error) {
            result = Object.freeze({ ok: false, status: 'failed', error });
        } finally {
            tasks.delete(messageId);
            const visible = isConversationVisible(conversationId);
            if (!updated && shouldNotify(visible, result?.error?.code)) {
                try { notifyFailure(); } catch { /* 提示失败不影响清除加载态 */ }
            }
            if (visible) await refresh();
        }
        return result;
    };

    return Object.freeze({
        [action]: run,
        isLoading: messageId => tasks.has(asText(messageId)),
        clear: () => tasks.clear(),
    });
}

export function createImageGenerationTaskController(options = {}) {
    return createMessageTask(options, 'generate', () => true);
}

export function createVoiceSynthesisTaskController(options = {}) {
    return createMessageTask(options, 'synthesize', (visible, code) =>
        visible && !['scope_inactive', 'request_cancelled', 'voice_aborted'].includes(code));
}
