import {
  forwardRef,
  HttpException,
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { IncomingMessage, Server as HttpServer } from 'http';
import { RawData, WebSocket, WebSocketServer } from 'ws';
import { ChatsService } from '../chats/chats.service';
import {
  DEFAULT_WS_HEARTBEAT_INTERVAL_MS,
  DEFAULT_WS_HEARTBEAT_TIMEOUT_MS,
  MAX_INT32,
  WS_MAX_PAYLOAD,
} from '../common/constants';
import { MessageView, UserStatus } from '../common/types';
import { UserEntity } from '../entities/user.entity';
import { FriendsService } from '../friends/friends.service';
import { MessagesService } from '../messages/messages.service';
import { UsersService } from '../users/users.service';

interface SocketUser {
  id: number;
  name: string;
}

const WS_PATH = '/ws';
const WS_UNAUTHORIZED_CLOSE_CODE = 4401;
const WS_GOING_AWAY_CLOSE_CODE = 1001;

/**
 * WebSocket-хаб на пути /ws?token=<jwt> (тот же HTTP-сервер и порт, что и REST).
 *
 * Входящие:  message:send, typing, ping
 * Исходящие: ready, message:new, typing, presence, error, pong
 *
 * Безопасность и устойчивость:
 * - все обработчики сокета ('error', 'close', 'message', 'pong') вешаются СИНХРОННО в момент
 *   подключения, до любых await — битый/слишком большой кадр или ECONNRESET не роняют процесс;
 * - maxPayload 64 КБ на кадр;
 * - присутствие (Online/Offline) обновляется через очередь на пользователя: статус в БД и
 *   presence-рассылка всегда соответствуют фактическому числу активных сокетов;
 * - серверный heartbeat (ping/pong) закрывает мёртвые соединения.
 *
 * init(server) идемпотентен и вызывается после того, как HTTP-сервер начал слушать
 * (bootstrap.ts подписывается на событие 'listening' в configureApp, main.ts дополнительно
 * вызывает init после await app.listen(port)). Повторный вызов безопасен.
 */
@Injectable()
export class RealtimeService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(RealtimeService.name);
  private wss: WebSocketServer | null = null;
  private shuttingDown = false;
  private readonly socketsByUser = new Map<number, Set<WebSocket>>();
  private readonly userBySocket = new Map<WebSocket, SocketUser>();

  /** Очередь обновлений presence на пользователя (сериализует connect/disconnect-гонки). */
  private readonly presenceQueues = new Map<number, Promise<void>>();
  /** Последний статус, объявленный друзьям и записанный в БД (изначально все Offline). */
  private readonly announcedStatus = new Map<number, UserStatus>();

  /** Heartbeat: периодический ping + дедлайн на pong для каждого сокета. */
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private heartbeatIntervalMs = DEFAULT_WS_HEARTBEAT_INTERVAL_MS;
  private heartbeatTimeoutMs = DEFAULT_WS_HEARTBEAT_TIMEOUT_MS;
  private readonly pingDeadlines = new Map<WebSocket, NodeJS.Timeout>();

  constructor(
    private readonly config: ConfigService,
    private readonly jwtService: JwtService,
    private readonly usersService: UsersService,
    private readonly friendsService: FriendsService,
    private readonly chatsService: ChatsService,
    @Inject(forwardRef(() => MessagesService))
    private readonly messagesService: MessagesService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    // После рестарта сервера все пользователи считаются Offline.
    try {
      await this.usersService.resetAllStatuses();
    } catch (error) {
      this.logger.error(`Не удалось сбросить статусы пользователей: ${this.errorText(error)}`);
    }
  }

  /** Идемпотентно создаёт WebSocketServer на переданном HTTP-сервере. */
  init(server: HttpServer): void {
    if (this.wss) return;
    this.shuttingDown = false;
    this.wss = new WebSocketServer({ server, path: WS_PATH, maxPayload: WS_MAX_PAYLOAD });
    this.wss.on('connection', (socket: WebSocket, request: IncomingMessage) => {
      this.onConnection(socket, request);
    });
    this.wss.on('error', (error) => {
      this.logger.error(`Ошибка WebSocket-сервера: ${this.errorText(error)}`);
    });
    this.startHeartbeat();
  }

  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true;
    this.stopHeartbeat();

    const wss = this.wss;
    this.wss = null;
    if (wss) {
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {
          /* ignore */
        }
      }
      await new Promise<void>((resolve) => {
        try {
          wss.close(() => resolve());
        } catch {
          resolve();
        }
      });
    }
    this.socketsByUser.clear();
    this.userBySocket.clear();
    this.presenceQueues.clear();
    this.announcedStatus.clear();
    try {
      await this.usersService.resetAllStatuses();
    } catch (error) {
      this.logger.error(`Не удалось сбросить статусы при остановке: ${this.errorText(error)}`);
    }
  }

  // ---------------------------------------------------------------------------
  // Подключение / отключение
  // ---------------------------------------------------------------------------

  /**
   * Синхронная часть подключения: подписка на события сокета до любых await.
   * Без синхронного 'error' любая ошибка парсинга кадра (ws эмитит 'error' на сокете)
   * стала бы unhandled 'error' и уронила процесс.
   */
  private onConnection(socket: WebSocket, request: IncomingMessage): void {
    socket.on('error', (error) => {
      this.logger.warn(`Ошибка WebSocket-соединения: ${this.errorText(error)}`);
      this.handleSocketClosed(socket);
    });
    socket.on('close', () => {
      this.handleSocketClosed(socket);
    });
    socket.on('pong', () => {
      this.clearPingDeadline(socket);
    });
    socket.on('message', (raw: RawData) => {
      // Сообщения до завершения авторизации игнорируем
      if (!this.userBySocket.has(socket)) return;
      void this.handleMessage(socket, raw);
    });

    void this.authenticateAndRegister(socket, request).catch((error) => {
      this.logger.error(`Ошибка WS-подключения: ${this.errorText(error)}`);
      this.safeClose(socket, 1011, 'Internal error');
    });
  }

  private async authenticateAndRegister(socket: WebSocket, request: IncomingMessage): Promise<void> {
    if (this.shuttingDown || !this.wss) {
      this.reject(socket, WS_GOING_AWAY_CLOSE_CODE, 'Server shutting down');
      return;
    }

    const token = this.extractToken(request?.url);
    if (!token) {
      this.reject(socket);
      return;
    }

    let userId: number;
    try {
      const payload = this.jwtService.verify<{ sub?: unknown; login?: unknown }>(token);
      userId = Number(payload?.sub);
      if (
        !Number.isInteger(userId) ||
        userId <= 0 ||
        userId > MAX_INT32 ||
        typeof payload?.login !== 'string'
      ) {
        throw new Error('invalid token payload');
      }
    } catch {
      this.reject(socket);
      return;
    }

    let user: UserEntity;
    try {
      user = await this.usersService.findById(userId);
    } catch {
      this.reject(socket);
      return;
    }

    if (this.shuttingDown || !this.wss) {
      this.reject(socket, WS_GOING_AWAY_CLOSE_CODE, 'Server shutting down');
      return;
    }
    // Сокет мог закрыться (или получить ошибку), пока мы проверяли токен и читали пользователя
    if (socket.readyState !== WebSocket.OPEN) return;

    let sockets = this.socketsByUser.get(userId);
    const isFirstSocket = !sockets || sockets.size === 0;
    if (!sockets) {
      sockets = new Set<WebSocket>();
      this.socketsByUser.set(userId, sockets);
    }
    sockets.add(socket);
    this.userBySocket.set(socket, { id: user.id, name: user.name });

    if (isFirstSocket) {
      // Сериализованное обновление presence; ждём его, чтобы статус в БД был актуален к ready
      await this.enqueuePresenceSync(userId);
    }

    if (socket.readyState !== WebSocket.OPEN) return;
    this.send(socket, { type: 'ready', user: { id: user.id, name: user.name } });
  }

  /**
   * Синхронная очистка при закрытии/ошибке сокета.
   * Идемпотентна: для неавторизованных или уже обработанных сокетов ничего не делает.
   */
  private handleSocketClosed(socket: WebSocket): void {
    this.clearPingDeadline(socket);
    const info = this.userBySocket.get(socket);
    if (!info) return;
    this.userBySocket.delete(socket);

    const sockets = this.socketsByUser.get(info.id);
    if (sockets) {
      sockets.delete(socket);
      if (sockets.size === 0) this.socketsByUser.delete(info.id);
    }

    const remaining = this.socketsByUser.get(info.id);
    if (remaining && remaining.size > 0) return;
    if (this.shuttingDown || !this.wss) return;

    // Ушёл последний сокет — Offline через ту же очередь, что и Online
    this.enqueuePresenceSync(info.id);
  }

  /** Закрывает соединение (по умолчанию 4401), не регистрируя сокет. */
  private reject(socket: WebSocket, code: number = WS_UNAUTHORIZED_CLOSE_CODE, reason = 'Unauthorized'): void {
    this.safeClose(socket, code, reason);
  }

  private safeClose(socket: WebSocket, code: number, reason: string): void {
    try {
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
        socket.close(code, reason);
      } else if (socket.readyState !== WebSocket.CLOSED) {
        socket.terminate();
      }
    } catch {
      try {
        socket.terminate();
      } catch {
        /* ignore */
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Presence: сериализованная очередь обновлений на пользователя
  // ---------------------------------------------------------------------------

  private enqueuePresenceSync(userId: number): Promise<void> {
    const previous = this.presenceQueues.get(userId) ?? Promise.resolve();
    const next = previous
      .then(() => this.syncPresenceStatus(userId))
      .catch((error) => {
        this.logger.error(
          `Ошибка синхронизации presence пользователя ${userId}: ${this.errorText(error)}`,
        );
      });
    this.presenceQueues.set(userId, next);
    void next.finally(() => {
      if (this.presenceQueues.get(userId) === next) this.presenceQueues.delete(userId);
    });
    return next;
  }

  /**
   * Приводит статус в БД и presence-рассылку друзьям к фактическому числу сокетов пользователя.
   * Задачи одного пользователя выполняются строго по очереди, поэтому быстрые
   * connect/disconnect не инвертируют Online/Offline: последний статус всегда верный.
   */
  private async syncPresenceStatus(userId: number): Promise<void> {
    if (this.shuttingDown || !this.wss) return;

    const hasSockets = (this.socketsByUser.get(userId)?.size ?? 0) > 0;
    const desired: UserStatus = hasSockets ? 'Online' : 'Offline';
    const announced = this.announcedStatus.get(userId) ?? 'Offline';
    if (announced === desired) return;

    this.announcedStatus.set(userId, desired);
    try {
      await this.usersService.setStatus(userId, desired);
    } catch (error) {
      this.logger.error(`Не удалось обновить статус пользователя ${userId}: ${this.errorText(error)}`);
    }
    try {
      const friendIds = await this.friendsService.getAcceptedFriendIds(userId);
      const payload = { type: 'presence', userId, status: desired };
      for (const friendId of friendIds) {
        this.sendToUser(friendId, payload);
      }
    } catch (error) {
      this.logger.error(`Не удалось разослать presence пользователя ${userId}: ${this.errorText(error)}`);
    }
  }

  // ---------------------------------------------------------------------------
  // Heartbeat (ping/pong)
  // ---------------------------------------------------------------------------

  private startHeartbeat(): void {
    this.stopHeartbeat();
    const interval = Number(
      this.config.get<string>('WS_HEARTBEAT_INTERVAL_MS', String(DEFAULT_WS_HEARTBEAT_INTERVAL_MS)),
    );
    const timeout = Number(
      this.config.get<string>('WS_HEARTBEAT_TIMEOUT_MS', String(DEFAULT_WS_HEARTBEAT_TIMEOUT_MS)),
    );
    this.heartbeatIntervalMs = Number.isFinite(interval) && interval > 0 ? interval : 0;
    this.heartbeatTimeoutMs =
      Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_WS_HEARTBEAT_TIMEOUT_MS;
    if (this.heartbeatIntervalMs <= 0) return;

    this.heartbeatTimer = setInterval(() => this.heartbeatTick(), this.heartbeatIntervalMs);
    // Таймер не должен удерживать процесс/тесты от завершения
    this.heartbeatTimer.unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const timer of this.pingDeadlines.values()) clearTimeout(timer);
    this.pingDeadlines.clear();
  }

  private clearPingDeadline(socket: WebSocket): void {
    const timer = this.pingDeadlines.get(socket);
    if (timer) {
      clearTimeout(timer);
      this.pingDeadlines.delete(socket);
    }
  }

  private heartbeatTick(): void {
    const wss = this.wss;
    if (!wss || this.shuttingDown) return;
    for (const socket of wss.clients) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      try {
        socket.ping();
      } catch {
        this.terminateSocket(socket);
        continue;
      }
      // Дедлайн ставится только на первый неотвеченный ping; pong снимает его
      if (!this.pingDeadlines.has(socket)) {
        const deadline = setTimeout(() => {
          this.pingDeadlines.delete(socket);
          this.logger.warn('WebSocket-клиент не ответил на ping — соединение закрыто');
          this.terminateSocket(socket);
        }, this.heartbeatTimeoutMs);
        deadline.unref?.();
        this.pingDeadlines.set(socket, deadline);
      }
    }
  }

  private terminateSocket(socket: WebSocket): void {
    this.clearPingDeadline(socket);
    try {
      socket.terminate();
    } catch {
      /* ignore */
    }
  }

  // ---------------------------------------------------------------------------
  // Входящие сообщения
  // ---------------------------------------------------------------------------

  private async handleMessage(socket: WebSocket, raw: RawData): Promise<void> {
    const info = this.userBySocket.get(socket);
    if (!info) return;

    let data: unknown;
    try {
      data = JSON.parse(raw.toString());
    } catch {
      return; // некорректный JSON молча игнорируем
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;

    const message = data as Record<string, unknown>;
    const requestId = message.requestId;

    try {
      switch (message.type) {
        case 'ping': {
          this.send(socket, { type: 'pong' });
          return;
        }
        case 'message:send': {
          const result = await this.messagesService.send(info.id, message.chatId, {
            text: message.text,
            attachment: message.attachment,
          });
          this.broadcastMessage(result.message.chatId, result.message, result.participantIds);
          const current = this.userBySocket.get(socket);
          if (current) current.name = result.message.user.name;
          return;
        }
        case 'typing': {
          const access = await this.chatsService.assertAccess(
            typeof message.chatId === 'string' ? message.chatId : '',
            info.id,
          );
          // Имя берём актуальное из БД (могло измениться через PATCH /users/me после подключения)
          const freshUser = await this.usersService.findById(info.id);
          const current = this.userBySocket.get(socket);
          if (current) current.name = freshUser.name;
          const typingPayload = {
            type: 'typing',
            chatId: access.chatId,
            userId: freshUser.id,
            name: freshUser.name,
          };
          // Всем участникам комнаты, кроме собственных сокетов отправителя
          for (const participantId of access.participantIds) {
            if (participantId === freshUser.id) continue;
            this.sendToUser(participantId, typingPayload);
          }
          return;
        }
        default:
          return; // неизвестные типы игнорируем
      }
    } catch (error) {
      if (!(error instanceof HttpException)) {
        this.logger.error(`Ошибка обработки WS-сообщения (${String(message.type)}): ${this.errorText(error)}`);
      }
      this.send(socket, {
        type: 'error',
        requestId,
        message: this.extractErrorMessage(error),
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Исходящие рассылки
  // ---------------------------------------------------------------------------

  /** Рассылает message:new всем участникам комнаты (включая сокеты отправителя). */
  broadcastMessage(chatId: string, messageView: MessageView, participantIds: number[]): void {
    const payload = { type: 'message:new', chatId, message: messageView };
    for (const userId of new Set(participantIds)) {
      this.sendToUser(userId, payload);
    }
  }

  private sendToUser(userId: number, payload: unknown): void {
    const sockets = this.socketsByUser.get(userId);
    if (!sockets) return;
    for (const socket of sockets) {
      this.send(socket, payload);
    }
  }

  private send(socket: WebSocket, payload: unknown): void {
    if (socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(JSON.stringify(payload));
    } catch (error) {
      this.logger.warn(`Не удалось отправить WS-сообщение: ${this.errorText(error)}`);
    }
  }

  private extractToken(url: string | undefined): string | null {
    if (!url) return null;
    try {
      const parsed = new URL(url, 'http://localhost');
      const token = parsed.searchParams.get('token');
      return token && token.trim().length > 0 ? token.trim() : null;
    } catch {
      return null;
    }
  }

  private extractErrorMessage(error: unknown): string {
    if (error instanceof HttpException) {
      const response = error.getResponse();
      if (typeof response === 'string' && response) return response;
      if (response && typeof response === 'object') {
        const message = (response as { message?: unknown }).message;
        if (Array.isArray(message) && message.length > 0) return String(message[0]);
        if (typeof message === 'string' && message) return message;
      }
      return error.message || 'Ошибка запроса';
    }
    return 'Внутренняя ошибка сервера';
  }

  private errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
