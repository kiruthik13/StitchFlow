import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module';
import { AppLinksController } from './app-links.controller';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';

@Module({
  imports: [UsersModule],
  controllers: [AuthController, AppLinksController],
  providers: [AuthService],
  exports: [AuthService],
})
export class AuthModule {}
