import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CapabilitiesGuard } from '../capabilities/capabilities.guard';
import { Capability } from '../capabilities/capability.enum';
import { RequireCapabilities } from '../capabilities/require-capabilities.decorator';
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
    summary: 'Extend active or requested partner option holds on a campaign (48h / 72h / 5d / 7d)',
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
