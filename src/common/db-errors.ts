/**
 * Определяет нарушение уникальности (SQLite / PostgreSQL), чтобы превращать гонки
 * в бизнес-ошибки (409) вместо 500.
 */
export function isUniqueViolation(error: unknown): boolean {
  if (!error) return false;
  const candidate = error as { code?: string; driverError?: { code?: string } };
  const code = candidate.code ?? candidate.driverError?.code;
  if (typeof code !== 'string' || code.length === 0) return false;
  return code === '23505' || code === 'SQLITE_CONSTRAINT' || code.startsWith('SQLITE_CONSTRAINT');
}
