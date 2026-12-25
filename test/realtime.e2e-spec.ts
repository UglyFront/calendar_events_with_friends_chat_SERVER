import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import WebSocket from 'ws';
import {
  bearer,
  closeTestApp,
  createEvent,
  createTestApp,
  getPort,
  http,
  makeFriends,
  registerUser,
  RegisteredUser,
} from './utils';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Ждёт выполнения условия (для проверок БД/очередей без фиксированных задержек). */
async function waitUntil(check: () => Promise<boolean> | boolean, timeoutMs = 4000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await check()) return;
    await sleep(25);
  }
  throw new Error('waitUntil: условие не выполнилось за отведённое время');
}

interface WsClient {
  ws: WebSocket;
  messages: any[];
  waitFor: (predicate: (message: any) => boolean, timeoutMs?: number) => Promise<any>;
  waitForNew: (predicate: (message: any) => boolean, timeoutMs?: number) => Promise<any>;
  closed: (timeoutMs?: number) => Promise<{ code: number; reason: string }>;
  sendJson: (payload: unknown) => void;
  sendRaw: (text: string) => void;
  close: () => Promise<void>;
  expectNoMessage: (predicate: (message: any) => boolean, waitMs?: number) => Promise<boolean>;
}

/** Тестовый WS-клиент с буфером сообщений и ожиданием по предикату (без гонок). */
function connectWs(port: number, token?: string, options?: WebSocket.ClientOptions): WsClient {
  const url = `ws://127.0.0.1:${port}/ws${token !== undefined ? `?token=${encodeURIComponent(token)}` : ''}`;
  const ws = new WebSocket(url, options);
  const messages: any[] = [];
  const consumed = new Set<any>();
  let closeInfo: { code: number; reason: string } | null = null;
  const closeWaiters: Array<(info: { code: number; reason: string }) => void> = [];
  const waiters: Array<{
    predicate: (message: any) => boolean;
    fromIndex: number;
    resolve: (message: any) => void;
    timer: NodeJS.Timeout;
  }> = [];

  const settle = () => {
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const waiter = waiters[i];
      const found = messages
        .slice(waiter.fromIndex)
        .find((m) => !consumed.has(m) && waiter.predicate(m));
      if (found) {
        consumed.add(found);
        clearTimeout(waiter.timer);
        waiters.splice(i, 1);
        waiter.resolve(found);
      }
    }
  };

  ws.on('message', (data: WebSocket.RawData) => {
    let parsed: any;
    try {
      parsed = JSON.parse(data.toString());
    } catch {
      return;
    }
    messages.push(parsed);
    settle();
  });
  ws.on('close', (code: number, reason: Buffer) => {
    closeInfo = { code, reason: reason.toString() };
    closeWaiters.splice(0).forEach((resolve) => resolve(closeInfo as { code: number; reason: string }));
  });
  ws.on('error', () => undefined); // ошибки соединения проверяются через close-код

  const makeWait =
    (
      predicate: (message: any) => boolean,
      timeoutMs: number,
      fromIndex: number,
    ): Promise<any> => {
      const existing = messages.slice(fromIndex).find((m) => !consumed.has(m) && predicate(m));
      if (existing) {
        consumed.add(existing);
        return Promise.resolve(existing);
      }
      return new Promise((resolve, reject) => {
        const waiter = {
          predicate,
          fromIndex,
          resolve,
          timer: setTimeout(() => {
            const index = waiters.indexOf(waiter);
            if (index >= 0) waiters.splice(index, 1);
            reject(
              new Error(
                `Таймаут ожидания WS-сообщения. Получено: ${JSON.stringify(messages.slice(fromIndex))}`,
              ),
            );
          }, timeoutMs),
        };
        waiters.push(waiter);
      });
    };

  const waitFor = (predicate: (message: any) => boolean, timeoutMs = 3000): Promise<any> =>
    makeWait(predicate, timeoutMs, 0);

  /** Как waitFor, но рассматривает только сообщения, пришедшие после вызова. */
  const waitForNew = (predicate: (message: any) => boolean, timeoutMs = 3000): Promise<any> =>
    makeWait(predicate, timeoutMs, messages.length);

  const closed = (timeoutMs = 3000): Promise<{ code: number; reason: string }> => {
    if (closeInfo) return Promise.resolve(closeInfo);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Таймаут ожидания закрытия WS')), timeoutMs);
      closeWaiters.push((info) => {
        clearTimeout(timer);
        resolve(info);
      });
    });
  };

  const close = async (): Promise<void> => {
    if (ws.readyState === WebSocket.CLOSED) return;
    try {
      ws.close();
      await closed(2000);
    } catch {
      ws.terminate();
    }
  };

  const expectNoMessage = async (
    predicate: (message: any) => boolean,
    waitMs = 250,
  ): Promise<boolean> => {
    const start = messages.length;
    await sleep(waitMs);
    return !messages.slice(start).some(predicate);
  };

  return {
    ws,
    messages,
    waitFor,
    waitForNew,
    closed,
    sendJson: (payload: unknown) => ws.send(JSON.stringify(payload)),
    sendRaw: (text: string) => ws.send(text),
    close,
    expectNoMessage,
  };
}

describe('Realtime WebSocket (e2e)', () => {
  let app: INestApplication;
  let port: number;
  let anna: RegisteredUser;
  let boris: RegisteredUser;
  let guest: RegisteredUser;
  let chatAB: string;
  let eventChat: string;
  let annaWs: WsClient;
  let borisWs: WsClient;
  let guestWs: WsClient;
  const extraClients: WsClient[] = [];
  const PUBLIC_KEYS = ['id', 'img', 'login', 'name', 'status', 'statusText'];

  const connect = (token?: string): WsClient => {
    const client = connectWs(port, token);
    extraClients.push(client);
    return client;
  };

  beforeAll(async () => {
    app = await createTestApp();
    port = getPort(app);

    anna = await registerUser(app, { name: 'Аня' });
    boris = await registerUser(app, { name: 'Борис' });
    guest = await registerUser(app, { name: 'Гость' });
    chatAB = (await makeFriends(app, anna, boris)).chatId;
    const event = await createEvent(app, anna, {
      name: 'Онлайн-встреча',
      date: '2027-03-01',
      startTime: '10:00',
      endTime: '11:00',
      inviteeIds: [boris.id],
    });
    eventChat = `event-${event.id}`;
  });

  afterAll(async () => {
    for (const client of extraClients) {
      try {
        await client.close();
      } catch {
        /* ignore */
      }
    }
    await closeTestApp(app);
  });

  it('невалидный, отсутствующий или подписанный чужим секретом токен → close 4401 без ready', async () => {
    const forged = new JwtService({ secret: 'wrong-secret' }).sign({ sub: anna.id, login: anna.login });
    for (const token of ['invalid.token.here', forged, undefined, '']) {
      const client = connect(token);
      const info = await client.closed();
      expect(info.code).toBe(4401);
      expect(client.messages.some((m) => m.type === 'ready')).toBe(false);
    }
  });

  it('подключение: ready, presence Online только принятым друзьям, статус сохраняется в БД', async () => {
    annaWs = connect(anna.token);
    const annaReady = await annaWs.waitFor((m) => m.type === 'ready');
    expect(annaReady).toEqual({ type: 'ready', user: { id: anna.id, name: 'Аня' } });

    // Гость не друг Анне: Анна не получает presence о госте
    guestWs = connect(guest.token);
    expect(await guestWs.waitFor((m) => m.type === 'ready')).toEqual({
      type: 'ready',
      user: { id: guest.id, name: 'Гость' },
    });
    expect(await annaWs.expectNoMessage((m) => m.type === 'presence')).toBe(true);

    // Борис — друг Анны: при первом подключении Бориса Анна получает presence Online
    borisWs = connect(boris.token);
    expect(await borisWs.waitFor((m) => m.type === 'ready')).toEqual({
      type: 'ready',
      user: { id: boris.id, name: 'Борис' },
    });
    const presence = await annaWs.waitFor((m) => m.type === 'presence');
    expect(presence).toEqual({ type: 'presence', userId: boris.id, status: 'Online' });

    // Борис не получает presence о ранее подключившейся Анне; гость — ничего
    await sleep(150);
    expect(borisWs.messages.some((m) => m.type === 'presence')).toBe(false);
    expect(guestWs.messages.some((m) => m.type === 'presence')).toBe(false);
    expect(
      annaWs.messages.filter((m) => m.type === 'presence').map((m) => m.userId),
    ).toEqual([boris.id]);

    // Статусы в БД обновлены
    const meAnna = await http(app).get('/api/auth/me').set(bearer(anna.token)).expect(200);
    expect(meAnna.body.user.status).toBe('Online');
    const meBoris = await http(app).get('/api/auth/me').set(bearer(boris.token)).expect(200);
    expect(meBoris.body.user.status).toBe('Online');
  });

  it('ping → pong; некорректный JSON и неизвестные типы безопасно игнорируются', async () => {
    annaWs.sendRaw('{not valid json');
    annaWs.sendRaw('"just a string"');
    annaWs.sendRaw('null');
    annaWs.sendJson({ type: 'unknown:type', foo: 1 });
    annaWs.sendJson({ type: 'ping' });
    expect(await annaWs.waitFor((m) => m.type === 'pong')).toEqual({ type: 'pong' });
    expect(annaWs.messages.some((m) => m.type === 'error')).toBe(false);
    expect(annaWs.ws.readyState).toBe(WebSocket.OPEN);
    expect(await borisWs.expectNoMessage(() => true, 150)).toBe(true);
  });

  it('message:send из WS: оба участника получают одинаковый message:new (MessageView, включая отправителя)', async () => {
    annaWs.sendJson({ type: 'message:send', chatId: chatAB, text: '  Привет из WS  ', requestId: 'm1' });
    const annaMsg = await annaWs.waitFor((m) => m.type === 'message:new');
    const borisMsg = await borisWs.waitFor((m) => m.type === 'message:new');

    expect(annaMsg).toEqual(borisMsg);
    expect(annaMsg.chatId).toBe(chatAB);
    expect(annaMsg).not.toHaveProperty('requestId');
    expect(annaMsg.message).toEqual({
      id: expect.any(Number),
      chatId: chatAB,
      senderId: anna.id,
      text: 'Привет из WS',
      fileUrl: '',
      fileType: '',
      fileName: '',
      createdAt: expect.any(String),
      user: expect.objectContaining({ id: anna.id, name: 'Аня', login: anna.login }),
    });
    expect(Object.keys(annaMsg.message.user).sort()).toEqual(PUBLIC_KEYS);
    expect(Object.keys(annaMsg.message).sort()).toEqual([
      'chatId',
      'createdAt',
      'fileName',
      'fileType',
      'fileUrl',
      'id',
      'senderId',
      'text',
      'user',
    ]);
    expect(await guestWs.expectNoMessage((m) => m.type === 'message:new', 150)).toBe(true);

    // ответ Бориса — обоим
    borisWs.sendJson({ type: 'message:send', chatId: chatAB, text: 'Ответ из WS', requestId: 'm2' });
    const annaSecond = await annaWs.waitFor((m) => m.type === 'message:new');
    const borisSecond = await borisWs.waitFor((m) => m.type === 'message:new');
    expect(annaSecond).toEqual(borisSecond);
    expect(annaSecond.message.senderId).toBe(boris.id);
    expect(annaSecond.message.text).toBe('Ответ из WS');
    expect(annaSecond.message.id).toBeGreaterThan(annaMsg.message.id);

    // сообщения сохранены, unread Анны = 1 (ответ Бориса)
    const history = await http(app).get(`/api/chats/${chatAB}/messages`).set(bearer(anna.token)).expect(200);
    expect(history.body.messages.map((m: any) => m.text)).toEqual(['Привет из WS', 'Ответ из WS']);
    const chats = await http(app).get('/api/chats').set(bearer(anna.token)).expect(200);
    expect(chats.body.chats.find((c: any) => c.id === chatAB).unread).toBe(1);
  });

  it('message:send: ошибки (доступ, пустой текст, несуществующая комната, вложение) — только отправителю с requestId', async () => {
    const borisBefore = borisWs.messages.length;
    const guestBefore = guestWs.messages.length;

    // гость не участник комнаты
    guestWs.sendJson({ type: 'message:send', chatId: chatAB, text: 'чужое сообщение', requestId: 'g1' });
    const guestError = await guestWs.waitFor((m) => m.type === 'error');
    expect(guestError).toEqual({ type: 'error', requestId: 'g1', message: 'Нет доступа к чату' });
    expect(await annaWs.expectNoMessage((m) => m.type === 'message:new' || m.type === 'error', 200)).toBe(true);
    expect(await borisWs.expectNoMessage((m) => m.type === 'message:new' || m.type === 'error', 200)).toBe(true);

    // пустой текст
    annaWs.sendJson({ type: 'message:send', chatId: chatAB, text: '   ', requestId: 'e1' });
    expect(await annaWs.waitFor((m) => m.type === 'error')).toEqual({
      type: 'error',
      requestId: 'e1',
      message: 'Сообщение не может быть пустым',
    });

    // несуществующая комната
    annaWs.sendJson({ type: 'message:send', chatId: 'friend-999999', text: 'привет', requestId: 'e2' });
    expect(await annaWs.waitFor((m) => m.type === 'error')).toEqual({
      type: 'error',
      requestId: 'e2',
      message: 'Чат не найден',
    });

    // невалидное вложение
    annaWs.sendJson({
      type: 'message:send',
      chatId: chatAB,
      text: '',
      attachment: { url: '/etc/passwd', type: 'file', name: 'passwd' },
      requestId: 'e3',
    });
    const attachError = await annaWs.waitFor((m) => m.type === 'error');
    expect(attachError.type).toBe('error');
    expect(attachError.requestId).toBe('e3');
    expect(typeof attachError.message).toBe('string');
    expect(attachError.message.length).toBeGreaterThan(0);

    await sleep(150);
    const newBorisMessages = borisWs.messages.slice(borisBefore);
    expect(newBorisMessages.filter((m) => m.type === 'error' || m.type === 'message:new')).toEqual([]);
    const newGuestMessages = guestWs.messages.slice(guestBefore);
    expect(newGuestMessages.filter((m) => m.type === 'message:new')).toEqual([]);
  });

  it('REST-отправка тоже рассылает message:new всем участникам (сокетам отправителя и собеседника)', async () => {
    const res = await http(app)
      .post(`/api/chats/${eventChat}/messages`)
      .set(bearer(anna.token))
      .send({ text: 'REST → WS' })
      .expect(201);

    const annaBroadcast = await annaWs.waitFor((m) => m.type === 'message:new');
    const borisBroadcast = await borisWs.waitFor((m) => m.type === 'message:new');
    expect(annaBroadcast).toEqual({ type: 'message:new', chatId: eventChat, message: res.body.message });
    expect(borisBroadcast).toEqual(annaBroadcast);
    expect(await guestWs.expectNoMessage((m) => m.type === 'message:new', 150)).toBe(true);

    // WS-отправка в комнату события — обоим участникам
    borisWs.sendJson({ type: 'message:send', chatId: eventChat, text: 'Ответ в событии', requestId: 'ev1' });
    const annaEventMsg = await annaWs.waitFor((m) => m.type === 'message:new');
    const borisEventMsg = await borisWs.waitFor((m) => m.type === 'message:new');
    expect(annaEventMsg).toEqual(borisEventMsg);
    expect(annaEventMsg.chatId).toBe(eventChat);
    expect(annaEventMsg.message.text).toBe('Ответ в событии');
  });

  it('typing: получают другие участники комнаты, отправитель — нет; чужая комната → error', async () => {
    annaWs.sendJson({ type: 'typing', chatId: chatAB });
    const typing = await borisWs.waitFor((m) => m.type === 'typing');
    expect(typing).toEqual({ type: 'typing', chatId: chatAB, userId: anna.id, name: 'Аня' });
    expect(await annaWs.expectNoMessage((m) => m.type === 'typing', 200)).toBe(true);

    // typing в комнате события
    borisWs.sendJson({ type: 'typing', chatId: eventChat });
    expect(await annaWs.waitFor((m) => m.type === 'typing')).toEqual({
      type: 'typing',
      chatId: eventChat,
      userId: boris.id,
      name: 'Борис',
    });
    expect(await borisWs.expectNoMessage((m) => m.type === 'typing', 150)).toBe(true);

    // гость не участник — ошибка только ему, никто не получает typing
    guestWs.sendJson({ type: 'typing', chatId: chatAB });
    const guestError = await guestWs.waitFor((m) => m.type === 'error');
    expect(guestError.message).toBe('Нет доступа к чату');
    expect(await annaWs.expectNoMessage((m) => m.type === 'typing', 150)).toBe(true);
    expect(await borisWs.expectNoMessage((m) => m.type === 'typing', 150)).toBe(true);
  });

  it('несколько сокетов пользователя: presence только по первому/последнему, message:new — на все сокеты', async () => {
    const annaWs2 = connect(anna.token);
    expect(await annaWs2.waitFor((m) => m.type === 'ready')).toEqual({
      type: 'ready',
      user: { id: anna.id, name: 'Аня' },
    });
    // повторный presence Online не рассылается
    expect(await borisWs.expectNoMessage((m) => m.type === 'presence', 200)).toBe(true);

    borisWs.sendJson({ type: 'message:send', chatId: chatAB, text: 'Всем сокетам Анны', requestId: 'multi' });
    const onFirst = await annaWs.waitFor((m) => m.type === 'message:new');
    const onSecond = await annaWs2.waitFor((m) => m.type === 'message:new');
    const onSender = await borisWs.waitFor((m) => m.type === 'message:new');
    expect(onFirst.message.id).toBe(onSecond.message.id);
    expect(onFirst.message.id).toBe(onSender.message.id);
    expect(onFirst.message.text).toBe('Всем сокетам Анны');

    // закрытие второго сокета не переводит пользователя в Offline
    await annaWs2.close();
    expect(await borisWs.expectNoMessage((m) => m.type === 'presence', 250)).toBe(true);
    const meAnna = await http(app).get('/api/auth/me').set(bearer(anna.token)).expect(200);
    expect(meAnna.body.user.status).toBe('Online');
  });

  it('отключение: presence Offline только после закрытия последнего сокета; не-друзья presence не получают', async () => {
    // закрываем последний сокет Анны
    await annaWs.close();
    const offline = await borisWs.waitFor((m) => m.type === 'presence');
    expect(offline).toEqual({ type: 'presence', userId: anna.id, status: 'Offline' });
    expect(await guestWs.expectNoMessage((m) => m.type === 'presence', 150)).toBe(true);

    const meAnna = await http(app).get('/api/auth/me').set(bearer(anna.token)).expect(200);
    expect(meAnna.body.user.status).toBe('Offline');

    // переподключение Анны снова шлёт Online друзьям
    annaWs = connect(anna.token);
    expect(await annaWs.waitFor((m) => m.type === 'ready')).toEqual({
      type: 'ready',
      user: { id: anna.id, name: 'Аня' },
    });
    const online = await borisWs.waitFor((m) => m.type === 'presence');
    expect(online).toEqual({ type: 'presence', userId: anna.id, status: 'Online' });

    // гость (не друг) отключается — Анна и Борис не получают presence
    await guestWs.close();
    expect(await borisWs.expectNoMessage((m) => m.type === 'presence', 250)).toBe(true);
    expect(await annaWs.expectNoMessage((m) => m.type === 'presence', 50)).toBe(true);
  });

  it('typing: имя берётся из БД (актуальное после PATCH /users/me)', async () => {
    const patched = await http(app)
      .patch('/api/users/me')
      .set(bearer(anna.token))
      .send({ name: 'Аня Новая' })
      .expect(200);
    expect(patched.body.user.name).toBe('Аня Новая');

    annaWs.sendJson({ type: 'typing', chatId: chatAB });
    const typing = await borisWs.waitFor((m) => m.type === 'typing');
    expect(typing).toEqual({ type: 'typing', chatId: chatAB, userId: anna.id, name: 'Аня Новая' });
    expect(await annaWs.expectNoMessage((m) => m.type === 'typing', 100)).toBe(true);
  });

  it('message:send с NUL-символом в тексте → error отправителю, сообщение не сохраняется', async () => {
    const before = await http(app).get(`/api/chats/${chatAB}/messages`).set(bearer(anna.token)).expect(200);
    annaWs.sendJson({ type: 'message:send', chatId: chatAB, text: 'привет\u0000мир', requestId: 'nul1' });
    const error = await annaWs.waitFor((m) => m.type === 'error');
    expect(error.requestId).toBe('nul1');
    expect(typeof error.message).toBe('string');
    expect(error.message).toContain('недопустимые');
    expect(await borisWs.expectNoMessage((m) => m.type === 'message:new' || m.type === 'error', 150)).toBe(true);
    const after = await http(app).get(`/api/chats/${chatAB}/messages`).set(bearer(anna.token)).expect(200);
    expect(after.body.messages.length).toBe(before.body.messages.length);
  });

  it('presence: быстрые connect/disconnect не инвертируют статус (сериализованная очередь)', async () => {
    const racer = await registerUser(app, { name: 'Гонщик' });
    await makeFriends(app, anna, racer);

    const racerStatus = async (): Promise<string> => {
      const me = await http(app).get('/api/auth/me').set(bearer(racer.token)).expect(200);
      return me.body.user.status;
    };
    const annaPresenceForRacer = (): string[] =>
      annaWs.messages
        .filter((m) => m.type === 'presence' && m.userId === racer.id)
        .map((m) => m.status as string);

    // Серия быстрых подключений/отключений: сокет открывается и почти сразу рвётся
    for (let i = 0; i < 8; i += 1) {
      const client = connect(racer.token);
      await new Promise<void>((resolve) => {
        if (client.ws.readyState === WebSocket.OPEN) return resolve();
        client.ws.once('open', () => resolve());
        client.ws.once('close', () => resolve());
        client.ws.once('error', () => resolve());
      });
      await sleep(i % 3 === 0 ? 0 : 10);
      if (client.ws.readyState === WebSocket.OPEN) client.ws.close();
      else client.ws.terminate();
    }

    // Очередь presence должна сойтись к фактическому состоянию: сокетов нет → Offline
    await waitUntil(async () => (await racerStatus()) === 'Offline');
    await sleep(200);
    const afterBurst = annaPresenceForRacer();
    if (afterBurst.length > 0) expect(afterBurst[afterBurst.length - 1]).toBe('Offline');
    expect(await racerStatus()).toBe('Offline');

    // Быстрое отключение и немедленное переподключение: итог — Online
    const first = connect(racer.token);
    await first.waitFor((m) => m.type === 'ready');
    await waitUntil(async () => (await racerStatus()) === 'Online');
    first.ws.close();
    const second = connect(racer.token);
    await second.waitFor((m) => m.type === 'ready');
    await waitUntil(async () => (await racerStatus()) === 'Online');
    await sleep(250);
    const afterReconnect = annaPresenceForRacer();
    expect(afterReconnect[afterReconnect.length - 1]).toBe('Online');

    // Финальное отключение: друг обязательно получает Offline последним событием
    const offlineAfter = annaWs.waitForNew(
      (m) => m.type === 'presence' && m.userId === racer.id && m.status === 'Offline',
      4000,
    );
    await second.close();
    expect((await offlineAfter).status).toBe('Offline');
    await waitUntil(async () => (await racerStatus()) === 'Offline');
    expect(annaPresenceForRacer().pop()).toBe('Offline');
  });

  it('heartbeat: клиент, не отвечающий на ping, принудительно закрывается; сервер и остальные клиенты живы', async () => {
    const silent = connectWs(port, anna.token, { autoPong: false });
    extraClients.push(silent);
    expect((await silent.waitFor((m) => m.type === 'ready')).user.id).toBe(anna.id);

    // В setup-env heartbeat ускорен: ping каждые 500 мс, ожидание pong 1500 мс
    const info = await silent.closed(5000);
    expect(info.code).toBe(1006);
    expect(silent.ws.readyState).toBe(WebSocket.CLOSED);

    await http(app).get('/api/health').expect(200);
    annaWs.sendJson({ type: 'ping' });
    expect(await annaWs.waitFor((m) => m.type === 'pong')).toEqual({ type: 'pong' });
  });

  it('битый/огромный WS-кадр и обрыв сокета не роняют сервер', async () => {
    const badFrame = Buffer.from([0xf1, 0x80, 0x00, 0x00, 0x00, 0x00]); // FIN+RSV1+text, mask, пустой payload

    // 1) валидный токен + мусорный кадр сразу после handshake (авторизация ещё может идти)
    const rawVictim = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(anna.token)}`);
    rawVictim.on('error', () => undefined);
    const rawClosed = new Promise<number>((resolve) => rawVictim.on('close', (code) => resolve(code)));
    await new Promise<void>((resolve, reject) => {
      rawVictim.once('open', () => resolve());
      rawVictim.once('error', reject);
    });
    (rawVictim as any)._socket.write(badFrame);
    const rawCode = await Promise.race([rawClosed, sleep(2500).then(() => -1)]);
    expect(rawCode).not.toBe(-1);
    await http(app).get('/api/health').expect(200);

    // 2) уже авторизованный сокет + битый кадр
    const readyVictim = connect(boris.token);
    await readyVictim.waitFor((m) => m.type === 'ready');
    const readyClosed = readyVictim.closed(3000);
    (readyVictim.ws as any)._socket.write(badFrame);
    expect((await readyClosed).code).not.toBe(1000);
    await http(app).get('/api/health').expect(200);

    // 3) кадр больше maxPayload (64 КБ) — сервер закрывает соединение, но остаётся жив
    const big = connect(anna.token);
    await big.waitFor((m) => m.type === 'ready');
    const bigClosed = big.closed(4000);
    big.ws.send('x'.repeat(70 * 1024));
    expect([1006, 1009]).toContain((await bigClosed).code);
    await http(app).get('/api/health').expect(200);
    await big.close();

    // 4) мгновенный обрыв TCP (ECONNRESET на сервере) не роняет процесс
    for (let i = 0; i < 3; i += 1) {
      const raw = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(anna.token)}`);
      raw.on('error', () => undefined);
      await new Promise<void>((resolve) => raw.once('open', () => resolve()));
      (raw as any)._socket.destroy();
    }
    await sleep(150);
    await http(app).get('/api/health').expect(200);

    // Новый валидный клиент по-прежнему получает ready, существующие сокеты работают
    const fresh = connect(boris.token);
    expect((await fresh.waitFor((m) => m.type === 'ready')).user.id).toBe(boris.id);
    await fresh.close();
    borisWs.sendJson({ type: 'ping' });
    expect(await borisWs.waitFor((m) => m.type === 'pong')).toEqual({ type: 'pong' });
  });
});
