import { EventEntity } from '../entities/event.entity';
import { EventParticipantEntity } from '../entities/event-participant.entity';
import { FriendshipEntity } from '../entities/friendship.entity';
import { MessageEntity } from '../entities/message.entity';
import { UserEntity } from '../entities/user.entity';
import {
  EventParticipantView,
  EventView,
  FriendshipDirection,
  FriendshipView,
  MeView,
  MessageView,
  RsvpStatus,
  UserPublicView,
} from './types';

/** Приводит Date/строку к ISO-8601. */
export function toIso(value: Date | string | null | undefined): string {
  if (!value) return new Date(0).toISOString();
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
}

/** UserPublic — строго перечисленные поля, без password/email/служебных колонок. */
export function toUserPublic(user: UserEntity): UserPublicView {
  return {
    id: Number(user.id),
    name: user.name,
    login: user.login,
    img: user.img || '',
    statusText: user.statusText || '',
    status: user.status,
  };
}

/** Me = UserPublic + email. Пароль и прочие поля никогда не попадают в ответ. */
export function toMe(user: UserEntity): MeView {
  return { ...toUserPublic(user), email: user.email };
}

export function friendshipDirection(friendship: FriendshipEntity, meId: number): FriendshipDirection {
  if (friendship.status === 'accepted') return 'friends';
  return friendship.senderId === meId ? 'outgoing' : 'incoming';
}

export function toFriendshipView(friendship: FriendshipEntity, meId: number): FriendshipView {
  const other = friendship.senderId === meId ? friendship.receiver : friendship.sender;
  return {
    id: Number(friendship.id),
    status: friendship.status,
    direction: friendshipDirection(friendship, meId),
    friend: toUserPublic(other),
    createdAt: toIso(friendship.createdAt),
  };
}

export function toEventParticipantView(participant: EventParticipantEntity): EventParticipantView {
  return { user: toUserPublic(participant.user), status: participant.status };
}

/** Организатор всегда первый, остальные — по имени, затем по id. */
export function sortEventParticipants(
  participants: EventParticipantEntity[],
  ownerId: number,
): EventParticipantEntity[] {
  return [...participants].sort((a, b) => {
    const aOwner = a.userId === ownerId;
    const bOwner = b.userId === ownerId;
    if (aOwner !== bOwner) return aOwner ? -1 : 1;
    const byName = (a.user?.name ?? '').localeCompare(b.user?.name ?? '', 'ru');
    return byName !== 0 ? byName : a.userId - b.userId;
  });
}

export function toEventView(event: EventEntity, meId: number): EventView {
  const participants = sortEventParticipants(event.participants ?? [], event.ownerId);
  const mine = participants.find((p) => p.userId === meId);
  return {
    id: Number(event.id),
    name: event.name,
    description: event.description || '',
    color: event.color,
    date: event.date,
    startTime: event.startTime,
    endTime: event.endTime,
    ownerId: Number(event.ownerId),
    myStatus: (mine?.status ?? 'invited') as RsvpStatus,
    participants: participants.filter((p) => !!p.user).map(toEventParticipantView),
    createdAt: toIso(event.createdAt),
    updatedAt: toIso(event.updatedAt),
  };
}

export function toMessageView(
  message: MessageEntity,
  sender?: UserEntity,
  decrypt?: (value: string) => string,
): MessageView {
  const user = sender ?? message.sender;
  const rawText = message.text || '';
  return {
    id: Number(message.id),
    chatId: message.chatId,
    senderId: Number(message.senderId),
    text: rawText && decrypt ? decrypt(rawText) : rawText,
    fileUrl: message.fileUrl || '',
    fileType: (message.fileType || '') as MessageView['fileType'],
    fileName: message.fileName || '',
    createdAt: toIso(message.createdAt),
    user: user
      ? toUserPublic(user)
      : { id: Number(message.senderId), name: '', login: '', img: '', statusText: '', status: 'Offline' },
  };
}
