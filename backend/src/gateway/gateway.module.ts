import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AirportConfigModule } from '../config/airport-config.module';
import { RulesModule } from '../rules/rules.module';
import { AirportStateService } from '../state/airport-state.service';
import { CdmServerService } from '../state/cdm-server.service';
import { PluginGateway } from './plugin.gateway';
import { StandsController } from './stands.controller';
import { UiGateway } from './ui.gateway';

@Module({
  imports: [RulesModule, AuthModule, AirportConfigModule],
  controllers: [StandsController],
  providers: [AirportStateService, CdmServerService, PluginGateway, UiGateway],
})
export class GatewayModule {}
