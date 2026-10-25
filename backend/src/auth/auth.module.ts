import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { TokenStore } from './token-store';
import { VatsimFeedService } from './vatsim-feed.service';

@Module({
  controllers: [AuthController],
  providers: [TokenStore, VatsimFeedService],
  exports: [TokenStore, VatsimFeedService],
})
export class AuthModule {}
