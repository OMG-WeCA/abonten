import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/** Quote / Invoice generated from confirmed bookings (SPEC.md §6.3). Stub for S1/S2. */
@Entity({ name: 'quotes' })
export class QuoteEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;

  @Column({ name: 'campaign_id', nullable: true }) campaignId?: string;
  @Column({ name: 'booking_id', nullable: true }) bookingId?: string;
  @Column({ nullable: true }) currency?: string;
  @Column({ name: 'line_items', type: 'json', nullable: true }) lineItems?: Record<string, unknown> | null;
  @Column({ type: 'double precision', nullable: true }) subtotal?: number;
  @Column({ type: 'double precision', nullable: true }) taxes?: number;
  @Column({ type: 'double precision', nullable: true }) total?: number;
  @Column({ name: 'rack_subtotal', type: 'double precision', nullable: true })
  rackSubtotal?: number | null;
  @Column({ name: 'rack_taxes', type: 'double precision', nullable: true })
  rackTaxes?: number | null;
  @Column({ name: 'rack_total', type: 'double precision', nullable: true })
  rackTotal?: number | null;
  @Column({ name: 'negotiated_savings', type: 'double precision', nullable: true })
  negotiatedSavings?: number | null;
  @Column({ name: 'discount_pct', type: 'double precision', nullable: true })
  discountPct?: number | null;
  /** 'rack' | 'agency_negotiated' */
  @Column({ name: 'rate_tier', type: 'varchar', default: 'rack' }) rateTier!: string;
  @Column({ name: 'invoice_number', type: 'varchar', nullable: true })
  invoiceNumber?: string | null;
  @Column({ name: 'invoiced_at', type: 'timestamptz', nullable: true })
  invoicedAt?: Date | null;
  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true })
  paidAt?: Date | null;
  @Column({ name: 'payment_reference', type: 'varchar', nullable: true })
  paymentReference?: string | null;
  @Column({ name: 'fx_rate_ref', type: 'double precision', nullable: true }) fxRateRef?: number;
  /** 'draft' | 'issued' | 'invoiced' | 'paid' | 'void' */
  @Column({ default: 'draft' }) status!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}