import { Module } from '@nestjs/common';
import { AuthModule } from './auth/auth.module';
import { AirportConfigModule } from './config/airport-config.module';
import { GatewayModule } from './gateway/gateway.module';
import { RulesModule } from './rules/rules.module';

@Module({
  imports: [AuthModule, AirportConfigModule, RulesModule, GatewayModule],
})
export class AppModule {}
