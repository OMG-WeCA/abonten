import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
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
  CampaignDeliveryQueryDto,
  CreateReportExportDto,
  CreateReportScheduleDto,
} from './dto/reporting.dto';
import { ReportingService, type ReportingActor } from './reporting.service';

@ApiTags('reporting')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, CapabilitiesGuard)
@ApiResponse({ status: 401, description: 'Signed-in session required' })
@Controller('reporting')
export class ReportingController {
  constructor(private readonly service: ReportingService) {}

  private actor(req: Request & { user: AuthenticatedUser }): ReportingActor {
    const header = req.headers['x-org-id'];
    return {
      userId: req.user.userId,
      organizationId: typeof header === 'string' ? header : (req.user.activeOrgId ?? ''),
      ip: req.ip,
    };
  }

  @Get('campaign-delivery')
  @ApiOperation({
    summary: 'Campaign Delivery & Cost Reconciliation Report (Agency, Brand Client, Platform Admin)',
  })
  campaignDelivery(
    @Req() req: Request & { user: AuthenticatedUser },
    @Query() query: CampaignDeliveryQueryDto,
  ) {
    return this.service.getCampaignDeliveryReport(this.actor(req), query.campaignId);
  }

  @Get('partner-utilization')
  @ApiOperation({
    summary: 'Media Partner Inventory Utilization, Market Occupancy & Revenue Report',
  })
  partnerUtilization(@Req() req: Request & { user: AuthenticatedUser }) {
    return this.service.getPartnerUtilizationReport(this.actor(req));
  }

  @Get('marketplace-analytics')
  @ApiOperation({
    summary: 'OMG WeCA Platform-Wide Marketplace Analytics Report (Platform Admin only)',
  })
  marketplaceAnalytics(@Req() req: Request & { user: AuthenticatedUser }) {
    return this.service.getMarketplaceAnalyticsReport(this.actor(req));
  }

  @Post('exports')
  @ApiOperation({
    summary: 'Generate and persist a PDF or CSV executive report artifact in object storage',
  })
  createExport(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() dto: CreateReportExportDto,
  ) {
    return this.service.createExport(this.actor(req), dto);
  }

  @Get('runs')
  @ApiOperation({ summary: 'List tenant-scoped historical report export runs' })
  listRuns(@Req() req: Request & { user: AuthenticatedUser }) {
    return this.service.listRuns(this.actor(req));
  }

  @Get('runs/:runId/download')
  @ApiOperation({ summary: 'Download a tenant-scoped persisted PDF or CSV report export' })
  async downloadRun(
    @Req() req: Request & { user: AuthenticatedUser },
    @Res({ passthrough: true }) res: Response,
    @Param('runId', ParseUUIDPipe) runId: string,
  ) {
    const { buffer, contentType, fileName } = await this.service.downloadRun(
      this.actor(req),
      runId,
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    return new StreamableFile(buffer, { type: contentType, length: buffer.length });
  }

  @Get('schedules')
  @ApiOperation({ summary: 'List tenant-scoped recurring scheduled report definitions' })
  listSchedules(@Req() req: Request & { user: AuthenticatedUser }) {
    return this.service.listSchedules(this.actor(req));
  }

  @Post('schedules')
  @ApiOperation({ summary: 'Create a recurring scheduled report digest definition' })
  createSchedule(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() dto: CreateReportScheduleDto,
  ) {
    return this.service.createSchedule(this.actor(req), dto);
  }

  @Delete('schedules/:id')
  @ApiOperation({ summary: 'Delete a tenant-scoped recurring report schedule' })
  deleteSchedule(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.deleteSchedule(this.actor(req), id);
  }
}
