import { createChatu8ImageBridge } from '../integration/chatu8-image-bridge.js';
import { createBaiBaiImageBridge } from '../integration/baibai-image-bridge.js';
import { createImageFileBridge } from '../integration/image-file-bridge.js';

function defaultCreateRequestId() {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
        return globalThis.crypto.randomUUID();
    }
    return `image-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function createNoopLogger() {
    return Object.freeze({
        warn() {},
    });
}

export function createImageGenerationService(options = {}) {
    const generator = options.generator || createChatu8ImageBridge(options.generatorOptions);
    const baiBaiGenerator = options.baiBaiGenerator || createBaiBaiImageBridge(options.baiBaiGeneratorOptions);
    const imageFiles = options.imageFiles || createImageFileBridge(options.imageFileOptions);
    const createRequestId = options.createRequestId || defaultCreateRequestId;
    const now = options.now || Date.now;
    const logger = options.logger || createNoopLogger();

    let disposed = false;

    async function compensateStoredImage(path) {
        if (!path) return;
        try {
            await imageFiles.delete({ path });
        } catch (error) {
            logger.warn('Image generation cleanup failed.', error);
        }
    }

    async function generateAndStore(input = {}) {
        const requestId = String(createRequestId());
        const prompt = typeof input.prompt === 'string' ? input.prompt : '';
        const change = typeof input.change === 'string' ? input.change : '';
        const signal = input.signal;
        const filename = typeof input.filename === 'string' ? input.filename : '';
        const ownsFilename = Boolean(signal && !filename);
        const stoppedResult = () => {
            if (disposed) return { ok: false, status: 'disposed', requestId, error: { code: 'service-disposed' } };
            if (signal?.aborted) return { ok: false, status: 'cancelled', requestId, error: { code: 'generation-cancelled' } };
            return null;
        };

        let stopped = stoppedResult();
        if (stopped) return stopped;

        const request = {
            id: requestId,
            prompt,
            width: null,
            height: null,
        };
        if (typeof input.negativePrompt === 'string' && input.negativePrompt) {
            request.negative_prompt = input.negativePrompt;
        }
        if (change) {
            request.change = change;
        }

        let generationResult;
        try {
            const selectedGenerator = input.provider === 'baibai' ? baiBaiGenerator : generator;
            generationResult = await selectedGenerator.requestImage(request, {
                timeoutMs: input.timeoutMs,
                ...(signal ? { signal } : {}),
            });
        } catch (error) {
            stopped = stoppedResult();
            if (stopped) return stopped;
            logger.warn('Image generation request failed.', error);
            return {
                ok: false,
                status: 'failed',
                requestId,
                error: { code: 'generation-request-failed' },
            };
        }

        stopped = stoppedResult();
        if (stopped && (signal?.aborted || generationResult?.ok)) return stopped;
        if (!generationResult?.ok) {
            return generationResult || {
                ok: false,
                status: 'failed',
                requestId,
                error: { code: 'generation-request-failed' },
            };
        }
        let storageResult;
        try {
            storageResult = await imageFiles.save({
                imageData: generationResult.imageData,
                folder: typeof input.folder === 'string' ? input.folder : '',
                filename: ownsFilename ? `yuzi-${requestId}` : filename,
                format: generationResult.format,
            });
        } catch (error) {
            stopped = stoppedResult();
            if (stopped) return stopped;
            logger.warn('Generated image storage failed.', error);
            return {
                ok: false,
                status: 'failed',
                requestId,
                error: { code: 'image-storage-failed' },
            };
        }

        stopped = stoppedResult();
        if (stopped) {
            // SillyTavern can reuse caller-supplied names, so cancellation only reclaims the request's own file.
            if (storageResult?.ok) {
                if (!disposed && !ownsFilename) return { ...stopped, path: storageResult.path };
                await compensateStoredImage(storageResult.path);
            }
            return stopped;
        }
        if (!storageResult?.ok) {
            return {
                ...(storageResult || {
                    ok: false,
                    status: 'failed',
                    error: { code: 'image-storage-failed' },
                }),
                requestId,
            };
        }
        return {
            ok: true,
            status: 'stored',
            requestId,
            path: storageResult.path,
            format: storageResult.format,
            prompt,
            change,
            generatedAt: now(),
        };
    }

    async function deleteStoredImage(input = {}) {
        if (disposed) {
            return {
                ok: false,
                status: 'disposed',
                path: typeof input.path === 'string' ? input.path : '',
                error: { code: 'service-disposed' },
            };
        }

        try {
            return await imageFiles.delete({
                path: typeof input.path === 'string' ? input.path : '',
            });
        } catch (error) {
            logger.warn('Stored image deletion failed.', error);
            return {
                ok: false,
                status: 'failed',
                path: typeof input.path === 'string' ? input.path : '',
                error: { code: 'image-delete-failed' },
            };
        }
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        if (generator && typeof generator.dispose === 'function') {
            generator.dispose();
        }
        baiBaiGenerator.dispose?.();
    }

    return Object.freeze({
        generateAndStore,
        deleteStoredImage,
        dispose,
    });
}
