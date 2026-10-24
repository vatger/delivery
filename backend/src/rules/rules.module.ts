import { Module } from '@nestjs/common';
import { AirportConfigModule } from '../config/airport-config.module';
import { RulesService } from './rules.service';

@Module({
  imports: [AirportConfigModule],
  providers: [RulesService],
  exports: [RulesService],
})
export class RulesModule {}
