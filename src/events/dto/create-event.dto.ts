import { Transform } from 'class-transformer';
import {
  IsArray,
  IsInt,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { MAX_INT32 } from '../../common/constants';
import { IsCalendarDate } from '../../common/validators/is-calendar-date.validator';
import { NoNul } from '../../common/validators/no-nul.validator';

export const EVENT_NAME_MESSAGE = 'Название должно быть от 2 до 80 символов';
export const EVENT_DATE_FORMAT_MESSAGE = 'Дата должна быть в формате ГГГГ-ММ-ДД';
export const EVENT_DATE_REAL_MESSAGE = 'Некорректная дата';
export const EVENT_TIME_MESSAGE = 'Время должно быть в формате ЧЧ:ММ';
export const EVENT_COLOR_MESSAGE = 'Цвет должен быть в формате #RRGGBB';
export const EVENT_DESCRIPTION_MESSAGE = 'Описание не должно превышать 1000 символов';
export const EVENT_INVITEES_MESSAGE = 'inviteeIds должен быть массивом положительных целых чисел';
export const EVENT_INVITEES_RANGE_MESSAGE = 'inviteeIds содержит идентификатор вне допустимого диапазона';

export function trimString({ value }: { value: unknown }): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

export const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
export const COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;

export class CreateEventDto {
  @Transform(trimString)
  @IsString({ message: EVENT_NAME_MESSAGE })
  @NoNul({ message: 'Название содержит недопустимые символы' })
  @Length(2, 80, { message: EVENT_NAME_MESSAGE })
  name: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: EVENT_DESCRIPTION_MESSAGE })
  @NoNul({ message: 'Описание содержит недопустимые символы' })
  @MaxLength(1000, { message: EVENT_DESCRIPTION_MESSAGE })
  description?: string;

  @IsString({ message: EVENT_DATE_FORMAT_MESSAGE })
  @Matches(DATE_PATTERN, { message: EVENT_DATE_FORMAT_MESSAGE })
  @IsCalendarDate({ message: EVENT_DATE_REAL_MESSAGE })
  date: string;

  @IsString({ message: EVENT_TIME_MESSAGE })
  @Matches(TIME_PATTERN, { message: EVENT_TIME_MESSAGE })
  startTime: string;

  @IsString({ message: EVENT_TIME_MESSAGE })
  @Matches(TIME_PATTERN, { message: EVENT_TIME_MESSAGE })
  endTime: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: EVENT_COLOR_MESSAGE })
  @Matches(COLOR_PATTERN, { message: EVENT_COLOR_MESSAGE })
  color?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsArray({ message: EVENT_INVITEES_MESSAGE })
  @IsInt({ each: true, message: EVENT_INVITEES_MESSAGE })
  @Min(1, { each: true, message: EVENT_INVITEES_MESSAGE })
  @Max(MAX_INT32, { each: true, message: EVENT_INVITEES_RANGE_MESSAGE })
  inviteeIds?: number[];
}

export class UpdateEventDto {
  @ValidateIf((_object, value) => value !== undefined)
  @Transform(trimString)
  @IsString({ message: EVENT_NAME_MESSAGE })
  @NoNul({ message: 'Название содержит недопустимые символы' })
  @Length(2, 80, { message: EVENT_NAME_MESSAGE })
  name?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: EVENT_DESCRIPTION_MESSAGE })
  @NoNul({ message: 'Описание содержит недопустимые символы' })
  @MaxLength(1000, { message: EVENT_DESCRIPTION_MESSAGE })
  description?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: EVENT_DATE_FORMAT_MESSAGE })
  @Matches(DATE_PATTERN, { message: EVENT_DATE_FORMAT_MESSAGE })
  @IsCalendarDate({ message: EVENT_DATE_REAL_MESSAGE })
  date?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: EVENT_TIME_MESSAGE })
  @Matches(TIME_PATTERN, { message: EVENT_TIME_MESSAGE })
  startTime?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: EVENT_TIME_MESSAGE })
  @Matches(TIME_PATTERN, { message: EVENT_TIME_MESSAGE })
  endTime?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: EVENT_COLOR_MESSAGE })
  @Matches(COLOR_PATTERN, { message: EVENT_COLOR_MESSAGE })
  color?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsArray({ message: EVENT_INVITEES_MESSAGE })
  @IsInt({ each: true, message: EVENT_INVITEES_MESSAGE })
  @Min(1, { each: true, message: EVENT_INVITEES_MESSAGE })
  @Max(MAX_INT32, { each: true, message: EVENT_INVITEES_RANGE_MESSAGE })
  inviteeIds?: number[];
}
