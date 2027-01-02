import { createBeautifyUserTemplateWriteDisabledResult } from './policy.js';

export function importPhoneBeautifyPackFromData(input, options = {}) {
    void input;
    void options;
    return createBeautifyUserTemplateWriteDisabledResult({ imported: 0, replaced: 0, skipped: 0, errors: [], warnings: [] });
}
