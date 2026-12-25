import { registerDecorator, ValidationOptions } from 'class-validator';

/** Ограничивает длину строки в байтах UTF-8 (для bcrypt-лимита в 72 байта). */
export function MaxUtf8Bytes(maxBytes: number, validationOptions?: ValidationOptions): PropertyDecorator {
  return function (object: object, propertyName: string | symbol): void {
    registerDecorator({
      name: 'maxUtf8Bytes',
      target: object.constructor,
      propertyName: propertyName as string,
      options: validationOptions,
      constraints: [maxBytes],
      validator: {
        validate(value: unknown): boolean {
          if (typeof value !== 'string') return true; // тип проверяет @IsString
          return Buffer.byteLength(value, 'utf8') <= maxBytes;
        },
        defaultMessage(): string {
          return `Пароль не должен превышать ${maxBytes} байта в кодировке UTF-8`;
        },
      },
    });
  };
}
