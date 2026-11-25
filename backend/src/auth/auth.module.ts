import { Module } from '@nestjs/common';
import { AdminStore } from './admin-store';
import { AdminsController } from './admins.controller';
import { AuthController } from './auth.controller';
import { TokenStore } from './token-store';
import { VatsimFeedService } from './vatsim-feed.service';

@Module({
  controllers: [AuthController, AdminsController],
  providers: [AdminStore, TokenStore, VatsimFeedService],
  exports: [AdminStore, TokenStore, VatsimFeedService],
})
export class AuthModule {}
