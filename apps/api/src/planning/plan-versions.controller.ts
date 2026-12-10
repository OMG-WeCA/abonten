import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CapabilitiesGuard } from '../capabilities/capabilities.guard';
import { Capability } from '../capabilities/capability.enum';
import { RequireCapabilities } from '../capabilities/require-capabilities.decorator';
import { buildMediaScheduleXlsx } from './media-schedule-xlsx.builder';
import { buildPitchDeckPptx } from './pitch-deck-pptx.builder';
import {
  PlanVersionsService,
  type LockPlanVersionInput,
  type PlanVersionActor,
} from './plan-versions.service';

@ApiTags('planning-versions')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, CapabilitiesGuard)
@ApiResponse({ status: 401, description: 'Signed-in session required' })
@Controller('planning/v1')
export class PlanVersionsController {
  constructor(private readonly service: PlanVersionsService) {}

  private actor(req: Request & { user: AuthenticatedUser }): PlanVersionActor {
    const header = req.headers['x-org-id'];
    return {
      userId: req.user.userId,
      organizationId: typeof header === 'string' ? header : (req.user.activeOrgId ?? ''),
      ip: req.ip,
    };
  }

  @Get('plans/org-summary')
  @RequireCapabilities(Capability.CAMPAIGN_VIEW)
  @ApiOperation({
    summary:
      'List org-owned campaigns with live partner hold deadlines and latest plan version status for My Plans',
  })
  listOrgSummary(@Req() req: Request & { user: AuthenticatedUser }) {
    return this.service.listOrgPlansSummary(this.actor(req));
  }

  @Get('plans/campaign/:campaignId/status')
  @RequireCapabilities(Capability.CAMPAIGN_VIEW)
  @ApiOperation({
    summary: 'Get live per-line partner hold status, earliest hold expiry, and immutable plan versions',
  })
  getCampaignStatus(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('campaignId', ParseUUIDPipe) campaignId: string,
  ) {
    return this.service.getCampaignPlanStatus(this.actor(req), campaignId);
  }

  @Post('plans/campaign/:campaignId/extend-holds')
  @RequireCapabilities(Capability.BOOKING_REQUEST)
  @ApiOperation({
    summary:
      'Request a partner hold extension (48h / 72h / 5d / 7d); media partner must accept before expiry moves',
  })
  extendHolds(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('campaignId', ParseUUIDPipe) campaignId: string,
    @Body() body: { holdHours?: number },
  ) {
    const hrs = Number(body?.holdHours);
    if (hrs !== 48 && hrs !== 72 && hrs !== 120 && hrs !== 168) {
      throw new BadRequestException('holdHours must be 48, 72, 120, or 168.');
    }
    return this.service.extendCampaignHolds(this.actor(req), campaignId, hrs);
  }

  @Post('plans/bookings/:bookingId/hold-extension')
  @RequireCapabilities(Capability.BOOKING_APPROVE)
  @ApiOperation({
    summary: 'Media partner accepts or declines an agency hold extension request (#1068)',
  })
  respondToHoldExtension(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @Body() body: { decision?: 'accept' | 'decline'; holdHours?: number; reason?: string },
  ) {
    if (body?.decision !== 'accept' && body?.decision !== 'decline') {
      throw new BadRequestException("decision must be 'accept' or 'decline'.");
    }
    const hrsRaw = body.holdHours !== undefined ? Number(body.holdHours) : 72;
    const hrs =
      hrsRaw === 48 || hrsRaw === 72 || hrsRaw === 120 || hrsRaw === 168 ? hrsRaw : 72;
    return this.service.respondToHoldExtension(
      this.actor(req),
      bookingId,
      body.decision,
      hrs,
      body.reason,
    );
  }

  @Post('plans/campaign/:campaignId/versions')
  @RequireCapabilities(Capability.CAMPAIGN_EDIT)
  @ApiOperation({
    summary: 'Lock an immutable dated plan version snapshot (v1, v2, …) with canonical commercial totals',
  })
  lockVersion(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('campaignId', ParseUUIDPipe) campaignId: string,
    @Body() body: LockPlanVersionInput,
  ) {
    return this.service.lockPlanVersion(this.actor(req), campaignId, body);
  }

  @Post('plans/versions/:versionId/send')
  @RequireCapabilities(Capability.CAMPAIGN_EDIT)
  @ApiOperation({
    summary: 'Send a locked plan version vN to the assigned brand client organization for in-app approval',
  })
  sendVersion(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('versionId', ParseUUIDPipe) versionId: string,
  ) {
    return this.service.sendVersionToClient(this.actor(req), versionId);
  }

  @Post('plans/versions/:versionId/confirm')
  @RequireCapabilities(Capability.BOOKING_REQUEST)
  @ApiOperation({
    summary: 'Confirm exact client-approved vN booking lines atomically before holds lapse',
  })
  confirmVersion(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('versionId', ParseUUIDPipe) versionId: string,
  ) {
    return this.service.confirmApprovedVersion(this.actor(req), versionId);
  }

  @Get('plans/versions/:versionId/schedule.xlsx')
  @ApiOperation({
    summary:
      'Download .xlsx Media Schedule (view=client omits all private agency buy rates, margins & internal notes; view=agency restricted to owning agency)',
  })
  async downloadScheduleXlsx(
    @Req() req: Request & { user: AuthenticatedUser },
    @Res() res: Response,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Query('view') viewRaw?: string,
  ) {
    const view: 'client' | 'agency' = viewRaw === 'agency' ? 'agency' : 'client';
    const { entity, snapshot } = await this.service.loadAuthorizedVersionSnapshot(
      this.actor(req),
      versionId,
      view,
    );

    const buffer = buildMediaScheduleXlsx({
      view,
      versionNumber: entity.versionNumber,
      versionStatus: entity.status,
      lockedAtIso: new Date(entity.createdAt).toISOString(),
      approvedAtIso: entity.approvedAt ? new Date(entity.approvedAt).toISOString() : null,
      campaignName: entity.campaignName,
      agencyName: snapshot.agencyName || 'Agency',
      clientName: snapshot.clientName || 'Client',
      flightStart: snapshot.flightStart ?? null,
      flightEnd: snapshot.flightEnd ?? null,
      earliestHoldExpiresAt: entity.earliestHoldExpiresAt
        ? new Date(entity.earliestHoldExpiresAt).toISOString()
        : null,
      agencyCommercial: snapshot.agencyCommercial,
      audience: snapshot.audience ?? null,
    });

    const slug = entity.campaignName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'media-schedule';
    const filename = `${slug}-v${entity.versionNumber}-${view}-schedule.xlsx`;

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(buffer);
  }

  @Get('plans/versions/:versionId/pitch-deck.pptx')
  @ApiOperation({
    summary:
      'Download editable .pptx Client Pitch Pack (always strictly client-projected; zero agency buy/margin leakage)',
  })
  async downloadPitchDeckPptx(
    @Req() req: Request & { user: AuthenticatedUser },
    @Res() res: Response,
    @Param('versionId', ParseUUIDPipe) versionId: string,
  ) {
    const { entity, snapshot } = await this.service.loadAuthorizedVersionSnapshot(
      this.actor(req),
      versionId,
      'client',
    );

    const buffer = buildPitchDeckPptx({
      versionNumber: entity.versionNumber,
      versionStatus: entity.status,
      lockedAtIso: new Date(entity.createdAt).toISOString(),
      campaignName: entity.campaignName,
      agencyName: snapshot.agencyName || 'Agency',
      clientName: snapshot.clientName || 'Client',
      flightStart: snapshot.flightStart ?? null,
      flightEnd: snapshot.flightEnd ?? null,
      earliestHoldExpiresAt: entity.earliestHoldExpiresAt
        ? new Date(entity.earliestHoldExpiresAt).toISOString()
        : null,
      agencyCommercial: snapshot.agencyCommercial,
      audience: snapshot.audience ?? null,
    });

    const slug =
      entity.campaignName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'client-pitch-pack';
    const filename = `${slug}-v${entity.versionNumber}-pitch-pack.pptx`;

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(buffer);
  }

  @Get('client-approvals')
  @ApiOperation({
    summary:
      'List client-safe plan versions sent to the signed-in brand organization (physically omits agency buy rates/margins)',
  })
  listClientApprovals(@Req() req: Request & { user: AuthenticatedUser }) {
    return this.service.listClientApprovals(this.actor(req));
  }

  @Get('client-approvals/:versionId')
  @ApiOperation({
    summary: 'Inspect a single client-safe plan version snapshot for client approval',
  })
  getClientApproval(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('versionId', ParseUUIDPipe) versionId: string,
  ) {
    return this.service.getClientApproval(this.actor(req), versionId);
  }

  @Post('client-approvals/:versionId/approve')
  @ApiOperation({
    summary: 'Brand client_admin approves the exact sent plan version vN before holds expire',
  })
  approveClientVersion(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Body() body?: { note?: string },
  ) {
    return this.service.approveClientVersion(this.actor(req), versionId, body?.note);
  }
}
