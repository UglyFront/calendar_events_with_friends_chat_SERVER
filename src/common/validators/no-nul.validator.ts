import { registerDecorator, ValidationOptions } from 'class-validator';

export const NUL_CHAR = '\u0000';

/** Строка содержит запрещённый символ NUL (ломает text-поля PostgreSQL и не должен попадать в БД). */
export function containsNul(value: unknown): boolean {
  return typeof value === 'string' && value.includes(NUL_CHAR);
}

/** Запрещает символ \u0000 в строковом поле (undefined/null пропускаются — их проверяют другие декораторы). */
export function NoNul(validationOptions?: ValidationOptions): PropertyDecorator {
  return function (object: object, propertyName: string | symbol): void {
    registerDecorator({
      name: 'noNul',
      target: object.constructor,
      propertyName: propertyName as string,
      options: validationOptions,
      validator: {
        validate(value: unknown): boolean {
          return !containsNul(value);
        },
      },
    });
  };
}
