import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Server as HttpServer } from 'http';
import helmet from 'helmet';
import { ensureDir, resolveUploadDir } from './common/paths';
import { RealtimeService } from './realtime/realtime.service';

/**
 * Единая настройка приложения (используется и в main.ts, и в e2e-тестах):
 * trust proxy, helmet, CORS по CLIENT_ORIGIN, статика /static/ из UPLOAD_DIR, префикс api, ValidationPipe.
 */
export function configureApp(app: NestExpressApplication): void {
  const config = app.get(ConfigService);
  const uploadsDir = resolveUploadDir(config);
  ensureDir(uploadsDir);

  // За nginx (TRUST_PROXY=1 по умолчанию) Express берёт IP клиента из X-Forwarded-For,
  // поэтому throttler считает лимиты по реальному IP, а не по адресу прокси.
  const trustProxyHops = Number(config.get<string>('TRUST_PROXY', '1'));
  app.set('trust proxy', Number.isFinite(trustProxyHops) && trustProxyHops > 0 ? trustProxyHops : false);

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  const origins = (config.get<string>('CLIENT_ORIGIN', 'http://localhost:5173') || 'http://localhost:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  app.enableCors({
    origin: origins.includes('*') ? true : origins.length > 0 ? origins : ['http://localhost:5173'],
    credentials: true,
  });

  app.useStaticAssets(uploadsDir, { prefix: '/static/' });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
    }),
  );

  // WebSocket-сервер на /ws поднимается, как только HTTP-сервер начнёт слушать порт.
  // init() идемпотентен, поэтому повторный вызов из main.ts безопасен.
  const httpServer = app.getHttpServer() as HttpServer;
  const realtime = app.get(RealtimeService);
  if (httpServer.listening) {
    realtime.init(httpServer);
  } else {
    httpServer.once('listening', () => realtime.init(httpServer));
  }
}
