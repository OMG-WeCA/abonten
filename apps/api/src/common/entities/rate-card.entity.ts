import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

export type RateCardTier = 'rack' | 'agency_negotiated';
export type RateCardNegotiationStatus =
  | 'accepted'
  | 'pending_partner_acceptance'
  | 'declined'
  | 'revoked';

/** Rate card for a site/face (SPEC.md §6.3 / §5.6). `rates` is JSON {perDay, perWeek, perMonth}. */
@Entity({ name: 'rate_cards' })
export class RateCardEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;

  @Column({ name: 'organization_id' }) organizationId!: string;
  @Column({ name: 'site_id', nullable: true }) siteId?: string;
  @Column({ name: 'face_id', nullable: true }) faceId?: string;
  /** NULL = default Rack Rate; first agency UUID for backwards compatibility with legacy consumers. */
  @Column({ name: 'agency_org_id', type: 'varchar', nullable: true }) agencyOrgId?: string | null;
  /** Agency and/or Brand Client org UUIDs that this negotiated rate applies to (SPEC §5.6). */
  @Column({ name: 'target_org_ids', type: 'jsonb', default: () => "'[]'::jsonb" })
  targetOrgIds!: string[];
  /** 'rack' | 'agency_negotiated' */
  @Column({ name: 'rate_tier', type: 'varchar', default: 'rack' }) rateTier!: string;
  /** 'accepted' | 'pending_partner_acceptance' | 'declined' | 'revoked' */
  @Column({ name: 'negotiation_status', type: 'varchar', default: 'accepted' })
  negotiationStatus!: RateCardNegotiationStatus;
  @Column({ name: 'proposed_by_user_id', type: 'varchar', nullable: true })
  proposedByUserId?: string | null;
  @Column({ name: 'proposed_by_org_id', type: 'varchar', nullable: true })
  proposedByOrgId?: string | null;
  @Column({ name: 'accepted_at', type: 'timestamptz', nullable: true }) acceptedAt?: Date | null;
  @Column({ name: 'accepted_by_user_id', type: 'varchar', nullable: true })
  acceptedByUserId?: string | null;
  @Column({ name: 'declined_at', type: 'timestamptz', nullable: true }) declinedAt?: Date | null;
  @Column({ name: 'decline_reason', type: 'text', nullable: true }) declineReason?: string | null;
  @Column({ type: 'text', nullable: true }) notes?: string | null;
  @Column({ name: 'min_booking_days', type: 'integer', nullable: true }) minBookingDays?: number | null;
  @Column() currency!: string;
  @Column({ type: 'json' }) rates!: { perDay?: number; perWeek?: number; perMonth?: number };
  @Column({ name: 'seasonal_rules', type: 'json', nullable: true }) seasonalRules?: Record<string, unknown> | null;
  @Column({ name: 'effective_from', type: 'timestamptz' }) effectiveFrom!: Date;
  @Column({ name: 'effective_to', type: 'timestamptz', nullable: true }) effectiveTo?: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}
