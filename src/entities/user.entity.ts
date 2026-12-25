import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { UserStatus } from '../common/types';

@Entity('users')
export class UserEntity {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'varchar', length: 60 })
  name: string;

  @Column({ type: 'varchar', length: 30, unique: true })
  login: string;

  @Column({ type: 'varchar', length: 255, unique: true })
  email: string;

  /** Хеш пароля. Никогда не выбирается по умолчанию и не попадает в ответы. */
  @Column({ type: 'varchar', length: 255, select: false })
  password: string;

  @Column({ type: 'varchar', length: 255, default: '' })
  img: string;

  @Column({ type: 'varchar', length: 80, default: '' })
  statusText: string;

  @Column({ type: 'varchar', length: 16, default: 'Offline' })
  status: UserStatus;

  @CreateDateColumn()
  createdAt: Date;
}
