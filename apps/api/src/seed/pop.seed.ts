import { ConfigService } from '@nestjs/config';
import sharp from 'sharp';
import { DataSource } from 'typeorm';
import { IssueCommentEntity } from '../common/entities/issue-comment.entity';
import { IssueEntity } from '../common/entities/issue.entity';
import { PopPhotoEntity } from '../common/entities/pop-photo.entity';
import { ProofOfPerformanceEntity } from '../common/entities/proof-of-performance.entity';
import { StorageService } from '../common/storage.service';
import { IDS } from './seed-ids';

const FACE_IKORODU_A = '66666666-0000-4000-8000-000000000001';
const FACE_LEKKI_A = '66666666-0000-4000-8000-000000000003';

async function renderSamplePopJpeg(title: string, subtitle: string, accentHex: string): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
    <defs>
      <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#0E1530"/>
        <stop offset="100%" stop-color="#1A264F"/>
      </linearGradient>
    </defs>
    <rect width="960" height="540" fill="url(#sky)"/>
    <rect x="0" y="375" width="960" height="165" fill="#0A0E27"/>
    <rect x="462" y="275" width="36" height="145" fill="#2B3863"/>
    <rect x="190" y="114" width="580" height="190" rx="10" fill="#131A3A" stroke="${accentHex}" stroke-width="5"/>
    <rect x="210" y="134" width="540" height="150" rx="6" fill="#1D2A5C"/>
    <text x="480" y="196" text-anchor="middle" font-family="sans-serif" font-size="30" font-weight="700" fill="#FFFFFF">${title}</text>
    <text x="480" y="236" text-anchor="middle" font-family="sans-serif" font-size="18" fill="#9BA8C7">${subtitle}</text>
    <rect x="28" y="54" width="290" height="32" rx="16" fill="${accentHex}"/>
    <text x="173" y="75" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="700" fill="#0A0E27">SAMPLE SEED PLACEHOLDER PROOF</text>
    <text x="28" y="472" font-family="monospace" font-size="14" fill="#9BA8C7">Synthetic sample photo for preview — not live field evidence</text>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 86 }).toBuffer();
}

function makeSeedStorage(): StorageService {
  const cfg = new ConfigService({
    s3: {
      endpoint: process.env.S3_ENDPOINT,
      bucket: process.env.S3_BUCKET ?? 'abonten',
      region: process.env.S3_REGION ?? 'us-east-1',
      accessKey: process.env.S3_ACCESS_KEY,
      secretKey: process.env.S3_SECRET_KEY,
    },
  });
  return new StorageService(cfg);
}

/**
 * Sample Slice 2 POP, Monitoring & Issues seed:
 * - 2 synced POP checks (1 intact + 1 lighting_issue) with clearly marked sample JPEG photos
 * - 1 open/in_progress Issue linked to the lighting_issue POP with 2 cross-party comments
 */
export async function seedPopAndIssues(ds: DataSource): Promise<void> {
  const popRepo = ds.getRepository(ProofOfPerformanceEntity);
  const photoRepo = ds.getRepository(PopPhotoEntity);
  const issueRepo = ds.getRepository(IssueEntity);
  const commentRepo = ds.getRepository(IssueCommentEntity);
  const storage = makeSeedStorage();

  const today = new Date().toISOString().slice(0, 10);
  const now = new Date();
  const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);
  const twoHoursAgo = new Date(now.getTime() - 2 * 60 * 60 * 1000);
  const dueTomorrow = new Date(now.getTime() + 18 * 60 * 60 * 1000);

  await popRepo.save([
    popRepo.create({
      id: IDS.pop.unileverIkoroduIntact,
      bookingId: IDS.booking.unileverIkorodu,
      faceId: FACE_IKORODU_A,
      checkDate: today,
      status: 'intact',
      conditionNotes: 'Sample: Creative clean and visible on Ikorodu Road Maryland Gantry; zero obstruction.',
      latitude: 6.60521,
      longitude: 3.35512,
      capturedAt: oneHourAgo,
      deviceId: 'sample-seed-field-01',
      syncState: 'synced',
      integrityFlags: {
        distanceMetres: 38,
        geofenceStatus: 'verified',
        capturedByUserId: IDS.user.akosua,
        capturedByName: 'Akosua Mensah',
        syntheticSample: true,
      },
    }),
    popRepo.create({
      id: IDS.pop.unileverLekkiLighting,
      bookingId: IDS.booking.unileverLekki,
      faceId: FACE_LEKKI_A,
      checkDate: today,
      status: 'lighting_issue',
      conditionNotes: 'Sample: Lower-right LED module dimmed during evening check on Lekki-Epe Toll LED.',
      latitude: 6.44721,
      longitude: 3.55405,
      capturedAt: twoHoursAgo,
      deviceId: 'sample-seed-field-02',
      syncState: 'synced',
      integrityFlags: {
        distanceMetres: 52,
        geofenceStatus: 'verified',
        capturedByUserId: IDS.user.akosua,
        capturedByName: 'Akosua Mensah',
        syntheticSample: true,
      },
    }),
  ]);

  const ikoroduRef = `pop/${IDS.pop.unileverIkoroduIntact}/${IDS.popPhoto.unileverIkoroduFront}.jpg`;
  const lekkiRef = `pop/${IDS.pop.unileverLekkiLighting}/${IDS.popPhoto.unileverLekkiNight}.jpg`;

  const [ikoroduBuf, lekkiBuf] = await Promise.all([
    renderSamplePopJpeg('UNILEVER OMO · IKO-001', 'Face A · Intact · GPS Verified (38m)', '#34D399'),
    renderSamplePopJpeg('UNILEVER OMO · LEK-002', 'Face A · Lighting Issue · Night Inspection', '#FFB020'),
  ]);
  await Promise.all([
    storage.store(ikoroduRef, ikoroduBuf, 'image/jpeg'),
    storage.store(lekkiRef, lekkiBuf, 'image/jpeg'),
  ]);

  await photoRepo.save([
    photoRepo.create({
      id: IDS.popPhoto.unileverIkoroduFront,
      popId: IDS.pop.unileverIkoroduIntact,
      storageRef: ikoroduRef,
      kind: 'creative_visible',
      exif: { width: 960, height: 540, format: 'jpeg', syntheticSample: true },
    }),
    photoRepo.create({
      id: IDS.popPhoto.unileverLekkiNight,
      popId: IDS.pop.unileverLekkiLighting,
      storageRef: lekkiRef,
      kind: 'night',
      exif: { width: 960, height: 540, format: 'jpeg', syntheticSample: true },
    }),
  ]);

  await issueRepo.save(
    issueRepo.create({
      id: IDS.issue.unileverLekkiLighting,
      campaignId: IDS.campaign.unileverLagosQ4,
      bookingId: IDS.booking.unileverLekki,
      popId: IDS.pop.unileverLekkiLighting,
      type: 'lighting_issue',
      severity: 'high',
      status: 'in_progress',
      ownerOrgId: IDS.org.accraOutdoor,
      summary: 'Sample: Lower-right LED module dimmed on LEK-002 Lekki-Epe Expressway LED (Face A)',
      dueAt: dueTomorrow,
    }),
  );

  await commentRepo.save([
    commentRepo.create({
      id: IDS.issueComment.funkeFlag,
      issueId: IDS.issue.unileverLekkiLighting,
      authorUserId: IDS.user.funke,
      body: 'Thanks for flagging early — please confirm once the LED power module is replaced before evening peak traffic.',
    }),
    commentRepo.create({
      id: IDS.issueComment.amaDispatch,
      issueId: IDS.issue.unileverLekkiLighting,
      authorUserId: IDS.user.ama,
      body: 'Field technician dispatched to Lekki Toll with replacement ballast. Follow-up intact POP photo will be synced today.',
    }),
  ]);

  console.log('  pop & issues: 2 sample POP checks, 2 sample JPEG photos, 1 open issue, 2 comments');
}
