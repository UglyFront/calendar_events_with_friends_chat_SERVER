import { IsInt, Max, Min } from 'class-validator';
import { MAX_INT32 } from '../../common/constants';

export class CreateFriendRequestDto {
  @IsInt({ message: 'userId должен быть целым числом' })
  @Min(1, { message: 'userId должен быть положительным числом' })
  @Max(MAX_INT32, { message: 'userId вне допустимого диапазона' })
  userId: number;
}
