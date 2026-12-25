import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsNotEmpty,
  IsObject,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ATTACHMENT_URL_PATTERN } from '../../common/uploads';
import { FILE_TYPES, FileType } from '../../common/types';
import { NoNul } from '../../common/validators/no-nul.validator';

export { ATTACHMENT_URL_PATTERN };
export const MAX_MESSAGE_TEXT_LENGTH = 4000;
export const MAX_ATTACHMENT_NAME_LENGTH = 255;

export class MessageAttachmentDto {
  @IsString({ message: 'Некорректная ссылка на файл' })
  @Matches(ATTACHMENT_URL_PATTERN, { message: 'Некорректная ссылка на файл' })
  url: string;

  @IsIn(FILE_TYPES, { message: 'Некорректный тип файла' })
  type: FileType;

  @IsString({ message: 'Некорректное имя файла' })
  @NoNul({ message: 'Некорректное имя файла' })
  @IsNotEmpty({ message: 'Некорректное имя файла' })
  @MaxLength(MAX_ATTACHMENT_NAME_LENGTH, { message: 'Имя файла не должно превышать 255 символов' })
  name: string;
}

export class SendMessageDto {
  // null трактуем как «поле не передано» (как и в MessagesService для WS)
  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'Текст сообщения должен быть строкой' })
  @NoNul({ message: 'Текст сообщения содержит недопустимые символы' })
  @MaxLength(MAX_MESSAGE_TEXT_LENGTH, { message: 'Текст сообщения не должен превышать 4000 символов' })
  text?: string;

  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsObject({ message: 'Некорректное вложение' })
  @ValidateNested()
  @Type(() => MessageAttachmentDto)
  attachment?: MessageAttachmentDto;
}
