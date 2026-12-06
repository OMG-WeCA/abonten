import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

@Entity({ name: 'organizations' })
export class OrganizationEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column() name!: string;
  @Column() type!: string;
  @Column() country!: string;
  @Column({ name: 'default_currency', default: 'NGN' }) defaultCurrency!: string;
  @Column({ name: 'default_locale', default: 'en' }) defaultLocale!: string;
  @Column({ default: 'active' }) status!: string;
  @Column({ name: 'billing_ref', nullable: true }) billingRef?: string;
  @Column('simple-array', { name: 'allowed_email_domains', nullable: true }) allowedEmailDomains?: string[];
  @Column({ name: 'live_voice_enabled', default: false }) liveVoiceEnabled!: boolean;
  @Column({ name: 'live_voice_max_session_minutes', type: 'int', default: 15 })
  liveVoiceMaxSessionMinutes!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}