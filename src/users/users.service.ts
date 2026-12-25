import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { toMe, toUserPublic } from '../common/mappers';
import { resolveUploadDir } from '../common/paths';
import { MeView, SearchRelation, SearchUserView, UserStatus } from '../common/types';
import { removeStaticFile } from '../common/uploads';
import { FriendshipEntity } from '../entities/friendship.entity';
import { MessageEntity } from '../entities/message.entity';
import { UserEntity } from '../entities/user.entity';
import { UpdateMeDto } from './dto/update-me.dto';

const SEARCH_LIMIT = 20;

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(UserEntity) private readonly users: Repository<UserEntity>,
    @InjectRepository(FriendshipEntity) private readonly friendships: Repository<FriendshipEntity>,
    @InjectRepository(MessageEntity) private readonly messages: Repository<MessageEntity>,
    private readonly config: ConfigService,
  ) {}

  async findById(id: number): Promise<UserEntity> {
    const user = await this.users.findOne({ where: { id } });
    if (!user) throw new NotFoundException('Пользователь не найден');
    return user;
  }

  async updateMe(userId: number, dto: UpdateMeDto): Promise<MeView> {
    const user = await this.findById(userId);
    if (dto.name !== undefined) user.name = dto.name;
    if (dto.statusText !== undefined) user.statusText = dto.statusText;
    await this.users.save(user);
    return toMe(user);
  }

  /** Обновляет аватар и удаляет прежний файл из UPLOAD_DIR (если он был и отличается от нового). */
  async setAvatar(userId: number, imageUrl: string): Promise<MeView> {
    const user = await this.findById(userId);
    const previousUrl = user.img || '';
    user.img = imageUrl;
    await this.users.save(user);
    if (previousUrl && previousUrl !== imageUrl) {
      // Старый файл удаляем, только если на него не ссылается ни одно сообщение
      const referencedByMessages = await this.messages.count({ where: { fileUrl: previousUrl } });
      if (referencedByMessages === 0) {
        removeStaticFile(resolveUploadDir(this.config), previousUrl);
      }
    }
    return toMe(user);
  }

  async setStatus(userId: number, status: UserStatus): Promise<void> {
    await this.users.update({ id: userId }, { status });
  }

  /** Сбрасывает статусы присутствия всех пользователей в Offline (вызывается при старте/остановке сервера). */
  async resetAllStatuses(): Promise<void> {
    await this.users
      .createQueryBuilder()
      .update(UserEntity)
      .set({ status: 'Offline' })
      .where('status != :status', { status: 'Offline' })
      .execute();
  }

  /**
   * Поиск по name/login (регистронезависимая подстрока, Unicode/Cyrillic через JS toLowerCase),
   * без текущего пользователя, максимум 20, сортировка по имени.
   * Из БД читаются только нужные колонки (без email/password/createdAt) и только мои дружбы.
   */
  async search(currentUserId: number, rawQuery: unknown): Promise<SearchUserView[]> {
    const query = (typeof rawQuery === 'string' ? rawQuery : '').trim().toLowerCase();
    if (query.length < 1) return [];

    const [allUsers, friendships] = await Promise.all([
      this.users.find({
        select: { id: true, name: true, login: true, img: true, statusText: true, status: true },
      }),
      this.friendships.find({
        where: [{ senderId: currentUserId }, { receiverId: currentUserId }],
        select: { id: true, senderId: true, receiverId: true, status: true },
      }),
    ]);

    const relations = new Map<number, SearchRelation>();
    for (const friendship of friendships) {
      const otherId =
        friendship.senderId === currentUserId ? friendship.receiverId : friendship.senderId;
      let relation: SearchRelation;
      if (friendship.status === 'accepted') relation = 'friend';
      else if (friendship.senderId === currentUserId) relation = 'outgoing';
      else relation = 'incoming';
      // accepted имеет приоритет, если по какой-то причине есть несколько записей на пару
      if (!relations.has(otherId) || relation === 'friend') relations.set(otherId, relation);
    }

    return allUsers
      .filter(
        (user) =>
          user.id !== currentUserId &&
          (user.name.toLowerCase().includes(query) || user.login.toLowerCase().includes(query)),
      )
      .sort((a, b) => a.name.localeCompare(b.name, 'ru') || a.id - b.id)
      .slice(0, SEARCH_LIMIT)
      .map((user) => ({
        ...toUserPublic(user),
        relation: relations.get(user.id) ?? 'none',
      }));
  }
}
