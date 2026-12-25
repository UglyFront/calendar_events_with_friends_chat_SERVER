import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { ParseIdPipe } from '../common/pipes/parse-id.pipe';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { AuthUser, FriendshipView } from '../common/types';
import { CreateFriendRequestDto } from './dto/create-friend-request.dto';
import { FriendsService } from './friends.service';

@Controller('friends')
@UseGuards(JwtAuthGuard)
export class FriendsController {
  constructor(private readonly friendsService: FriendsService) {}

  @Get()
  async list(@CurrentUser() user: AuthUser): Promise<{ friends: FriendshipView[] }> {
    return { friends: await this.friendsService.list(user.id) };
  }

  @Post('requests')
  async createRequest(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateFriendRequestDto,
  ): Promise<{ friendship: FriendshipView }> {
    return { friendship: await this.friendsService.sendRequest(user.id, dto.userId) };
  }

  @HttpCode(HttpStatus.OK)
  @Post('requests/:id/accept')
  async acceptRequest(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIdPipe) id: number,
  ): Promise<{ friendship: FriendshipView }> {
    return { friendship: await this.friendsService.accept(user.id, id) };
  }

  @Delete(':id')
  remove(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIdPipe) id: number,
  ): Promise<{ ok: true }> {
    return this.friendsService.remove(user.id, id);
  }
}
