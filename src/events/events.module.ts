import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { ChatReadEntity } from '../entities/chat-read.entity';
import { EventParticipantEntity } from '../entities/event-participant.entity';
import { EventEntity } from '../entities/event.entity';
import { MessageEntity } from '../entities/message.entity';
import { FriendsModule } from '../friends/friends.module';
import { EventsController } from './events.controller';
import { EventsService } from './events.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      EventEntity,
      EventParticipantEntity,
      MessageEntity,
      ChatReadEntity,
    ]),
    AuthModule,
    FriendsModule,
  ],
  controllers: [EventsController],
  providers: [EventsService],
})
export class EventsModule {}
