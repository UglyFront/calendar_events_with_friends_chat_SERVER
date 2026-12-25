import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { UserEntity } from '../src/entities/user.entity';
import {
  bearer,
  closeTestApp,
  createTestApp,
  http,
  registerUser,
  uniqueSuffix,
} from './utils';

describe('Auth (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  const registerPayload = () => {
    const suffix = uniqueSuffix();
    return {
      name: 'Аня Смирнова',
      login: `anya_${suffix}`,
      email: `anya_${suffix}@example.com`,
      password: 'password123',
    };
  };

  it('GET /api/health — публичный, возвращает { status: "ok", timestamp }', async () => {
    const res = await http(app).get('/api/health').expect(200);
    expect(res.body.status).toBe('ok');
    expect(typeof res.body.timestamp).toBe('string');
    expect(new Date(res.body.timestamp).toISOString()).toBe(res.body.timestamp);
  });

  it('POST /api/auth/register → 201 { token, user: Me } и никогда не возвращает пароль', async () => {
    const payload = registerPayload();
    const res = await http(app).post('/api/auth/register').send(payload).expect(201);

    expect(typeof res.body.token).toBe('string');
    expect(res.body.token.split('.')).toHaveLength(3);
    // JWT payload: { sub: userId, login }, срок действия из JWT_EXPIRES_IN
    const jwtPayload: any = JSON.parse(
      Buffer.from(res.body.token.split('.')[1], 'base64url').toString('utf8'),
    );
    expect(jwtPayload.sub).toBe(res.body.user.id);
    expect(jwtPayload.login).toBe(payload.login);
    expect(typeof jwtPayload.exp).toBe('number');
    expect(jwtPayload.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
    expect(jwtPayload).not.toHaveProperty('password');
    expect(res.body.user).toEqual({
      id: expect.any(Number),
      name: 'Аня Смирнова',
      login: payload.login,
      email: payload.email,
      img: '',
      statusText: '',
      status: 'Offline',
    });
    expect(Object.keys(res.body.user).sort()).toEqual([
      'email',
      'id',
      'img',
      'login',
      'name',
      'status',
      'statusText',
    ]);
    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain(payload.password);
    expect(serialized).not.toContain('password');
    expect(serialized).not.toContain('$2');

    // В БД хранится bcrypt-хеш, а не открытый пароль
    const stored = await app
      .get(DataSource)
      .getRepository(UserEntity)
      .createQueryBuilder('user')
      .addSelect('user.password')
      .where('user.login = :login', { login: payload.login })
      .getOne();
    expect(stored.password).not.toBe(payload.password);
    expect(stored.password.startsWith('$2')).toBe(true);
  });

  it('register триммит name и валидирует поля (400)', async () => {
    const suffix = uniqueSuffix();
    const res = await http(app)
      .post('/api/auth/register')
      .send({
        name: '  Ок  ',
        login: `trim_${suffix}`,
        email: `trim_${suffix}@example.com`,
        password: 'password123',
      })
      .expect(201);
    expect(res.body.user.name).toBe('Ок');

    const base = registerPayload();
    const invalidPayloads = [
      { ...base, name: ' А ' },
      { ...base, name: 'x'.repeat(61) },
      { ...base, login: 'ab' },
      { ...base, login: 'bad login' },
      { ...base, login: 'bad-login!' },
      { ...base, login: 'x'.repeat(31) },
      { ...base, email: 'not-an-email' },
      { ...base, password: '12345' },
      { ...base, password: 'x'.repeat(73) },
      { ...base, name: undefined },
      { ...base, login: undefined },
      { ...base, email: undefined },
      { ...base, password: undefined },
    ];
    for (const payload of invalidPayloads) {
      const response = await http(app).post('/api/auth/register').send(payload).expect(400);
      expect(response.body.statusCode).toBe(400);
    }
  });

  it('повторный login или email → 409 «Логин или email уже заняты»', async () => {
    const suffix = uniqueSuffix();
    const original = {
      name: 'Первый',
      login: `dup_${suffix}`,
      email: `dup_${suffix}@example.com`,
      password: 'password123',
    };
    await http(app).post('/api/auth/register').send(original).expect(201);

    const duplicateLogin = await http(app)
      .post('/api/auth/register')
      .send({ ...original, email: `other_${suffix}@example.com` })
      .expect(409);
    expect(duplicateLogin.body.message).toBe('Логин или email уже заняты');

    const duplicateEmail = await http(app)
      .post('/api/auth/register')
      .send({ ...original, login: `other_${suffix}` })
      .expect(409);
    expect(duplicateEmail.body.message).toBe('Логин или email уже заняты');
  });

  it('POST /api/auth/login → 200 { token, user }, неверные данные → 401', async () => {
    const user = await registerUser(app, { name: 'Логин Тест' });

    const ok = await http(app)
      .post('/api/auth/login')
      .send({ login: user.login, password: user.password })
      .expect(200);
    expect(typeof ok.body.token).toBe('string');
    expect(ok.body.user).toEqual(user.user);
    expect(JSON.stringify(ok.body)).not.toContain(user.password);
    expect(JSON.stringify(ok.body)).not.toContain('$2');

    const wrongPassword = await http(app)
      .post('/api/auth/login')
      .send({ login: user.login, password: 'wrong-password' })
      .expect(401);
    expect(wrongPassword.body.message).toBe('Неверный логин или пароль');

    const unknownLogin = await http(app)
      .post('/api/auth/login')
      .send({ login: 'nobody_here', password: 'whatever' })
      .expect(401);
    expect(unknownLogin.body.message).toBe('Неверный логин или пароль');

    await http(app).post('/api/auth/login').send({ login: user.login }).expect(400);
  });

  it('GET /api/auth/me → 200 { user: Me } по токену; без/с невалидным токеном → 401', async () => {
    const user = await registerUser(app, { name: 'Я Это Я' });

    const me = await http(app).get('/api/auth/me').set(bearer(user.token)).expect(200);
    expect(me.body.user).toEqual(user.user);
    expect(me.body.user.password).toBeUndefined();
    expect(JSON.stringify(me.body)).not.toContain('password');

    const noToken = await http(app).get('/api/auth/me').expect(401);
    expect(typeof noToken.body.message).toBe('string');

    await http(app).get('/api/auth/me').set(bearer('not.a.jwt')).expect(401);
    await http(app).get('/api/auth/me').set({ Authorization: 'Basic abc' }).expect(401);

    // Подпись чужим секретом не принимается
    const { JwtService } = await import('@nestjs/jwt');
    const forged = new JwtService({ secret: 'another-secret' }).sign({ sub: user.id, login: user.login });
    await http(app).get('/api/auth/me').set(bearer(forged)).expect(401);
  });

  it('защищённые эндпоинты без токена → 401', async () => {
    await http(app).get('/api/users/search?q=a').expect(401);
    await http(app).patch('/api/users/me').send({ name: 'Без Токена' }).expect(401);
    await http(app).get('/api/friends').expect(401);
    await http(app).get('/api/events').expect(401);
    await http(app).get('/api/chats').expect(401);
  });

  it('bcrypt-лимит 72 байта UTF-8: длинные пароли → 400, ровно 72 байта — ок', async () => {
    // 37 кириллических символов = 74 байта UTF-8 (по символам ≤ 72, но bcrypt обрезает по байтам)
    const tooLongCyrillic = 'ж'.repeat(37);
    expect(Buffer.byteLength(tooLongCyrillic, 'utf8')).toBe(74);
    const cyrRes = await http(app)
      .post('/api/auth/register')
      .send({ ...registerPayload(), password: tooLongCyrillic })
      .expect(400);
    expect(JSON.stringify(cyrRes.body)).toMatch(/72/);

    // эмодзи: 19 символов = 76 байт
    await http(app)
      .post('/api/auth/register')
      .send({ ...registerPayload(), password: '😀'.repeat(19) })
      .expect(400);
    // 73 ASCII-символа — превышение и по длине, и по байтам
    await http(app)
      .post('/api/auth/register')
      .send({ ...registerPayload(), password: 'a'.repeat(73) })
      .expect(400);

    // ровно 72 байта (36 кириллических символов) — регистрация и вход работают
    const exact72Bytes = 'ж'.repeat(36);
    expect(Buffer.byteLength(exact72Bytes, 'utf8')).toBe(72);
    const payload = registerPayload();
    const registered = await http(app)
      .post('/api/auth/register')
      .send({ ...payload, password: exact72Bytes })
      .expect(201);
    expect(registered.body.token).toBeTruthy();
    await http(app)
      .post('/api/auth/login')
      .send({ login: payload.login, password: exact72Bytes })
      .expect(200);

    // слишком длинный пароль при входе → 401 (не 500 от bcrypt)
    await http(app)
      .post('/api/auth/login')
      .send({ login: payload.login, password: 'ж'.repeat(100) })
      .expect(401);
  });

  it('NUL-символ в полях регистрации/входа → 400', async () => {
    const base = registerPayload();
    const badFields: Record<string, string>[] = [
      { name: 'Аня\u0000' },
      { login: 'abc\u0000' },
      { email: 'a\u0000@example.com' },
      { password: 'pass\u0000word' },
    ];
    for (const field of badFields) {
      await http(app).post('/api/auth/register').send({ ...base, ...field }).expect(400);
    }
    // с корректными данными логин из base так и не создан
    await http(app).post('/api/auth/login').send({ login: base.login, password: base.password }).expect(401);

    await http(app).post('/api/auth/login').send({ login: 'anya\u0000', password: 'password123' }).expect(400);
    await http(app).post('/api/auth/login').send({ login: 'anya', password: 'pass\u0000word' }).expect(400);
  });
});
