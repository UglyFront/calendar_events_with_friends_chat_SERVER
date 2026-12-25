import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { DEFAULT_EVENT_COLOR } from '../common/types';
import { EventParticipantEntity } from './event-participant.entity';
import { UserEntity } from './user.entity';

@Entity('events')
@Index(['ownerId'])
export class EventEntity {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'varchar', length: 80 })
  name: string;

  @Column({ type: 'text', default: '' })
  description: string;

  @Column({ type: 'varchar', length: 7, default: DEFAULT_EVENT_COLOR })
  color: string;

  /** 'YYYY-MM-DD' */
  @Column({ type: 'varchar', length: 10 })
  date: string;

  /** 'HH:mm' */
  @Column({ type: 'varchar', length: 5 })
  startTime: string;

  /** 'HH:mm' */
  @Column({ type: 'varchar', length: 5 })
  endTime: string;

  @Column({ type: 'int' })
  ownerId: number;

  @ManyToOne(() => UserEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'ownerId' })
  owner: UserEntity;

  @OneToMany(() => EventParticipantEntity, (participant) => participant.event)
  participants: EventParticipantEntity[];

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
