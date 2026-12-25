import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from './auth/auth.module';
import { ChatsModule } from './chats/chats.module';
import { validateEnv } from './config/env.validation';
import { createTypeOrmOptions } from './config/typeorm.config';
import { EventsModule } from './events/events.module';
import { FriendsModule } from './friends/friends.module';
import { HealthController } from './health/health.controller';
import { MessagesModule } from './messages/messages.module';
import { RealtimeModule } from './realtime/realtime.module';
import { UsersModule } from './users/users.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env'],
      validate: validateEnv,
    }),
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        throttlers: [
          {
            name: 'default',
            ttl: Number(config.get<string>('THROTTLE_TTL', '60000')),
            limit: Number(config.get<string>('THROTTLE_LIMIT', '20')),
          },
        ],
      }),
    }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: createTypeOrmOptions,
    }),
    AuthModule,
    UsersModule,
    FriendsModule,
    EventsModule,
    ChatsModule,
    MessagesModule,
    RealtimeModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
