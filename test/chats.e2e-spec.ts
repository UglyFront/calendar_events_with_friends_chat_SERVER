import { INestApplication } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { ChatsService } from '../src/chats/chats.service';
import { DATA_FILE_MAGIC } from '../src/common/crypto';
import { ChatReadEntity } from '../src/entities/chat-read.entity';
import { MessageEntity } from '../src/entities/message.entity';
import {
  bearer,
  closeTestApp,
  createEvent,
  createTestApp,
  http,
  makeFriends,
  registerUser,
  RegisteredUser,
  TINY_PNG,
} from './utils';

function listFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const result: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...listFilesRecursive(full));
    else result.push(full);
  }
  return result.sort();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const binaryParser = (response: any, callback: (error: Error | null, body: Buffer) => void): void => {
  const chunks: Buffer[] = [];
  response.on('data', (chunk: Buffer) => chunks.push(chunk));
  response.on('end', () => callback(null, Buffer.concat(chunks)));
};

describe('Chats & messages (e2e)', () => {
  let app: INestApplication;
  let alice: RegisteredUser;
  let bob: RegisteredUser;
  let carol: RegisteredUser;
  let dave: RegisteredUser;
  let chatAB: string;
  let chatAC: string;
  let pendingChat: string;
  let eventId: number;
  let eventChat: string;
  let event: any;

  const PUBLIC_KEYS = ['id', 'img', 'login', 'name', 'status', 'statusText'];
  const MESSAGE_KEYS = [
    'chatId',
    'createdAt',
    'fileName',
    'fileType',
    'fileUrl',
    'id',
    'senderId',
    'text',
    'user',
  ];

  const chatSummary = async (user: RegisteredUser, chatId: string): Promise<any> => {
    const res = await http(app).get('/api/chats').set(bearer(user.token)).expect(200);
    return res.body.chats.find((chat: any) => chat.id === chatId);
  };

  beforeAll(async () => {
    app = await createTestApp();
    alice = await registerUser(app, { name: 'Алиса' });
    bob = await registerUser(app, { name: 'Борис' });
    carol = await registerUser(app, { name: 'Карол' });
    dave = await registerUser(app, { name: 'Дейв' });

    chatAB = (await makeFriends(app, alice, bob)).chatId;
    chatAC = (await makeFriends(app, alice, carol)).chatId;

    // входящая заявка от Дейва к Алисе (pending) — комнаты быть не должно
    const pending = await http(app)
      .post('/api/friends/requests')
      .set(bearer(dave.token))
      .send({ userId: alice.id })
      .expect(201);
    pendingChat = `friend-${pending.body.friendship.id}`;

    event = await createEvent(app, alice, {
      name: 'Пикник',
      description: 'В парке',
      color: '#33AA55',
      date: '2027-06-01',
      startTime: '12:00',
      endTime: '16:00',
      inviteeIds: [bob.id],
    });
    eventId = event.id;
    eventChat = `event-${eventId}`;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  describe('GET /api/chats', () => {
    it('Алиса видит принятые дружбы и комнаты событий, где она участник; pending-комната скрыта', async () => {
      const res = await http(app).get('/api/chats').set(bearer(alice.token)).expect(200);
      const ids = res.body.chats.map((chat: any) => chat.id);
      expect(ids).toHaveLength(3);
      expect(ids).toEqual(expect.arrayContaining([chatAB, chatAC, eventChat]));
      expect(ids).not.toContain(pendingChat);

      const friendChat = res.body.chats.find((chat: any) => chat.id === chatAB);
      expect(friendChat).toEqual({
        id: chatAB,
        type: 'friend',
        title: 'Борис',
        friend: expect.objectContaining({ id: bob.id, name: 'Борис', login: bob.login }),
        lastMessage: null,
        unread: 0,
        updatedAt: expect.any(String),
      });
      expect(Object.keys(friendChat.friend).sort()).toEqual(PUBLIC_KEYS);
      expect(friendChat.event).toBeUndefined();
      expect(friendChat.friend.email).toBeUndefined();
      expect(friendChat.friend.password).toBeUndefined();

      const eventRoom = res.body.chats.find((chat: any) => chat.id === eventChat);
      expect(eventRoom).toEqual({
        id: eventChat,
        type: 'event',
        title: 'Пикник',
        event: {
          id: eventId,
          name: 'Пикник',
          color: '#33AA55',
          date: '2027-06-01',
          startTime: '12:00',
          endTime: '16:00',
          ownerId: alice.id,
        },
        lastMessage: null,
        unread: 0,
        updatedAt: expect.any(String),
      });
      expect(eventRoom.friend).toBeUndefined();
      expect(eventRoom.updatedAt).toBe(event.createdAt);

      // сортировка по updatedAt desc
      const timestamps = res.body.chats.map((chat: any) => Date.parse(chat.updatedAt));
      expect([...timestamps].sort((a, b) => b - a)).toEqual(timestamps);
    });

    it('Борис видит только свою дружбу и событие, где он участник; Карол не видит чат события; Дейв — пусто', async () => {
      const bobChats = await http(app).get('/api/chats').set(bearer(bob.token)).expect(200);
      expect(bobChats.body.chats.map((c: any) => c.id).sort()).toEqual([chatAB, eventChat].sort());

      const carolChats = await http(app).get('/api/chats').set(bearer(carol.token)).expect(200);
      expect(carolChats.body.chats.map((c: any) => c.id)).toEqual([chatAC]);

      const daveChats = await http(app).get('/api/chats').set(bearer(dave.token)).expect(200);
      expect(daveChats.body.chats).toEqual([]);
    });
  });

  describe('Правила доступа к комнатам', () => {
    it('нет доступа → 403 «Нет доступа к чату»; несуществующая/некорректная комната → 404', async () => {
      const cases: Array<{ user: RegisteredUser; chatId: string }> = [
        { user: carol, chatId: chatAB },
        { user: dave, chatId: chatAB },
        { user: carol, chatId: eventChat },
        { user: dave, chatId: eventChat },
        { user: alice, chatId: pendingChat },
        { user: dave, chatId: pendingChat },
      ];
      for (const { user, chatId } of cases) {
        const res = await http(app).get(`/api/chats/${chatId}/messages`).set(bearer(user.token)).expect(403);
        expect(res.body.message).toBe('Нет доступа к чату');
        await http(app).post(`/api/chats/${chatId}/messages`).set(bearer(user.token)).send({ text: 'взлом' }).expect(403);
        await http(app).post(`/api/chats/${chatId}/read`).set(bearer(user.token)).expect(403);
      }

      for (const chatId of [
        'unknown',
        'friend-999999',
        'event-999999',
        'friend-abc',
        'event-0',
        'friend-0',
        'friend-',
        'event-1-2',
        'friend-2147483648',
        'event-2147483648',
        'friend-99999999999999999999',
        'event-99999999999999999999',
      ]) {
        await http(app).get(`/api/chats/${chatId}/messages`).set(bearer(alice.token)).expect(404);
        await http(app).post(`/api/chats/${chatId}/messages`).set(bearer(alice.token)).send({ text: 'привет' }).expect(404);
        await http(app).post(`/api/chats/${chatId}/read`).set(bearer(alice.token)).expect(404);
      }

      await http(app).get(`/api/chats/${chatAB}/messages`).expect(401);
      await http(app).get('/api/chats').expect(401);
    });
  });

  describe('Отправка сообщений, непрочитанные, отметка о прочтении', () => {
    let firstMessage: any;
    let bobReply: any;
    let thirdMessage: any;

    it('POST /api/chats/:chatId/messages → 201 MessageView, текст триммится, пароль/email не утекают', async () => {
      const res = await http(app)
        .post(`/api/chats/${chatAB}/messages`)
        .set(bearer(alice.token))
        .send({ text: '  Привет, Борис!  ' })
        .expect(201);
      firstMessage = res.body.message;
      expect(Object.keys(firstMessage).sort()).toEqual(MESSAGE_KEYS);
      expect(firstMessage).toEqual({
        id: expect.any(Number),
        chatId: chatAB,
        senderId: alice.id,
        text: 'Привет, Борис!',
        fileUrl: '',
        fileType: '',
        fileName: '',
        createdAt: expect.any(String),
        user: expect.objectContaining({ id: alice.id, name: 'Алиса', login: alice.login }),
      });
      expect(Object.keys(firstMessage.user).sort()).toEqual(PUBLIC_KEYS);
      expect(new Date(firstMessage.createdAt).toISOString()).toBe(firstMessage.createdAt);
      expect(JSON.stringify(firstMessage)).not.toContain('password');
    });

    it('unread считается по чужим сообщениям с id > lastReadMessageId; read выставляет MAX(id)', async () => {
      expect((await chatSummary(bob, chatAB)).unread).toBe(1);
      expect((await chatSummary(bob, chatAB)).lastMessage).toEqual(firstMessage);
      expect((await chatSummary(alice, chatAB)).unread).toBe(0);

      const reply = await http(app)
        .post(`/api/chats/${chatAB}/messages`)
        .set(bearer(bob.token))
        .send({ text: 'Привет, Алиса!' })
        .expect(201);
      bobReply = reply.body.message;

      expect((await chatSummary(alice, chatAB)).unread).toBe(1);
      expect((await chatSummary(bob, chatAB)).unread).toBe(1); // непрочитанное сообщение Алисы

      // Борис читает чат
      const readBob = await http(app).post(`/api/chats/${chatAB}/read`).set(bearer(bob.token)).expect(200);
      expect(readBob.body).toEqual({ ok: true, lastReadMessageId: bobReply.id });
      expect((await chatSummary(bob, chatAB)).unread).toBe(0);
      expect((await chatSummary(alice, chatAB)).unread).toBe(1);

      // новое сообщение Алисы — у Бориса снова 1 непрочитанное
      const third = await http(app)
        .post(`/api/chats/${chatAB}/messages`)
        .set(bearer(alice.token))
        .send({ text: 'Третье сообщение' })
        .expect(201);
      thirdMessage = third.body.message;
      expect((await chatSummary(bob, chatAB)).unread).toBe(1);
      expect((await chatSummary(bob, chatAB)).lastMessage).toEqual(thirdMessage);
      expect((await chatSummary(bob, chatAB)).updatedAt).toBe(thirdMessage.createdAt);

      // Алиса читает — lastReadMessageId = id последнего сообщения (даже своего)
      const readAlice = await http(app).post(`/api/chats/${chatAB}/read`).set(bearer(alice.token)).expect(200);
      expect(readAlice.body).toEqual({ ok: true, lastReadMessageId: thirdMessage.id });
      expect((await chatSummary(alice, chatAB)).unread).toBe(0);

      // повторное чтение Борисом идемпотентно
      const readBobAgain = await http(app).post(`/api/chats/${chatAB}/read`).set(bearer(bob.token)).expect(200);
      expect(readBobAgain.body).toEqual({ ok: true, lastReadMessageId: thirdMessage.id });
      expect((await chatSummary(bob, chatAB)).unread).toBe(0);

      // чат с последним сообщением имеет самый свежий updatedAt; список отсортирован по убыванию
      const aliceChats = await http(app).get('/api/chats').set(bearer(alice.token)).expect(200);
      const timestamps = aliceChats.body.chats.map((chat: any) => Date.parse(chat.updatedAt));
      expect([...timestamps].sort((a, b) => b - a)).toEqual(timestamps);
      expect(timestamps[0]).toBe(Date.parse(thirdMessage.createdAt));
      const abSummary = aliceChats.body.chats.find((chat: any) => chat.id === chatAB);
      expect(abSummary.lastMessage).toEqual(thirdMessage);
      expect(abSummary.updatedAt).toBe(thirdMessage.createdAt);

      // пустая комната: lastReadMessageId = 0
      const emptyRead = await http(app).post(`/api/chats/${eventChat}/read`).set(bearer(alice.token)).expect(200);
      expect(emptyRead.body).toEqual({ ok: true, lastReadMessageId: 0 });
    });

    it('отклоняет пустые и некорректные сообщения (400)', async () => {
      const dataSource = app.get(DataSource);
      const repo = dataSource.getRepository(MessageEntity);
      const totalBefore = await repo.count();

      const invalidBodies: unknown[] = [
        {},
        { text: '' },
        { text: '     ' },
        { text: 'привет\u0000мир' },
        { text: 'x'.repeat(4001) },
        { text: 42 },
        { text: ['a'] },
        { attachment: null },
        { attachment: 'not-an-object' },
        { attachment: { url: '/static/missing-file-xyz.png', type: 'image', name: 'x.png' } },
        { attachment: { url: '/etc/passwd', type: 'file', name: 'passwd' } },
        {
          attachment: {
            url: `/api/chats/${chatAB}/attachments/00000000-0000-4000-8000-000000000000.png`,
            type: 'image',
            name: 'missing.png',
          },
        },
        {
          attachment: {
            url: `/api/chats/${chatAC}/attachments/00000000-0000-4000-8000-000000000000.png`,
            type: 'image',
            name: 'foreign.png',
          },
        },
        {
          attachment: {
            url: `/api/chats/${chatAB}/attachments/../secret.txt`,
            type: 'file',
            name: 'secret.txt',
          },
        },
        { attachment: { url: '/api/chats/friend-1/attachments/sub/file.png', type: 'image', name: 'file.png' } },
        { attachment: { url: 'api/chats/friend-1/attachments/file.png', type: 'image', name: 'file.png' } },
        { attachment: { url: '/api/chats/friend-1/attachments/..', type: 'image', name: 'x.png' } },
        { attachment: null, text: '   ' },
      ];
      for (const body of invalidBodies) {
        await http(app).post(`/api/chats/${chatAB}/messages`).set(bearer(alice.token)).send(body as object).expect(400);
      }
      expect(await repo.count()).toBe(totalBefore);

      // 4000 символов после trim — допустимо
      const maxText = 'z'.repeat(4000);
      const ok = await http(app)
        .post(`/api/chats/${chatAB}/messages`)
        .set(bearer(alice.token))
        .send({ text: `  ${maxText}  ` })
        .expect(201);
      expect(ok.body.message.text).toBe(maxText);
    });
  });

  describe('GET /api/chats/:chatId/messages', () => {
    it('возвращает сообщения по возрастанию id', async () => {
      const res = await http(app).get(`/api/chats/${chatAB}/messages`).set(bearer(bob.token)).expect(200);
      const ids = res.body.messages.map((m: any) => m.id);
      expect(ids.length).toBeGreaterThanOrEqual(4);
      expect([...ids].sort((a, b) => a - b)).toEqual(ids);
      for (const message of res.body.messages) {
        expect(Object.keys(message).sort()).toEqual(MESSAGE_KEYS);
        expect(message.chatId).toBe(chatAB);
      }
    });

    it('при > 500 сообщениях возвращает последние 500 по возрастанию', async () => {
      const repo = app.get(DataSource).getRepository(MessageEntity);
      const existing = await repo.count({ where: { chatId: chatAB } });
      const extra = 505;
      const rows = Array.from({ length: extra }, (_, i) =>
        repo.create({ chatId: chatAB, senderId: alice.id, text: `массовое ${i + 1}` }),
      );
      for (let i = 0; i < rows.length; i += 100) {
        await repo.save(rows.slice(i, i + 100));
      }
      const maxRow = await repo.findOne({ where: { chatId: chatAB }, order: { id: 'DESC' } });
      const total = existing + extra;
      expect(total).toBeGreaterThan(500);

      const res = await http(app).get(`/api/chats/${chatAB}/messages`).set(bearer(alice.token)).expect(200);
      const messages = res.body.messages;
      expect(messages).toHaveLength(500);
      expect(messages[messages.length - 1].id).toBe(maxRow.id);
      expect(messages[0].id).toBe(maxRow.id - 499);
      const ids = messages.map((m: any) => m.id);
      expect([...ids].sort((a, b) => a - b)).toEqual(ids);

      // у Бориса, читавшего до третьего сообщения, непрочитанными стали все последующие сообщения Алисы
      const bobSummary = await chatSummary(bob, chatAB);
      expect(bobSummary.unread).toBe(total - 3); // минус первые два сообщения Алисы (прочитаны) и ответ Бориса (свой)
      expect(bobSummary.lastMessage.id).toBe(maxRow.id);

      // отмечаем прочитанным — unread обнуляется
      const read = await http(app).post(`/api/chats/${chatAB}/read`).set(bearer(bob.token)).expect(200);
      expect(read.body.lastReadMessageId).toBe(maxRow.id);
      expect((await chatSummary(bob, chatAB)).unread).toBe(0);
    });

    it('текст сообщений хранится в БД зашифрованным (AES-256-GCM), API возвращает открытый текст; legacy plaintext читается', async () => {
      const repo = app.get(DataSource).getRepository(MessageEntity);
      const secretText = 'Секретное сообщение: пароль от сейфа 42';
      const sent = await http(app)
        .post(`/api/chats/${chatAB}/messages`)
        .set(bearer(alice.token))
        .send({ text: secretText })
        .expect(201);
      expect(sent.body.message.text).toBe(secretText);

      const row = await repo.findOne({ where: { id: sent.body.message.id } });
      expect(row?.text.startsWith('enc:v1:')).toBe(true);
      expect(row?.text).not.toContain('Секретное');
      expect(row?.text).not.toContain('42');

      const listed = await http(app).get(`/api/chats/${chatAB}/messages`).set(bearer(bob.token)).expect(200);
      expect(listed.body.messages.find((m: any) => m.id === sent.body.message.id).text).toBe(secretText);
      expect((await chatSummary(bob, chatAB)).lastMessage.text).toBe(secretText);

      // Legacy-запись без префикса шифрования (как в старой БД) читается как обычный текст
      const legacy = await repo.save(
        repo.create({ chatId: chatAB, senderId: alice.id, text: 'старый открытый текст' }),
      );
      const res = await http(app).get(`/api/chats/${chatAB}/messages`).set(bearer(bob.token)).expect(200);
      expect(res.body.messages.find((m: any) => m.id === legacy.id).text).toBe('старый открытый текст');
    });
  });

  describe('Вложения', () => {
    let uploadedUrl: string;
    let fileCounter = 0;

    const uploadFile = (user: RegisteredUser, chatId: string, buffer: Buffer, filename: string, contentType: string) =>
      http(app)
        .post(`/api/chats/${chatId}/attachment`)
        .set(bearer(user.token))
        .attach('file', buffer, { filename, contentType });

    it('загружает изображение (201 Attachment): файл шифруется на диске и доступен только участникам чата', async () => {
      const res = await uploadFile(alice, chatAB, TINY_PNG, 'photo.PNG', 'image/png').expect(201);
      const attachment = res.body.attachment;
      uploadedUrl = attachment.url;
      expect(attachment).toEqual({
        url: expect.stringMatching(
          new RegExp(`^/api/chats/${chatAB}/attachments/[a-f0-9-]+\\.png$`),
        ),
        type: 'image',
        name: 'photo.PNG',
        size: TINY_PNG.length,
      });
      const filename = attachment.url.split('/').pop() as string;
      const onDisk = path.join(process.env.UPLOAD_DIR as string, 'chats', chatAB, filename);
      expect(fs.existsSync(onDisk)).toBe(true);

      // На диске лежит шифротекст AES-256-GCM: MAGIC + IV + данные + TAG, без открытого PNG
      const stored = fs.readFileSync(onDisk);
      expect(stored.subarray(0, DATA_FILE_MAGIC.length).equals(DATA_FILE_MAGIC)).toBe(true);
      expect(stored.length).toBe(TINY_PNG.length + 36);
      expect(stored.subarray(36).equals(TINY_PNG)).toBe(false);

      // Анонимный запрос → 401
      await http(app).get(attachment.url).expect(401);
      // Участник чата получает расшифрованный файл с правильным Content-Type
      const fileRes = await http(app)
        .get(attachment.url)
        .set(bearer(bob.token))
        .buffer(true)
        .parse(binaryParser)
        .expect(200);
      expect(fileRes.headers['content-type']).toMatch(/image\/png/);
      expect(Number(fileRes.headers['content-length'])).toBe(TINY_PNG.length);
      expect(Buffer.compare(fileRes.body, TINY_PNG)).toBe(0);
      // Посторонний пользователь → 403
      await http(app).get(attachment.url).set(bearer(carol.token)).expect(403);
      // Публичная /static не отдаёт вложения чатов (ни по старому пути, ни через /static/chats/...)
      await http(app).get(`/static/chats/${chatAB}/${filename}`).expect(404);
      await http(app).get(`/static/${filename}`).expect(404);
      // Нельзя прикрепить вложение из другого чата
      await http(app)
        .post(`/api/chats/${chatAC}/messages`)
        .set(bearer(alice.token))
        .send({ attachment: { url: uploadedUrl, type: 'image', name: 'photo.PNG' } })
        .expect(400);
    });

    it('отправляет сообщение с вложением (текст может быть пустым)', async () => {
      const res = await http(app)
        .post(`/api/chats/${chatAB}/messages`)
        .set(bearer(alice.token))
        .send({ text: '   ', attachment: { url: uploadedUrl, type: 'image', name: 'photo.PNG' } })
        .expect(201);
      const message = res.body.message;
      expect(message).toMatchObject({
        chatId: chatAB,
        senderId: alice.id,
        text: '',
        fileUrl: uploadedUrl,
        fileType: 'image',
        fileName: 'photo.PNG',
        user: expect.objectContaining({ id: alice.id }),
      });

      // без поля text — тоже допустимо
      const withoutText = await http(app)
        .post(`/api/chats/${chatAB}/messages`)
        .set(bearer(alice.token))
        .send({ attachment: { url: uploadedUrl, type: 'image', name: 'photo.PNG' } })
        .expect(201);
      expect(withoutText.body.message.text).toBe('');
      expect(withoutText.body.message.fileUrl).toBe(uploadedUrl);

      // lastMessage в списке чатов содержит данные вложения
      const summary = await chatSummary(bob, chatAB);
      expect(summary.lastMessage).toMatchObject({
        fileUrl: uploadedUrl,
        fileType: 'image',
        fileName: 'photo.PNG',
      });
      expect(summary.lastMessage.user.id).toBe(alice.id);
    });

    it('определяет тип и расширение для документов, видео и аудио; чинит небезопасное расширение', async () => {
      const pdf = await uploadFile(alice, chatAB, Buffer.from('%PDF-1.4'), 'README', 'application/pdf').expect(201);
      expect(pdf.body.attachment.type).toBe('file');
      expect(pdf.body.attachment.url).toMatch(/\.pdf$/);
      expect(pdf.body.attachment.name).toBe('README');

      const txt = await uploadFile(alice, chatAB, Buffer.from('hello'), 'notes.TXT', 'text/plain').expect(201);
      expect(txt.body.attachment.type).toBe('file');
      expect(txt.body.attachment.url).toMatch(/\.txt$/);

      const video = await uploadFile(alice, chatAB, Buffer.from('0000'), 'clip.mp4', 'video/mp4').expect(201);
      expect(video.body.attachment.type).toBe('video');
      expect(video.body.attachment.url).toMatch(/\.mp4$/);

      const audio = await uploadFile(alice, chatAB, Buffer.from('ID3'), 'song.mp3', 'audio/mpeg').expect(201);
      expect(audio.body.attachment.type).toBe('audio');
      expect(audio.body.attachment.url).toMatch(/\.mp3$/);

      const docx = await uploadFile(
        alice,
        chatAB,
        Buffer.from('PK'),
        'doc.DOCX',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ).expect(201);
      expect(docx.body.attachment.type).toBe('file');
      expect(docx.body.attachment.url).toMatch(/\.docx$/);

      // активное расширение .html заменяется на расширение из mime (text/plain → txt)
      const html = await uploadFile(alice, chatAB, Buffer.from('hi'), 'evil.html', 'text/plain').expect(201);
      expect(html.body.attachment.url).toMatch(/\.txt$/);

      // вложение с несуществующим файлом не принимается
      await http(app)
        .post(`/api/chats/${chatAB}/messages`)
        .set(bearer(alice.token))
        .send({ attachment: { url: pdf.body.attachment.url.replace('.pdf', '.nope'), type: 'file', name: 'README' } })
        .expect(400);
      // неверный тип вложения
      await http(app)
        .post(`/api/chats/${chatAB}/messages`)
        .set(bearer(alice.token))
        .send({ attachment: { url: pdf.body.attachment.url, type: 'exe', name: 'README' } })
        .expect(400);
      // пустое/слишком длинное имя
      await http(app)
        .post(`/api/chats/${chatAB}/messages`)
        .set(bearer(alice.token))
        .send({ attachment: { url: pdf.body.attachment.url, type: 'file', name: '   ' } })
        .expect(400);
      await http(app)
        .post(`/api/chats/${chatAB}/messages`)
        .set(bearer(alice.token))
        .send({ attachment: { url: pdf.body.attachment.url, type: 'file', name: 'x'.repeat(256) } })
        .expect(400);
      // валидное вложение из mime-типа, даже если расширение файла другое
      const wrongExtButValid = await http(app)
        .post(`/api/chats/${chatAB}/messages`)
        .set(bearer(alice.token))
        .send({ attachment: { url: pdf.body.attachment.url, type: 'file', name: 'doc.pdf' }, text: 'док' })
        .expect(201);
      expect(wrongExtButValid.body.message.fileType).toBe('file');
    });

    it('отклоняет недопустимый mime (400), неверное поле (400), слишком большой файл (413)', async () => {
      await uploadFile(alice, chatAB, Buffer.from('MZ'), 'virus.exe', 'application/x-msdownload').expect(400);
      await uploadFile(alice, chatAB, Buffer.from('<svg/>'), 'x.svg', 'image/svg+xml').expect(400);
      await uploadFile(alice, chatAB, Buffer.from('<html/>'), 'x.html', 'text/html').expect(400);

      await http(app)
        .post(`/api/chats/${chatAB}/attachment`)
        .set(bearer(alice.token))
        .attach('attachment', TINY_PNG, { filename: 'photo.png', contentType: 'image/png' })
        .expect(400);
      await http(app).post(`/api/chats/${chatAB}/attachment`).set(bearer(alice.token)).expect(400);

      const huge = Buffer.alloc(20 * 1024 * 1024 + 1, 1);
      const tooBig = await uploadFile(alice, chatAB, huge, 'huge.bin', 'application/octet-stream').expect(413);
      expect(tooBig.body.statusCode).toBe(413);
    });

    it('расширения активного контента (.shtml/.svgz/.xsl/.html/.svg/.js) никогда не попадают в имя на диске', async () => {
      const cases: Array<[string, string, string]> = [
        ['evil.shtml', 'text/plain', 'txt'],
        ['evil.svgz', 'application/octet-stream', 'bin'],
        ['evil.xsl', 'image/png', 'png'],
        ['evil.html', 'text/plain', 'txt'],
        ['evil.svg', 'image/png', 'png'],
        ['evil.js', 'application/pdf', 'pdf'],
        ['evil.phtml', 'application/octet-stream', 'bin'],
        ['evil.SHTML', 'video/mp4', 'mp4'],
        ['evil.xhtml', 'audio/mpeg', 'mp3'],
      ];
      for (const [filename, contentType, expectedExt] of cases) {
        const res = await uploadFile(alice, chatAB, Buffer.from('payload'), filename, contentType).expect(201);
        const attachment = res.body.attachment;
        expect(attachment.url).toMatch(
          new RegExp(`^/api/chats/${chatAB}/attachments/[a-f0-9-]+\\.${expectedExt}$`),
        );
        expect(attachment.name).toBe(filename); // отображаемое имя не меняется, на диске — безопасное расширение
        const onDisk = attachment.url.split('/').pop() as string;
        expect(fs.existsSync(path.join(process.env.UPLOAD_DIR as string, 'chats', chatAB, onDisk))).toBe(true);
      }
      const files = fs
        .readdirSync(path.join(process.env.UPLOAD_DIR as string, 'chats', chatAB))
        .map((name) => name.toLowerCase());
      for (const forbidden of ['.shtml', '.svgz', '.xsl', '.html', '.htm', '.svg', '.js', '.mjs', '.phtml', '.xhtml']) {
        expect(files.some((name) => name.endsWith(forbidden))).toBe(false);
      }
      // каждое имя на диске — <uuid>.<разрешённое расширение>
      for (const name of files) expect(name).toMatch(/^[a-f0-9-]+\.[a-z0-9]{1,10}$/);
    });

    it('кириллическое имя файла декодируется корректно; длинное имя обрезается до 255 символов и проходит отправку', async () => {
      const cyr = await uploadFile(alice, chatAB, Buffer.from('привет'), 'привет мир.txt', 'text/plain').expect(201);
      expect(cyr.body.attachment).toMatchObject({ name: 'привет мир.txt', type: 'file' });
      expect(cyr.body.attachment.url).toMatch(/\.txt$/);
      const sentCyr = await http(app)
        .post(`/api/chats/${chatAB}/messages`)
        .set(bearer(alice.token))
        .send({ attachment: { url: cyr.body.attachment.url, type: 'file', name: cyr.body.attachment.name } })
        .expect(201);
      expect(sentCyr.body.message.fileName).toBe('привет мир.txt');

      const longOriginal = `${'д'.repeat(300)}.txt`;
      const longRes = await uploadFile(alice, chatAB, Buffer.from('long'), longOriginal, 'text/plain').expect(201);
      const longName: string = longRes.body.attachment.name;
      expect(longName.length).toBeLessThanOrEqual(255);
      expect(longName.length).toBeGreaterThan(0);
      expect(longName.endsWith('.txt')).toBe(true);
      const sentLong = await http(app)
        .post(`/api/chats/${chatAB}/messages`)
        .set(bearer(alice.token))
        .send({ attachment: { url: longRes.body.attachment.url, type: 'file', name: longName } })
        .expect(201);
      expect(sentLong.body.message.fileName).toBe(longName);
    });

    it('тип вложения должен соответствовать реальному типу файла → иначе 400', async () => {
      // uploadedUrl — PNG (image): нельзя выдать за file/video/audio
      for (const wrongType of ['file', 'video', 'audio']) {
        const res = await http(app)
          .post(`/api/chats/${chatAB}/messages`)
          .set(bearer(alice.token))
          .send({ attachment: { url: uploadedUrl, type: wrongType, name: 'photo.PNG' } })
          .expect(400);
        expect(res.body.message).toBe('Тип файла не соответствует вложению');
      }
      // PDF (file) нельзя выдать за image/video/audio
      const pdf = await uploadFile(alice, chatAB, Buffer.from('%PDF-1.4'), 'doc.pdf', 'application/pdf').expect(201);
      expect(pdf.body.attachment.type).toBe('file');
      for (const wrongType of ['image', 'video', 'audio']) {
        await http(app)
          .post(`/api/chats/${chatAB}/messages`)
          .set(bearer(alice.token))
          .send({ attachment: { url: pdf.body.attachment.url, type: wrongType, name: 'doc.pdf' } })
          .expect(400);
      }
      // видео нельзя выдать за audio/file
      const video = await uploadFile(alice, chatAB, Buffer.from('0000'), 'clip.mp4', 'video/mp4').expect(201);
      for (const wrongType of ['audio', 'file', 'image']) {
        await http(app)
          .post(`/api/chats/${chatAB}/messages`)
          .set(bearer(alice.token))
          .send({ attachment: { url: video.body.attachment.url, type: wrongType, name: 'clip.mp4' } })
          .expect(400);
      }
      // правильный тип (file для pdf) проходит
      const ok = await http(app)
        .post(`/api/chats/${chatAB}/messages`)
        .set(bearer(alice.token))
        .send({ attachment: { url: pdf.body.attachment.url, type: 'file', name: 'doc.pdf' } })
        .expect(201);
      expect(ok.body.message.fileType).toBe('file');

      // имя с NUL → 400 (DTO и сервис)
      await http(app)
        .post(`/api/chats/${chatAB}/messages`)
        .set(bearer(alice.token))
        .send({ attachment: { url: pdf.body.attachment.url, type: 'file', name: 'doc\u0000.pdf' } })
        .expect(400);
    });

    it('битый multipart → 400 (не 500), частично записанные файлы удаляются', async () => {
      const before = listFilesRecursive(process.env.UPLOAD_DIR as string);
      const garbage = await http(app)
        .post(`/api/chats/${chatAB}/attachment`)
        .set(bearer(alice.token))
        .set('Content-Type', 'multipart/form-data; boundary=xyz')
        .send('garbage');
      expect(garbage.status).toBe(400);
      expect(garbage.body.message).toBe('Ошибка загрузки файла');

      const truncated = [
        '--xyz',
        'Content-Disposition: form-data; name="file"; filename="partial.txt"',
        'Content-Type: text/plain',
        '',
        'PARTIAL DATA WITHOUT CLOSING BOUNDARY',
      ].join('\r\n');
      const broken = await http(app)
        .post(`/api/chats/${chatAB}/attachment`)
        .set(bearer(alice.token))
        .set('Content-Type', 'multipart/form-data; boundary=xyz')
        .send(truncated);
      expect(broken.status).toBe(400);
      expect(broken.body.message).toBe('Ошибка загрузки файла');

      // частично записанный файл удаляется асинхронно (на Windows — после закрытия потока)
      const started = Date.now();
      while (Date.now() - started < 1500) {
        if (JSON.stringify(listFilesRecursive(process.env.UPLOAD_DIR as string)) === JSON.stringify(before)) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(listFilesRecursive(process.env.UPLOAD_DIR as string)).toEqual(before);
    });

    it('проверяет доступ до сохранения файла: чужая комната → 403 и файл не создаётся', async () => {
      const before = listFilesRecursive(process.env.UPLOAD_DIR as string).length;
      await uploadFile(carol, eventChat, TINY_PNG, 'photo.png', 'image/png').expect(403);
      await uploadFile(dave, chatAB, TINY_PNG, 'photo.png', 'image/png').expect(403);
      await uploadFile(alice, pendingChat, TINY_PNG, 'photo.png', 'image/png').expect(403);
      await uploadFile(alice, 'friend-999999', TINY_PNG, 'photo.png', 'image/png').expect(404);
      const after = listFilesRecursive(process.env.UPLOAD_DIR as string).length;
      expect(after).toBe(before);

      // участник события может загрузить вложение в комнату события
      const ok = await uploadFile(bob, eventChat, TINY_PNG, 'event.png', 'image/png').expect(201);
      expect(ok.body.attachment.type).toBe('image');
      fileCounter += 1;
      expect(fileCounter).toBe(1);
    });
  });

  describe('Атомарность отметки о прочтении (markRead)', () => {
    it('конкурентные markRead не падают и не регрессируют lastReadMessageId', async () => {
      // alice → carol в chatAC: два сообщения
      await http(app).post(`/api/chats/${chatAC}/messages`).set(bearer(alice.token)).send({ text: 'раз' }).expect(201);
      const second = await http(app)
        .post(`/api/chats/${chatAC}/messages`)
        .set(bearer(alice.token))
        .send({ text: 'два' })
        .expect(201);
      const maxId: number = second.body.message.id;
      expect(maxId).toBeGreaterThan(1);
      expect((await chatSummary(carol, chatAC)).unread).toBe(2);

      // 15 параллельных отметок о прочтении от Карол
      const responses = await Promise.all(
        Array.from({ length: 15 }, async () =>
          http(app).post(`/api/chats/${chatAC}/read`).set(bearer(carol.token)),
        ),
      );
      for (const res of responses) {
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ ok: true, lastReadMessageId: maxId });
      }
      expect((await chatSummary(carol, chatAC)).unread).toBe(0);

      // в БД ровно одна строка read-state для (carol, chatAC)
      const readsRepo = app.get(DataSource).getRepository(ChatReadEntity);
      const rows = await readsRepo.find({ where: { userId: carol.id, chatId: chatAC } });
      expect(rows).toHaveLength(1);
      expect(rows[0].lastReadMessageId).toBe(maxId);

      // не-регрессия на уровне upsert: запись меньшего значения не откатывает lastReadMessageId
      const chatsService = app.get(ChatsService);
      const stored = await (chatsService as any).upsertReadState(carol.id, chatAC, 1);
      expect(stored).toBe(maxId);
      const afterStale = await readsRepo.findOne({ where: { userId: carol.id, chatId: chatAC } });
      expect(afterStale.lastReadMessageId).toBe(maxId);

      // новое сообщение и повторное чтение двигают отметку вперёд
      const third = await http(app)
        .post(`/api/chats/${chatAC}/messages`)
        .set(bearer(alice.token))
        .send({ text: 'три' })
        .expect(201);
      expect((await chatSummary(carol, chatAC)).unread).toBe(1);
      const secondRound = await Promise.all(
        Array.from({ length: 5 }, async () =>
          http(app).post(`/api/chats/${chatAC}/read`).set(bearer(carol.token)),
        ),
      );
      for (const res of secondRound) {
        expect(res.status).toBe(200);
        expect(res.body.lastReadMessageId).toBe(third.body.message.id);
      }
      expect((await chatSummary(carol, chatAC)).unread).toBe(0);
      const finalRow = await readsRepo.findOne({ where: { userId: carol.id, chatId: chatAC } });
      expect(finalRow.lastReadMessageId).toBe(third.body.message.id);
      expect(await readsRepo.count({ where: { userId: carol.id, chatId: chatAC } })).toBe(1);
    });

    it('конкурентные markRead на пустой комнате: все 200 с lastReadMessageId=0, одна строка', async () => {
      const responses = await Promise.all(
        Array.from({ length: 10 }, async () =>
          http(app).post(`/api/chats/${eventChat}/read`).set(bearer(bob.token)),
        ),
      );
      for (const res of responses) {
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ ok: true, lastReadMessageId: 0 });
      }
      const readsRepo = app.get(DataSource).getRepository(ChatReadEntity);
      expect(await readsRepo.count({ where: { userId: bob.id, chatId: eventChat } })).toBe(1);
      expect((await chatSummary(bob, eventChat)).unread).toBe(0);
    });
  });
});
