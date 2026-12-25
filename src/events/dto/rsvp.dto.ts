import { IsIn } from 'class-validator';

export class RsvpDto {
  @IsIn(['going', 'declined'], { message: 'Статус должен быть going или declined' })
  status: 'going' | 'declined';
}
