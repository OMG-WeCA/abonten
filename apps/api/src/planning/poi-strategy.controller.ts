import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { PoiStrategyRequest } from '@abonten/contracts/poi-strategy';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CapabilitiesGuard } from '../capabilities/capabilities.guard';
import { Capability } from '../capabilities/capability.enum';
import { RequireCapabilities } from '../capabilities/require-capabilities.decorator';
import { PoiStrategyService } from './poi-strategy.service';

@ApiTags('planning-strategy-v1')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, CapabilitiesGuard)
@RequireCapabilities(Capability.CAMPAIGN_CREATE, Capability.MARKETPLACE_VIEW)
@Controller('planning/v1/strategy')
export class PoiStrategyController {
  constructor(private readonly strategy: PoiStrategyService) {}

  private actor(req: Request & { user: AuthenticatedUser }) {
    const orgId = (req.headers['x-org-id'] as string | undefined) ?? req.user.activeOrgId ?? '';
    return { user: req.user, orgId };
  }

  @Get('categories')
  @ApiOperation({ summary: 'List map-sourced WeCA POI categories and live counts for a market' })
  listCategories(
    @Req() req: Request & { user: AuthenticatedUser },
    @Query('country') country?: string,
    @Query('city') city?: string,
  ) {
    return this.strategy.listCategories(this.actor(req), country || 'Nigeria', city);
  }

  @Post('evaluate')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Evaluate map-sourced POI coverage, intercept boards, uncovered floor gaps, and 3 comparable budget scenarios',
  })
  evaluate(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() body: PoiStrategyRequest,
  ) {
    return this.strategy.evaluateStrategy(this.actor(req), body);
  }

  @Post('export.pdf')
  @HttpCode(200)
  @ApiOperation({ summary: 'Export Client Strategy Rationale PDF for the active POI scenario' })
  async exportPdf(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() body: PoiStrategyRequest,
    @Res() res: Response,
  ) {
    const buf = await this.strategy.exportStrategyPdf(this.actor(req), body);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="abonten_strategy_rationale.pdf"');
    res.send(buf);
  }

  @Post('export.csv')
  @HttpCode(200)
  @ApiOperation({ summary: 'Export selected intercept faces and uncovered POI floor gaps as CSV' })
  async exportCsv(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() body: PoiStrategyRequest,
    @Res() res: Response,
  ) {
    const buf = await this.strategy.exportStrategyCsv(this.actor(req), body);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="abonten_strategy_rationale.csv"');
    res.send(buf);
  }
}
