import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { RealtimeService } from './realtime/realtime.service';

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  configureApp(app);
  app.enableShutdownHooks();

  const config = app.get(ConfigService);
  const port = Number(config.get<string>('PORT', '6600'));

  if (config.get<string>('JWT_SECRET_GENERATED') === 'true') {
    logger.warn(
      'JWT_SECRET не задан: сгенерирован случайный секрет на этот запуск. ' +
        'Токены станут недействительны после перезапуска — задайте JWT_SECRET в .env.',
    );
  }
  if (config.get<string>('DATA_ENCRYPTION_KEY_GENERATED') === 'true') {
    logger.warn(
      'DATA_ENCRYPTION_KEY не задан: используется dev-ключ шифрования переписки. ' +
        'Для production задайте сильный DATA_ENCRYPTION_KEY (64 hex-символа) в .env.',
    );
  }

  await app.listen(port);
  // WS-сервер на /ws создаётся по событию 'listening' (configureApp); init идемпотентен.
  app.get(RealtimeService).init(app.getHttpServer());

  logger.log(`Повод API запущен: http://localhost:${port}/api (WS: ws://localhost:${port}/ws)`);
}

bootstrap().catch((error) => {
  // Ошибки конфигурации/старта (включая слабый JWT_SECRET в production) роняют процесс.
  // eslint-disable-next-line no-console
  console.error('Не удалось запустить сервер:', error instanceof Error ? error.message : error);
  process.exit(1);
});
