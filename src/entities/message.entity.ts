import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { FileType } from '../common/types';
import { UserEntity } from './user.entity';

@Entity('messages')
@Index(['chatId', 'id'])
export class MessageEntity {
  @PrimaryGeneratedColumn()
  id: number;

  /** 'friend-<id>' | 'event-<id>' */
  @Column({ type: 'varchar', length: 32 })
  chatId: string;

  @Column({ type: 'int' })
  senderId: number;

  @ManyToOne(() => UserEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'senderId' })
  sender: UserEntity;

  @Column({ type: 'text', default: '' })
  text: string;

  @Column({ type: 'varchar', length: 255, default: '' })
  fileUrl: string;

  @Column({ type: 'varchar', length: 16, default: '' })
  fileType: FileType | '';

  @Column({ type: 'varchar', length: 255, default: '' })
  fileName: string;

  @CreateDateColumn()
  createdAt: Date;
}
