import { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common';
import multer from 'multer';
import { Observable } from 'rxjs';
import { runMulterSingle } from '../uploads';

/**
 * Базовый интерцептор загрузки одного файла через multer.
 * Наследники задают имя поля и настройки; при необходимости — проверку до сохранения файла (beforeUpload).
 */
export abstract class MulterSingleInterceptor implements NestInterceptor {
  private readonly upload: ReturnType<typeof multer>;

  protected constructor(
    private readonly fieldName: string,
    options: multer.Options,
  ) {
    this.upload = multer(options);
  }

  /** Вызывается до чтения/сохранения файла (например, проверка доступа к чату). */
  protected async beforeUpload(_context: ExecutionContext): Promise<void> {
    return;
  }

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    await this.beforeUpload(context);
    await runMulterSingle(this.upload, this.fieldName, context);
    return next.handle();
  }
}
