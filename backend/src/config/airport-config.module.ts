import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AirportConfigService } from './airport-config.service';
import { ApronConfigService } from './apron-config.service';
import { ConfigStore } from './config-store';
import { DclConfigService } from './dcl-config.service';

@Module({
  controllers: [AdminController],
  providers: [ConfigStore, AirportConfigService, ApronConfigService, DclConfigService],
  exports: [AirportConfigService, ApronConfigService, DclConfigService],
})
export class AirportConfigModule {}
