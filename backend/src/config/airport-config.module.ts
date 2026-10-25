import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AirportConfigService } from './airport-config.service';
import { ApronConfigService } from './apron-config.service';

@Module({
  controllers: [AdminController],
  providers: [AirportConfigService, ApronConfigService],
  exports: [AirportConfigService, ApronConfigService],
})
export class AirportConfigModule {}
