export const PHONE_TEMPLATE_TYPE_GENERIC = 'generic_table_template';
export const DEFAULT_GENERIC_TEMPLATE_ID = 'builtin.generic.table.v1';

export const PHONE_BEAUTIFY_TEMPLATE_SCHEMA_VERSION = '1.3.0';
export const PHONE_BEAUTIFY_STORE_KEY = 'yuziPhoneBeautifyTemplates';

export const BEAUTIFY_SOURCE_MODE_SETTING_KEY_GENERIC = 'beautifyTemplateSourceModeGeneric';
export const BEAUTIFY_SOURCE_MODE_BUILTIN = 'builtin';
export const BEAUTIFY_SOURCE_MODE_USER = 'user';

export const BEAUTIFY_ACTIVE_TEMPLATE_ID_SETTING_KEY_GENERIC = 'beautifyActiveTemplateIdGeneric';

export const DEFAULT_GENERIC_MIN_SCORE = 55;

export const ALLOWED_TEMPLATE_TYPES = new Set([
    PHONE_TEMPLATE_TYPE_GENERIC,
]);

export const ALLOWED_RENDERER_KEYS = new Set([
    'generic_table',
]);
