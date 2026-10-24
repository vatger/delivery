import { Module } from '@nestjs/common';
import { AirportConfigModule } from './config/airport-config.module';
import { GatewayModule } from './gateway/gateway.module';
import { RulesModule } from './rules/rules.module';

@Module({
  imports: [AirportConfigModule, RulesModule, GatewayModule],
})
export class AppModule {}
