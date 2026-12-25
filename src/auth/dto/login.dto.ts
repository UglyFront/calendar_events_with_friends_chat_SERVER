import { IsString } from 'class-validator';
import { NoNul } from '../../common/validators/no-nul.validator';

export class LoginDto {
  @IsString({ message: 'Логин должен быть строкой' })
  @NoNul({ message: 'Логин содержит недопустимые символы' })
  login: string;

  @IsString({ message: 'Пароль должен быть строкой' })
  @NoNul({ message: 'Пароль содержит недопустимые символы' })
  password: string;
}
