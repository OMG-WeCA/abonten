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
import { ConfigService } from '@nestjs/config';
import { StorageService } from '../common/storage.service';
import { buildMediaScheduleXlsx } from './media-schedule-xlsx.builder';
import { buildCostReachChartSvg } from './cost-reach-chart.builder';
import { buildPitchDeckPdf } from './pitch-deck-pdf.builder';
import {
  buildPitchDeckPptx,
  type EmbeddedSlideImage,
  type PitchDeckPptxInput,
} from './pitch-deck-pptx.builder';
import {
  PlanVersionsService,
  type LockPlanVersionInput,
  type PlanVersionActor,
  type WorkingDraftExportInput,
} from './plan-versions.service';

@ApiTags('planning-versions')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, CapabilitiesGuard)
@ApiResponse({ status: 401, description: 'Signed-in session required' })
@Controller('planning/v1')
export class PlanVersionsController {
  constructor(
    private readonly service: PlanVersionsService,
    private readonly storage: StorageService,
    private readonly config: ConfigService,
  ) {}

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

  @Get('plans/partner/hold-extensions')
  @ApiOperation({
    summary: 'List pending agency hold extension requests awaiting media partner approval (#1075, #1076)',
  })
  listPartnerHoldExtensions(@Req() req: Request & { user: AuthenticatedUser }) {
    return this.service.listPartnerHoldExtensions(this.actor(req));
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

  private slugify(name: string, fallback: string): string {
    return (
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || fallback
    );
  }

  private sendDownload(
    res: Response,
    payload: Buffer | string,
    filename: string,
    contentType: string,
  ): void {
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(payload);
  }

  private async buildVersionPitchDeckInput(
    actor: PlanVersionActor,
    versionId: string,
  ): Promise<{ input: PitchDeckPptxInput; slug: string; versionNumber: number }> {
    const { entity, snapshot } = await this.service.loadAuthorizedVersionSnapshot(
      actor,
      versionId,
      'client',
    );
    const [mapImage, facePhotos] = await Promise.all([
      this.fetchCorridorMapImage(snapshot.agencyCommercial.lines),
      this.loadFacePhotos(snapshot.agencyCommercial.lines),
    ]);
    return {
      slug: this.slugify(entity.campaignName, 'client-pitch-pack'),
      versionNumber: entity.versionNumber,
      input: {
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
        mapImage,
        facePhotos,
      },
    };
  }

  private async buildDraftPitchDeckInput(
    actor: PlanVersionActor,
    body: WorkingDraftExportInput,
    format: 'pptx_client' | 'pdf_client',
  ): Promise<{ input: PitchDeckPptxInput; slug: string }> {
    const snap = await this.service.buildWorkingDraftExportSnapshot(actor, body, format);
    const [mapImage, facePhotos] = await Promise.all([
      this.fetchCorridorMapImage(snap.agencyCommercial.lines),
      this.loadFacePhotos(snap.agencyCommercial.lines),
    ]);
    return {
      slug: this.slugify(snap.campaignName, 'buying-intention'),
      input: {
        versionNumber: 0,
        versionStatus: 'indicative_draft',
        isIndicativeDraft: true,
        lockedAtIso: snap.generatedAtIso,
        approvedAtIso: null,
        campaignName: snap.campaignName,
        agencyName: snap.agencyName,
        clientName: snap.clientName,
        strategySummary: snap.strategySummary,
        flightStart: snap.flightStart,
        flightEnd: snap.flightEnd,
        earliestHoldExpiresAt: null,
        agencyCommercial: snap.agencyCommercial,
        audience: snap.audience,
        mapImage,
        facePhotos,
      },
    };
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
    const { input, slug, versionNumber } = await this.buildVersionPitchDeckInput(
      this.actor(req),
      versionId,
    );
    this.sendDownload(
      res,
      buildPitchDeckPptx(input),
      `${slug}-v${versionNumber}-pitch-pack.pptx`,
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    );
  }

  @Get('plans/versions/:versionId/pitch-deck.pdf')
  @ApiOperation({
    summary:
      'Download print-ready .pdf Client Pitch Pack (always strictly client-projected; zero agency buy/margin leakage)',
  })
  async downloadPitchDeckPdf(
    @Req() req: Request & { user: AuthenticatedUser },
    @Res() res: Response,
    @Param('versionId', ParseUUIDPipe) versionId: string,
  ) {
    const { input, slug, versionNumber } = await this.buildVersionPitchDeckInput(
      this.actor(req),
      versionId,
    );
    this.sendDownload(
      res,
      await buildPitchDeckPdf(input),
      `${slug}-v${versionNumber}-pitch-pack.pdf`,
      'application/pdf',
    );
  }

  @Get('plans/versions/:versionId/cost-reach-chart.svg')
  @ApiOperation({
    summary:
      'Download standalone client-safe Cost-vs-Reach (Recommended Mix vs Max-Reach) vector chart (.svg) (#1086)',
  })
  async downloadCostReachChartSvg(
    @Req() req: Request & { user: AuthenticatedUser },
    @Res() res: Response,
    @Param('versionId', ParseUUIDPipe) versionId: string,
  ) {
    const { entity, snapshot } = await this.service.loadAuthorizedVersionSnapshot(
      this.actor(req),
      versionId,
      'client',
    );

    const svg = buildCostReachChartSvg({
      versionNumber: entity.versionNumber,
      versionStatus: entity.status,
      campaignName: entity.campaignName,
      agencyName: snapshot.agencyName || 'Agency',
      clientName: snapshot.clientName || 'Client',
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
        .slice(0, 48) || 'cost-vs-reach';
    const filename = `${slug}-v${entity.versionNumber}-cost-vs-reach.svg`;

    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(svg);
  }

  @Post('plans/draft-export/schedule.xlsx')
  @RequireCapabilities(Capability.CAMPAIGN_CREATE)
  @ApiOperation({
    summary:
      'Export an indicative Buying Intention & Media Schedule (.xlsx) directly from a working draft before holds/version lock',
  })
  async downloadWorkingDraftScheduleXlsx(
    @Req() req: Request & { user: AuthenticatedUser },
    @Res() res: Response,
    @Body() body: WorkingDraftExportInput,
    @Query('view') viewRaw?: string,
  ) {
    const view: 'client' | 'agency' = viewRaw === 'agency' ? 'agency' : 'client';
    const snap = await this.service.buildWorkingDraftExportSnapshot(
      this.actor(req),
      body,
      view === 'agency' ? 'xlsx_agency' : 'xlsx_client',
    );

    const buffer = buildMediaScheduleXlsx({
      view,
      versionNumber: 0,
      versionStatus: 'indicative_draft',
      isIndicativeDraft: true,
      lockedAtIso: snap.generatedAtIso,
      approvedAtIso: null,
      campaignName: snap.campaignName,
      agencyName: snap.agencyName,
      clientName: snap.clientName,
      strategySummary: snap.strategySummary,
      flightStart: snap.flightStart,
      flightEnd: snap.flightEnd,
      earliestHoldExpiresAt: null,
      agencyCommercial: snap.agencyCommercial,
      audience: snap.audience,
    });

    const slug =
      snap.campaignName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'buying-intention';
    const filename = `${slug}-indicative-${view}-schedule.xlsx`;

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(buffer);
  }

  @Post('plans/draft-export/pitch-deck.pptx')
  @RequireCapabilities(Capability.CAMPAIGN_CREATE)
  @ApiOperation({
    summary:
      'Export an editable Client Buying Intention & Strategy Pack (.pptx) directly from a working draft before holds/version lock',
  })
  async downloadWorkingDraftPitchDeckPptx(
    @Req() req: Request & { user: AuthenticatedUser },
    @Res() res: Response,
    @Body() body: WorkingDraftExportInput,
  ) {
    const { input, slug } = await this.buildDraftPitchDeckInput(
      this.actor(req),
      body,
      'pptx_client',
    );
    this.sendDownload(
      res,
      buildPitchDeckPptx(input),
      `${slug}-buying-intention-strategy-pack.pptx`,
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    );
  }

  @Post('plans/draft-export/pitch-deck.pdf')
  @RequireCapabilities(Capability.CAMPAIGN_CREATE)
  @ApiOperation({
    summary:
      'Export a print-ready Client Buying Intention & Strategy Pack (.pdf) directly from a working draft before holds/version lock',
  })
  async downloadWorkingDraftPitchDeckPdf(
    @Req() req: Request & { user: AuthenticatedUser },
    @Res() res: Response,
    @Body() body: WorkingDraftExportInput,
  ) {
    const { input, slug } = await this.buildDraftPitchDeckInput(
      this.actor(req),
      body,
      'pdf_client',
    );
    this.sendDownload(
      res,
      await buildPitchDeckPdf(input),
      `${slug}-buying-intention-strategy-pack.pdf`,
      'application/pdf',
    );
  }

  @Post('plans/draft-export/cost-reach-chart.svg')
  @RequireCapabilities(Capability.CAMPAIGN_CREATE)
  @ApiOperation({
    summary:
      'Export standalone client-safe Cost-vs-Reach vector chart (.svg) directly from a working draft',
  })
  async downloadWorkingDraftCostReachChartSvg(
    @Req() req: Request & { user: AuthenticatedUser },
    @Res() res: Response,
    @Body() body: WorkingDraftExportInput,
  ) {
    const snap = await this.service.buildWorkingDraftExportSnapshot(
      this.actor(req),
      body,
      'svg_chart',
    );

    const svg = buildCostReachChartSvg({
      versionNumber: 0,
      versionStatus: 'indicative_draft',
      campaignName: snap.campaignName,
      agencyName: snap.agencyName,
      clientName: snap.clientName,
      earliestHoldExpiresAt: null,
      agencyCommercial: snap.agencyCommercial,
      audience: snap.audience,
    });

    const slug =
      snap.campaignName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'buying-intention';
    const filename = `${slug}-indicative-cost-vs-reach.svg`;

    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(svg);
  }

  /** Fetch public-coordinate Mapbox Static map PNG (zero client PII sent; graceful fallback on failure). */
  private async fetchCorridorMapImage(
    lines: readonly { gps: { latitude: number; longitude: number } | null; isMustHave: boolean }[],
  ): Promise<EmbeddedSlideImage | null> {
    const token =
      this.config.get<string>('MAPBOX_DIRECTIONS_TOKEN')?.trim() ||
      process.env.MAPBOX_DIRECTIONS_TOKEN?.trim() ||
      this.config.get<string>('MAPBOX_PUB_KEY')?.trim() ||
      process.env.MAPBOX_PUB_KEY?.trim() ||
      process.env.MAPBOX_ACCESS_TOKEN?.trim() ||
      process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN?.trim();
    if (!token) return null;
    const pts = lines
      .map((l, idx) => ({ num: idx + 1, gps: l.gps, mustHave: l.isMustHave }))
      .filter(
        (p): p is { num: number; gps: { latitude: number; longitude: number }; mustHave: boolean } =>
          Boolean(p.gps),
      )
      .slice(0, 20);
    if (pts.length === 0) return null;

    const overlays = pts
      .map((p) => {
        const label = p.num <= 99 ? String(p.num) : 'circle';
        const color = p.mustHave ? 'e4002b' : '0a0e27';
        return `pin-l-${label}+${color}(${p.gps.longitude.toFixed(5)},${p.gps.latitude.toFixed(5)})`;
      })
      .join(',');
    const hasSpread =
      pts.length > 1 &&
      pts.some(
        (p) =>
          Math.abs(p.gps.latitude - pts[0].gps.latitude) > 0.0005 ||
          Math.abs(p.gps.longitude - pts[0].gps.longitude) > 0.0005,
      );
    const viewport = hasSpread
      ? 'auto'
      : `${pts[0].gps.longitude.toFixed(5)},${pts[0].gps.latitude.toFixed(5)},13,0`;
    const paddingParam = hasSpread ? 'padding=70&' : '';
    const url = `https://api.mapbox.com/styles/v1/mapbox/streets-v12/static/${overlays}/${viewport}/960x680@2x?${paddingParam}access_token=${encodeURIComponent(token)}`;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) return null;
      const arr = Buffer.from(await res.arrayBuffer());
      return arr.length > 500 ? { data: arr, ext: 'png' } : null;
    } catch {
      return null;
    }
  }

  /** Load per-face reference photos from object storage or HTTPS ref (bounded to 1.5MB each, #1101). */
  private async loadFacePhotos(
    lines: readonly { faceId: string; photoUrl: string | null }[],
  ): Promise<Record<string, EmbeddedSlideImage>> {
    const out: Record<string, EmbeddedSlideImage> = {};
    const urlCache = new Map<string, EmbeddedSlideImage | null>();
    for (const line of lines) {
      if (!line.photoUrl || out[line.faceId]) continue;
      if (urlCache.has(line.photoUrl)) {
        const cached = urlCache.get(line.photoUrl);
        if (cached) out[line.faceId] = cached;
        continue;
      }
      try {
        let buf: Buffer | null = null;
        if (/^https?:\/\//i.test(line.photoUrl)) {
          const res = await fetch(line.photoUrl, { signal: AbortSignal.timeout(3500) });
          if (res.ok) {
            const tmp = Buffer.from(await res.arrayBuffer());
            if (tmp.length > 200 && tmp.length <= 1_500_000) buf = tmp;
          }
        } else {
          buf = await this.storage.read(line.photoUrl, 1_500_000);
        }
        if (buf && buf.length > 200) {
          const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
          const isJpg = buf[0] === 0xff && buf[1] === 0xd8;
          if (isPng || isJpg) {
            const img: EmbeddedSlideImage = { data: buf, ext: isPng ? 'png' : 'jpg' };
            urlCache.set(line.photoUrl, img);
            out[line.faceId] = img;
            continue;
          }
        }
        urlCache.set(line.photoUrl, null);
      } catch {
        urlCache.set(line.photoUrl, null);
        // Missing or unreadable asset falls back gracefully to placeholder box on slide card
      }
    }
    return out;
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
