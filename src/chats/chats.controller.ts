import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import {
  AttachmentView,
  AuthUser,
  ChatSummaryView,
  MessageView,
} from '../common/types';
import {
  fileTypeFromMime,
  sanitizeAttachmentName,
  STATIC_URL_PREFIX,
} from '../common/uploads';
import { ChatAttachmentUploadInterceptor } from './chat-attachment-upload.interceptor';
import { ChatsService } from './chats.service';

@Controller('chats')
@UseGuards(JwtAuthGuard)
export class ChatsController {
  constructor(private readonly chatsService: ChatsService) {}

  @Get()
  async list(@CurrentUser() user: AuthUser): Promise<{ chats: ChatSummaryView[] }> {
    return { chats: await this.chatsService.listSummaries(user.id) };
  }

  @HttpCode(HttpStatus.OK)
  @Post(':chatId/read')
  markRead(
    @CurrentUser() user: AuthUser,
    @Param('chatId') chatId: string,
  ): Promise<{ ok: true; lastReadMessageId: number }> {
    return this.chatsService.markRead(user.id, chatId);
  }

  @Get(':chatId/messages')
  async listMessages(
    @CurrentUser() user: AuthUser,
    @Param('chatId') chatId: string,
  ): Promise<{ messages: MessageView[] }> {
    return { messages: await this.chatsService.listMessages(user.id, chatId) };
  }

  @Post(':chatId/attachment')
  @UseInterceptors(ChatAttachmentUploadInterceptor)
  async uploadAttachment(
    @CurrentUser() user: AuthUser,
    @Param('chatId') chatId: string,
    @UploadedFile() file?: Express.Multer.File,
  ): Promise<{ attachment: AttachmentView }> {
    // Доступ уже проверен интерцептором до сохранения файла; повторная проверка — на случай прямого вызова.
    await this.chatsService.assertAccess(chatId, user.id);
    if (!file) throw new BadRequestException('Файл не загружен');
    return {
      attachment: {
        url: `${STATIC_URL_PREFIX}${file.filename}`,
        type: fileTypeFromMime(file.mimetype),
        // декодируем кириллицу (busboy отдаёт latin1), убираем управляющие символы и ограничиваем 255 символами
        name: sanitizeAttachmentName(file.originalname, file.mimetype),
        size: file.size,
      },
    };
  }
}
