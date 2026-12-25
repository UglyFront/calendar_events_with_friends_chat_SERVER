import * as path from 'path';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModuleOptions } from '@nestjs/typeorm';
import { ChatReadEntity } from '../entities/chat-read.entity';
import { EventParticipantEntity } from '../entities/event-participant.entity';
import { EventEntity } from '../entities/event.entity';
import { FriendshipEntity } from '../entities/friendship.entity';
import { MessageEntity } from '../entities/message.entity';
import { UserEntity } from '../entities/user.entity';
import { ensureDir, resolveSqliteDatabasePath } from '../common/paths';

export const DB_ENTITIES = [
  UserEntity,
  FriendshipEntity,
  EventEntity,
  EventParticipantEntity,
  MessageEntity,
  ChatReadEntity,
];

/**
 * Фабрика настроек TypeORM из ConfigService.
 * По умолчанию — SQLite (better-sqlite3); при DB_TYPE=postgres — PostgreSQL (pg).
 */
export function createTypeOrmOptions(config: ConfigService): TypeOrmModuleOptions {
  const dbType = (config.get<string>('DB_TYPE', 'sqlite') || 'sqlite').toLowerCase();
  const synchronize = String(config.get('DB_SYNCHRONIZE', 'true')) === 'true';

  if (dbType === 'postgres') {
    return {
      type: 'postgres',
      host: config.get<string>('POSTGRES_HOST', 'localhost'),
      port: Number(config.get<string>('POSTGRES_PORT', '5432')),
      username: config.get<string>('POSTGRES_USER', 'postgres'),
      password: config.get<string>('POSTGRES_PASSWORD', ''),
      database: config.get<string>('POSTGRES_DB', 'calendar'),
      entities: DB_ENTITIES,
      synchronize,
    };
  }

  const rawPath = config.get<string>('DB_PATH', './data/calendar.sqlite') || './data/calendar.sqlite';
  const resolved = resolveSqliteDatabasePath(rawPath);
  if (resolved) ensureDir(path.dirname(resolved));

  return {
    type: 'better-sqlite3',
    database: resolved ?? rawPath,
    entities: DB_ENTITIES,
    synchronize,
  };
}
