import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export const POP_STATUSES = [
  'intact',
  'damaged',
  'creative_missing',
  'lighting_issue',
  'wrong_creative',
  'obstructed',
  'competitor_overlap',
  'site_down',
] as const;

export const POP_PHOTO_KINDS = ['creative_visible', 'context', 'night', 'detail'] as const;

export class CreatePopCheckDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  bookingId!: string;

  @ApiPropertyOptional({ example: '2026-12-03' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'checkDate must be YYYY-MM-DD' })
  checkDate?: string;

  @ApiProperty({ enum: POP_STATUSES, example: 'intact' })
  @IsIn(POP_STATUSES)
  status!: (typeof POP_STATUSES)[number];

  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  conditionNotes?: string | null;

  @ApiPropertyOptional({ minimum: -90, maximum: 90 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number | null;

  @ApiPropertyOptional({ minimum: -180, maximum: 180 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number | null;

  @ApiPropertyOptional({ example: '2026-12-03T08:42:00Z' })
  @IsOptional()
  @IsISO8601()
  capturedAt?: string | null;

  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  deviceId?: string | null;

  @ApiPropertyOptional({
    description: 'Client-generated idempotency key for offline-first sync deduplication',
    maxLength: 120,
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  clientRecordId?: string | null;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Original POP ID when appending an immutable correction',
  })
  @IsOptional()
  @IsUUID()
  supersedesPopId?: string | null;

  @ApiPropertyOptional({ maxLength: 400 })
  @IsOptional()
  @IsString()
  @MaxLength(400)
  correctionReason?: string | null;
}

export class UploadPopPhotoQueryDto {
  @ApiPropertyOptional({ enum: POP_PHOTO_KINDS, default: 'creative_visible' })
  @IsOptional()
  @IsIn(POP_PHOTO_KINDS)
  kind?: (typeof POP_PHOTO_KINDS)[number];
}

export class PartnerPopWorkspaceQueryDto {
  @ApiPropertyOptional({ example: '2026-12-03' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'date must be YYYY-MM-DD' })
  date?: string;
}
