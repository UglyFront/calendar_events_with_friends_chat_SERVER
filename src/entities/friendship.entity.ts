import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { FriendshipStatus } from '../common/types';
import { UserEntity } from './user.entity';

@Entity('friendships')
@Index(['senderId'])
@Index(['receiverId'])
// Пара пользователей (min id, max id) уникальна в БД: защита от дублей заявок в обе стороны.
// Колонки nullable, чтобы synchronize мог добавить их в уже существующую БД (старые строки → NULL;
// в SQLite и PostgreSQL несколько NULL в уникальном индексе допустимы), новые строки всегда заполняют пару.
@Index(['userLow', 'userHigh'], { unique: true })
export class FriendshipEntity {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'int' })
  senderId: number;

  @ManyToOne(() => UserEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'senderId' })
  sender: UserEntity;

  @Column({ type: 'int' })
  receiverId: number;

  @ManyToOne(() => UserEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'receiverId' })
  receiver: UserEntity;

  @Column({ type: 'int', nullable: true })
  userLow: number | null;

  @Column({ type: 'int', nullable: true })
  userHigh: number | null;

  @Column({ type: 'varchar', length: 16, default: 'pending' })
  status: FriendshipStatus;

  @CreateDateColumn()
  createdAt: Date;
}
