import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCIES = ['NGN', 'GHS', 'XAF', 'XOF', 'USD', 'EUR'] as const;

export class CreateCampaignFromPlanItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  faceId!: string;

  @ApiPropertyOptional({ example: '2026-12-03' })
  @IsOptional()
  @Matches(ISO_DATE, { message: 'startDate must be YYYY-MM-DD' })
  startDate?: string;

  @ApiPropertyOptional({ example: '2026-12-31' })
  @IsOptional()
  @Matches(ISO_DATE, { message: 'endDate must be YYYY-MM-DD' })
  endDate?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 60 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(60)
  spotsPerLoop?: number;
}

export class CreateCampaignFromPlanDto {
  @ApiProperty({ example: 'Unilever OMO Lagos Q4 Burst' })
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  name!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  clientOrgId?: string | null;

  @ApiPropertyOptional({ example: 'both' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  objective?: string | null;

  @ApiPropertyOptional({ example: 'Urban commuters 18-45' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  targetAudience?: string | null;

  @ApiProperty({ enum: CURRENCIES, example: 'NGN' })
  @IsIn(CURRENCIES)
  currency!: string;

  @ApiProperty({ example: '2026-12-03' })
  @Matches(ISO_DATE, { message: 'flightStart must be YYYY-MM-DD' })
  flightStart!: string;

  @ApiProperty({ example: '2026-12-31' })
  @Matches(ISO_DATE, { message: 'flightEnd must be YYYY-MM-DD' })
  flightEnd!: string;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  totalBudget?: number | null;

  @ApiPropertyOptional({ enum: [48, 72, 120, 168], default: 72 })
  @IsOptional()
  @Type(() => Number)
  @IsIn([48, 72, 120, 168])
  holdRequestedHours?: 48 | 72 | 120 | 168;

  @ApiProperty({ type: [CreateCampaignFromPlanItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => CreateCampaignFromPlanItemDto)
  items!: CreateCampaignFromPlanItemDto[];
}

export class GrantHoldDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 168, default: 48 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(168)
  holdHours?: number;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.01)
  counterRate?: number;

  @ApiPropertyOptional({ maxLength: 400 })
  @IsOptional()
  @IsString()
  @MaxLength(400)
  notes?: string;
}

export class ConfirmBookingDto {
  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.01)
  agreedRate?: number;

  @ApiPropertyOptional({ maxLength: 400 })
  @IsOptional()
  @IsString()
  @MaxLength(400)
  notes?: string;
}

export class CancelBookingDto {
  @ApiProperty({ example: 'Client shifted flight dates to Q1' })
  @IsString()
  @MinLength(3)
  @MaxLength(400)
  reason!: string;
}

export class CreateCreativeDto {
  @ApiProperty({ example: 'OMO_Q4_12x4m_Lekki_Print_v2.pdf' })
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  name!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  faceId?: string | null;

  @ApiPropertyOptional({ example: 'https://assets.example.com/creatives/omo-q4.pdf' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  fileRef?: string | null;

  @ApiPropertyOptional({ example: '12x4m' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  dimensions?: string | null;

  @ApiPropertyOptional({ enum: ['draft', 'uploaded', 'approved'], default: 'uploaded' })
  @IsOptional()
  @IsIn(['draft', 'uploaded', 'approved'])
  status?: 'draft' | 'uploaded' | 'approved';
}

export class PartnerRequestsQueryDto {
  @ApiPropertyOptional({ enum: ['requested', 'held', 'confirmed', 'live', 'completed', 'cancelled'] })
  @IsOptional()
  @IsIn(['requested', 'held', 'confirmed', 'live', 'completed', 'cancelled'])
  status?: string;
}

export class AmendBookingDto {
  @ApiProperty({ enum: ['date_extension', 'site_swap'] })
  @IsIn(['date_extension', 'site_swap'])
  amendmentType!: 'date_extension' | 'site_swap';

  @ApiProperty({ example: 'Client extended Q4 Lagos burst by 7 days' })
  @IsString()
  @MinLength(3)
  @MaxLength(400)
  reason!: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Replacement faceId (required for site_swap)' })
  @IsOptional()
  @IsUUID()
  newFaceId?: string;

  @ApiPropertyOptional({ example: '2026-12-10' })
  @IsOptional()
  @Matches(ISO_DATE, { message: 'newStartDate must be YYYY-MM-DD' })
  newStartDate?: string;

  @ApiPropertyOptional({ example: '2027-01-18' })
  @IsOptional()
  @Matches(ISO_DATE, { message: 'newEndDate must be YYYY-MM-DD' })
  newEndDate?: string;
}

export class ReviewCreativeDto {
  @ApiProperty({ enum: ['approved', 'rejected'] })
  @IsIn(['approved', 'rejected'])
  decision!: 'approved' | 'rejected';

  @ApiPropertyOptional({ example: 'Artwork dimensions and bleed verified for 12x4m unipole.' })
  @IsOptional()
  @IsString()
  @MaxLength(400)
  notes?: string;
}

export class MarkQuotePaidDto {
  @ApiPropertyOptional({ example: 'WIRE-NGN-2026-08421' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  paymentReference?: string;
}
