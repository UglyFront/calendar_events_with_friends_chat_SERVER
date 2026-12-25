import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcryptjs';
import { Repository } from 'typeorm';
import { BCRYPT_MAX_PASSWORD_BYTES } from '../common/constants';
import { isUniqueViolation } from '../common/db-errors';
import { toMe } from '../common/mappers';
import { MeView } from '../common/types';
import { containsNul } from '../common/validators/no-nul.validator';
import { UserEntity } from '../entities/user.entity';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';

export const BCRYPT_ROUNDS = 10;
const INVALID_CREDENTIALS_MESSAGE = 'Неверный логин или пароль';
const DUPLICATE_MESSAGE = 'Логин или email уже заняты';
const PASSWORD_TOO_LONG_MESSAGE = 'Пароль не должен превышать 72 байта в кодировке UTF-8';

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(UserEntity) private readonly users: Repository<UserEntity>,
    private readonly jwtService: JwtService,
  ) {}

  async register(dto: RegisterDto): Promise<{ token: string; user: MeView }> {
    // Защита на уровне сервиса (DTO проверяет то же самое): NUL не должен попадать в БД,
    // а bcrypt (как и class-validator) ограничивает пароль 72 байтами UTF-8.
    if ([dto.name, dto.login, dto.email, dto.password].some(containsNul)) {
      throw new BadRequestException('Поле содержит недопустимые символы');
    }
    if (Buffer.byteLength(dto.password ?? '', 'utf8') > BCRYPT_MAX_PASSWORD_BYTES) {
      throw new BadRequestException(PASSWORD_TOO_LONG_MESSAGE);
    }

    const existing = await this.users.findOne({
      where: [{ login: dto.login }, { email: dto.email }],
    });
    if (existing) throw new ConflictException(DUPLICATE_MESSAGE);

    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);
    const user = this.users.create({
      name: dto.name,
      login: dto.login,
      email: dto.email,
      password: passwordHash,
      img: '',
      statusText: '',
      status: 'Offline',
    });

    try {
      await this.users.save(user);
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException(DUPLICATE_MESSAGE);
      throw error;
    }

    const token = this.signToken(user);
    const view = toMe(user);
    delete (user as Partial<UserEntity>).password;
    return { token, user: view };
  }

  async login(dto: LoginDto): Promise<{ token: string; user: MeView }> {
    if (containsNul(dto.login) || containsNul(dto.password)) {
      throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
    }
    // Пароль длиннее 72 байт не может быть валидным (при регистрации такие отклоняются) — не отдаём 500 от bcrypt
    if (Buffer.byteLength(dto.password ?? '', 'utf8') > BCRYPT_MAX_PASSWORD_BYTES) {
      throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);
    }

    const user = await this.users
      .createQueryBuilder('user')
      .addSelect('user.password')
      .where('user.login = :login', { login: dto.login })
      .getOne();

    if (!user) throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);

    const matches = await bcrypt.compare(dto.password, user.password || '');
    if (!matches) throw new UnauthorizedException(INVALID_CREDENTIALS_MESSAGE);

    const token = this.signToken(user);
    const view = toMe(user);
    delete (user as Partial<UserEntity>).password;
    return { token, user: view };
  }

  async me(userId: number): Promise<{ user: MeView }> {
    const user = await this.users.findOne({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('Пользователь не найден');
    return { user: toMe(user) };
  }

  private signToken(user: UserEntity): string {
    return this.jwtService.sign({ sub: user.id, login: user.login });
  }
}
