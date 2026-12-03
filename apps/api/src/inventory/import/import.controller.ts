import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  ServiceUnavailableException,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsString, Matches } from 'class-validator';
import type { Request, Response } from 'express';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { AuthenticatedUser } from '../../auth/authenticated-user';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { CapabilitiesGuard } from '../../capabilities/capabilities.guard';
import { Capability } from '../../capabilities/capability.enum';
import { RequireCapabilities } from '../../capabilities/require-capabilities.decorator';
import { ImportAdmissionGuard } from './import-admission';
import { IMPORT_MAX_BYTES, InventoryImportService } from './import.service';

/** Busboy emits partsLimit at the limit, so allow one boundary beyond the one file. */
export const importUpload = (fileSize: number) =>
  FileInterceptor('file', {
    preservePath: true,
    limits: { fileSize, files: 1, fields: 0, parts: 2 },
  });

type AuthReq = Request & { user?: AuthenticatedUser };
const org = (req: AuthReq) =>
  (req.headers['x-org-id'] as string | undefined) ?? req.user?.activeOrgId ?? '';
export class CommitImportDto {
  @ApiProperty() @IsString() @Matches(/^[a-f0-9]{64}$/) expectedContentHash!: string;
}
@ApiTags('inventory-import')
@Controller('inventory/imports')
@UseGuards(JwtAuthGuard, CapabilitiesGuard)
@RequireCapabilities(
  Capability.INVENTORY_BULK_IMPORT,
  Capability.INVENTORY_CREATE,
  Capability.INVENTORY_EDIT,
)
export class InventoryImportController {
  constructor(private readonly imports: InventoryImportService) {}

  @Get('template')
  @ApiOperation({ summary: 'Download the versioned site import workbook' })
  async template(
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: AuthReq,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.imports.authorize(user, org(req));
    await this.imports.assertReady();
    const path =
      process.env.INVENTORY_IMPORT_TEMPLATE_PATH ??
      resolve(__dirname, '../../../assets/Abonten_Site_Import.xlsx');
    let bytes: Buffer;
    try {
      bytes = await readFile(path);
    } catch {
      throw new ServiceUnavailableException(
        'The import template is unavailable. Ask an operator to restore this release asset.',
      );
    }
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', 'attachment; filename="Abonten_Site_Import.xlsx"');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(bytes);
  }
  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Req() req: AuthReq) {
    return this.imports.list(user, org(req));
  }

  @Post()
  @UseGuards(ImportAdmissionGuard)
  @UseInterceptors(importUpload(IMPORT_MAX_BYTES))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Validate and preview a workbook; no inventory is created' })
  preview(
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: AuthReq,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) throw new BadRequestException('Choose an XLSX workbook.');
    return this.imports.preview(user, org(req), file);
  }
  @Get(':id')
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: AuthReq,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.imports.get(user, org(req), id);
  }

  @Post(':id/commit')
  @ApiOperation({
    summary: 'Explicitly create or resume drafts from an unchanged validated preview',
  })
  commit(
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: AuthReq,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CommitImportDto,
  ) {
    return this.imports.commit(user, org(req), id, dto.expectedContentHash);
  }

  @Post(':id/cancel')
  @ApiOperation({ summary: 'Pause between atomic site units; completed drafts remain' })
  cancel(
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: AuthReq,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.imports.cancel(user, org(req), id);
  }

  @Post(':id/discard')
  discard(
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: AuthReq,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.imports.discard(user, org(req), id);
  }

  @Post(':id/attachments')
  @UseGuards(ImportAdmissionGuard)
  @UseInterceptors(importUpload(50 * 1024 * 1024))
  @ApiConsumes('multipart/form-data')
  attachment(
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: AuthReq,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) throw new BadRequestException('Choose an actual media file from the manifest.');
    return this.imports.attachment(user, org(req), id, file);
  }
  @Get(':id/errors')
  async errors(
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: AuthReq,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const csv = await this.imports.errors(user, org(req), id);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="Abonten_import_errors.csv"');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(Buffer.from(csv, 'utf8'));
  }
}
