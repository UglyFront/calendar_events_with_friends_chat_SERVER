import {
  BadRequestException,
  ExecutionContext,
  HttpException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import multer from 'multer';
import { FileType } from './types';

export const STATIC_URL_PREFIX = '/static/';
export const AVATAR_MAX_SIZE = 5 * 1024 * 1024;
export const ATTACHMENT_MAX_SIZE = 20 * 1024 * 1024;
export const MAX_ATTACHMENT_NAME_LENGTH = 255;

export const ALLOWED_AVATAR_MIMES: readonly string[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
];

const ATTACHMENT_EXTRA_MIMES: readonly string[] = [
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

/** Разрешённые mime для вложений: изображения (без SVG), video/*, audio/* и документы из контракта. */
export function isAllowedAttachmentMime(mime: string | undefined): boolean {
  const value = (mime || '').toLowerCase();
  if (!value) return false;
  if (ALLOWED_AVATAR_MIMES.includes(value)) return true;
  if (value.startsWith('video/') || value.startsWith('audio/')) return true;
  return ATTACHMENT_EXTRA_MIMES.includes(value);
}

export function isAllowedAvatarMime(mime: string | undefined): boolean {
  return ALLOWED_AVATAR_MIMES.includes((mime || '').toLowerCase());
}

/** FileType по mime (image/video/audio/file). */
export function fileTypeFromMime(mime: string | undefined): FileType {
  const value = (mime || '').toLowerCase();
  if (value.startsWith('image/')) return 'image';
  if (value.startsWith('video/')) return 'video';
  if (value.startsWith('audio/')) return 'audio';
  return 'file';
}

/**
 * Строгий allowlist расширений, допустимых на диске и при отправке вложения
 * для каждого FileType. Расширение ВСЕГДА выводится из разрешённого mime:
 * originalname не влияет на имя файла на диске (никакие .html/.svg/.js/.shtml и т.п. не попадут).
 */
export const EXTENSIONS_BY_FILETYPE: Record<FileType, readonly string[]> = {
  image: ['jpg', 'jpeg', 'png', 'webp', 'gif'],
  video: ['mp4', 'webm', 'mov', 'avi', 'mkv', 'mpeg', 'mpg', 'm4v', '3gp', 'ogv', 'bin'],
  audio: ['mp3', 'wav', 'ogg', 'oga', 'webm', 'm4a', 'aac', 'opus', 'flac', 'weba', 'mid', 'midi', 'bin'],
  file: ['pdf', 'txt', 'zip', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'bin', 'rtf'],
};

/** Фиксированные безопасные расширения по mime-типу. */
const MIME_EXTENSION_MAP: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'application/zip': 'zip',
  'application/x-zip-compressed': 'zip',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/octet-stream': 'bin',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-msvideo': 'avi',
  'video/x-matroska': 'mkv',
  'video/mpeg': 'mpeg',
  'video/3gpp': '3gp',
  'video/ogg': 'ogv',
  'video/x-m4v': 'm4v',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/webm': 'webm',
  'audio/aac': 'aac',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/midi': 'mid',
  'audio/x-midi': 'mid',
};

/**
 * Безопасное расширение файла, выводимое ТОЛЬКО из mime-типа.
 * Неизвестный video/* или audio/* подтип допускается, только если его alnum-суффикс есть в allowlist;
 * иначе — 'bin'. Имя, присланное клиентом (originalname), никогда не используется.
 */
export function extensionForMime(mime: string | undefined): string {
  const normalized = (mime || '').toLowerCase().split(';')[0].trim();
  const fromMap = MIME_EXTENSION_MAP[normalized];
  if (fromMap) return fromMap;

  const fileType = fileTypeFromMime(normalized);
  if (fileType === 'video' || fileType === 'audio') {
    const slash = normalized.indexOf('/');
    const subtype = slash >= 0 ? normalized.slice(slash + 1) : '';
    const cleaned = subtype.replace(/^x-/, '').replace(/[^a-z0-9]/g, '').slice(0, 10);
    if (cleaned && EXTENSIONS_BY_FILETYPE[fileType].includes(cleaned)) return cleaned;
  }
  return 'bin';
}

/** Совместимая обёртка: originalname игнорируется, расширение всегда из mime. */
export function safeExtension(_originalName: string | undefined, mime: string | undefined): string {
  return extensionForMime(mime);
}

/** Проверяет, что расширение файла из url допустимо для заявленного FileType вложения. */
export function isExtensionAllowedForType(filename: string, type: FileType): boolean {
  if (typeof filename !== 'string') return false;
  const dot = filename.lastIndexOf('.');
  if (dot <= 0 || dot === filename.length - 1) return false;
  const ext = filename.slice(dot + 1).toLowerCase();
  return EXTENSIONS_BY_FILETYPE[type]?.includes(ext) ?? false;
}

/**
 * multer/busboy декодируют filename из Content-Disposition как latin1, из-за чего кириллица
 * превращается в mojibake. Если строка уже содержит не-latin1 символы — оставляем как есть,
 * иначе перекодируем байты latin1 → UTF-8 (при невалидном UTF-8 возвращаем исходную строку).
 */
export function decodeOriginalName(originalName: string): string {
  if (typeof originalName !== 'string' || originalName.length === 0) return '';
  if (/[^\u0000-\u00ff]/.test(originalName)) return originalName;
  const decoded = Buffer.from(originalName, 'latin1').toString('utf8');
  if (decoded.includes('\ufffd')) return originalName;
  return decoded;
}

/**
 * Имя вложения для ответа upload и последующей отправки: декодирует кириллицу, убирает
 * управляющие символы (включая NUL) и путь, гарантирует непустую строку длиной ≤ 255.
 */
export function sanitizeAttachmentName(originalName: unknown, mime: string | undefined): string {
  const fallbackExt = extensionForMime(mime);
  let name = typeof originalName === 'string' ? decodeOriginalName(originalName) : '';
  name = name.replace(/[\u0000-\u001f\u007f]/g, '');
  const slashIndex = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
  if (slashIndex >= 0) name = name.slice(slashIndex + 1);
  name = name.trim();
  if (!name || name === '.' || name === '..') return `file.${fallbackExt}`;
  if (name.length > MAX_ATTACHMENT_NAME_LENGTH) {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : '';
    const base = ext ? name.slice(0, dot) : name;
    name = `${base.slice(0, MAX_ATTACHMENT_NAME_LENGTH - ext.length)}${ext}`;
  }
  return name;
}

/**
 * Удаляет файл из uploadDir по url вида '/static/<filename>' (только непосредственные
 * файлы каталога, без обхода пути). Ошибки (файла нет и т.п.) игнорируются.
 */
export function removeStaticFile(uploadDir: string, url: string): void {
  if (typeof url !== 'string' || !url.startsWith(STATIC_URL_PREFIX)) return;
  const filename = url.slice(STATIC_URL_PREFIX.length);
  if (!filename || filename.includes('/') || filename.includes('\\') || filename.includes('..')) return;
  const dir = path.resolve(uploadDir);
  const fullPath = path.resolve(dir, filename);
  const relative = path.relative(dir, fullPath);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || relative.includes(path.sep)) {
    return;
  }
  try {
    fs.unlinkSync(fullPath);
  } catch {
    /* файла может не быть — игнорируем */
  }
}

const UPLOADED_FILES_KEY = '__povodUploadedFiles';

interface TrackedUpload {
  dir: string;
  name: string;
  path: string;
  stream?: fs.WriteStream;
}

function getTrackedFiles(req: unknown): TrackedUpload[] {
  const holder = req as Record<string, unknown>;
  const existing = holder[UPLOADED_FILES_KEY] as TrackedUpload[] | undefined;
  if (existing) return existing;
  const list: TrackedUpload[] = [];
  holder[UPLOADED_FILES_KEY] = list;
  return list;
}

function cleanupTrackedFiles(req: unknown): void {
  const holder = req as Record<string, unknown>;
  const list = holder[UPLOADED_FILES_KEY] as TrackedUpload[] | undefined;
  delete holder[UPLOADED_FILES_KEY];
  if (!Array.isArray(list)) return;
  for (const item of list) removeTrackedUpload(item);
}

/**
 * Удаляет частично/полностью записанный файл. На Windows открытый поток блокирует файл,
 * поэтому поток сначала уничтожается, а unlink повторяется до успеха (ENOENT — уже удалён).
 */
function removeTrackedUpload(item: TrackedUpload): void {
  const stream = item.stream;
  const streamWasOpen = !!stream && !stream.closed;
  if (streamWasOpen) {
    try {
      stream.destroy();
    } catch {
      /* ignore */
    }
  }
  const kick = (): void => {
    unlinkTracked(item, 0);
  };
  if (streamWasOpen && stream) {
    stream.once('close', kick);
    const fallback = setTimeout(kick, 40);
    fallback.unref?.();
  } else {
    kick();
  }
}

function unlinkTracked(item: TrackedUpload, attempt: number): void {
  fs.unlink(item.path, (error) => {
    if (!error) return;
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    if (attempt >= 40) return;
    const timer = setTimeout(() => unlinkTracked(item, attempt + 1), 25);
    timer.unref?.();
  });
}

function ensureDirSync(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

/**
 * Собственное дисковое хранилище для multer (вместо diskStorage): имя файла — randomUUID +
 * расширение из mime, а поток записи отслеживается, чтобы при битом multipart уничтожить его
 * и удалить частично записанный файл.
 */
function createTrackedDiskStorage(uploadDir: string): multer.StorageEngine {
  return {
    _handleFile(
      req: unknown,
      file: Express.Multer.File,
      callback: (error?: unknown, info?: Partial<Express.Multer.File>) => void,
    ): void {
      try {
        ensureDirSync(uploadDir);
      } catch (error) {
        callback(error);
        return;
      }
      const name = `${randomUUID()}.${extensionForMime(file.mimetype)}`;
      const finalPath = path.join(uploadDir, name);
      const tracker: TrackedUpload = { dir: uploadDir, name, path: finalPath };
      getTrackedFiles(req).push(tracker);

      const outStream = fs.createWriteStream(finalPath);
      tracker.stream = outStream;
      let completed = false;

      outStream.on('error', (error) => {
        if (completed) return;
        completed = true;
        callback(error);
      });
      outStream.on('finish', () => {
        if (completed) return;
        completed = true;
        callback(null, {
          destination: uploadDir,
          filename: name,
          path: finalPath,
          size: outStream.bytesWritten,
        });
      });
      // Битый multipart: поток файла оборвался с ошибкой/абортом — закрываем запись, файл удалит cleanup
      const abortWrite = (): void => {
        if (completed) return;
        try {
          outStream.destroy();
        } catch {
          /* ignore */
        }
      };
      file.stream.on('error', abortWrite);
      file.stream.on('aborted', abortWrite);
      file.stream.pipe(outStream);
    },
    _removeFile(
      _req: unknown,
      file: Express.Multer.File,
      callback: (error: Error | null) => void,
    ): void {
      const targetPath = file.path;
      if (!targetPath) {
        callback(null);
        return;
      }
      fs.unlink(targetPath, (error) => callback(error ?? null));
    },
  } as multer.StorageEngine;
}

function buildMulterOptions(
  uploadDir: string,
  maxSize: number,
  fileFilter: multer.Options['fileFilter'],
): multer.Options {
  return {
    storage: createTrackedDiskStorage(uploadDir),
    limits: { fileSize: maxSize, files: 1 },
    fileFilter,
  };
}

/** Настройки multer для аватара: поле avatar, только изображения, ≤ 5 МБ. */
export function buildAvatarMulterOptions(uploadDir: string): multer.Options {
  return buildMulterOptions(uploadDir, AVATAR_MAX_SIZE, (_req, file, callback) => {
    if (!isAllowedAvatarMime(file.mimetype)) {
      callback(
        new BadRequestException('Недопустимый тип файла. Разрешены только изображения JPEG, PNG, WebP и GIF'),
      );
      return;
    }
    callback(null, true);
  });
}

/** Настройки multer для вложений чата: поле file, ≤ 20 МБ. */
export function buildAttachmentMulterOptions(uploadDir: string): multer.Options {
  return buildMulterOptions(uploadDir, ATTACHMENT_MAX_SIZE, (_req, file, callback) => {
    if (!isAllowedAttachmentMime(file.mimetype)) {
      callback(new BadRequestException('Недопустимый тип файла'));
      return;
    }
    callback(null, true);
  });
}

export const UPLOAD_BROKEN_MESSAGE = 'Ошибка загрузки файла';

/**
 * Запускает multer.single(fieldName) и переводит ошибки в HTTP-исключения Nest:
 * - HttpException (например, недопустимый mime из fileFilter) — как есть;
 * - MulterError LIMIT_FILE_SIZE → 413 «Файл слишком большой»;
 * - прочие MulterError, ошибки busboy и любой битый multipart → 400 «Ошибка загрузки файла».
 * При любой ошибке частично записанные файлы удаляются.
 */
export function runMulterSingle(
  upload: ReturnType<typeof multer>,
  fieldName: string,
  context: ExecutionContext,
): Promise<void> {
  const http = context.switchToHttp();
  const request = http.getRequest();
  const response = http.getResponse();
  return new Promise<void>((resolve, reject) => {
    upload.single(fieldName)(request, response, (error: unknown) => {
      if (!error) {
        // Успех: файл остаётся на диске, список временных имён больше не нужен
        delete (request as Record<string, unknown>)[UPLOADED_FILES_KEY];
        resolve();
        return;
      }

      cleanupTrackedFiles(request);

      if (error instanceof HttpException) {
        reject(error);
        return;
      }
      if (error instanceof multer.MulterError) {
        if (error.code === 'LIMIT_FILE_SIZE') {
          reject(new PayloadTooLargeException('Файл слишком большой'));
          return;
        }
        if (error.code === 'LIMIT_UNEXPECTED_FILE') {
          reject(new BadRequestException('Неверное поле файла'));
          return;
        }
        reject(new BadRequestException(UPLOAD_BROKEN_MESSAGE));
        return;
      }
      // Ошибки busboy («Unexpected end of form», «Multipart: Boundary not found» и т.п.) → 400, не 500
      reject(new BadRequestException(UPLOAD_BROKEN_MESSAGE));
    });
  });
}
