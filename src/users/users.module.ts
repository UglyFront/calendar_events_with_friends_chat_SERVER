import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { AvatarUploadInterceptor } from '../common/interceptors/avatar-upload.interceptor';
import { FriendshipEntity } from '../entities/friendship.entity';
import { MessageEntity } from '../entities/message.entity';
import { UserEntity } from '../entities/user.entity';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

@Module({
  imports: [TypeOrmModule.forFeature([UserEntity, FriendshipEntity, MessageEntity]), AuthModule],
  controllers: [UsersController],
  providers: [UsersService, AvatarUploadInterceptor],
  exports: [UsersService],
})
export class UsersModule {}
