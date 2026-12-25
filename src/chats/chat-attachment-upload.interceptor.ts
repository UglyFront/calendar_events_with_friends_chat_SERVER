import { ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { parseDataEncryptionKey } from '../common/crypto';
import { MulterSingleInterceptor } from '../common/interceptors/multer-single.interceptor';
import { resolveUploadDir } from '../common/paths';
import { buildAttachmentMulterOptions } from '../common/uploads';
import { ChatsService } from './chats.service';

/**
 * Загрузка вложения в чат: сначала проверяем доступ к комнате (до сохранения файла на диск),
 * запоминаем нормализованный chatId для каталога, затем читаем файл (поле file, ≤ 20 МБ,
 * разрешённые mime) и сразу шифруем его на диске (AES-256-GCM).
 */
@Injectable()
export class ChatAttachmentUploadInterceptor extends MulterSingleInterceptor {
  constructor(
    config: ConfigService,
    private readonly chatsService: ChatsService,
  ) {
    super(
      'file',
      buildAttachmentMulterOptions(
        resolveUploadDir(config),
        parseDataEncryptionKey(config.get<string>('DATA_ENCRYPTION_KEY', '')),
      ),
    );
  }

  protected async beforeUpload(context: ExecutionContext): Promise<void> {
    const request = context.switchToHttp().getRequest();
    const userId = request.user?.id;
    if (userId === undefined) return;
    const access = await this.chatsService.assertAccess(request.params?.chatId, userId);
    request.povodChatId = access.chatId;
  }
}
