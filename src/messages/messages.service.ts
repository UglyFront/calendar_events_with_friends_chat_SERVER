import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import * as fs from 'fs';
import { Repository } from 'typeorm';
import { resolveUploadDir } from '../common/paths';
import { toMessageView } from '../common/mappers';
import { decryptText, encryptText, parseDataEncryptionKey } from '../common/crypto';
import {
  ATTACHMENT_URL_PATTERN,
  chatAttachmentPath,
  isExtensionAllowedForType,
} from '../common/uploads';
import {
  FILE_TYPES,
  FileType,
  MessageView,
  SendMessageInput,
} from '../common/types';
import { containsNul } from '../common/validators/no-nul.validator';
import { ChatsService } from '../chats/chats.service';
import { MessageEntity } from '../entities/message.entity';
import { UserEntity } from '../entities/user.entity';
import { MAX_ATTACHMENT_NAME_LENGTH, MAX_MESSAGE_TEXT_LENGTH } from './dto/send-message.dto';

export interface SendMessageResult {
  message: MessageView;
  participantIds: number[];
}

interface ValidatedAttachment {
  url: string;
  type: FileType;
  name: string;
}

/**
 * Единая логика отправки сообщений (используется и REST-контроллером, и WebSocket).
 * Валидирует payload, проверяет доступ к комнате, сохраняет сообщение и возвращает MessageView.
 */
@Injectable()
export class MessagesService {
  private readonly dataKey: Buffer;

  constructor(
    @InjectRepository(MessageEntity) private readonly messages: Repository<MessageEntity>,
    @InjectRepository(UserEntity) private readonly users: Repository<UserEntity>,
    private readonly chatsService: ChatsService,
    private readonly config: ConfigService,
  ) {
    this.dataKey = parseDataEncryptionKey(config.get<string>('DATA_ENCRYPTION_KEY', ''));
  }

  async send(userId: number, chatId: unknown, input: SendMessageInput): Promise<SendMessageResult> {
    const access = await this.chatsService.assertAccess(
      typeof chatId === 'string' ? chatId : '',
      userId,
    );
    const payload = this.validatePayload(input, access.chatId);

    const sender = await this.users.findOne({ where: { id: userId } });
    if (!sender) throw new UnauthorizedException('Пользователь не найден');

    const entity = this.messages.create({
      chatId: access.chatId,
      senderId: userId,
      // Текст сообщения хранится в БД только в зашифрованном виде (AES-256-GCM)
      text: payload.text ? encryptText(payload.text, this.dataKey) : '',
      fileUrl: payload.attachment?.url ?? '',
      fileType: payload.attachment?.type ?? '',
      fileName: payload.attachment?.name ?? '',
    });
    const saved = await this.messages.save(entity);
    const stored = await this.messages.findOne({
      where: { id: saved.id },
      relations: ['sender'],
    });
    const message = toMessageView(stored ?? saved, sender, (value) =>
      decryptText(value, this.dataKey),
    );
    return { message, participantIds: access.participantIds };
  }

  /**
   * Проверка текста/вложения по контракту:
   * непустой trimmed-текст (≤ 4000) или валидное вложение (url /api/chats/<chatId>/attachments/<file>,
   * файл существует в каталоге ЭТОГО чата, type ∈ FileType, name 1..255).
   */
  validatePayload(
    input: SendMessageInput,
    chatId = '',
  ): { text: string; attachment?: ValidatedAttachment } {
    const raw = (input && typeof input === 'object' ? input : {}) as SendMessageInput;

    if (raw.text !== undefined && raw.text !== null && typeof raw.text !== 'string') {
      throw new BadRequestException('Текст сообщения должен быть строкой');
    }
    const text = typeof raw.text === 'string' ? raw.text.trim() : '';
    if (containsNul(text)) {
      throw new BadRequestException('Текст сообщения содержит недопустимые символы');
    }
    if (text.length > MAX_MESSAGE_TEXT_LENGTH) {
      throw new BadRequestException('Текст сообщения не должен превышать 4000 символов');
    }

    let attachment: ValidatedAttachment | undefined;
    if (raw.attachment !== undefined && raw.attachment !== null) {
      attachment = this.validateAttachment(raw.attachment, chatId);
    }

    if (!text && !attachment) {
      throw new BadRequestException('Сообщение не может быть пустым');
    }

    return { text, attachment };
  }

  private validateAttachment(raw: unknown, chatId: string): ValidatedAttachment {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new BadRequestException('Некорректное вложение');
    }
    const candidate = raw as Record<string, unknown>;

    if (typeof candidate.url !== 'string') {
      throw new BadRequestException('Некорректная ссылка на файл');
    }
    const match = ATTACHMENT_URL_PATTERN.exec(candidate.url);
    if (!match) throw new BadRequestException('Некорректная ссылка на файл');
    const [, urlChatId, filename] = match;
    // Вложение должно принадлежать именно этой комнате (нельзя переиспользовать файл из чужого чата)
    if (!chatId || urlChatId !== chatId) {
      throw new BadRequestException('Вложение относится к другому чату');
    }
    if (filename === '.' || filename.includes('..') || !this.uploadedChatFileExists(chatId, filename)) {
      throw new BadRequestException('Файл не найден');
    }

    if (typeof candidate.type !== 'string' || !FILE_TYPES.includes(candidate.type as FileType)) {
      throw new BadRequestException('Некорректный тип файла');
    }

    // Тип вложения должен соответствовать реальному расширению файла на диске
    // (расширение при загрузке выводится из mime, поэтому подменить тип нельзя).
    if (!isExtensionAllowedForType(filename, candidate.type as FileType)) {
      throw new BadRequestException('Тип файла не соответствует вложению');
    }

    if (
      typeof candidate.name !== 'string' ||
      containsNul(candidate.name) ||
      candidate.name.trim().length === 0 ||
      candidate.name.length > MAX_ATTACHMENT_NAME_LENGTH
    ) {
      throw new BadRequestException('Некорректное имя файла');
    }

    return {
      url: candidate.url,
      type: candidate.type as FileType,
      name: candidate.name,
    };
  }

  /** Файл должен лежать в каталоге вложений именно этого чата (без путей/обхода каталога). */
  private uploadedChatFileExists(chatId: string, filename: string): boolean {
    const uploadDir = resolveUploadDir(this.config);
    const fullPath = chatAttachmentPath(uploadDir, chatId, filename);
    if (!fullPath) return false;
    try {
      return fs.statSync(fullPath).isFile();
    } catch {
      return false;
    }
  }
}
