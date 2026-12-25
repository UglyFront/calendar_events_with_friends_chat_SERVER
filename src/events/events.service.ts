import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { toEventView } from '../common/mappers';
import { DEFAULT_EVENT_COLOR, EventView } from '../common/types';
import { ChatReadEntity } from '../entities/chat-read.entity';
import { EventParticipantEntity } from '../entities/event-participant.entity';
import { EventEntity } from '../entities/event.entity';
import { MessageEntity } from '../entities/message.entity';
import { FriendsService } from '../friends/friends.service';
import { CreateEventDto, UpdateEventDto } from './dto/create-event.dto';

const ONLY_FRIENDS_MESSAGE = 'Приглашать можно только друзей';
const TIME_ORDER_MESSAGE = 'Время окончания должно быть позже времени начала';

function parseMinutes(time: string): number {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

@Injectable()
export class EventsService {
  constructor(
    @InjectRepository(EventEntity) private readonly events: Repository<EventEntity>,
    @InjectRepository(EventParticipantEntity)
    private readonly participants: Repository<EventParticipantEntity>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly friendsService: FriendsService,
  ) {}

  private async loadEvent(id: number, manager?: EntityManager): Promise<EventEntity | null> {
    const repository = manager ? manager.getRepository(EventEntity) : this.events;
    return repository.findOne({
      where: { id },
      relations: ['participants', 'participants.user'],
    });
  }

  private async loadEventOrFail(id: number, manager?: EntityManager): Promise<EventEntity> {
    const event = await this.loadEvent(id, manager);
    if (!event) throw new NotFoundException('Событие не найдено');
    return event;
  }

  private assertTimeRange(startTime: string, endTime: string): void {
    if (!(parseMinutes(endTime) > parseMinutes(startTime))) {
      throw new BadRequestException(TIME_ORDER_MESSAGE);
    }
  }

  /** Дедупликация и игнорирование владельца; некорректные id → 400. */
  private normalizeInviteeIds(ownerId: number, rawIds: number[]): number[] {
    const unique = new Set<number>();
    for (const raw of rawIds ?? []) {
      const id = Number(raw);
      if (!Number.isInteger(id) || id <= 0) throw new BadRequestException(ONLY_FRIENDS_MESSAGE);
      if (id !== ownerId) unique.add(id);
    }
    return [...unique];
  }

  /** Каждый приглашаемый должен быть принятым другом владельца (неизвестный id тоже → 400). */
  private async assertInviteesAreFriends(ownerId: number, inviteeIds: number[]): Promise<void> {
    if (inviteeIds.length === 0) return;
    const friendIds = new Set(await this.friendsService.getAcceptedFriendIds(ownerId));
    for (const id of inviteeIds) {
      if (!friendIds.has(id)) throw new BadRequestException(ONLY_FRIENDS_MESSAGE);
    }
  }

  async list(meId: number): Promise<EventView[]> {
    const rows = await this.participants.find({ where: { userId: meId } });
    const eventIds = [...new Set(rows.map((row) => row.eventId))];
    if (eventIds.length === 0) return [];

    const events = await this.events.find({
      where: { id: In(eventIds) },
      relations: ['participants', 'participants.user'],
    });
    return events
      .sort(
        (a, b) =>
          a.date.localeCompare(b.date) ||
          a.startTime.localeCompare(b.startTime) ||
          a.id - b.id,
      )
      .map((event) => toEventView(event, meId));
  }

  async getOne(meId: number, id: number): Promise<EventView> {
    const event = await this.loadEventOrFail(id);
    if (!event.participants.some((p) => p.userId === meId)) {
      throw new ForbiddenException('Нет доступа к событию');
    }
    return toEventView(event, meId);
  }

  async create(meId: number, dto: CreateEventDto): Promise<EventView> {
    this.assertTimeRange(dto.startTime, dto.endTime);
    const inviteeIds = this.normalizeInviteeIds(meId, dto.inviteeIds ?? []);
    await this.assertInviteesAreFriends(meId, inviteeIds);

    const eventId = await this.dataSource.transaction(async (manager) => {
      const events = manager.getRepository(EventEntity);
      const participants = manager.getRepository(EventParticipantEntity);

      const event = await events.save(
        events.create({
          name: dto.name,
          description: dto.description ?? '',
          color: dto.color ?? DEFAULT_EVENT_COLOR,
          date: dto.date,
          startTime: dto.startTime,
          endTime: dto.endTime,
          ownerId: meId,
        }),
      );

      const rows = [
        participants.create({ eventId: event.id, userId: meId, status: 'going' }),
        ...inviteeIds.map((userId) =>
          participants.create({ eventId: event.id, userId, status: 'invited' }),
        ),
      ];
      await participants.save(rows);
      return event.id;
    });

    return this.getOne(meId, eventId);
  }

  async update(meId: number, id: number, dto: UpdateEventDto): Promise<EventView> {
    const current = await this.loadEventOrFail(id);
    if (current.ownerId !== meId) {
      throw new ForbiddenException('Только организатор может изменить событие');
    }

    // Проверяем итоговый интервал: новое значение + существующее второе.
    const nextStart = dto.startTime !== undefined ? dto.startTime : current.startTime;
    const nextEnd = dto.endTime !== undefined ? dto.endTime : current.endTime;
    this.assertTimeRange(nextStart, nextEnd);

    let inviteeIds: number[] | undefined;
    if (dto.inviteeIds !== undefined) {
      inviteeIds = this.normalizeInviteeIds(meId, dto.inviteeIds);
      // Новые приглашённые должны быть принятыми друзьями; уже добавленные участники
      // сохраняются, даже если дружба с ними была удалена после приглашения.
      const existingInviteeIds = new Set(
        current.participants.filter((p) => p.userId !== current.ownerId).map((p) => p.userId),
      );
      const newInviteeIds = inviteeIds.filter((userId) => !existingInviteeIds.has(userId));
      await this.assertInviteesAreFriends(meId, newInviteeIds);
    }

    await this.dataSource.transaction(async (manager) => {
      const events = manager.getRepository(EventEntity);
      const participants = manager.getRepository(EventParticipantEntity);

      const event = await events.findOne({ where: { id } });
      if (!event) throw new NotFoundException('Событие не найдено');

      if (dto.name !== undefined) event.name = dto.name;
      if (dto.description !== undefined) event.description = dto.description;
      if (dto.color !== undefined) event.color = dto.color;
      if (dto.date !== undefined) event.date = dto.date;
      if (dto.startTime !== undefined) event.startTime = dto.startTime;
      if (dto.endTime !== undefined) event.endTime = dto.endTime;
      await events.save(event);

      if (inviteeIds !== undefined) {
        const existing = await participants.find({ where: { eventId: id } });
        const nonOwner = existing.filter((p) => p.userId !== event.ownerId);
        const existingByUser = new Map(nonOwner.map((p) => [p.userId, p]));
        const wanted = new Set(inviteeIds);

        // Удаляем тех, кого больше нет в списке
        const toRemove = nonOwner.filter((p) => !wanted.has(p.userId));
        if (toRemove.length > 0) {
          await participants.delete({ id: In(toRemove.map((p) => p.id)) });
        }

        // Новые — как invited; существующие сохраняют свой RSVP-статус
        const toAdd = inviteeIds.filter((userId) => !existingByUser.has(userId));
        if (toAdd.length > 0) {
          await participants.save(
            toAdd.map((userId) =>
              participants.create({ eventId: id, userId, status: 'invited' }),
            ),
          );
        }
      }
    });

    const fresh = await this.loadEventOrFail(id);
    return toEventView(fresh, meId);
  }

  async rsvp(meId: number, id: number, status: 'going' | 'declined'): Promise<EventView> {
    const event = await this.loadEventOrFail(id);
    const mine = event.participants.find((p) => p.userId === meId);
    if (!mine) throw new ForbiddenException('Нет доступа к событию');
    if (event.ownerId === meId && status === 'declined') {
      throw new BadRequestException('Организатор не может отказаться от события');
    }
    mine.status = status;
    await this.participants.save(mine);
    const fresh = await this.loadEventOrFail(id);
    return toEventView(fresh, meId);
  }

  async remove(meId: number, id: number): Promise<{ ok: true }> {
    const event = await this.events.findOne({ where: { id } });
    if (!event) throw new NotFoundException('Событие не найдено');
    if (event.ownerId !== meId) {
      throw new ForbiddenException('Только организатор может удалить событие');
    }

    const chatId = `event-${id}`;
    await this.dataSource.transaction(async (manager) => {
      await manager.getRepository(MessageEntity).delete({ chatId });
      await manager.getRepository(ChatReadEntity).delete({ chatId });
      await manager.getRepository(EventParticipantEntity).delete({ eventId: id });
      await manager.getRepository(EventEntity).delete({ id });
    });
    return { ok: true };
  }
}
