import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { ChatReadEntity } from '../entities/chat-read.entity';
import { EventParticipantEntity } from '../entities/event-participant.entity';
import { EventEntity } from '../entities/event.entity';
import { FriendshipEntity } from '../entities/friendship.entity';
import { MessageEntity } from '../entities/message.entity';
import { ChatAttachmentUploadInterceptor } from './chat-attachment-upload.interceptor';
import { ChatsController } from './chats.controller';
import { ChatsService } from './chats.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      FriendshipEntity,
      EventEntity,
      EventParticipantEntity,
      MessageEntity,
      ChatReadEntity,
    ]),
    AuthModule,
  ],
  controllers: [ChatsController],
  providers: [ChatsService, ChatAttachmentUploadInterceptor],
  exports: [ChatsService],
})
export class ChatsModule {}
