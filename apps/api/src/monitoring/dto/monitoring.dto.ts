import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export const ISSUE_TYPES = [
  'damaged',
  'creative_missing',
  'lighting_issue',
  'wrong_creative',
  'obstructed',
  'competitor_overlap',
  'site_down',
  'missed_pop',
  'client_flag',
  'other',
] as const;

export const ISSUE_SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;

export const ISSUE_STATUSES = [
  'open',
  'acknowledged',
  'in_progress',
  'resolved',
  'closed',
] as const;

export class MonitoringOverviewQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  campaignId?: string;
}

export class CreateIssueDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  campaignId!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  bookingId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  popId?: string | null;

  @ApiProperty({ enum: ISSUE_TYPES, example: 'lighting_issue' })
  @IsIn(ISSUE_TYPES)
  type!: (typeof ISSUE_TYPES)[number];

  @ApiPropertyOptional({ enum: ISSUE_SEVERITIES, default: 'medium' })
  @IsOptional()
  @IsIn(ISSUE_SEVERITIES)
  severity?: (typeof ISSUE_SEVERITIES)[number];

  @ApiProperty({ example: 'Illumination dimmed on east face during evening rush hour' })
  @IsString()
  @MinLength(4)
  @MaxLength(800)
  summary!: string;
}

export class UpdateIssueStatusDto {
  @ApiProperty({ enum: ISSUE_STATUSES, example: 'in_progress' })
  @IsIn(ISSUE_STATUSES)
  status!: (typeof ISSUE_STATUSES)[number];

  @ApiPropertyOptional({ maxLength: 600 })
  @IsOptional()
  @IsString()
  @MaxLength(600)
  note?: string;
}

export class AddIssueCommentDto {
  @ApiProperty({ example: 'Technician is on-site replacing the LED ballast.' })
  @IsString()
  @MinLength(2)
  @MaxLength(1500)
  body!: string;
}
