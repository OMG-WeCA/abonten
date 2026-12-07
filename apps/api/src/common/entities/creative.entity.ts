import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/** Creative artwork bound to a booking/campaign (SPEC.md §6.3). */
@Entity({ name: 'creatives' })
export class CreativeEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;

  @Column({ name: 'campaign_id', nullable: true }) campaignId?: string;
  @Column({ name: 'face_id', nullable: true }) faceId?: string;
  @Column() name!: string;
  @Column({ name: 'file_ref', nullable: true }) fileRef?: string;
  @Column({ name: 'storage_ref', type: 'varchar', nullable: true }) storageRef?: string | null;
  @Column({ name: 'mime_type', type: 'varchar', nullable: true }) mimeType?: string | null;
  @Column({ name: 'file_size_bytes', type: 'integer', nullable: true })
  fileSizeBytes?: number | null;
  @Column({ nullable: true }) dimensions?: string;
  /** 'draft' | 'uploaded' | 'approved' | 'rejected' */
  @Column({ default: 'draft' }) status!: string;
  @Column({ name: 'review_notes', type: 'text', nullable: true }) reviewNotes?: string | null;
  @Column({ name: 'reviewed_by_user_id', type: 'varchar', nullable: true })
  reviewedByUserId?: string | null;
  @Column({ name: 'reviewed_at', type: 'timestamptz', nullable: true }) reviewedAt?: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}
