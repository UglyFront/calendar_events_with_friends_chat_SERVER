import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';
import { MAX_INT32 } from '../constants';

/**
 * Разбирает целочисленный id из параметра пути: только 1..2147483647 (int4).
 * Всё остальное (0, отрицательные, дроби, буквы, переполнение) → 400 без обращения к БД.
 *
 * Учитывает, что глобальный ValidationPipe({ transform: true }) может преобразовать
 * параметр в number раньше, чем сработает этот пайп (design:paramtypes = Number).
 */
@Injectable()
export class ParseIdPipe implements PipeTransform<string | number, number> {
  transform(value: string | number): number {
    const raw =
      typeof value === 'number'
        ? Number.isInteger(value) && value >= 0 && value <= MAX_INT32
          ? String(value)
          : ''
        : value;

    if (typeof raw !== 'string' || !/^\d{1,12}$/.test(raw)) {
      throw new BadRequestException('Некорректный идентификатор');
    }
    const id = Number(raw);
    if (!Number.isSafeInteger(id) || id < 1 || id > MAX_INT32) {
      throw new BadRequestException('Некорректный идентификатор');
    }
    return id;
  }
}
