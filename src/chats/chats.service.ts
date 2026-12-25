import {
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import * as fs from 'fs';
import { In, Repository } from 'typeorm';
import { MAX_INT32 } from '../common/constants';
import { decryptBuffer, decryptText, parseDataEncryptionKey } from '../common/crypto';
import { toIso, toMessageView, toUserPublic } from '../common/mappers';
import { resolveUploadDir } from '../common/paths';
import {
  attachmentContentType,
  chatAttachmentPath,
  isValidAttachmentFilename,
} from '../common/uploads';
import {
  ChatSummaryView,
  ChatType,
  MessageView,
} from '../common/types';
import { ChatReadEntity } from '../entities/chat-read.entity';
import { EventParticipantEntity } from '../entities/event-participant.entity';
import { EventEntity } from '../entities/event.entity';
import { FriendshipEntity } from '../entities/friendship.entity';
import { MessageEntity } from '../entities/message.entity';

export const CHAT_FORBIDDEN_MESSAGE = 'Нет доступа к чату';
export const CHAT_NOT_FOUND_MESSAGE = 'Чат не найден';
export const CHAT_ID_PATTERN = /^(friend|event)-(\d+)$/;
export const MAX_MESSAGES_RETURNED = 500;

export interface ChatAccess {
  chatId: string;
  type: ChatType;
  roomId: number;
  /** id всех участников комнаты (для рассылки WS) */
  participantIds: number[];
  friendship?: FriendshipEntity;
  event?: EventEntity;
}

export interface ChatAttachmentFile {
  data: Buffer;
  contentType: string;
  filename: string;
}

/**
 * Владелец логики комнат чатов: разбор chatId вида 'friend-<id>' | 'event-<id>',
 * проверка доступа, список чатов, непрочитанные, отметка о прочтении и история сообщений.
 */
@Injectable()
export class ChatsService {
  private readonly dataKey: Buffer;

  constructor(
    @InjectRepository(FriendshipEntity) private readonly friendships: Repository<FriendshipEntity>,
    @InjectRepository(EventEntity) private readonly events: Repository<EventEntity>,
    @InjectRepository(EventParticipantEntity)
    private readonly participants: Repository<EventParticipantEntity>,
    @InjectRepository(MessageEntity) private readonly messages: Repository<MessageEntity>,
    @InjectRepository(ChatReadEntity) private readonly reads: Repository<ChatReadEntity>,
    private readonly config: ConfigService,
  ) {
    this.dataKey = parseDataEncryptionKey(config.get<string>('DATA_ENCRYPTION_KEY', ''));
  }

  /** Расшифровывает текст сообщения из БД (legacy plaintext возвращается как есть). */
  private decrypt(value: string): string {
    return decryptText(value, this.dataKey);
  }

  /**
   * Читает и расшифровывает вложение чата. Доступ проверяется по членству в комнате:
   * не-участник получает 403, анонимный запрос отсекается guard'ом (401).
   */
  async getAttachment(
    userId: number,
    chatId: string,
    filename: string,
    kind?: string,
  ): Promise<ChatAttachmentFile> {
    const access = await this.assertAccess(chatId, userId);
    if (!isValidAttachmentFilename(filename)) {
      throw new NotFoundException('Файл не найден');
    }
    const uploadDir = resolveUploadDir(this.config);
    const fullPath = chatAttachmentPath(uploadDir, access.chatId, filename);
    if (!fullPath) throw new NotFoundException('Файл не найден');

    let stored: Buffer;
    try {
      stored = await fs.promises.readFile(fullPath);
    } catch {
      throw new NotFoundException('Файл не найден');
    }

    let data: Buffer;
    try {
      data = decryptBuffer(stored, this.dataKey);
    } catch {
      throw new InternalServerErrorException(
        'Не удалось расшифровать файл: неверный ключ или повреждённые данные',
      );
    }

    return {
      data,
      contentType: attachmentContentType(filename, kind?.toLowerCase()),
      filename,
    };
  }

  /** Разбирает chatId; некорректный формат или id вне int32 → 404. */
  parseChatId(chatId: unknown): { type: ChatType; id: number } {
    if (typeof chatId !== 'string') throw new NotFoundException(CHAT_NOT_FOUND_MESSAGE);
    const match = CHAT_ID_PATTERN.exec(chatId);
    if (!match) throw new NotFoundException(CHAT_NOT_FOUND_MESSAGE);
    const id = Number(match[2]);
    if (!Number.isInteger(id) || id < 1 || id > MAX_INT32) {
      throw new NotFoundException(CHAT_NOT_FOUND_MESSAGE);
    }
    return { type: match[1] as ChatType, id };
  }

  /**
   * Проверяет доступ пользователя к комнате.
   * Нет комнаты/сущности → 404; нет доступа → 403 «Нет доступа к чату».
   */
  async assertAccess(chatId: string, userId: number): Promise<ChatAccess> {
    const { type, id } = this.parseChatId(chatId);
    const normalizedChatId = `${type}-${id}`;

    if (type === 'friend') {
      const friendship = await this.friendships.findOne({
        where: { id },
        relations: ['sender', 'receiver'],
      });
      if (!friendship) throw new NotFoundException(CHAT_NOT_FOUND_MESSAGE);
      const isParticipant = friendship.senderId === userId || friendship.receiverId === userId;
      if (friendship.status !== 'accepted' || !isParticipant) {
        throw new ForbiddenException(CHAT_FORBIDDEN_MESSAGE);
      }
      return {
        chatId: normalizedChatId,
        type,
        roomId: id,
        participantIds: [friendship.senderId, friendship.receiverId],
        friendship,
      };
    }

    const event = await this.events.findOne({ where: { id }, relations: ['participants'] });
    if (!event) throw new NotFoundException(CHAT_NOT_FOUND_MESSAGE);
    const participants = event.participants ?? [];
    if (!participants.some((p) => p.userId === userId)) {
      throw new ForbiddenException(CHAT_FORBIDDEN_MESSAGE);
    }
    return {
      chatId: normalizedChatId,
      type,
      roomId: id,
      participantIds: [...new Set(participants.map((p) => p.userId))],
      event,
    };
  }

  /**
   * Все доступные комнаты: принятые дружбы + события, где я участник.
   * Сортировка по updatedAt desc. Данные активности (последние сообщения, непрочитанные,
   * read-state) загружаются пакетно по всем комнатам, без запросов на каждую комнату.
   */
  async listSummaries(userId: number): Promise<ChatSummaryView[]> {
    const [friendships, myParticipations] = await Promise.all([
      this.friendships.find({
        where: [
          { senderId: userId, status: 'accepted' },
          { receiverId: userId, status: 'accepted' },
        ],
        relations: ['sender', 'receiver'],
      }),
      this.participants.find({ where: { userId } }),
    ]);

    const eventIds = [...new Set(myParticipations.map((p) => p.eventId))];
    const events =
      eventIds.length > 0 ? await this.events.find({ where: { id: In(eventIds) } }) : [];

    type FriendRoom = {
      chatId: string;
      type: 'friend';
      friendship: FriendshipEntity;
      other: FriendshipEntity['sender'];
    };
    type EventRoom = { chatId: string; type: 'event'; event: EventEntity };
    type Room = FriendRoom | EventRoom;

    const rooms: Room[] = [];
    for (const friendship of friendships) {
      const other = friendship.senderId === userId ? friendship.receiver : friendship.sender;
      if (!other) continue;
      rooms.push({ chatId: `friend-${friendship.id}`, type: 'friend', friendship, other });
    }
    for (const event of events) {
      rooms.push({ chatId: `event-${event.id}`, type: 'event', event });
    }
    if (rooms.length === 0) return [];

    const chatIds = rooms.map((room) => room.chatId);

    // 1) read-state всех комнат одним запросом + 2) максимальные id сообщений по комнатам
    const [readRows, maxIdRows] = await Promise.all([
      this.reads.find({ where: { userId, chatId: In(chatIds) } }),
      this.messages
        .createQueryBuilder('m')
        .select('m.chatId', 'chatId')
        .addSelect('MAX(m.id)', 'maxId')
        .where('m.chatId IN (:...chatIds)', { chatIds })
        .groupBy('m.chatId')
        .getRawMany<{ chatId: string; maxId: string | number }>(),
    ]);

    const lastReadByChat = new Map<string, number>();
    for (const row of readRows) lastReadByChat.set(row.chatId, Number(row.lastReadMessageId) || 0);

    const maxIdByChat = new Map<string, number>();
    for (const row of maxIdRows) {
      const maxId = Number(row.maxId);
      if (Number.isSafeInteger(maxId) && maxId > 0) maxIdByChat.set(row.chatId, maxId);
    }
    const lastMessageIds = [...maxIdByChat.values()];

    // 3) последние сообщения (с отправителями) + 4) счётчики непрочитанных по всем комнатам
    const [lastMessages, unreadRows] = await Promise.all([
      lastMessageIds.length > 0
        ? this.messages.find({ where: { id: In(lastMessageIds) }, relations: ['sender'] })
        : Promise.resolve([] as MessageEntity[]),
      this.messages
        .createQueryBuilder('m')
        .select('m.chatId', 'chatId')
        .addSelect('COUNT(*)', 'cnt')
        .where('m.chatId IN (:...chatIds)', { chatIds })
        .andWhere('m.senderId <> :userId', { userId })
        .andWhere(
          'm.id > COALESCE((SELECT r."lastReadMessageId" FROM "chat_reads" r WHERE r."userId" = :userId AND r."chatId" = m.chatId), 0)',
        )
        .groupBy('m.chatId')
        .getRawMany<{ chatId: string; cnt: string | number }>(),
    ]);

    const lastMessageByChat = new Map<string, MessageView>();
    for (const message of lastMessages) {
      lastMessageByChat.set(message.chatId, toMessageView(message, undefined, (value) => this.decrypt(value)));
    }
    const unreadByChat = new Map<string, number>();
    for (const row of unreadRows) unreadByChat.set(row.chatId, Number(row.cnt) || 0);

    const summaries: ChatSummaryView[] = rooms.map((room) => {
      const lastMessage = lastMessageByChat.get(room.chatId) ?? null;
      const unread = unreadByChat.get(room.chatId) ?? 0;
      if (room.type === 'friend') {
        const { friendship, other } = room;
        return {
          id: room.chatId,
          type: 'friend',
          title: other.name,
          friend: toUserPublic(other),
          lastMessage,
          unread,
          updatedAt: lastMessage ? lastMessage.createdAt : toIso(friendship.createdAt),
        };
      }
      const { event } = room;
      return {
        id: room.chatId,
        type: 'event',
        title: event.name,
        event: {
          id: Number(event.id),
          name: event.name,
          color: event.color,
          date: event.date,
          startTime: event.startTime,
          endTime: event.endTime,
          ownerId: Number(event.ownerId),
        },
        lastMessage,
        unread,
        updatedAt: lastMessage ? lastMessage.createdAt : toIso(event.createdAt),
      };
    });

    return summaries.sort((a, b) => {
      const byDate = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      if (byDate !== 0) return byDate;
      return b.id.localeCompare(a.id);
    });
  }

  /** Отмечает комнату прочитанной: lastReadMessageId = MAX(id) в комнате (0, если пусто). */
  async markRead(userId: number, chatId: string): Promise<{ ok: true; lastReadMessageId: number }> {
    const access = await this.assertAccess(chatId, userId);
    const raw = await this.messages
      .createQueryBuilder('message')
      .select('MAX(message.id)', 'max')
      .where('message.chatId = :chatId', { chatId: access.chatId })
      .getRawOne<{ max: string | number | null }>();
    const computedMax = Number(raw?.max ?? 0) || 0;
    const stored = await this.upsertReadState(userId, access.chatId, computedMax);
    return { ok: true, lastReadMessageId: stored };
  }

  /**
   * Атомарный upsert отметки о прочтении:
   * INSERT ... ON CONFLICT (userId, chatId) DO UPDATE SET lastReadMessageId = MAX(старое, новое).
   * Параллельные вызовы не конфликтуют и не откатывают lastReadMessageId назад.
   * Работает и на better-sqlite3, и на PostgreSQL.
   */
  private async upsertReadState(
    userId: number,
    chatId: string,
    lastReadMessageId: number,
  ): Promise<number> {
    const driverType = this.reads.manager.connection.options.type;
    if (driverType === 'postgres') {
      await this.reads.query(
        `INSERT INTO "chat_reads" ("userId", "chatId", "lastReadMessageId") VALUES ($1, $2, $3)
         ON CONFLICT ("userId", "chatId") DO UPDATE
         SET "lastReadMessageId" = GREATEST("chat_reads"."lastReadMessageId", EXCLUDED."lastReadMessageId"),
             "updatedAt" = now()`,
        [userId, chatId, lastReadMessageId],
      );
    } else {
      await this.reads.query(
        `INSERT INTO "chat_reads" ("userId", "chatId", "lastReadMessageId") VALUES (?, ?, ?)
         ON CONFLICT ("userId", "chatId") DO UPDATE
         SET "lastReadMessageId" = MAX("chat_reads"."lastReadMessageId", excluded."lastReadMessageId"),
             "updatedAt" = datetime('now')`,
        [userId, chatId, lastReadMessageId],
      );
    }
    const row = await this.reads.findOne({ where: { userId, chatId } });
    return Math.max(Number(row?.lastReadMessageId ?? 0) || 0, lastReadMessageId);
  }

  /** Последние 500 сообщений комнаты в порядке возрастания id. */
  async listMessages(userId: number, chatId: string): Promise<MessageView[]> {
    const access = await this.assertAccess(chatId, userId);
    const rows = await this.messages.find({
      where: { chatId: access.chatId },
      relations: ['sender'],
      order: { id: 'DESC' },
      take: MAX_MESSAGES_RETURNED,
    });
    return rows.reverse().map((message) => toMessageView(message, undefined, (value) => this.decrypt(value)));
  }
}
