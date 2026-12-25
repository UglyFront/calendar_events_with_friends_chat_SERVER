import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';

/**
 * Шифрование данных приложения «в покое» (at rest): сообщений чатов и вложений.
 *
 * - Текст сообщений: AES-256-GCM, формат `enc:v1:<iv>:<tag>:<ciphertext>` (base64url).
 * - Файлы вложений: AES-256-GCM, бинарный формат [MAGIC 8][IV 12][ciphertext][TAG 16]
 *   (тег в конце — так файл можно шифровать потоково при загрузке).
 * - Ключ: 32 байта из DATA_ENCRYPTION_KEY (64 hex-символа, base64 32 байта или
 *   произвольная строка ≥ 32 символов, из которой ключ выводится SHA-256).
 * - Старые незашифрованные данные читаются как есть (обратная совместимость).
 */

export const DATA_ENCRYPTION_KEY_ENV = 'DATA_ENCRYPTION_KEY';
export const DATA_TEXT_PREFIX = 'enc:v1:';
export const DATA_FILE_MAGIC = Buffer.from('POVODENC', 'ascii');
export const DATA_IV_LENGTH = 12;
export const DATA_TAG_LENGTH = 16;
export const DATA_FILE_OVERHEAD = DATA_FILE_MAGIC.length + DATA_IV_LENGTH + DATA_TAG_LENGTH;
export const DATA_KEY_MIN_CHARS = 32;

/** Публично известные/очевидно слабые значения ключа, недопустимые в production. */
export const WEAK_DATA_KEYS = new Set([
  'dev-data-encryption-key-change-me',
  'data-encryption-key-change-me',
  'change-me-change-me-change-me-change-me',
  '0'.repeat(64),
  '1'.repeat(64),
  'a'.repeat(64),
  'f'.repeat(64),
]);

/** Детерминированный dev-ключ (не для production: production требует явный DATA_ENCRYPTION_KEY). */
const DEV_DATA_KEY_SEED = 'povod-local-development-data-key-do-not-use-in-production';

export function devDataEncryptionKey(): Buffer {
  return createHash('sha256').update(DEV_DATA_KEY_SEED, 'utf8').digest();
}

/** Разбирает DATA_ENCRYPTION_KEY в 32-байтовый ключ AES-256. */
export function parseDataEncryptionKey(raw: unknown): Buffer {
  const value = String(raw ?? '').trim();
  if (!value) {
    throw new Error(
      'DATA_ENCRYPTION_KEY не задан. Укажите 64 hex-символа (node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))")',
    );
  }
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    return Buffer.from(value, 'hex');
  }
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(value)) {
    const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
    const decoded = Buffer.from(normalized, 'base64');
    if (decoded.length === 32) return decoded;
  }
  if (value.length >= DATA_KEY_MIN_CHARS) {
    return createHash('sha256').update(value, 'utf8').digest();
  }
  throw new Error(
    `DATA_ENCRYPTION_KEY слишком короткий: нужно минимум ${DATA_KEY_MIN_CHARS} символов (рекомендуется 64 hex-символа случайных байт)`,
  );
}

/** Проверка ключа для production: не пустой, не слабый, корректного формата. */
export function assertProductionDataEncryptionKey(raw: unknown): Buffer {
  const value = String(raw ?? '').trim();
  if (!value) {
    throw new Error(
      'DATA_ENCRYPTION_KEY must be set to a strong value in production (64 hex chars or base64 of 32 random bytes)',
    );
  }
  if (
    value.length < DATA_KEY_MIN_CHARS ||
    WEAK_DATA_KEYS.has(value.toLowerCase()) ||
    /^(.)\1+$/.test(value)
  ) {
    throw new Error(
      'DATA_ENCRYPTION_KEY must be a strong random value (at least 32 chars; 64 hex chars recommended) in production',
    );
  }
  try {
    return parseDataEncryptionKey(value);
  } catch (error) {
    throw new Error(
      `DATA_ENCRYPTION_KEY is invalid: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export function isEncryptedText(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(DATA_TEXT_PREFIX);
}

/** Шифрует текст сообщения. Пустая строка остаётся пустой. */
export function encryptText(plain: string, key: Buffer): string {
  if (!plain) return '';
  const iv = randomBytes(DATA_IV_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${DATA_TEXT_PREFIX}${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

/**
 * Расшифровывает текст сообщения. Значения без префикса (legacy) возвращаются как есть.
 * Повреждённый шифротекст/неверный ключ → ошибка.
 */
export function decryptText(value: string, key: Buffer): string {
  if (!value || !isEncryptedText(value)) return value;
  const parts = value.slice(DATA_TEXT_PREFIX.length).split(':');
  if (parts.length !== 3) throw new Error('Повреждённый шифротекст сообщения');
  const [ivPart, tagPart, dataPart] = parts;
  const iv = Buffer.from(ivPart, 'base64url');
  const tag = Buffer.from(tagPart, 'base64url');
  const data = Buffer.from(dataPart, 'base64url');
  if (iv.length !== DATA_IV_LENGTH || tag.length !== DATA_TAG_LENGTH) {
    throw new Error('Повреждённый шифротекст сообщения');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('Не удалось расшифровать сообщение: неверный ключ или повреждённые данные');
  }
}

/** Шифрует буфер файла: [MAGIC][IV][ciphertext][TAG]. */
export function encryptBuffer(plain: Buffer, key: Buffer): Buffer {
  const iv = randomBytes(DATA_IV_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([DATA_FILE_MAGIC, iv, encrypted, tag]);
}

export function isEncryptedBuffer(data: Buffer): boolean {
  return (
    data.length >= DATA_FILE_OVERHEAD &&
    data.subarray(0, DATA_FILE_MAGIC.length).equals(DATA_FILE_MAGIC)
  );
}

/** Расшифровывает буфер файла; старые незашифрованные файлы (без MAGIC) возвращаются как есть. */
export function decryptBuffer(data: Buffer, key: Buffer): Buffer {
  if (!isEncryptedBuffer(data)) return data;
  const ivStart = DATA_FILE_MAGIC.length;
  const iv = data.subarray(ivStart, ivStart + DATA_IV_LENGTH);
  const cipherStart = ivStart + DATA_IV_LENGTH;
  const tagStart = data.length - DATA_TAG_LENGTH;
  if (tagStart < cipherStart) {
    throw new Error('Повреждённый зашифрованный файл');
  }
  const encrypted = data.subarray(cipherStart, tagStart);
  const tag = data.subarray(tagStart);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]);
  } catch {
    throw new Error('Не удалось расшифровать файл: неверный ключ или повреждённые данные');
  }
}
