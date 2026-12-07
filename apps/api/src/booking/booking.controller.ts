import {
  BadRequestException,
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
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CapabilitiesGuard } from '../capabilities/capabilities.guard';
import { Capability } from '../capabilities/capability.enum';
import { RequireCapabilities } from '../capabilities/require-capabilities.decorator';
import { BookingService, type BookingActor } from './booking.service';
import {
  AmendBookingDto,
  CancelBookingDto,
  ConfirmBookingDto,
  CreateCampaignFromPlanDto,
  CreateCreativeDto,
  GrantHoldDto,
  MarkQuotePaidDto,
  PartnerRequestsQueryDto,
  ReviewCreativeDto,
} from './dto/booking.dto';

@ApiTags('booking')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, CapabilitiesGuard)
@ApiResponse({ status: 401, description: 'Signed-in session required' })
@Controller('booking')
export class BookingController {
  constructor(private readonly service: BookingService) {}

  private actor(req: Request & { user: AuthenticatedUser }): BookingActor {
    const header = req.headers['x-org-id'];
    return {
      userId: req.user.userId,
      organizationId: typeof header === 'string' ? header : (req.user.activeOrgId ?? ''),
      ip: req.ip,
    };
  }

  @Get('clients')
  @RequireCapabilities(Capability.CAMPAIGN_VIEW)
  @ApiOperation({ summary: 'List active brand client organizations for agency campaign setup' })
  listClients(@Req() req: Request & { user: AuthenticatedUser }) {
    return this.service.listBrandClients(this.actor(req));
  }

  @Post('campaigns/from-plan')
  @RequireCapabilities(Capability.CAMPAIGN_CREATE, Capability.BOOKING_REQUEST)
  @ApiOperation({
    summary:
      'Convert a planner shortlist into a Campaign with row-locked conflict checks, booking requests, and FX-captured draft quotes',
  })
  @ApiResponse({ status: 201, description: 'Campaign and booking requests created' })
  @ApiResponse({ status: 409, description: 'Face overlap or blackout conflict detected' })
  createCampaignFromPlan(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() dto: CreateCampaignFromPlanDto,
  ) {
    return this.service.createCampaignFromPlan(this.actor(req), dto);
  }

  @Get('campaigns')
  @RequireCapabilities(Capability.CAMPAIGN_VIEW, Capability.BOOKING_VIEW)
  @ApiOperation({
    summary: 'List agency campaigns with booking statuses, hold timers, quotes, and creatives',
  })
  listAgencyCampaigns(@Req() req: Request & { user: AuthenticatedUser }) {
    return this.service.listAgencyCampaigns(this.actor(req));
  }

  @Get('campaigns/:id')
  @RequireCapabilities(Capability.CAMPAIGN_VIEW, Capability.BOOKING_VIEW)
  @ApiOperation({ summary: 'Get detailed agency campaign bookings, quotes, and creatives' })
  getAgencyCampaign(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.getAgencyCampaign(this.actor(req), id);
  }

  @Get('partner/requests')
  @ApiOperation({
    summary: 'List media partner incoming booking requests, active holds, confirmed flights, and face calendar',
  })
  listPartnerRequests(
    @Req() req: Request & { user: AuthenticatedUser },
    @Query() query: PartnerRequestsQueryDto,
  ) {
    return this.service.listPartnerRequests(this.actor(req), query.status);
  }

  @Post(':bookingId/hold')
  @RequireCapabilities(Capability.BOOKING_APPROVE)
  @ApiOperation({
    summary: 'Media partner grants or extends a time-boxed hold (with optional counter rate)',
  })
  grantHold(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @Body() dto: GrantHoldDto,
  ) {
    return this.service.grantHold(this.actor(req), bookingId, dto);
  }

  @Post(':bookingId/confirm')
  @ApiOperation({
    summary:
      'Confirm a booking atomically (partner on requested/held or owning agency on active hold) and issue its quote',
  })
  confirmBooking(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @Body() dto: ConfirmBookingDto,
  ) {
    return this.service.confirmBooking(this.actor(req), bookingId, dto);
  }

  @Post(':bookingId/cancel')
  @ApiOperation({
    summary: 'Cancel or decline a pre-live booking with a mandatory reason and void its quote',
  })
  cancelBooking(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @Body() dto: CancelBookingDto,
  ) {
    return this.service.cancelBooking(this.actor(req), bookingId, dto);
  }

  @Post('campaigns/:campaignId/creatives')
  @RequireCapabilities(Capability.CAMPAIGN_EDIT)
  @ApiOperation({ summary: 'Attach creative artwork to a campaign (optionally bound to a face)' })
  addCreative(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('campaignId', ParseUUIDPipe) campaignId: string,
    @Body() dto: CreateCreativeDto,
  ) {
    return this.service.addCreative(this.actor(req), campaignId, dto);
  }

  @Delete('creatives/:creativeId')
  @RequireCapabilities(Capability.CAMPAIGN_EDIT)
  @ApiOperation({ summary: 'Remove creative artwork from an agency campaign' })
  deleteCreative(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('creativeId', ParseUUIDPipe) creativeId: string,
  ) {
    return this.service.deleteCreative(this.actor(req), creativeId);
  }

  @Get('faces/:faceId/calendar')
  @ApiOperation({ summary: 'Get tenant-safe availability calendar (bookings + blackouts) for a face' })
  getFaceCalendar(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('faceId', ParseUUIDPipe) faceId: string,
  ) {
    return this.service.getFaceCalendar(this.actor(req), faceId);
  }

  @Post(':bookingId/amend')
  @ApiOperation({
    summary:
      'Amend a booking (date extension or site swap) with atomic overlap/blackout re-check, quote sync & audit trail',
  })
  amendBooking(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @Body() dto: AmendBookingDto,
  ) {
    return this.service.amendBooking(this.actor(req), bookingId, dto);
  }

  @Get('campaigns/:id/quote.pdf')
  @RequireCapabilities(Capability.CAMPAIGN_VIEW)
  @ApiOperation({ summary: 'Download FX-locked executive Media Buying Quote / Agency Value PDF' })
  async downloadQuotePdf(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Res() res: Response,
  ) {
    const { filename, buffer } = await this.service.generateCampaignQuotePdf(
      this.actor(req),
      id,
      'quote',
    );
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', String(buffer.length));
    res.send(buffer);
  }

  @Get('campaigns/:id/invoice.pdf')
  @RequireCapabilities(Capability.CAMPAIGN_VIEW)
  @ApiOperation({ summary: 'Download FX-locked Commercial Invoice PDF showing Rack vs Agency Savings' })
  async downloadInvoicePdf(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
    @Res() res: Response,
  ) {
    const { filename, buffer } = await this.service.generateCampaignQuotePdf(
      this.actor(req),
      id,
      'invoice',
    );
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', String(buffer.length));
    res.send(buffer);
  }

  @Post('campaigns/:id/invoice')
  @RequireCapabilities(Capability.CAMPAIGN_EDIT)
  @ApiOperation({ summary: 'Issue a formal commercial invoice (issued -> invoiced) for confirmed campaign quotes' })
  issueCampaignInvoice(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.issueCampaignInvoice(this.actor(req), id);
  }

  @Post('quotes/:quoteId/mark-paid')
  @RequireCapabilities(Capability.CAMPAIGN_EDIT)
  @ApiOperation({ summary: 'Record payment settlement on an invoiced quote (invoiced -> paid)' })
  markQuotePaid(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('quoteId', ParseUUIDPipe) quoteId: string,
    @Body() dto: MarkQuotePaidDto,
  ) {
    return this.service.markQuotePaid(this.actor(req), quoteId, dto);
  }

  @Post('campaigns/:campaignId/creatives/upload')
  @RequireCapabilities(Capability.CAMPAIGN_EDIT)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Upload creative artwork binary (PNG, JPEG, WebP, PDF up to 15 MB) to object storage',
  })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 15 * 1024 * 1024 },
    }),
  )
  uploadCreative(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('campaignId', ParseUUIDPipe) campaignId: string,
    @UploadedFile()
    file: { originalname: string; mimetype: string; size: number; buffer: Buffer } | undefined,
    @Body('name') name?: string,
    @Body('faceId') faceId?: string,
    @Body('dimensions') dimensions?: string,
  ) {
    if (!file) throw new BadRequestException('Artwork file is required.');
    return this.service.uploadCreative(this.actor(req), campaignId, file, {
      name,
      faceId: faceId || undefined,
      dimensions,
    });
  }

  @Get('creatives/:creativeId/file')
  @ApiOperation({ summary: 'Stream or download an uploaded creative artwork binary' })
  async getCreativeFile(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('creativeId', ParseUUIDPipe) creativeId: string,
    @Res() res: Response,
  ) {
    const { buffer, mimeType, filename } = await this.service.readCreativeFile(
      this.actor(req),
      creativeId,
    );
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    res.setHeader('Content-Length', String(buffer.length));
    res.send(buffer);
  }

  @Post('creatives/:creativeId/review')
  @RequireCapabilities(Capability.BOOKING_APPROVE)
  @ApiOperation({ summary: 'Media partner approves or rejects uploaded creative artwork' })
  reviewCreative(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('creativeId', ParseUUIDPipe) creativeId: string,
    @Body() dto: ReviewCreativeDto,
  ) {
    return this.service.reviewCreative(this.actor(req), creativeId, dto);
  }
}
