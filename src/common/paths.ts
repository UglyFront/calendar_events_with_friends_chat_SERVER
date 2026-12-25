import * as fs from 'fs';
import * as path from 'path';
import { ConfigService } from '@nestjs/config';

/** Абсолютный путь относительно cwd (или без изменений, если путь уже абсолютный). */
export function resolveFromCwd(target: string): string {
  return path.isAbsolute(target) ? path.normalize(target) : path.resolve(process.cwd(), target);
}

/** Директория загрузок (UPLOAD_DIR), всегда абсолютная. */
export function resolveUploadDir(config: ConfigService): string {
  const raw = config.get<string>('UPLOAD_DIR', './uploads') || './uploads';
  return resolveFromCwd(raw);
}

export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

/**
 * Путь к файлу SQLite. Для ':memory:' и file:-URI возвращает null (создавать директории не нужно).
 */
export function resolveSqliteDatabasePath(dbPath: string): string | null {
  if (!dbPath || dbPath === ':memory:' || dbPath.startsWith('file:')) return null;
  return resolveFromCwd(dbPath);
}
