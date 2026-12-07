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
import { Capability } from '../capabilities/capability.enum';
import { RequireCapabilities } from '../capabilities/require-capabilities.decorator';
import { AutomationWorkerService } from './automation-worker.service';
import {
  NotificationsService,
  type NotificationActor,
  type UpdateNotificationPreferencesInput,
} from './notifications.service';

@ApiTags('notifications')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, CapabilitiesGuard)
@ApiResponse({ status: 401, description: 'Signed-in session required' })
@Controller('notifications')
export class NotificationsController {
  constructor(
    private readonly notifications: NotificationsService,
    private readonly automation: AutomationWorkerService,
  ) {}

  private actor(req: Request & { user: AuthenticatedUser }): NotificationActor {
    const header = req.headers['x-org-id'];
    return {
      userId: req.user.userId,
      organizationId: typeof header === 'string' ? header : (req.user.activeOrgId ?? ''),
    };
  }

  @Get()
  @ApiOperation({ summary: 'List tenant-scoped notifications and unread count for the active org' })
  list(
    @Req() req: Request & { user: AuthenticatedUser },
    @Query('category') category?: string,
    @Query('unreadOnly') unreadOnly?: string,
    @Query('limit') limit?: string,
  ) {
    return this.notifications.listNotifications(this.actor(req), {
      category,
      unreadOnly: unreadOnly === 'true' || unreadOnly === '1',
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Patch(':id/read')
  @ApiOperation({ summary: 'Mark a single notification as read' })
  markRead(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.notifications.markRead(this.actor(req), id);
  }

  @Post('read-all')
  @ApiOperation({ summary: 'Mark all unread notifications in the active organization as read' })
  markAllRead(@Req() req: Request & { user: AuthenticatedUser }) {
    return this.notifications.markAllRead(this.actor(req));
  }

  @Get('preferences')
  @ApiOperation({ summary: 'Get notification delivery & digest preferences for the active org' })
  getPreferences(@Req() req: Request & { user: AuthenticatedUser }) {
    return this.notifications.getPreferences(this.actor(req));
  }

  @Patch('preferences')
  @ApiOperation({ summary: 'Update notification delivery & digest preferences for the active org' })
  updatePreferences(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() body: UpdateNotificationPreferencesInput,
  ) {
    return this.notifications.updatePreferences(this.actor(req), body);
  }

  @Post('automation/run')
  @RequireCapabilities(Capability.PLATFORM_ADMIN)
  @ApiOperation({
    summary: 'Trigger an immediate idempotent Slice 4 automation cycle (hold expiry, flight sync, SLA, digests)',
  })
  runAutomationNow() {
    return this.automation.runCycle(true);
  }
}
