import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/** Auditable booking amendment record for date extensions & site swaps (SPEC.md §5.6). */
@Entity({ name: 'booking_amendments' })
export class BookingAmendmentEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;

  @Column({ name: 'booking_id', type: 'varchar' }) bookingId!: string;
  @Column({ name: 'campaign_id', type: 'varchar', nullable: true }) campaignId?: string | null;
  @Column({ name: 'organization_id', type: 'varchar' }) organizationId!: string;
  @Column({ name: 'requested_by_user_id', type: 'varchar' }) requestedByUserId!: string;
  @Column({ name: 'approved_by_user_id', type: 'varchar', nullable: true }) approvedByUserId?: string | null;

  /** 'date_extension' | 'site_swap' */
  @Column({ name: 'amendment_type', type: 'varchar' }) amendmentType!: string;
  /** 'applied' | 'pending' | 'rejected' */
  @Column({ type: 'varchar', default: 'applied' }) status!: string;
  @Column({ type: 'text' }) reason!: string;

  @Column({ name: 'previous_face_id', type: 'varchar' }) previousFaceId!: string;
  @Column({ name: 'new_face_id', type: 'varchar' }) newFaceId!: string;
  @Column({ name: 'previous_start_date', type: 'date' }) previousStartDate!: string;
  @Column({ name: 'new_start_date', type: 'date' }) newStartDate!: string;
  @Column({ name: 'previous_end_date', type: 'date' }) previousEndDate!: string;
  @Column({ name: 'new_end_date', type: 'date' }) newEndDate!: string;

  @Column({ name: 'previous_total', type: 'numeric', precision: 14, scale: 2, nullable: true })
  previousTotal?: string | null;
  @Column({ name: 'new_total', type: 'numeric', precision: 14, scale: 2, nullable: true })
  newTotal?: string | null;
  @Column({ type: 'varchar', nullable: true }) currency?: string | null;
  @Column({ name: 'fx_rate_ref', type: 'numeric', precision: 12, scale: 4, nullable: true })
  fxRateRef?: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}
