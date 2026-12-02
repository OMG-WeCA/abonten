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
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CapabilitiesGuard } from '../capabilities/capabilities.guard';
import {
  AddIssueCommentDto,
  CreateIssueDto,
  MonitoringOverviewQueryDto,
  UpdateIssueStatusDto,
} from './dto/monitoring.dto';
import { MonitoringService, type MonitoringActor } from './monitoring.service';

@ApiTags('monitoring')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, CapabilitiesGuard)
@ApiResponse({ status: 401, description: 'Signed-in session required' })
@Controller('monitoring')
export class MonitoringController {
  constructor(private readonly service: MonitoringService) {}

  private actor(req: Request & { user: AuthenticatedUser }): MonitoringActor {
    const header = req.headers['x-org-id'];
    return {
      userId: req.user.userId,
      organizationId: typeof header === 'string' ? header : (req.user.activeOrgId ?? ''),
      ip: req.ip,
    };
  }

  @Get('overview')
  @ApiOperation({
    summary:
      'Tenant-scoped Live Monitoring overview (Brand Client, Agency, or Media Partner) with POP gallery & Issues',
  })
  overview(
    @Req() req: Request & { user: AuthenticatedUser },
    @Query() query: MonitoringOverviewQueryDto,
  ) {
    return this.service.getOverview(this.actor(req), query.campaignId);
  }

  @Post('issues')
  @ApiOperation({ summary: 'Report a new campaign/site issue linked to booking or POP check' })
  createIssue(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() dto: CreateIssueDto,
  ) {
    return this.service.createIssue(this.actor(req), dto);
  }

  @Patch('issues/:issueId/status')
  @ApiOperation({
    summary: 'Advance issue lifecycle status (open -> acknowledged -> in_progress -> resolved -> closed)',
  })
  updateStatus(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('issueId', ParseUUIDPipe) issueId: string,
    @Body() dto: UpdateIssueStatusDto,
  ) {
    return this.service.updateIssueStatus(this.actor(req), issueId, dto);
  }

  @Post('issues/:issueId/comments')
  @ApiOperation({ summary: 'Add a cross-party comment to an issue resolution thread' })
  addComment(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('issueId', ParseUUIDPipe) issueId: string,
    @Body() dto: AddIssueCommentDto,
  ) {
    return this.service.addComment(this.actor(req), issueId, dto);
  }
}
