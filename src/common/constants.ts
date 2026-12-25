/** Максимальное значение int4 PostgreSQL (и безопасный предел для id в SQLite). */
export const MAX_INT32 = 2147483647;

/** Ограничение размера входящего WS-кадра (64 КБ). */
export const WS_MAX_PAYLOAD = 64 * 1024;

export const DEFAULT_WS_HEARTBEAT_INTERVAL_MS = 30000;
export const DEFAULT_WS_HEARTBEAT_TIMEOUT_MS = 10000;

/** Предел bcrypt для пароля в байтах UTF-8. */
export const BCRYPT_MAX_PASSWORD_BYTES = 72;
