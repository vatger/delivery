import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AirportConfigService } from './airport-config.service';
import { ApronConfigService } from './apron-config.service';
import { DclConfigService } from './dcl-config.service';

@Module({
  controllers: [AdminController],
  providers: [AirportConfigService, ApronConfigService, DclConfigService],
  exports: [AirportConfigService, ApronConfigService, DclConfigService],
})
export class AirportConfigModule {}
