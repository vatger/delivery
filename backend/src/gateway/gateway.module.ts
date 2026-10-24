import { Module } from '@nestjs/common';
import { RulesModule } from '../rules/rules.module';
import { AirportStateService } from '../state/airport-state.service';
import { CdmServerService } from '../state/cdm-server.service';
import { PluginGateway } from './plugin.gateway';
import { UiGateway } from './ui.gateway';

@Module({
  imports: [RulesModule],
  providers: [AirportStateService, CdmServerService, PluginGateway, UiGateway],
})
export class GatewayModule {}
