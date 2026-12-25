import {
  Column,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('chat_reads')
@Index(['userId', 'chatId'], { unique: true })
export class ChatReadEntity {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'int' })
  userId: number;

  @Column({ type: 'varchar', length: 32 })
  chatId: string;

  @Column({ type: 'int', default: 0 })
  lastReadMessageId: number;

  @UpdateDateColumn()
  updatedAt: Date;
}
