import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import type { ReportFormat, ReportKind, ReportScheduleCadence } from '@abonten/contracts/reporting';

export class CampaignDeliveryQueryDto {
  @ApiPropertyOptional({ description: 'Optional campaign UUID; defaults to most recent accessible campaign' })
  @IsOptional()
  @IsUUID()
  campaignId?: string;
}

export class CreateReportExportDto {
  @ApiProperty({ enum: ['campaign_delivery', 'partner_utilization', 'marketplace_analytics'] })
  @IsIn(['campaign_delivery', 'partner_utilization', 'marketplace_analytics'])
  kind!: ReportKind;

  @ApiProperty({ enum: ['pdf', 'csv'] })
  @IsIn(['pdf', 'csv'])
  format!: ReportFormat;

  @ApiPropertyOptional({ description: 'Campaign UUID when kind = campaign_delivery' })
  @IsOptional()
  @IsUUID()
  campaignId?: string;
}

export class CreateReportScheduleDto {
  @ApiProperty({ enum: ['campaign_delivery', 'partner_utilization', 'marketplace_analytics'] })
  @IsIn(['campaign_delivery', 'partner_utilization', 'marketplace_analytics'])
  kind!: ReportKind;

  @ApiProperty({ enum: ['pdf', 'csv'] })
  @IsIn(['pdf', 'csv'])
  format!: ReportFormat;

  @ApiProperty({ enum: ['daily', 'weekly', 'monthly'] })
  @IsIn(['daily', 'weekly', 'monthly'])
  cadence!: ReportScheduleCadence;

  @ApiProperty({ example: 'Weekly Campaign Delivery Digest' })
  @IsString()
  @MinLength(3)
  @MaxLength(160)
  title!: string;

  @ApiPropertyOptional({ description: 'Optional campaign UUID when kind = campaign_delivery' })
  @IsOptional()
  @IsUUID()
  campaignId?: string;

  @ApiPropertyOptional({ type: [String], description: 'Optional recipient emails (max 10)' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsEmail({}, { each: true })
  recipients?: string[];
}
