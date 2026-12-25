/**
 * Отдельный e2e-файл со своим экземпляром приложения: маленький лимит throttler (2 запроса
 * в минуту на IP) и TRUST_PROXY=1 (один доверенный прокси, IP клиента берётся из X-Forwarded-For).
 * Переменные окружения выставляются ДО импорта AppModule (ConfigModule читает env при forRoot).
 */
process.env.THROTTLE_TTL = '60000';
process.env.THROTTLE_LIMIT = '2';
process.env.TRUST_PROXY = '1';

/* eslint-disable @typescript-eslint/no-var-requires */
const request = require('supertest');
const fs = require('fs');

describe('Auth throttler и trust proxy (e2e)', () => {
  let app: any;
  let uploadDir: string;
  let sequence = 0;

  beforeAll(async () => {
    const { Test } = require('@nestjs/testing');
    const { AppModule } = require('../src/app.module');
    const { configureApp } = require('../src/bootstrap');

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.listen(0);
    uploadDir = process.env.UPLOAD_DIR as string;
  });

  afterAll(async () => {
    if (app) {
      try {
        await app.close();
      } catch {
        /* ignore */
      }
    }
    if (uploadDir) {
      try {
        fs.rmSync(uploadDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  const server = () => app.getHttpServer();

  const freshCredentials = () => {
    sequence += 1;
    const suffix = `${Date.now().toString(36)}${sequence}`;
    return {
      name: 'Пользователь Тест',
      login: `thr_${suffix}`,
      email: `thr_${suffix}@example.com`,
      password: 'password123',
    };
  };

  const loginFrom = (ip: string) =>
    request(server())
      .post('/api/auth/login')
      .set('X-Forwarded-For', ip)
      .send({ login: 'nobody_here', password: 'wrong-password' });

  const registerFrom = (ip: string) =>
    request(server()).post('/api/auth/register').set('X-Forwarded-For', ip).send(freshCredentials());

  it('trust proxy: лимит login считается по реальному IP из X-Forwarded-For (2/мин на IP)', async () => {
    // IP 10.0.0.1: две попытки → 401, третья и четвёртая → 429
    await loginFrom('10.0.0.1').expect(401);
    await loginFrom('10.0.0.1').expect(401);
    await loginFrom('10.0.0.1').expect(429);
    await loginFrom('10.0.0.1').expect(429);

    // Другой реальный клиент за тем же nginx (10.0.0.2) имеет собственный лимит
    await loginFrom('10.0.0.2').expect(401);
    await loginFrom('10.0.0.2').expect(401);
    await loginFrom('10.0.0.2').expect(429);
  });

  it('register ограничен throttler (2/мин на IP), лимит не общий с login', async () => {
    const ip = '10.0.0.60';
    const first = await registerFrom(ip).expect(201);
    await registerFrom(ip).expect(201);
    await registerFrom(ip).expect(429);

    // /auth/me не ограничивается, даже когда register/login с этого IP уже исчерпаны
    for (let i = 0; i < 5; i += 1) {
      const me = await request(server())
        .get('/api/auth/me')
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${first.body.token}`)
        .expect(200);
      expect(me.body.user.login).toBe(first.body.user.login);
    }
  });

  it('/api/auth/me не под throttler: отвечает 200 с валидным токеном после исчерпания login и register', async () => {
    const ip = '10.0.0.50';
    // регистрируем пользователя (1 из 2 попыток register для этого IP)
    const registered = await registerFrom(ip).expect(201);
    const token = registered.body.token;

    // исчерпываем register-лимит для этого IP
    await registerFrom(ip).expect(201);
    await registerFrom(ip).expect(429);

    // исчерпываем login-лимит для этого IP
    await loginFrom(ip).expect(401);
    await loginFrom(ip).expect(401);
    await loginFrom(ip).expect(429);

    // /auth/me продолжает работать
    const me = await request(server())
      .get('/api/auth/me')
      .set('X-Forwarded-For', ip)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(me.body.user.id).toBe(registered.body.user.id);
    expect(me.body.user.password).toBeUndefined();

    // без токена /auth/me по-прежнему 401 (не 429)
    await request(server()).get('/api/auth/me').set('X-Forwarded-For', ip).expect(401);

    // а login с этого IP остаётся ограниченным
    await loginFrom(ip).expect(429);
  });
});
