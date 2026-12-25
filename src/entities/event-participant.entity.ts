import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { RsvpStatus } from '../common/types';
import { EventEntity } from './event.entity';
import { UserEntity } from './user.entity';

@Entity('event_participants')
@Index(['eventId', 'userId'], { unique: true })
@Index(['userId'])
export class EventParticipantEntity {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'int' })
  eventId: number;

  @ManyToOne(() => EventEntity, (event) => event.participants, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'eventId' })
  event: EventEntity;

  @Column({ type: 'int' })
  userId: number;

  @ManyToOne(() => UserEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user: UserEntity;

  @Column({ type: 'varchar', length: 16, default: 'invited' })
  status: RsvpStatus;

  @CreateDateColumn()
  createdAt: Date;
}
