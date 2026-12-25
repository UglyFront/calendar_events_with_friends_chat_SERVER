import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { ChatsModule } from '../chats/chats.module';
import { UserEntity } from '../entities/user.entity';
import { FriendsModule } from '../friends/friends.module';
import { MessagesModule } from '../messages/messages.module';
import { UsersModule } from '../users/users.module';
import { RealtimeService } from './realtime.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([UserEntity]),
    AuthModule,
    UsersModule,
    FriendsModule,
    ChatsModule,
    // Цикл модулей RealtimeModule ↔ MessagesModule (MessagesController → RealtimeService,
    // RealtimeService → MessagesService); цикла провайдеров нет.
    forwardRef(() => MessagesModule),
  ],
  providers: [RealtimeService],
  exports: [RealtimeService],
})
export class RealtimeModule {}
