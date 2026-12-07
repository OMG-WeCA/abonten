import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/** Per-user, per-organization notification delivery & digest settings (SPEC.md §5.5, §5.7). */
@Entity({ name: 'notification_preferences' })
export class NotificationPreferenceEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;

  @Column({ name: 'organization_id' }) organizationId!: string;
  @Column({ name: 'user_id' }) userId!: string;

  @Column({ name: 'booking_in_app', default: true }) bookingInApp!: boolean;
  @Column({ name: 'booking_email', default: true }) bookingEmail!: boolean;

  @Column({ name: 'pop_in_app', default: true }) popInApp!: boolean;
  @Column({ name: 'pop_email', default: true }) popEmail!: boolean;

  @Column({ name: 'sla_in_app', default: true }) slaInApp!: boolean;
  @Column({ name: 'sla_email', default: true }) slaEmail!: boolean;

  @Column({ name: 'report_in_app', default: true }) reportInApp!: boolean;
  @Column({ name: 'report_email', default: true }) reportEmail!: boolean;

  @Column({ name: 'creative_in_app', default: true }) creativeInApp!: boolean;
  @Column({ name: 'creative_email', default: true }) creativeEmail!: boolean;

  /** 'daily' | 'weekly' | 'off' */
  @Column({ name: 'digest_cadence', default: 'weekly' }) digestCadence!: string;
  /** Optional explicit override: 'en' | 'fr' | null (falls back to user/org locale) */
  @Column({ name: 'email_locale', type: 'varchar', length: 8, nullable: true })
  emailLocale?: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}
