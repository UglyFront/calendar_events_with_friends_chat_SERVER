import { INestApplication } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import * as fs from 'fs';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';

/** Валидный минимальный PNG 1×1. */
export const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** Поднимает реальное приложение (как main.ts, но на случайном порту и с тестовым окружением). */
export async function createTestApp(): Promise<NestExpressApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
  configureApp(app);
  await app.listen(0);
  return app;
}

export async function closeTestApp(app: INestApplication | undefined): Promise<void> {
  if (app) {
    try {
      await app.close();
    } catch {
      /* ignore */
    }
  }
  const uploadDir = process.env.UPLOAD_DIR;
  if (uploadDir) {
    try {
      fs.rmSync(uploadDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

export function http(app: INestApplication): any {
  return request(app.getHttpServer());
}

export function getPort(app: INestApplication): number {
  const address = app.getHttpServer().address();
  if (!address || typeof address === 'string') throw new Error('HTTP server is not listening on a TCP port');
  return address.port;
}

export function bearer(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}

let sequence = 0;

export function uniqueSuffix(): string {
  sequence += 1;
  return `${Date.now().toString(36)}${sequence.toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
}

export interface RegisteredUser {
  id: number;
  token: string;
  user: any;
  password: string;
  login: string;
  email: string;
}

export interface RegisterOverrides {
  name?: string;
  login?: string;
  email?: string;
  password?: string;
}

export async function registerUser(
  app: INestApplication,
  overrides: RegisterOverrides = {},
): Promise<RegisteredUser> {
  const suffix = uniqueSuffix();
  const password = overrides.password ?? 'secret123';
  const payload = {
    name: overrides.name ?? 'Тест Пользователь',
    login: overrides.login ?? `user_${suffix}`,
    email: overrides.email ?? `user_${suffix}@example.com`,
    password,
  };
  const response = await http(app).post('/api/auth/register').send(payload).expect(201);
  return {
    id: response.body.user.id,
    token: response.body.token,
    user: response.body.user,
    password,
    login: payload.login,
    email: payload.email,
  };
}

/** a отправляет заявку, b принимает → accepted. Возвращает id дружбы и chatId. */
export async function makeFriends(
  app: INestApplication,
  a: RegisteredUser,
  b: RegisteredUser,
): Promise<{ friendshipId: number; chatId: string }> {
  const requestResponse = await http(app)
    .post('/api/friends/requests')
    .set(bearer(a.token))
    .send({ userId: b.user.id })
    .expect(201);
  const friendshipId: number = requestResponse.body.friendship.id;
  await http(app)
    .post(`/api/friends/requests/${friendshipId}/accept`)
    .set(bearer(b.token))
    .expect(200);
  return { friendshipId, chatId: `friend-${friendshipId}` };
}

export async function createEvent(
  app: INestApplication,
  owner: RegisteredUser,
  body: Record<string, unknown>,
): Promise<any> {
  const response = await http(app)
    .post('/api/events')
    .set(bearer(owner.token))
    .send({
      name: 'Встреча',
      date: '2026-12-31',
      startTime: '18:00',
      endTime: '20:00',
      ...body,
    })
    .expect(201);
  return response.body.event;
}
