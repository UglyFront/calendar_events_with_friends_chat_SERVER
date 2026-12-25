import { randomBytes } from 'crypto';
import {
  DEFAULT_WS_HEARTBEAT_INTERVAL_MS,
  DEFAULT_WS_HEARTBEAT_TIMEOUT_MS,
} from '../common/constants';
import {
  assertProductionDataEncryptionKey,
  DATA_ENCRYPTION_KEY_ENV,
  devDataEncryptionKey,
  parseDataEncryptionKey,
} from '../common/crypto';

/**
 * Валидация и нормализация переменных окружения на старте приложения.
 * Вызывается из ConfigModule.forRoot({ validate }).
 */

/** Публично известные/слабые секреты, недопустимые в production. */
const WEAK_SECRETS = new Set([
  'dev-secret-change-me',
  'change-me',
  'changeme',
  'secret',
  'jwt-secret',
  'test-secret',
  'password',
  '123456',
  '12345678',
]);

/** Формат JWT_EXPIRES_IN: целое число + необязательная единица (ms|s|m|h|d|w|y), например "30d", "12h", "3600". */
export const JWT_EXPIRES_IN_PATTERN = /^\d+(ms|s|m|h|d|w|y)?$/;

function parseIntStrict(value: unknown, fallback: number, name: string, min: number, max: number): number {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const raw = String(value).trim();
  if (!/^-?\d+$/.test(raw)) throw new Error(`${name} must be an integer, got "${raw}"`);
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be between ${min} and ${max}, got "${raw}"`);
  }
  return parsed;
}

function parseBoolStrict(value: unknown, fallback: boolean, name: string): boolean {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const raw = String(value).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(raw)) return true;
  if (['false', '0', 'no', 'off'].includes(raw)) return false;
  throw new Error(`${name} must be a boolean (true/false), got "${String(value)}"`);
}

/**
 * TRUST_PROXY (для Express 'trust proxy'):
 * число доверенных прокси-хопов (0–10; по умолчанию 1 — один nginx),
 * true → 1, false/0 → выключено (0).
 */
export function parseTrustProxy(value: unknown): number {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return 1;
  if (['false', '0', 'off', 'no'].includes(raw)) return 0;
  if (['true', 'on', 'yes'].includes(raw)) return 1;
  if (/^\d+$/.test(raw)) {
    const hops = Number(raw);
    if (hops >= 0 && hops <= 10) return hops;
  }
  throw new Error(`TRUST_PROXY must be a number of trusted proxy hops (0-10) or true/false, got "${String(value)}"`);
}

export function validateEnv(raw: Record<string, unknown>): Record<string, string> {
  const env: Record<string, unknown> = { ...raw };

  // NODE_ENV нормализуем к нижнему регистру ("Production" === "production")
  const nodeEnv = (String(env.NODE_ENV ?? '').trim() || 'development').toLowerCase();
  env.NODE_ENV = nodeEnv;

  env.PORT = String(parseIntStrict(env.PORT, 6600, 'PORT', 1, 65535));
  env.CLIENT_ORIGIN = String(env.CLIENT_ORIGIN ?? '').trim() || 'http://localhost:5173';
  env.TRUST_PROXY = String(parseTrustProxy(env.TRUST_PROXY));

  const secret = String(env.JWT_SECRET ?? '').trim();
  if (nodeEnv === 'production') {
    if (secret.length < 16 || WEAK_SECRETS.has(secret.toLowerCase())) {
      throw new Error('JWT_SECRET must be set to a strong value (at least 16 characters, not a default/dev secret) when NODE_ENV=production');
    }
    env.JWT_SECRET = secret;
    env.JWT_SECRET_GENERATED = 'false';
  } else if (secret) {
    // Явно заданный секрет (например, из локального .env) используем как есть
    env.JWT_SECRET = secret;
    env.JWT_SECRET_GENERATED = 'false';
  } else {
    // Без публично известного dev-секрета: генерируем случайный на этот запуск
    env.JWT_SECRET = randomBytes(32).toString('hex');
    env.JWT_SECRET_GENERATED = 'true';
  }

  // Ключ шифрования переписки и вложений (AES-256-GCM).
  // production: обязателен сильный ключ; development/test без ключа — детерминированный dev-ключ.
  const dataKeyRaw = String(env.DATA_ENCRYPTION_KEY ?? '').trim();
  if (nodeEnv === 'production') {
    assertProductionDataEncryptionKey(dataKeyRaw);
    env.DATA_ENCRYPTION_KEY = dataKeyRaw;
    env.DATA_ENCRYPTION_KEY_GENERATED = 'false';
  } else if (dataKeyRaw) {
    parseDataEncryptionKey(dataKeyRaw);
    env.DATA_ENCRYPTION_KEY = dataKeyRaw;
    env.DATA_ENCRYPTION_KEY_GENERATED = 'false';
  } else {
    env[DATA_ENCRYPTION_KEY_ENV] = devDataEncryptionKey().toString('hex');
    env.DATA_ENCRYPTION_KEY_GENERATED = 'true';
  }

  const expiresInRaw = String(env.JWT_EXPIRES_IN ?? '').trim();
  const expiresIn = expiresInRaw || '30d';
  if (!JWT_EXPIRES_IN_PATTERN.test(expiresIn) || !/[1-9]/.test(expiresIn)) {
    throw new Error(
      `JWT_EXPIRES_IN must match /^\\d+(ms|s|m|h|d|w|y)?$/ with a positive value (e.g. "30d", "12h", "3600"), got "${expiresInRaw}"`,
    );
  }
  env.JWT_EXPIRES_IN = expiresIn;

  const dbType = String(env.DB_TYPE ?? '').trim().toLowerCase() || 'sqlite';
  if (dbType !== 'sqlite' && dbType !== 'postgres') {
    throw new Error(`DB_TYPE must be "sqlite" or "postgres", got "${dbType}"`);
  }
  env.DB_TYPE = dbType;
  env.DB_PATH = String(env.DB_PATH ?? '').trim() || './data/calendar.sqlite';
  env.DB_SYNCHRONIZE = parseBoolStrict(env.DB_SYNCHRONIZE, true, 'DB_SYNCHRONIZE') ? 'true' : 'false';

  env.UPLOAD_DIR = String(env.UPLOAD_DIR ?? '').trim() || './uploads';

  env.POSTGRES_HOST = String(env.POSTGRES_HOST ?? '').trim() || 'localhost';
  env.POSTGRES_PORT = String(parseIntStrict(env.POSTGRES_PORT, 5432, 'POSTGRES_PORT', 1, 65535));
  env.POSTGRES_USER = String(env.POSTGRES_USER ?? '').trim() || 'postgres';
  env.POSTGRES_PASSWORD = env.POSTGRES_PASSWORD === undefined ? '' : String(env.POSTGRES_PASSWORD);
  env.POSTGRES_DB = String(env.POSTGRES_DB ?? '').trim() || 'calendar';

  env.THROTTLE_TTL = String(parseIntStrict(env.THROTTLE_TTL, 60000, 'THROTTLE_TTL', 1000, 86_400_000));
  env.THROTTLE_LIMIT = String(parseIntStrict(env.THROTTLE_LIMIT, 20, 'THROTTLE_LIMIT', 1, 1_000_000));

  // WebSocket heartbeat: интервал серверных ping (0 — отключить) и таймаут ожидания pong
  env.WS_HEARTBEAT_INTERVAL_MS = String(
    parseIntStrict(env.WS_HEARTBEAT_INTERVAL_MS, DEFAULT_WS_HEARTBEAT_INTERVAL_MS, 'WS_HEARTBEAT_INTERVAL_MS', 0, 3_600_000),
  );
  env.WS_HEARTBEAT_TIMEOUT_MS = String(
    parseIntStrict(env.WS_HEARTBEAT_TIMEOUT_MS, DEFAULT_WS_HEARTBEAT_TIMEOUT_MS, 'WS_HEARTBEAT_TIMEOUT_MS', 50, 600_000),
  );

  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    normalized[key] = value === undefined || value === null ? '' : String(value);
  }
  return normalized;
}
