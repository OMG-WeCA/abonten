import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

/** Tenant-scoped in-app notification for bookings, POP, SLA issues, reports & creatives (SPEC.md §5.5, §5.7). */
@Entity({ name: 'notifications' })
export class NotificationEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;

  @Column({ name: 'organization_id' }) organizationId!: string;
  @Column({ name: 'user_id' }) userId!: string;
  /** 'booking' | 'pop' | 'sla' | 'report' | 'creative' */
  @Column() category!: string;
  @Column({ name: 'event_type' }) eventType!: string;
  /** 'info' | 'success' | 'warning' | 'critical' */
  @Column({ default: 'info' }) severity!: string;
  @Column() title!: string;
  @Column({ type: 'text' }) body!: string;
  @Column({ name: 'deep_link', type: 'varchar', nullable: true }) deepLink?: string | null;
  @Column({ name: 'entity_type', type: 'varchar', nullable: true }) entityType?: string | null;
  @Column({ name: 'entity_id', type: 'varchar', nullable: true }) entityId?: string | null;
  @Column({ type: 'jsonb', nullable: true }) metadata?: Record<string, unknown> | null;
  @Column({ name: 'read_at', type: 'timestamptz', nullable: true }) readAt?: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}
