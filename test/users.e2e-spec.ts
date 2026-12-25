import { INestApplication } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import {
  bearer,
  closeTestApp,
  createTestApp,
  http,
  makeFriends,
  registerUser,
  RegisteredUser,
  TINY_PNG,
} from './utils';

describe('Users (e2e)', () => {
  let app: INestApplication;
  let me: RegisteredUser;
  let friend: RegisteredUser;
  let outgoing: RegisteredUser;
  let incoming: RegisteredUser;
  let stranger: RegisteredUser;

  beforeAll(async () => {
    app = await createTestApp();
    me = await registerUser(app, { name: 'Аня Иванова' });
    friend = await registerUser(app, { name: 'Тест Борис' });
    outgoing = await registerUser(app, { name: 'Тест Виктор' });
    incoming = await registerUser(app, { name: 'Тест Галина' });
    stranger = await registerUser(app, { name: 'Тест Дарья' });

    await makeFriends(app, me, friend); // me ↔ friend — accepted
    await http(app).post('/api/friends/requests').set(bearer(me.token)).send({ userId: outgoing.id }).expect(201);
    await http(app).post('/api/friends/requests').set(bearer(incoming.token)).send({ userId: me.id }).expect(201);
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  describe('PATCH /api/users/me', () => {
    it('обновляет name (trim) и statusText, возвращает Me без пароля; status не редактируется', async () => {
      const res = await http(app)
        .patch('/api/users/me')
        .set(bearer(me.token))
        .send({ name: '  Анна Петрова  ', statusText: 'Люблю чай', status: 'Online' })
        .expect(200);

      expect(res.body.user).toEqual({
        id: me.id,
        name: 'Анна Петрова',
        login: me.login,
        email: me.email,
        img: '',
        statusText: 'Люблю чай',
        status: 'Offline', // status нельзя изменить через PATCH /me
      });
      expect(res.body.user.password).toBeUndefined();
      me.user = res.body.user;

      // частичное обновление: только statusText (пустая строка допустима), имя сохраняется
      const partial = await http(app)
        .patch('/api/users/me')
        .set(bearer(me.token))
        .send({ statusText: '' })
        .expect(200);
      expect(partial.body.user.name).toBe('Анна Петрова');
      expect(partial.body.user.statusText).toBe('');

      const onlyName = await http(app)
        .patch('/api/users/me')
        .set(bearer(me.token))
        .send({ name: 'Аня Иванова' })
        .expect(200);
      expect(onlyName.body.user.name).toBe('Аня Иванова');
      expect(onlyName.body.user.statusText).toBe('');
      me.user = onlyName.body.user;
    });

    it('валидирует name и statusText (400)', async () => {
      const invalid = [
        { name: ' А ' },
        { name: 'x'.repeat(61) },
        { name: null },
        { name: 123 },
        { name: 'Аня\u0000' },
        { statusText: 'статус\u0000' },
        { statusText: 'x'.repeat(81) },
        { statusText: null },
        { statusText: 42 },
      ];
      for (const body of invalid) {
        await http(app).patch('/api/users/me').set(bearer(me.token)).send(body).expect(400);
      }
      // пустой body — no-op, 200
      const noop = await http(app).patch('/api/users/me').set(bearer(me.token)).send({}).expect(200);
      expect(noop.body.user.name).toBe('Аня Иванова');
    });
  });

  describe('GET /api/users/search', () => {
    it('ищет по кириллице без учёта регистра, исключает себя, отдаёт relation', async () => {
      const res = await http(app)
        .get('/api/users/search')
        .query({ q: '  тест ' })
        .set(bearer(me.token))
        .expect(200);

      const users = res.body.users;
      expect(users.map((u: any) => u.name)).toEqual([
        'Тест Борис',
        'Тест Виктор',
        'Тест Галина',
        'Тест Дарья',
      ]);
      const byId = new Map<number, any>(users.map((u: any) => [u.id, u]));
      expect(byId.get(friend.id).relation).toBe('friend');
      expect(byId.get(outgoing.id).relation).toBe('outgoing');
      expect(byId.get(incoming.id).relation).toBe('incoming');
      expect(byId.get(stranger.id).relation).toBe('none');

      // Поля SearchUser = UserPublic + relation, без email/пароля
      expect(Object.keys(byId.get(friend.id)).sort()).toEqual([
        'id',
        'img',
        'login',
        'name',
        'relation',
        'status',
        'statusText',
      ]);
    });

    it('не находит себя; пустой/короткий запрос → пустой список', async () => {
      const self = await http(app)
        .get('/api/users/search')
        .query({ q: 'аня иванова' })
        .set(bearer(me.token))
        .expect(200);
      expect(self.body.users).toEqual([]);

      for (const q of ['', '   ']) {
        const empty = await http(app).get('/api/users/search').query({ q }).set(bearer(me.token)).expect(200);
        expect(empty.body.users).toEqual([]);
      }
      const noQuery = await http(app).get('/api/users/search').set(bearer(me.token)).expect(200);
      expect(noQuery.body.users).toEqual([]);
    });

    it('ищет по логину (латиница, без учёта регистра)', async () => {
      const res = await http(app)
        .get('/api/users/search')
        .query({ q: friend.login.toUpperCase() })
        .set(bearer(me.token))
        .expect(200);
      expect(res.body.users.map((u: any) => u.id)).toContain(friend.id);
      const found = res.body.users.find((u: any) => u.id === friend.id);
      expect(found.relation).toBe('friend');
    });

    it('максимум 20 результатов, сортировка по имени', async () => {
      const total = 22;
      for (let i = 1; i <= total; i += 1) {
        await registerUser(app, { name: `Поиск ${String(i).padStart(2, '0')}` });
      }
      const res = await http(app)
        .get('/api/users/search')
        .query({ q: 'ПОИСК' })
        .set(bearer(me.token))
        .expect(200);
      expect(res.body.users).toHaveLength(20);
      const names = res.body.users.map((u: any) => u.name);
      expect(names).toEqual(Array.from({ length: 20 }, (_, i) => `Поиск ${String(i + 1).padStart(2, '0')}`));
      expect(names.every((name: string) => name.startsWith('Поиск'))).toBe(true);
      for (const user of res.body.users) expect(user.relation).toBe('none');
    });
  });

  describe('POST /api/users/me/avatar', () => {
    it('загружает PNG ≤ 5 МБ, сохраняет в UPLOAD_DIR и отдаёт /static/<file>', async () => {
      const res = await http(app)
        .post('/api/users/me/avatar')
        .set(bearer(me.token))
        .attach('avatar', TINY_PNG, { filename: 'avatar.png', contentType: 'image/png' })
        .expect(200);

      const user = res.body.user;
      expect(user.img).toMatch(/^\/static\/[a-f0-9-]+\.png$/);
      expect(user.password).toBeUndefined();

      // файл реально лежит в UPLOAD_DIR
      const filename = user.img.replace('/static/', '');
      const fullPath = path.join(process.env.UPLOAD_DIR as string, filename);
      expect(fs.existsSync(fullPath)).toBe(true);
      expect(fs.statSync(fullPath).size).toBe(TINY_PNG.length);

      // статика отдаётся по /static/<filename>
      const staticRes = await http(app)
        .get(user.img)
        .buffer(true)
        .parse((response, callback) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => callback(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect(staticRes.headers['content-type']).toMatch(/image\/png/);
      expect(Buffer.compare(staticRes.body, TINY_PNG)).toBe(0);

      // и отражается в /auth/me
      const meRes = await http(app).get('/api/auth/me').set(bearer(me.token)).expect(200);
      expect(meRes.body.user.img).toBe(user.img);
      me.user = meRes.body.user;
    });

    it('замена аватара удаляет прежний файл из uploads; расширение берётся из mime, а не из имени', async () => {
      const oldImg: string = me.user.img;
      const oldPath = path.join(process.env.UPLOAD_DIR as string, oldImg.replace('/static/', ''));
      expect(fs.existsSync(oldPath)).toBe(true);

      // имя evil.shtml с mime image/png сохраняется как <uuid>.png (расширение из mime)
      const second = await http(app)
        .post('/api/users/me/avatar')
        .set(bearer(me.token))
        .attach('avatar', TINY_PNG, { filename: 'evil.shtml', contentType: 'image/png' })
        .expect(200);
      const newImg: string = second.body.user.img;
      expect(newImg).not.toBe(oldImg);
      expect(newImg).toMatch(/^\/static\/[a-f0-9-]+\.png$/);
      expect(newImg).not.toContain('shtml');

      const newPath = path.join(process.env.UPLOAD_DIR as string, newImg.replace('/static/', ''));
      expect(fs.existsSync(newPath)).toBe(true);
      expect(fs.existsSync(oldPath)).toBe(false);
      await http(app).get(oldImg).expect(404);
      await http(app).get(newImg).expect(200);

      const meRes = await http(app).get('/api/auth/me').set(bearer(me.token)).expect(200);
      expect(meRes.body.user.img).toBe(newImg);
      me.user = meRes.body.user;
    });

    it('битый multipart на загрузке аватара → 400 (не 500), без orphan-файлов', async () => {
      const before = fs.readdirSync(process.env.UPLOAD_DIR as string).sort();
      const garbage = await http(app)
        .post('/api/users/me/avatar')
        .set(bearer(me.token))
        .set('Content-Type', 'multipart/form-data; boundary=xyz')
        .send('garbage');
      expect(garbage.status).toBe(400);
      expect(garbage.body.message).toBe('Ошибка загрузки файла');

      const truncated = [
        '--xyz',
        'Content-Disposition: form-data; name="avatar"; filename="partial.png"',
        'Content-Type: image/png',
        '',
        'PARTIAL',
      ].join('\r\n');
      const broken = await http(app)
        .post('/api/users/me/avatar')
        .set(bearer(me.token))
        .set('Content-Type', 'multipart/form-data; boundary=xyz')
        .send(truncated);
      expect(broken.status).toBe(400);

      // частично записанный файл удаляется асинхронно (на Windows — после закрытия потока)
      const started = Date.now();
      while (Date.now() - started < 1500) {
        if (JSON.stringify(fs.readdirSync(process.env.UPLOAD_DIR as string).sort()) === JSON.stringify(before)) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(fs.readdirSync(process.env.UPLOAD_DIR as string).sort()).toEqual(before);
    });

    it('отклоняет недопустимый тип (400) и слишком большой файл (413)', async () => {
      await http(app)
        .post('/api/users/me/avatar')
        .set(bearer(me.token))
        .attach('avatar', Buffer.from('hello'), { filename: 'note.txt', contentType: 'text/plain' })
        .expect(400);

      await http(app)
        .post('/api/users/me/avatar')
        .set(bearer(me.token))
        .attach('avatar', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), {
          filename: 'x.svg',
          contentType: 'image/svg+xml',
        })
        .expect(400);

      const tooBig = Buffer.alloc(5 * 1024 * 1024 + 1, 0x89);
      const res = await http(app)
        .post('/api/users/me/avatar')
        .set(bearer(me.token))
        .attach('avatar', tooBig, { filename: 'big.png', contentType: 'image/png' })
        .expect(413);
      expect(res.body.statusCode).toBe(413);
    });

    it('без файла или с неверным полем → 400; без токена → 401', async () => {
      await http(app).post('/api/users/me/avatar').set(bearer(me.token)).expect(400);
      await http(app)
        .post('/api/users/me/avatar')
        .set(bearer(me.token))
        .attach('file', TINY_PNG, { filename: 'avatar.png', contentType: 'image/png' })
        .expect(400);
      await http(app)
        .post('/api/users/me/avatar')
        .attach('avatar', TINY_PNG, { filename: 'avatar.png', contentType: 'image/png' })
        .expect(401);
    });
  });
});
