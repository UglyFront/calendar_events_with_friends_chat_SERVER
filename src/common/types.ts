export type UserStatus = 'Online' | 'Offline';
export type FriendshipStatus = 'pending' | 'accepted';
export type RsvpStatus = 'going' | 'invited' | 'declined';
export type FileType = 'image' | 'video' | 'audio' | 'file';
export type ChatType = 'friend' | 'event';
export type FriendshipDirection = 'incoming' | 'outgoing' | 'friends';
export type SearchRelation = 'none' | 'friend' | 'outgoing' | 'incoming';

export const FILE_TYPES: FileType[] = ['image', 'video', 'audio', 'file'];

export const DEFAULT_EVENT_COLOR = '#FF5A2D';

/** Данные пользователя, которые кладутся в req.user после проверки JWT. */
export interface AuthUser {
  id: number;
  login: string;
}

export interface UserPublicView {
  id: number;
  name: string;
  login: string;
  img: string;
  statusText: string;
  status: UserStatus;
}

export interface MeView extends UserPublicView {
  email: string;
}

export interface FriendshipView {
  id: number;
  status: FriendshipStatus;
  direction: FriendshipDirection;
  friend: UserPublicView;
  createdAt: string;
}

export interface SearchUserView extends UserPublicView {
  relation: SearchRelation;
}

export interface EventParticipantView {
  user: UserPublicView;
  status: RsvpStatus;
}

export interface EventView {
  id: number;
  name: string;
  description: string;
  color: string;
  date: string;
  startTime: string;
  endTime: string;
  ownerId: number;
  myStatus: RsvpStatus;
  participants: EventParticipantView[];
  createdAt: string;
  updatedAt: string;
}

export interface MessageView {
  id: number;
  chatId: string;
  senderId: number;
  text: string;
  fileUrl: string;
  fileType: FileType | '';
  fileName: string;
  createdAt: string;
  user: UserPublicView;
}

export interface EventBriefView {
  id: number;
  name: string;
  color: string;
  date: string;
  startTime: string;
  endTime: string;
  ownerId: number;
}

export interface ChatSummaryView {
  id: string;
  type: ChatType;
  title: string;
  friend?: UserPublicView;
  event?: EventBriefView;
  lastMessage: MessageView | null;
  unread: number;
  updatedAt: string;
}

export interface AttachmentView {
  url: string;
  type: FileType;
  name: string;
  size: number;
}

export interface SendMessageInput {
  text?: unknown;
  attachment?: unknown;
}
