import { Transform } from 'class-transformer';
import { IsEmail, IsString, Length, Matches } from 'class-validator';
import { BCRYPT_MAX_PASSWORD_BYTES } from '../../common/constants';
import { MaxUtf8Bytes } from '../../common/validators/max-utf8-bytes.validator';
import { NoNul } from '../../common/validators/no-nul.validator';

export class RegisterDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'Имя должно быть строкой' })
  @NoNul({ message: 'Имя содержит недопустимые символы' })
  @Length(2, 60, { message: 'Имя должно быть от 2 до 60 символов' })
  name: string;

  @IsString({ message: 'Логин должен быть строкой' })
  @NoNul({ message: 'Логин содержит недопустимые символы' })
  @Length(3, 30, { message: 'Логин должен быть от 3 до 30 символов' })
  @Matches(/^[a-zA-Z0-9_]+$/, {
    message: 'Логин может содержать только латинские буквы, цифры и _',
  })
  login: string;

  @IsString({ message: 'Email должен быть строкой' })
  @NoNul({ message: 'Email содержит недопустимые символы' })
  @IsEmail({}, { message: 'Некорректный email' })
  email: string;

  @IsString({ message: 'Пароль должен быть строкой' })
  @NoNul({ message: 'Пароль содержит недопустимые символы' })
  @Length(6, 72, { message: 'Пароль должен быть от 6 до 72 символов' })
  @MaxUtf8Bytes(BCRYPT_MAX_PASSWORD_BYTES, {
    message: 'Пароль не должен превышать 72 байта в кодировке UTF-8',
  })
  password: string;
}
