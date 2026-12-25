import { ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MulterSingleInterceptor } from '../common/interceptors/multer-single.interceptor';
import { resolveUploadDir } from '../common/paths';
import { buildAttachmentMulterOptions } from '../common/uploads';
import { ChatsService } from './chats.service';

/**
 * Загрузка вложения в чат: сначала проверяем доступ к комнате (до сохранения файла на диск),
 * затем читаем файл (поле file, ≤ 20 МБ, разрешённые mime).
 */
@Injectable()
export class ChatAttachmentUploadInterceptor extends MulterSingleInterceptor {
  constructor(
    config: ConfigService,
    private readonly chatsService: ChatsService,
  ) {
    super('file', buildAttachmentMulterOptions(resolveUploadDir(config)));
  }

  protected async beforeUpload(context: ExecutionContext): Promise<void> {
    const request = context.switchToHttp().getRequest();
    const userId = request.user?.id;
    if (userId === undefined) return;
    await this.chatsService.assertAccess(request.params?.chatId, userId);
  }
}
