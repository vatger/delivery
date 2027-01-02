import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { AuditLogService } from '../audit/audit-log.service';
import { requireAdmin } from '../auth/session';
import { Db } from '../db/db';
import { DCL_FIELDS } from '../state/dcl';
import { AirportConfigService, validateAirport } from './airport-config.service';
import { ApronConfig } from './apron';
import { ApronConfigService, validateApron } from './apron-config.service';
import { airacAt, nextAiracs } from './config-store';
import { DclConfigService, dclConfigSchema, dclPreviews, validateDcl } from './dcl-config.service';

const icaoParam = (icao: string) => {
  if (!/^[A-Z]{4}$/.test(icao)) throw new BadRequestException('ICAO must be four letters');
  return icao;
};

const saveSchema = z.object({ wef: z.string().datetime(), comment: z.string().max(500).default(''), config: z.unknown() });

/** Config versions for admins (admin list): list, read, validate, save, delete. */
@Controller('api/admin/configs')
export class AdminController {
  constructor(
    private readonly configs: AirportConfigService,
    private readonly aprons: ApronConfigService,
    private readonly dcl: DclConfigService,
    private readonly audit: AuditLogService,
    private readonly db: Db,
  ) {}

  private logged(user: { cid: string; name: string }, action: string, airport?: string, value?: string) {
    this.audit.write({ airport, kind: 'admin', by: user.cid, name: user.name, action, value });
  }

  @Get()
  list(@Req() req: Request) {
    requireAdmin(req);
    const store = this.configs.store;
    // every airport anything is known for: stored SID versions, an apron config, or a plugin's live vSID config
    const dclTexts = this.dcl.meta().config.texts;
    const icaos = [
      ...new Set([...store.airports(), ...this.aprons.airports(), ...this.configs.liveAirports(), ...dclTexts.flatMap((t) => t.airports)]),
    ].sort();
    const airports = Object.fromEntries(
      icaos.map((icao) => [
        icao,
        {
          activeId: this.configs.activeId(icao) ?? null,
          versions: store.versions(icao).map(({ id, version: { wef, updatedBy, updatedAt, comment } }) => ({
            id,
            wef,
            airac: airacAt(Date.parse(wef)).ident,
            updatedBy,
            updatedAt,
            comment,
          })),
          live: this.configs.liveConfig(icao) ? { source: this.configs.liveConfig(icao)!.source } : null,
        },
      ]),
    );
    const apron = Object.fromEntries(icaos.map((icao) => [icao, this.aprons.meta(icao) ?? null]));
    const dcl = Object.fromEntries(icaos.map((icao) => [icao, dclTexts.find((t) => t.airports.includes(icao))?.name ?? null]));
    return { airports, apron, dcl, airac: { current: airacAt(Date.now()), next: nextAiracs(Date.now(), 6) } };
  }

  /** Apron frequencies by stand; one config per airport, no versions. */
  @Get('apron/:icao')
  getApron(@Param('icao') icao: string, @Req() req: Request) {
    requireAdmin(req);
    return this.aprons.meta(icaoParam(icao)) ?? { config: { rules: [] }, updatedBy: null, updatedAt: null };
  }

  @Post('apron/:icao')
  async saveApron(@Param('icao') icao: string, @Body() body: { config?: unknown; validateOnly?: boolean }, @Req() req: Request) {
    const user = requireAdmin(req);
    const errors = validateApron(body.config);
    if (body.validateOnly) return { ok: errors.length === 0, errors };
    if (errors.length) throw new BadRequestException(errors);
    this.aprons.save(icaoParam(icao), body.config as ApronConfig, user.cid);
    this.logged(user, 'apron config saved', icao);
    await this.db.saved();
    return { ok: true, errors: [] };
  }

  /** PDC texts of all airports, with the flight placeholders the editor offers. */
  @Get('dcl')
  getDcl(@Req() req: Request) {
    requireAdmin(req);
    const { config, updatedBy, updatedAt } = this.dcl.meta();
    return { config, updatedBy, updatedAt, fields: DCL_FIELDS, previews: dclPreviews(config) };
  }

  /** Validates (validateOnly) or saves the PDC texts; both answer with the filled previews. */
  @Post('dcl')
  async saveDcl(@Body() body: { config?: unknown; validateOnly?: boolean }, @Req() req: Request) {
    const user = requireAdmin(req);
    const errors = validateDcl(body.config);
    if (errors.length) return { ok: false, errors, previews: [] };
    const config = dclConfigSchema.parse(body.config);
    if (!body.validateOnly) {
      this.dcl.save(config, user.cid);
      this.logged(user, 'PDC texts saved');
      await this.db.saved();
    }
    return { ok: true, errors: [], previews: dclPreviews(config) };
  }

  /** The vSID config a connected plugin sends for the airport, to take over as a stored version. */
  @Get('live/:icao')
  getLive(@Param('icao') icao: string, @Req() req: Request) {
    requireAdmin(req);
    const live = this.configs.liveConfig(icaoParam(icao));
    if (!live) throw new NotFoundException(`no plugin sends a vSID config for ${icao} right now`);
    return { source: live.source, config: live.raw };
  }

  @Get(':icao/:id')
  get(@Param('icao') icao: string, @Param('id') id: string, @Req() req: Request) {
    requireAdmin(req);
    const v = this.configs.store.versions(icaoParam(icao)).find((x) => x.id === id);
    if (!v) throw new NotFoundException();
    return { id, ...v.version };
  }

  @Post('validate')
  validate(@Body() body: { icao?: string; config?: unknown }, @Req() req: Request) {
    requireAdmin(req);
    const errors = validateAirport(icaoParam(body.icao ?? ''), body.config);
    return { ok: errors.length === 0, errors };
  }

  /** Creates or replaces the version with this WEF. A WEF in the past makes it active right away. */
  @Post(':icao')
  async save(@Param('icao') icao: string, @Body() body: unknown, @Req() req: Request) {
    const user = requireAdmin(req);
    const parsed = saveSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
    const { wef, comment, config } = parsed.data;
    const errors = validateAirport(icaoParam(icao), config);
    if (errors.length) throw new BadRequestException(errors);
    const id = this.configs.store.save(icao, {
      wef: new Date(wef).toISOString(),
      comment,
      config,
      updatedBy: user.cid,
      updatedAt: new Date().toISOString(),
    });
    this.configs.reload(icao);
    this.logged(user, 'SID config saved', icao, `${id} WEF ${wef}${comment ? `: ${comment}` : ''}`);
    await this.db.saved();
    return { id };
  }

  @Delete(':icao/:id')
  async remove(@Param('icao') icao: string, @Param('id') id: string, @Req() req: Request) {
    const user = requireAdmin(req);
    if (this.configs.activeId(icaoParam(icao)) === id) throw new BadRequestException('the active version cannot be deleted');
    if (!this.configs.store.versions(icao).some((x) => x.id === id)) throw new NotFoundException();
    this.configs.store.delete(icao, id, user.cid);
    this.configs.reload(icao);
    this.logged(user, 'SID config deleted', icao, id);
    await this.db.saved();
    return { ok: true };
  }
}
