import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MulterSingleInterceptor } from './multer-single.interceptor';
import { resolveUploadDir } from '../paths';
import { buildAvatarMulterOptions } from '../uploads';

/** Загрузка аватара: поле avatar, изображения JPEG/PNG/WebP/GIF, до 5 МБ. */
@Injectable()
export class AvatarUploadInterceptor extends MulterSingleInterceptor {
  constructor(config: ConfigService) {
    super('avatar', buildAvatarMulterOptions(resolveUploadDir(config)));
  }
}
