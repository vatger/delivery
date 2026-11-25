import { BadRequestException, Controller, Get, Param, Req } from '@nestjs/common';
import type { Request } from 'express';
import { requireAdmin } from '../auth/session';
import { AirportStateService } from '../state/airport-state.service';

/** Stand names per airport for the admin apron view: which stands a rule covers. */
@Controller('api/admin/stands')
export class StandsController {
  constructor(private readonly state: AirportStateService) {}

  @Get(':icao')
  stands(@Param('icao') icao: string, @Req() req: Request) {
    requireAdmin(req);
    if (!/^[A-Z]{4}$/.test(icao)) throw new BadRequestException('ICAO must be four letters');
    return this.state.standNames(icao);
  }
}
