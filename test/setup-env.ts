import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Окружение для тестов (setupFiles): выполняется до импорта AppModule в каждом тестовом файле.
 * - SQLite в памяти (отдельная БД на файл теста)
 * - временная папка загрузок в os.tmpdir()
 * - высокие лимиты throttler, чтобы e2e не упирались в rate limit
 */
const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'povod-test-uploads-'));

process.env.NODE_ENV = 'test';
process.env.DB_TYPE = 'sqlite';
process.env.DB_PATH = ':memory:';
process.env.DB_SYNCHRONIZE = 'true';
process.env.JWT_SECRET = 'test-secret';
process.env.JWT_EXPIRES_IN = '1h';
process.env.DATA_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.UPLOAD_DIR = uploadDir;
process.env.CLIENT_ORIGIN = 'http://localhost:5173';
process.env.THROTTLE_TTL = '60000';
process.env.THROTTLE_LIMIT = '100000';
process.env.TRUST_PROXY = '1';
// Ускоренный heartbeat для e2e: клиенты ws автоматически отвечают pong, мёртвые закрываются за ~2 c
process.env.WS_HEARTBEAT_INTERVAL_MS = '500';
process.env.WS_HEARTBEAT_TIMEOUT_MS = '1500';
