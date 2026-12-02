import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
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
import {
  CreatePopCheckDto,
  PartnerPopWorkspaceQueryDto,
  UploadPopPhotoQueryDto,
} from './dto/pop.dto';
import { PopService, type PopActor } from './pop.service';

@ApiTags('pop')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, CapabilitiesGuard)
@ApiResponse({ status: 401, description: 'Signed-in session required' })
@Controller('pop')
export class PopController {
  constructor(private readonly service: PopService) {}

  private actor(req: Request & { user: AuthenticatedUser }): PopActor {
    const header = req.headers['x-org-id'];
    return {
      userId: req.user.userId,
      organizationId: typeof header === 'string' ? header : (req.user.activeOrgId ?? ''),
      ip: req.ip,
    };
  }

  @Get('workspace')
  @ApiOperation({
    summary: 'Media partner / field operative daily POP workspace and synced check history',
  })
  workspace(
    @Req() req: Request & { user: AuthenticatedUser },
    @Query() query: PartnerPopWorkspaceQueryDto,
  ) {
    return this.service.getPartnerWorkspace(this.actor(req), query.date);
  }

  @Post('checks')
  @ApiOperation({
    summary:
      'Submit an immutable daily POP check (or append-only correction); auto-opens Issue on non-intact status',
  })
  createCheck(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() dto: CreatePopCheckDto,
  ) {
    return this.service.createPopCheck(this.actor(req), dto);
  }

  @Post('checks/:popId/photos')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  @ApiOperation({ summary: 'Upload a geotagged POP photograph to object storage' })
  uploadPhoto(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('popId', ParseUUIDPipe) popId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Query() query: UploadPopPhotoQueryDto,
  ) {
    return this.service.uploadPopPhoto(
      this.actor(req),
      popId,
      file,
      query.kind ?? 'creative_visible',
    );
  }

  @Get('photos/:photoId/file')
  @ApiOperation({
    summary: 'Serve a stripped JPEG preview of a POP photo for authorized partner/agency/brand',
  })
  async readPhoto(
    @Req() req: Request & { user: AuthenticatedUser },
    @Res({ passthrough: true }) res: Response,
    @Param('photoId', ParseUUIDPipe) photoId: string,
  ) {
    const buffer = await this.service.readPopPhotoPreview(this.actor(req), photoId);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Content-Disposition', `inline; filename="pop-${photoId}.jpg"`);
    return new StreamableFile(buffer, { type: 'image/jpeg', length: buffer.length });
  }
}
