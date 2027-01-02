import { Module } from '@nestjs/common';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { AirportConfigModule } from './config/airport-config.module';
import { DbModule } from './db/db.module';
import { GatewayModule } from './gateway/gateway.module';
import { RulesModule } from './rules/rules.module';

@Module({
  imports: [DbModule, AuditModule, AuthModule, AirportConfigModule, RulesModule, GatewayModule],
})
export class AppModule {}
