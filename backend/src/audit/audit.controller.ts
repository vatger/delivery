import { Controller, Get, MessageEvent, NotFoundException, Param, Req, Res, Sse } from '@nestjs/common';
import type { Request, Response } from 'express';
import { map, Observable } from 'rxjs';
import { requireAdmin } from '../auth/session';
import { AuditLogService } from './audit-log.service';

/** Audit log for admins: stored days, one day's entries, its file, and new entries as they come (server-sent events). */
@Controller('api/admin/log')
export class AuditController {
  constructor(private readonly audit: AuditLogService) {}

  @Get()
  days(@Req() req: Request) {
    requireAdmin(req);
    return { days: this.audit.days() };
  }

  @Sse('live')
  live(@Req() req: Request): Observable<MessageEvent> {
    requireAdmin(req);
    return this.audit.entries.pipe(map((data) => ({ data })));
  }

  @Get(':day')
  read(@Param('day') day: string, @Req() req: Request) {
    requireAdmin(req);
    return { day, entries: this.audit.read(day) };
  }

  @Get(':day/download')
  download(@Param('day') day: string, @Req() req: Request, @Res() res: Response) {
    requireAdmin(req);
    const file = this.audit.file(day);
    if (!file) throw new NotFoundException(`no log for ${day}`);
    res.download(file, `delivery-log-${day}.jsonl`);
  }
}
