import {
  DATA_FILE_MAGIC,
  DATA_TEXT_PREFIX,
  decryptBuffer,
  decryptText,
  encryptBuffer,
  encryptText,
  isEncryptedBuffer,
  isEncryptedText,
  parseDataEncryptionKey,
} from '../src/common/crypto';

const KEY_HEX = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const OTHER_KEY_HEX = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

describe('Шифрование данных приложения (AES-256-GCM)', () => {
  const key = parseDataEncryptionKey(KEY_HEX);
  const otherKey = parseDataEncryptionKey(OTHER_KEY_HEX);

  it('parseDataEncryptionKey принимает 64 hex, base64 32 байта и строку ≥ 32 символов', () => {
    expect(key).toHaveLength(32);
    expect(parseDataEncryptionKey(Buffer.from(KEY_HEX, 'hex').toString('base64'))).toEqual(key);
    const fromPassphrase = parseDataEncryptionKey('a'.repeat(40));
    expect(fromPassphrase).toHaveLength(32);
    expect(() => parseDataEncryptionKey('')).toThrow(/DATA_ENCRYPTION_KEY/);
    expect(() => parseDataEncryptionKey('short')).toThrow(/DATA_ENCRYPTION_KEY/);
  });

  it('текст: шифрует с уникальным IV, расшифровывает обратно, не хранит открытый текст', () => {
    const plain = 'Привет, это секретное сообщение чата! 🔒';
    const first = encryptText(plain, key);
    const second = encryptText(plain, key);
    expect(first.startsWith(DATA_TEXT_PREFIX)).toBe(true);
    expect(isEncryptedText(first)).toBe(true);
    expect(first).not.toContain('Привет');
    expect(first).not.toBe(second); // случайный IV
    expect(decryptText(first, key)).toBe(plain);
    expect(decryptText(second, key)).toBe(plain);
    expect(encryptText('', key)).toBe('');
  });

  it('текст: legacy-значения без префикса возвращаются как есть; чужим ключом не расшифровать', () => {
    expect(isEncryptedText('обычный старый текст')).toBe(false);
    expect(decryptText('обычный старый текст', key)).toBe('обычный старый текст');
    expect(decryptText('', key)).toBe('');
    const encrypted = encryptText('секрет', key);
    expect(() => decryptText(encrypted, otherKey)).toThrow(/расшифровать/);
    // повреждённый шифротекст
    expect(() => decryptText(`${encrypted}AAAA`, key)).toThrow(/расшифровать/);
    expect(() => decryptText(`${DATA_TEXT_PREFIX}bad`, key)).toThrow(/Повреждённый/);
  });

  it('файлы: шифрует буфер, расшифровывает обратно; legacy plaintext-буферы проходят без изменений', () => {
    const plain = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const encrypted = encryptBuffer(plain, key);
    expect(isEncryptedBuffer(encrypted)).toBe(true);
    expect(encrypted.subarray(0, DATA_FILE_MAGIC.length).equals(DATA_FILE_MAGIC)).toBe(true);
    expect(encrypted.length).toBe(plain.length + 36);
    expect(encrypted.subarray(36).equals(plain)).toBe(false);
    expect(decryptBuffer(encrypted, key).equals(plain)).toBe(true);

    const legacy = Buffer.from('старый открытый файл');
    expect(isEncryptedBuffer(legacy)).toBe(false);
    expect(decryptBuffer(legacy, key).equals(legacy)).toBe(true);

    expect(() => decryptBuffer(encrypted, otherKey)).toThrow(/расшифровать/);
    const tampered = Buffer.from(encrypted);
    tampered[tampered.length - 1] ^= 0xff;
    expect(() => decryptBuffer(tampered, key)).toThrow(/расшифровать/);
  });
});
