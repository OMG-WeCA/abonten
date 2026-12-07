import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CapabilitiesGuard } from '../capabilities/capabilities.guard';
import {
  AdminAuditLogsQueryDto,
  AdminBillboardsQueryDto,
  BulkModerateBillboardsDto,
  CreateAdminMarketDto,
  CreateNegotiatedRateDto,
  ModerateBillboardStatusDto,
  RevokeNegotiatedRateDto,
  UpdateAdminBillboardDto,
  UpdateOrganizationAiVoiceDto,
  UpdateOrganizationStatusDto,
} from './dto/platform-control-plane.dto';
import {
  PlatformControlPlaneService,
  type PlatformAdminActor,
} from './platform-control-plane.service';

@ApiTags('platform-admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, CapabilitiesGuard)
@ApiResponse({ status: 401, description: 'Signed-in session required' })
@ApiResponse({ status: 403, description: 'Platform admin privileges required' })
@Controller('platform-admin')
export class PlatformControlPlaneController {
  constructor(private readonly service: PlatformControlPlaneService) {}

  private actor(req: Request & { user: AuthenticatedUser }): PlatformAdminActor {
    const header = req.headers['x-org-id'];
    return {
      userId: req.user.userId,
      organizationId: typeof header === 'string' ? header : (req.user.activeOrgId ?? ''),
      ip: req.ip,
    };
  }

  @Get('overview')
  @ApiOperation({ summary: 'Live Super Admin Command Center overview across all WeCA tenants' })
  overview(@Req() req: Request & { user: AuthenticatedUser }) {
    return this.service.getOverview(this.actor(req));
  }

  @Get('billboards')
  @ApiOperation({ summary: 'List & filter ALL billboards across all media partners' })
  listBillboards(
    @Req() req: Request & { user: AuthenticatedUser },
    @Query() query: AdminBillboardsQueryDto,
  ) {
    return this.service.listBillboards(this.actor(req), query);
  }

  @Get('billboards/export.csv')
  @ApiOperation({ summary: 'Export filtered global billboards inventory to CSV' })
  async exportBillboardsCsv(
    @Req() req: Request & { user: AuthenticatedUser },
    @Res({ passthrough: true }) res: Response,
    @Query() query: AdminBillboardsQueryDto,
  ) {
    const buffer = await this.service.exportBillboardsCsv(this.actor(req), query);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="abonten_global_billboards_${new Date().toISOString().slice(0, 10)}.csv"`,
    );
    return new StreamableFile(buffer, {
      type: 'text/csv; charset=utf-8',
      length: buffer.length,
    });
  }

  @Post('billboards/bulk-status')
  @ApiOperation({ summary: 'Apply bulk moderation status transition to selected billboards' })
  bulkStatus(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() dto: BulkModerateBillboardsDto,
  ) {
    return this.service.bulkModerateBillboards(this.actor(req), dto);
  }

  @Get('billboards/:id')
  @ApiOperation({ summary: 'Inspect a billboard with faces, rate cards, bookings, and audit trail' })
  billboardDetail(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.getBillboardDetail(this.actor(req), id);
  }

  @Patch('billboards/:id')
  @ApiOperation({ summary: 'Edit billboard listing metadata (recorded in append-only audit log)' })
  updateBillboard(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAdminBillboardDto,
  ) {
    return this.service.updateBillboard(this.actor(req), id, dto);
  }

  @Post('billboards/:id/status')
  @ApiOperation({ summary: 'Approve/list, reject, suspend, reinstate, or decommission a billboard' })
  moderateStatus(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ModerateBillboardStatusDto,
  ) {
    return this.service.moderateBillboardStatus(this.actor(req), id, dto);
  }

  @Get('organizations')
  @ApiOperation({ summary: 'List all tenant organizations with member, site, and campaign counts' })
  listOrganizations(@Req() req: Request & { user: AuthenticatedUser }) {
    return this.service.listOrganizations(this.actor(req));
  }

  @Patch('organizations/:id/status')
  @ApiOperation({ summary: 'Activate or suspend a tenant organization (audit-logged)' })
  updateOrganizationStatus(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateOrganizationStatusDto,
  ) {
    return this.service.updateOrganizationStatus(this.actor(req), id, dto);
  }

  @Patch('organizations/:id/ai-voice')
  @ApiOperation({ summary: 'Enable/disable live voice co-planning and configure max session duration per organization (audit-logged)' })
  updateOrganizationAiVoice(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateOrganizationAiVoiceDto,
  ) {
    return this.service.updateOrganizationAiVoice(this.actor(req), id, dto);
  }

  @Get('ai-usage')
  @ApiOperation({ summary: 'Read platform-wide AI token accounting and estimated USD spend across all AI features' })
  getAiUsageSummary(
    @Req() req: Request & { user: AuthenticatedUser },
    @Query('days') days?: string,
  ) {
    const parsedDays = days ? Number(days) : 30;
    return this.service.getAiUsageSummary(
      this.actor(req),
      Number.isFinite(parsedDays) && parsedDays > 0 ? parsedDays : 30,
    );
  }

  @Get('audit-logs')
  @ApiOperation({ summary: 'Query append-only platform audit logs with filters' })
  listAuditLogs(
    @Req() req: Request & { user: AuthenticatedUser },
    @Query() query: AdminAuditLogsQueryDto,
  ) {
    return this.service.listAuditLogs(this.actor(req), query);
  }

  @Get('audit-logs/export.csv')
  @ApiOperation({ summary: 'Export filtered append-only audit logs to CSV' })
  async exportAuditLogsCsv(
    @Req() req: Request & { user: AuthenticatedUser },
    @Res({ passthrough: true }) res: Response,
    @Query() query: AdminAuditLogsQueryDto,
  ) {
    const buffer = await this.service.exportAuditLogsCsv(this.actor(req), query);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="abonten_audit_logs_${new Date().toISOString().slice(0, 10)}.csv"`,
    );
    return new StreamableFile(buffer, {
      type: 'text/csv; charset=utf-8',
      length: buffer.length,
    });
  }

  @Get('markets')
  @ApiOperation({ summary: 'List configured WeCA markets and live FX reference rates' })
  getMarketsAndFx(@Req() req: Request & { user: AuthenticatedUser }) {
    return this.service.getMarketsAndFx(this.actor(req));
  }

  @Post('markets')
  @ApiOperation({ summary: 'Add a new WeCA market reference record (audit-logged)' })
  createMarket(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() dto: CreateAdminMarketDto,
  ) {
    return this.service.createMarket(this.actor(req), dto);
  }

  @Get('negotiated-rates')
  @ApiOperation({
    summary: 'List all platform negotiated rate proposals, eligible partner sites with rack rates, and targetable agencies/brands',
  })
  listNegotiatedRates(@Req() req: Request & { user: AuthenticatedUser }) {
    return this.service.listNegotiatedRates(this.actor(req));
  }

  @Post('negotiated-rates')
  @ApiOperation({
    summary: 'Propose a negotiated rate card for a partner site targeting specific agencies and/or brands (awaits partner 1-click accept)',
  })
  proposeNegotiatedRate(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() dto: CreateNegotiatedRateDto,
  ) {
    return this.service.proposeNegotiatedRate(this.actor(req), dto);
  }

  @Post('negotiated-rates/:rateCardId/revoke')
  @ApiOperation({ summary: 'Revoke an active or pending negotiated rate card (audit-logged)' })
  revokeNegotiatedRate(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('rateCardId', ParseUUIDPipe) rateCardId: string,
    @Body() dto: RevokeNegotiatedRateDto,
  ) {
    return this.service.revokeNegotiatedRate(this.actor(req), rateCardId, dto);
  }
}
