import { BadRequestException, Body, Controller, Delete, Get, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuditLogService } from '../audit/audit-log.service';
import { Db } from '../db/db';
import { adminStore } from './admin-store';
import { requireAdmin } from './session';

/** The admin list: who may edit configs. ADMIN_CIDS in the environment only seeds it. */
@Controller('api/admin/admins')
export class AdminsController {
  constructor(
    private readonly audit: AuditLogService,
    private readonly db: Db,
  ) {}

  @Get()
  list(@Req() req: Request) {
    requireAdmin(req);
    return { admins: adminStore().list() };
  }

  @Post()
  add(@Body() body: { cid?: string }, @Req() req: Request) {
    return this.change(req, String(body.cid ?? '').trim(), 'admin added', (cid, by) => adminStore().add(cid, by));
  }

  @Delete(':cid')
  remove(@Param('cid') cid: string, @Req() req: Request) {
    return this.change(req, cid, 'admin removed', (c) => adminStore().remove(c));
  }

  private async change(req: Request, cid: string, action: string, fn: (cid: string, by: string) => void) {
    const user = requireAdmin(req);
    try {
      fn(cid, user.cid);
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
    this.audit.write({ kind: 'admin', by: user.cid, name: user.name, action, value: cid });
    await this.db.saved();
    return { admins: adminStore().list() };
  }
}
