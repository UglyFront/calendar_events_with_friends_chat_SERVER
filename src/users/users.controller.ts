import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { AvatarUploadInterceptor } from '../common/interceptors/avatar-upload.interceptor';
import { AuthUser, MeView, SearchUserView } from '../common/types';
import { STATIC_URL_PREFIX } from '../common/uploads';
import { UpdateMeDto } from './dto/update-me.dto';
import { UsersService } from './users.service';

@Controller('users')
@UseGuards(JwtAuthGuard)
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('search')
  async search(
    @CurrentUser() user: AuthUser,
    @Query('q') q?: string,
  ): Promise<{ users: SearchUserView[] }> {
    return { users: await this.usersService.search(user.id, q) };
  }

  @Patch('me')
  async updateMe(
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateMeDto,
  ): Promise<{ user: MeView }> {
    return { user: await this.usersService.updateMe(user.id, dto) };
  }

  @HttpCode(HttpStatus.OK)
  @Post('me/avatar')
  @UseInterceptors(AvatarUploadInterceptor)
  async uploadAvatar(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file?: Express.Multer.File,
  ): Promise<{ user: MeView }> {
    if (!file) throw new BadRequestException('Файл не загружен');
    return { user: await this.usersService.setAvatar(user.id, `${STATIC_URL_PREFIX}${file.filename}`) };
  }
}
