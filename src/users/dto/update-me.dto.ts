import { Transform } from 'class-transformer';
import { IsString, Length, MaxLength, ValidateIf } from 'class-validator';
import { NoNul } from '../../common/validators/no-nul.validator';

export class UpdateMeDto {
  // ValidateIf вместо IsOptional: null не считается «полем не передано» и отклоняется валидатором.
  @ValidateIf((_object, value) => value !== undefined)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'Имя должно быть строкой' })
  @NoNul({ message: 'Имя содержит недопустимые символы' })
  @Length(2, 60, { message: 'Имя должно быть от 2 до 60 символов' })
  name?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString({ message: 'Статус должен быть строкой' })
  @NoNul({ message: 'Статус содержит недопустимые символы' })
  @MaxLength(80, { message: 'Статус не должен превышать 80 символов' })
  statusText?: string;
}
