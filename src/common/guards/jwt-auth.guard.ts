import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthUser } from '../types';

export function extractBearerToken(header: unknown): string | null {
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

/**
 * Проверяет Authorization: Bearer <jwt> и кладёт { id, login } в req.user.
 * Данные пользователя в БД сервисы читают заново по req.user.id.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly jwtService: JwtService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const token = extractBearerToken(request.headers?.authorization);
    if (!token) throw new UnauthorizedException('Требуется авторизация');

    let payload: { sub?: unknown; login?: unknown };
    try {
      payload = this.jwtService.verify<{ sub?: unknown; login?: unknown }>(token);
    } catch {
      throw new UnauthorizedException('Неверный или истёкший токен');
    }

    const id = Number(payload?.sub);
    if (!Number.isInteger(id) || id <= 0 || typeof payload?.login !== 'string') {
      throw new UnauthorizedException('Неверный или истёкший токен');
    }

    const user: AuthUser = { id, login: payload.login };
    request.user = user;
    return true;
  }
}
