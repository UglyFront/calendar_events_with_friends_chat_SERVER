import {
  Body,
  Controller,
  forwardRef,
  Inject,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { AuthUser, MessageView } from '../common/types';
import { RealtimeService } from '../realtime/realtime.service';
import { SendMessageDto } from './dto/send-message.dto';
import { MessagesService } from './messages.service';

@Controller('chats')
@UseGuards(JwtAuthGuard)
export class MessagesController {
  constructor(
    private readonly messagesService: MessagesService,
    @Inject(forwardRef(() => RealtimeService))
    private readonly realtimeService: RealtimeService,
  ) {}

  /** POST /api/chats/:chatId/messages — сохраняет сообщение и рассылает message:new всем участникам по WS. */
  @Post(':chatId/messages')
  async send(
    @CurrentUser() user: AuthUser,
    @Param('chatId') chatId: string,
    @Body() dto: SendMessageDto,
  ): Promise<{ message: MessageView }> {
    const { message, participantIds } = await this.messagesService.send(user.id, chatId, dto);
    this.realtimeService.broadcastMessage(message.chatId, message, participantIds);
    return { message };
  }
}
