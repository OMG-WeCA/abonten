import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { PlanVersionStatus } from '@abonten/contracts/plan-versions';

/**
 * Immutable versioned media plan snapshot (v1, v2, …) owned by the agency organization
 * and linked to a Campaign (#1029, #1050).
 *
 * Client-facing endpoints and exports MUST project snapshotJson.agencyCommercial
 * through projectClientCommercialSummary() before returning or serializing.
 */
@Entity({ name: 'plan_versions' })
export class PlanVersionEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;

  @Column({ name: 'campaign_id', type: 'uuid' }) campaignId!: string;
  @Column({ name: 'agency_org_id', type: 'uuid' }) agencyOrgId!: string;
  @Column({ name: 'client_org_id', type: 'uuid', nullable: true }) clientOrgId?: string | null;
  @Column({ name: 'source_draft_id', type: 'uuid', nullable: true }) sourceDraftId?: string | null;
  @Column({ name: 'version_number', type: 'int' }) versionNumber!: number;
  @Column({ type: 'varchar', length: 32, default: 'locked' }) status!: PlanVersionStatus;

  @Column({ name: 'campaign_name', type: 'varchar', length: 160 }) campaignName!: string;
  @Column({ name: 'country_code', type: 'varchar', length: 8, default: 'NG' }) countryCode!: string;
  @Column({ type: 'varchar', length: 8, default: 'NGN' }) currency!: string;
  @Column({ name: 'budget_basis', type: 'varchar', length: 32, default: 'media_and_production' })
  budgetBasis!: string;
  @Column({ name: 'commercial_model', type: 'varchar', length: 32, default: 'transparent_fee' })
  commercialModel!: string;

  @Column({ name: 'against_budget_amount', type: 'double precision', default: 0 })
  againstBudgetAmount!: number;
  @Column({ name: 'against_budget_pct', type: 'double precision', nullable: true })
  againstBudgetPct?: number | null;
  @Column({ name: 'grand_total_payable', type: 'double precision', default: 0 })
  grandTotalPayable!: number;
  @Column({ name: 'earliest_hold_expires_at', type: 'timestamptz', nullable: true })
  earliestHoldExpiresAt?: Date | null;

  @Column({ name: 'snapshot_json', type: 'jsonb' }) snapshotJson!: Record<string, unknown>;

  @Column({ name: 'created_by_user_id', type: 'uuid' }) createdByUserId!: string;
  @Column({ name: 'sent_at', type: 'timestamptz', nullable: true }) sentAt?: Date | null;
  @Column({ name: 'sent_by_user_id', type: 'uuid', nullable: true }) sentByUserId?: string | null;
  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true }) approvedAt?: Date | null;
  @Column({ name: 'approved_by_user_id', type: 'uuid', nullable: true })
  approvedByUserId?: string | null;
  @Column({ name: 'approval_note', type: 'text', nullable: true }) approvalNote?: string | null;
  @Column({ name: 'confirmed_at', type: 'timestamptz', nullable: true }) confirmedAt?: Date | null;
  @Column({ name: 'confirmed_by_user_id', type: 'uuid', nullable: true })
  confirmedByUserId?: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}
