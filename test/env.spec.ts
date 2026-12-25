import {
  ALLOWED_AVATAR_MIMES,
  EXTENSIONS_BY_FILETYPE,
  decodeOriginalName,
  extensionForMime,
  fileTypeFromMime,
  isAllowedAttachmentMime,
  isAllowedAvatarMime,
  isExtensionAllowedForType,
  safeExtension,
  sanitizeAttachmentName,
} from '../src/common/uploads';
import { isValidCalendarDate } from '../src/common/validators/is-calendar-date.validator';
import { validateEnv } from '../src/config/env.validation';

const STRONG_PROD_SECRET = 'a-very-long-production-secret-key-123';
const STRONG_DATA_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

describe('validateEnv', () => {
  it('подставляет значения по умолчанию в development', () => {
    const env = validateEnv({ NODE_ENV: 'development' });
    expect(env.PORT).toBe('6600');
    expect(env.CLIENT_ORIGIN).toBe('http://localhost:5173');
    expect(env.TRUST_PROXY).toBe('1');
    expect(env.JWT_EXPIRES_IN).toBe('30d');
    expect(env.DB_TYPE).toBe('sqlite');
    expect(env.DB_PATH).toBe('./data/calendar.sqlite');
    expect(env.DB_SYNCHRONIZE).toBe('true');
    expect(env.UPLOAD_DIR).toBe('./uploads');
    expect(env.POSTGRES_HOST).toBe('localhost');
    expect(env.POSTGRES_PORT).toBe('5432');
    expect(env.POSTGRES_USER).toBe('postgres');
    expect(env.POSTGRES_PASSWORD).toBe('');
    expect(env.POSTGRES_DB).toBe('calendar');
    expect(env.THROTTLE_TTL).toBe('60000');
    expect(env.THROTTLE_LIMIT).toBe('20');
    expect(env.WS_HEARTBEAT_INTERVAL_MS).toBe('30000');
    expect(env.WS_HEARTBEAT_TIMEOUT_MS).toBe('10000');
    expect(env.DATA_ENCRYPTION_KEY).toMatch(/^[0-9a-f]{64}$/);
    expect(env.DATA_ENCRYPTION_KEY_GENERATED).toBe('true');
  });

  it('без JWT_SECRET в не-production генерирует случайный секрет на запуск (не публичный dev-secret)', () => {
    const first = validateEnv({ NODE_ENV: 'development' });
    const second = validateEnv({ NODE_ENV: 'development' });
    expect(first.JWT_SECRET_GENERATED).toBe('true');
    expect(first.JWT_SECRET).toMatch(/^[0-9a-f]{64}$/);
    expect(first.JWT_SECRET).not.toBe('dev-secret-change-me');
    expect(first.JWT_SECRET).not.toBe(second.JWT_SECRET);
    expect(validateEnv({}).JWT_SECRET_GENERATED).toBe('true');
  });

  it('явно заданный JWT_SECRET в не-production используется как есть', () => {
    const env = validateEnv({ NODE_ENV: 'development', JWT_SECRET: 'my-local-secret' });
    expect(env.JWT_SECRET).toBe('my-local-secret');
    expect(env.JWT_SECRET_GENERATED).toBe('false');
    const explicitDev = validateEnv({ JWT_SECRET: 'dev-secret-change-me' });
    expect(explicitDev.JWT_SECRET).toBe('dev-secret-change-me');
    expect(explicitDev.JWT_SECRET_GENERATED).toBe('false');
  });

  it('в production падает без JWT_SECRET', () => {
    expect(() => validateEnv({ NODE_ENV: 'production' })).toThrow(/JWT_SECRET/);
    expect(() => validateEnv({ NODE_ENV: 'production', JWT_SECRET: '' })).toThrow(/JWT_SECRET/);
  });

  it('в production падает со слабым/коротким JWT_SECRET', () => {
    expect(() => validateEnv({ NODE_ENV: 'production', JWT_SECRET: 'dev-secret-change-me' })).toThrow(
      /JWT_SECRET/,
    );
    expect(() => validateEnv({ NODE_ENV: 'production', JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/);
    expect(() => validateEnv({ NODE_ENV: 'production', JWT_SECRET: 'secret' })).toThrow(/JWT_SECRET/);
  });

  it('в production принимает длинный не-default секрет', () => {
    const env = validateEnv({
      NODE_ENV: 'production',
      JWT_SECRET: STRONG_PROD_SECRET,
      DATA_ENCRYPTION_KEY: STRONG_DATA_KEY,
    });
    expect(env.JWT_SECRET).toBe(STRONG_PROD_SECRET);
    expect(env.JWT_SECRET_GENERATED).toBe('false');
    expect(env.DATA_ENCRYPTION_KEY).toBe(STRONG_DATA_KEY);
    expect(env.DATA_ENCRYPTION_KEY_GENERATED).toBe('false');
  });

  it('в production требует сильный DATA_ENCRYPTION_KEY (шифрование переписки)', () => {
    expect(() =>
      validateEnv({ NODE_ENV: 'production', JWT_SECRET: STRONG_PROD_SECRET }),
    ).toThrow(/DATA_ENCRYPTION_KEY/);
    for (const weak of ['', 'short', 'a'.repeat(64), '0'.repeat(64), 'x'.repeat(63)]) {
      expect(() =>
        validateEnv({
          NODE_ENV: 'production',
          JWT_SECRET: STRONG_PROD_SECRET,
          DATA_ENCRYPTION_KEY: weak,
        }),
      ).toThrow(/DATA_ENCRYPTION_KEY/);
    }
    // base64 32 байта и произвольная строка ≥ 32 символов допустимы
    const base64Key = Buffer.from(STRONG_DATA_KEY, 'hex').toString('base64');
    expect(
      validateEnv({
        NODE_ENV: 'production',
        JWT_SECRET: STRONG_PROD_SECRET,
        DATA_ENCRYPTION_KEY: base64Key,
      }).DATA_ENCRYPTION_KEY,
    ).toBe(base64Key);
    expect(() =>
      validateEnv({ DATA_ENCRYPTION_KEY: 'too-short' }),
    ).toThrow(/DATA_ENCRYPTION_KEY/);
  });

  it('NODE_ENV нормализуется к нижнему регистру', () => {
    expect(
      validateEnv({
        NODE_ENV: 'Production',
        JWT_SECRET: STRONG_PROD_SECRET,
        DATA_ENCRYPTION_KEY: STRONG_DATA_KEY,
      }).NODE_ENV,
    ).toBe('production');
    expect(() => validateEnv({ NODE_ENV: 'PRODUCTION' })).toThrow(/JWT_SECRET/);
    expect(validateEnv({ NODE_ENV: 'DEVELOPMENT' }).NODE_ENV).toBe('development');
    expect(validateEnv({ NODE_ENV: '  Test  ' }).NODE_ENV).toBe('test');
  });

  it('валидирует формат JWT_EXPIRES_IN на старте', () => {
    for (const value of ['30d', '12h', '15m', '45s', '500ms', '3600', '1w', '2y']) {
      expect(validateEnv({ JWT_EXPIRES_IN: value }).JWT_EXPIRES_IN).toBe(value);
    }
    expect(validateEnv({ JWT_EXPIRES_IN: '' }).JWT_EXPIRES_IN).toBe('30d');
    for (const bad of ['abc', '30days', '-1d', '1.5h', '0d', '0', '0ms', 'd', '1 d', '30 d']) {
      expect(() => validateEnv({ JWT_EXPIRES_IN: bad })).toThrow(/JWT_EXPIRES_IN/);
    }
  });

  it('TRUST_PROXY: по умолчанию 1 доверенный прокси, 0/false отключает', () => {
    expect(validateEnv({}).TRUST_PROXY).toBe('1');
    expect(validateEnv({ TRUST_PROXY: 'true' }).TRUST_PROXY).toBe('1');
    expect(validateEnv({ TRUST_PROXY: 'false' }).TRUST_PROXY).toBe('0');
    expect(validateEnv({ TRUST_PROXY: '0' }).TRUST_PROXY).toBe('0');
    expect(validateEnv({ TRUST_PROXY: 'off' }).TRUST_PROXY).toBe('0');
    expect(validateEnv({ TRUST_PROXY: '2' }).TRUST_PROXY).toBe('2');
    expect(validateEnv({ TRUST_PROXY: '10' }).TRUST_PROXY).toBe('10');
    for (const bad of ['abc', '11', '-1', '1.5', 'loopback']) {
      expect(() => validateEnv({ TRUST_PROXY: bad })).toThrow(/TRUST_PROXY/);
    }
  });

  it('валидирует WS heartbeat и прочие числовые параметры', () => {
    expect(validateEnv({ WS_HEARTBEAT_INTERVAL_MS: '0' }).WS_HEARTBEAT_INTERVAL_MS).toBe('0');
    expect(validateEnv({ WS_HEARTBEAT_INTERVAL_MS: '500', WS_HEARTBEAT_TIMEOUT_MS: '1500' })).toMatchObject({
      WS_HEARTBEAT_INTERVAL_MS: '500',
      WS_HEARTBEAT_TIMEOUT_MS: '1500',
    });
    expect(() => validateEnv({ WS_HEARTBEAT_INTERVAL_MS: 'abc' })).toThrow(/WS_HEARTBEAT_INTERVAL_MS/);
    expect(() => validateEnv({ WS_HEARTBEAT_TIMEOUT_MS: '10' })).toThrow(/WS_HEARTBEAT_TIMEOUT_MS/);
  });

  it('проверяет DB_TYPE, PORT, DB_SYNCHRONIZE', () => {
    expect(() => validateEnv({ DB_TYPE: 'mysql' })).toThrow(/DB_TYPE/);
    expect(validateEnv({ DB_TYPE: 'POSTGRES' }).DB_TYPE).toBe('postgres');
    expect(() => validateEnv({ PORT: 'abc' })).toThrow(/PORT/);
    expect(() => validateEnv({ PORT: '70000' })).toThrow(/PORT/);
    expect(validateEnv({ DB_SYNCHRONIZE: 'false' }).DB_SYNCHRONIZE).toBe('false');
    expect(() => validateEnv({ DB_SYNCHRONIZE: 'maybe' })).toThrow(/DB_SYNCHRONIZE/);
  });
});

describe('isValidCalendarDate', () => {
  it.each(['2026-01-01', '2024-02-29', '2026-12-31', '2000-02-29'])('принимает %s', (date) => {
    expect(isValidCalendarDate(date)).toBe(true);
  });

  it.each(['2026-02-29', '2026-02-31', '2026-13-01', '2026-00-10', '2026-1-1', '01-01-2026', '', 'abc'])(
    'отклоняет %s',
    (date) => {
      expect(isValidCalendarDate(date)).toBe(false);
    },
  );
});

describe('uploads helpers', () => {
  it('определяет FileType по mime', () => {
    expect(fileTypeFromMime('image/png')).toBe('image');
    expect(fileTypeFromMime('video/mp4')).toBe('video');
    expect(fileTypeFromMime('audio/mpeg')).toBe('audio');
    expect(fileTypeFromMime('application/pdf')).toBe('file');
    expect(fileTypeFromMime('application/octet-stream')).toBe('file');
  });

  it('разрешает mime по контракту', () => {
    for (const mime of ['image/jpeg', 'image/png', 'image/webp', 'image/gif']) {
      expect(isAllowedAvatarMime(mime)).toBe(true);
      expect(isAllowedAttachmentMime(mime)).toBe(true);
    }
    expect(isAllowedAvatarMime('image/svg+xml')).toBe(false);
    expect(isAllowedAttachmentMime('image/svg+xml')).toBe(false);
    expect(isAllowedAttachmentMime('text/html')).toBe(false);
    expect(isAllowedAttachmentMime('application/x-msdownload')).toBe(false);
    expect(isAllowedAttachmentMime('video/mp4')).toBe(true);
    expect(isAllowedAttachmentMime('audio/ogg')).toBe(true);
    expect(isAllowedAttachmentMime('application/pdf')).toBe(true);
    expect(isAllowedAttachmentMime('text/plain')).toBe(true);
    expect(isAllowedAttachmentMime('application/zip')).toBe(true);
    expect(isAllowedAttachmentMime('application/msword')).toBe(true);
    expect(
      isAllowedAttachmentMime(
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ),
    ).toBe(true);
  });

  it('extensionForMime: расширение всегда выводится из mime, originalname игнорируется', () => {
    expect(extensionForMime('image/jpeg')).toBe('jpg');
    expect(extensionForMime('image/png')).toBe('png');
    expect(extensionForMime('image/webp')).toBe('webp');
    expect(extensionForMime('image/gif')).toBe('gif');
    expect(extensionForMime('application/pdf')).toBe('pdf');
    expect(extensionForMime('text/plain')).toBe('txt');
    expect(extensionForMime('application/zip')).toBe('zip');
    expect(extensionForMime('application/x-zip-compressed')).toBe('zip');
    expect(extensionForMime('application/msword')).toBe('doc');
    expect(extensionForMime('application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe('docx');
    expect(extensionForMime('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')).toBe('xlsx');
    expect(extensionForMime('application/vnd.openxmlformats-officedocument.presentationml.presentation')).toBe('pptx');
    expect(extensionForMime('application/octet-stream')).toBe('bin');
    expect(extensionForMime('video/mp4')).toBe('mp4');
    expect(extensionForMime('video/webm')).toBe('webm');
    expect(extensionForMime('video/quicktime')).toBe('mov');
    expect(extensionForMime('video/x-matroska')).toBe('mkv');
    expect(extensionForMime('audio/mpeg')).toBe('mp3');
    expect(extensionForMime('audio/ogg')).toBe('ogg');
    expect(extensionForMime('audio/webm')).toBe('webm');
    expect(extensionForMime('audio/opus')).toBe('opus');
    expect(extensionForMime('IMAGE/PNG; charset=binary')).toBe('png');
    // экзотический video/* вне allowlist → bin
    expect(extensionForMime('video/x-flv')).toBe('bin');
  });

  it('safeExtension никогда не берёт расширение из originalname (никаких активных .shtml/.svgz/.xsl/.html/.svg/.js)', () => {
    expect(safeExtension('photo.PNG', 'image/png')).toBe('png');
    expect(safeExtension('archive.tar.gz', 'application/octet-stream')).toBe('bin');
    expect(safeExtension('noext', 'image/png')).toBe('png');
    expect(safeExtension(undefined, 'video/mp4')).toBe('mp4');
    expect(safeExtension('x.verylongextension', 'application/octet-stream')).toBe('bin');

    const activeNames = [
      'evil.shtml',
      'evil.svgz',
      'evil.xsl',
      'evil.html',
      'evil.htm',
      'evil.svg',
      'evil.js',
      'evil.mjs',
      'evil.phtml',
      'evil.xhtml',
      'EVIL.SHTML',
    ];
    const safeMimes = [
      'image/png',
      'text/plain',
      'application/pdf',
      'application/octet-stream',
      'video/mp4',
      'audio/mpeg',
    ];
    for (const name of activeNames) {
      for (const mime of safeMimes) {
        const ext = safeExtension(name, mime);
        expect(ext).toBe(extensionForMime(mime));
        expect(['shtml', 'svgz', 'xsl', 'html', 'htm', 'svg', 'js', 'mjs', 'phtml', 'xhtml']).not.toContain(ext);
      }
    }

    // Ни одно расширение из allowlist не является активным контентом
    const allAllowed = new Set(Object.values(EXTENSIONS_BY_FILETYPE).flat());
    for (const ext of ['html', 'htm', 'xhtml', 'svg', 'svgz', 'xsl', 'xslt', 'js', 'mjs', 'shtml', 'xml', 'php', 'phtml', 'swf']) {
      expect(allAllowed.has(ext)).toBe(false);
    }
  });

  it('каждый mime из разрешённых даёт расширение из allowlist своего FileType', () => {
    const mimes = [
      ...ALLOWED_AVATAR_MIMES,
      'video/mp4',
      'video/webm',
      'video/quicktime',
      'video/x-msvideo',
      'video/x-matroska',
      'video/mpeg',
      'video/ogg',
      'audio/mpeg',
      'audio/mp4',
      'audio/ogg',
      'audio/wav',
      'audio/webm',
      'audio/aac',
      'audio/flac',
      'application/pdf',
      'text/plain',
      'application/zip',
      'application/x-zip-compressed',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'application/octet-stream',
    ];
    for (const mime of mimes) {
      const ext = extensionForMime(mime);
      expect(EXTENSIONS_BY_FILETYPE[fileTypeFromMime(mime)]).toContain(ext);
      expect(isExtensionAllowedForType(`file.${ext}`, fileTypeFromMime(mime))).toBe(true);
    }
  });

  it('isExtensionAllowedForType проверяет соответствие расширения заявленному типу вложения', () => {
    expect(isExtensionAllowedForType('a.png', 'image')).toBe(true);
    expect(isExtensionAllowedForType('a.PNG', 'image')).toBe(true);
    expect(isExtensionAllowedForType('a.jpg', 'image')).toBe(true);
    expect(isExtensionAllowedForType('a.jpeg', 'image')).toBe(true);
    expect(isExtensionAllowedForType('a.webp', 'image')).toBe(true);
    expect(isExtensionAllowedForType('a.gif', 'image')).toBe(true);
    expect(isExtensionAllowedForType('a.png', 'file')).toBe(false);
    expect(isExtensionAllowedForType('a.pdf', 'file')).toBe(true);
    expect(isExtensionAllowedForType('a.pdf', 'image')).toBe(false);
    expect(isExtensionAllowedForType('a.txt', 'file')).toBe(true);
    expect(isExtensionAllowedForType('a.docx', 'file')).toBe(true);
    expect(isExtensionAllowedForType('a.mp4', 'video')).toBe(true);
    expect(isExtensionAllowedForType('a.mp4', 'audio')).toBe(false);
    expect(isExtensionAllowedForType('a.mp3', 'audio')).toBe(true);
    expect(isExtensionAllowedForType('a.mp3', 'video')).toBe(false);
    expect(isExtensionAllowedForType('a.webm', 'video')).toBe(true);
    expect(isExtensionAllowedForType('a.webm', 'audio')).toBe(true);
    expect(isExtensionAllowedForType('a.bin', 'file')).toBe(true);
    expect(isExtensionAllowedForType('a.html', 'file')).toBe(false);
    expect(isExtensionAllowedForType('a.svg', 'image')).toBe(false);
    expect(isExtensionAllowedForType('noext', 'file')).toBe(false);
    expect(isExtensionAllowedForType('trailing.', 'file')).toBe(false);
  });

  it('decodeOriginalName исправляет кириллицу, закодированную busboy как latin1', () => {
    const utf8 = 'привет мир.txt';
    const mojibake = Buffer.from(utf8, 'utf8').toString('latin1');
    expect(decodeOriginalName(mojibake)).toBe(utf8);
    expect(decodeOriginalName(utf8)).toBe(utf8);
    expect(decodeOriginalName('plain name.txt')).toBe('plain name.txt');
    expect(sanitizeAttachmentName(mojibake, 'text/plain')).toBe(utf8);
  });

  it('sanitizeAttachmentName: убирает NUL/управляющие символы и путь, ограничивает 255 символами', () => {
    expect(sanitizeAttachmentName('evil\u0000name.txt', 'text/plain')).toBe('evilname.txt');
    expect(sanitizeAttachmentName('C:\\fakepath\\photo.png', 'image/png')).toBe('photo.png');
    expect(sanitizeAttachmentName('/tmp/dir/doc.pdf', 'application/pdf')).toBe('doc.pdf');
    expect(sanitizeAttachmentName('   ', 'text/plain')).toBe('file.txt');
    expect(sanitizeAttachmentName('', 'application/pdf')).toBe('file.pdf');
    expect(sanitizeAttachmentName('.', 'text/plain')).toBe('file.txt');
    const longName = `${'a'.repeat(300)}.txt`;
    const sanitized = sanitizeAttachmentName(longName, 'text/plain');
    expect(sanitized.length).toBeLessThanOrEqual(255);
    expect(sanitized.endsWith('.txt')).toBe(true);
    expect(sanitizeAttachmentName('b'.repeat(300), 'image/png').length).toBe(255);
  });
});
