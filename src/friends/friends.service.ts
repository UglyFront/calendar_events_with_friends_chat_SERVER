import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { isUniqueViolation } from '../common/db-errors';
import { toFriendshipView } from '../common/mappers';
import { FriendshipView } from '../common/types';
import { FriendshipEntity } from '../entities/friendship.entity';
import { UserEntity } from '../entities/user.entity';

const RELATIONS = ['sender', 'receiver'];
const MAX_SEND_ATTEMPTS = 3;

@Injectable()
export class FriendsService {
  constructor(
    @InjectRepository(FriendshipEntity) private readonly friendships: Repository<FriendshipEntity>,
    @InjectRepository(UserEntity) private readonly users: Repository<UserEntity>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  private async loadWithUsers(id: number, manager?: EntityManager): Promise<FriendshipEntity | null> {
    const repository = manager ? manager.getRepository(FriendshipEntity) : this.friendships;
    return repository.findOne({ where: { id }, relations: RELATIONS });
  }

  private async reload(id: number): Promise<FriendshipEntity> {
    const friendship = await this.loadWithUsers(id);
    if (!friendship) throw new NotFoundException('Заявка не найдена');
    return friendship;
  }

  private async findBetween(
    userA: number,
    userB: number,
    manager?: EntityManager,
  ): Promise<FriendshipEntity | null> {
    const repository = manager ? manager.getRepository(FriendshipEntity) : this.friendships;
    return repository.findOne({
      where: [
        { senderId: userA, receiverId: userB },
        { senderId: userB, receiverId: userA },
      ],
      relations: RELATIONS,
      order: { id: 'DESC' },
    });
  }

  /** Все связи, где я отправитель или получатель (accepted и pending). */
  async list(meId: number): Promise<FriendshipView[]> {
    const rows = await this.friendships.find({
      where: [{ senderId: meId }, { receiverId: meId }],
      relations: RELATIONS,
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    return rows.map((row) => toFriendshipView(row, meId));
  }

  /**
   * Заявка в друзья в транзакции. Уникальный индекс (userLow, userHigh) не даёт создать
   * вторую запись на пару даже при гонке: при unique violation (PostgreSQL) транзакция
   * повторяется и видит уже созданную заявку (409 / авто-принятие).
   */
  async sendRequest(meId: number, targetId: number): Promise<FriendshipView> {
    if (targetId === meId) throw new BadRequestException('Нельзя добавить себя в друзья');

    for (let attempt = 1; attempt <= MAX_SEND_ATTEMPTS; attempt += 1) {
      try {
        const friendshipId = await this.dataSource.transaction(async (manager) => {
          const users = manager.getRepository(UserEntity);
          const friendships = manager.getRepository(FriendshipEntity);

          const target = await users.findOne({ where: { id: targetId }, select: ['id'] });
          if (!target) throw new NotFoundException('Пользователь не найден');

          const existing = await this.findBetween(meId, targetId, manager);
          if (existing) {
            if (existing.status === 'accepted') throw new ConflictException('Вы уже друзья');
            if (existing.senderId === meId) throw new ConflictException('Заявка уже отправлена');

            // Входящая заявка от target → авто-принятие
            existing.status = 'accepted';
            await friendships.save(existing);
            return existing.id;
          }

          const created = await friendships.save(
            friendships.create({
              senderId: meId,
              receiverId: targetId,
              userLow: Math.min(meId, targetId),
              userHigh: Math.max(meId, targetId),
              status: 'pending',
            }),
          );
          return created.id;
        });

        return toFriendshipView(await this.reload(friendshipId), meId);
      } catch (error) {
        if (isUniqueViolation(error) && attempt < MAX_SEND_ATTEMPTS) continue;
        if (isUniqueViolation(error)) throw new ConflictException('Заявка уже отправлена');
        throw error;
      }
    }
    throw new ConflictException('Не удалось отправить заявку, попробуйте ещё раз');
  }

  /** Принятие заявки: только получатель, только pending. Выполняется в транзакции. */
  async accept(meId: number, id: number): Promise<FriendshipView> {
    await this.dataSource.transaction(async (manager) => {
      const friendships = manager.getRepository(FriendshipEntity);

      const friendship = await friendships.findOne({ where: { id } });
      if (!friendship) throw new NotFoundException('Заявка не найдена');
      if (friendship.receiverId !== meId) {
        throw new ForbiddenException('Только получатель может принять заявку');
      }
      if (friendship.status !== 'pending') {
        throw new BadRequestException('Заявка уже обработана');
      }

      // Условный UPDATE защищает от двойного принятия при конкурентных запросах (PostgreSQL:
      // affected === 0, если статус уже изменили; better-sqlite3 не возвращает affected,
      // но его транзакции и так выполняются последовательно).
      const result = await friendships.update(
        { id, receiverId: meId, status: 'pending' },
        { status: 'accepted' },
      );
      if (result.affected === 0) throw new BadRequestException('Заявка уже обработана');
    });
    return toFriendshipView(await this.reload(id), meId);
  }

  /** Удаление дружбы или отмена/отклонение заявки любой из сторон. */
  async remove(meId: number, id: number): Promise<{ ok: true }> {
    const friendship = await this.friendships.findOne({ where: { id } });
    if (!friendship) throw new NotFoundException('Заявка не найдена');
    if (friendship.senderId !== meId && friendship.receiverId !== meId) {
      throw new ForbiddenException('Нет доступа к этой заявке');
    }
    await this.friendships.delete({ id });
    return { ok: true };
  }

  async areAcceptedFriends(userA: number, userB: number): Promise<boolean> {
    if (userA === userB) return false;
    const count = await this.friendships.count({
      where: [
        { senderId: userA, receiverId: userB, status: 'accepted' },
        { senderId: userB, receiverId: userA, status: 'accepted' },
      ],
    });
    return count > 0;
  }

  async getAcceptedFriendIds(userId: number): Promise<number[]> {
    const rows = await this.friendships.find({
      where: [
        { senderId: userId, status: 'accepted' },
        { receiverId: userId, status: 'accepted' },
      ],
      select: { id: true, senderId: true, receiverId: true },
    });
    const ids = new Set<number>();
    for (const row of rows) {
      ids.add(row.senderId === userId ? row.receiverId : row.senderId);
    }
    return [...ids];
  }
}
