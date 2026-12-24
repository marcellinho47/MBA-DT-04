import { randomUUID } from 'crypto';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ListMultipartUploadsCommand, S3Client } from '@aws-sdk/client-s3';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import storageConfig from '../../config/storage.config';
import videosConfig from '../../config/videos.config';
import { STORAGE_CLIENTS } from '../../storage/storage.constants';
import { StorageModule } from '../../storage/storage.module';
import { StorageService } from '../../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { seedChannel } from '../../test/video-test-media';
import { User } from '../../users/entities/user.entity';
import { Video } from '../entities/video.entity';
import { videoSourceKey } from '../upload.constants';
import { VideoStatus } from '../video-status.enum';
import { VideosService } from '../videos.service';
import { UploadCleanupService } from './upload-cleanup.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('UploadCleanupService (integration, DB + MinIO)', () => {
  let moduleRef: TestingModule;
  let service: UploadCleanupService;
  let storage: StorageService;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let channel: Channel;
  const openUploads: { key: string; uploadId: string }[] = [];

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, videosConfig],
        }),
        TypeOrmModule.forRoot(
          createTestDataSource(ALL_ENTITIES, { synchronize: false }).options,
        ),
        TypeOrmModule.forFeature([Video]),
        StorageModule,
      ],
      providers: [VideosService, UploadCleanupService],
    }).compile();
    service = moduleRef.get(UploadCleanupService);
    storage = moduleRef.get(StorageService);
    dataSource = moduleRef.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await Promise.all(
      openUploads.map(({ key, uploadId }) =>
        storage.abortMultipartUpload(key, uploadId),
      ),
    );
    await cleanAllTables(dataSource);
    await moduleRef.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    channel = await seedChannel(dataSource);
  });

  /** Inserts a video with a real multipart upload, created `ageHours` ago. */
  async function seedVideo(
    status: VideoStatus,
    ageHours: number,
  ): Promise<Video> {
    const id = randomUUID();
    const key = videoSourceKey(id);
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    openUploads.push({ key, uploadId });
    const video = await videoRepository.save({
      id,
      public_id: id.replace(/-/g, '').slice(0, 11),
      channel_id: channel.id,
      title: `${status} video`,
      status,
      original_filename: 'clip.mp4',
      content_type: 'video/mp4',
      size_bytes: 1024,
      source_key: key,
      upload_id: uploadId,
    });
    await dataSource.query(
      `UPDATE videos SET created_at = now() - make_interval(hours => $2) WHERE id = $1`,
      [id, ageHours],
    );
    return video;
  }

  async function listedUploadIds(video: Video): Promise<string[]> {
    const listed = await moduleRef.get<S3Client>(STORAGE_CLIENTS.INTERNAL).send(
      new ListMultipartUploadsCommand({
        Bucket: storageConfig().bucket,
        // MinIO lists multipart uploads only for an exact object key.
        Prefix: video.source_key,
      }),
    );
    return (listed.Uploads ?? []).map((u) => u.UploadId ?? '');
  }

  it('should remove a draft older than 24h and abort its multipart upload', async () => {
    const stale = await seedVideo(VideoStatus.DRAFT, 25);

    await expect(service.cleanupAbandoned()).resolves.toBe(1);

    await expect(
      videoRepository.findOneBy({ id: stale.id }),
    ).resolves.toBeNull();
    await expect(listedUploadIds(stale)).resolves.not.toContain(
      stale.upload_id,
    );
  });

  it('should keep a draft created less than 24h ago', async () => {
    const recent = await seedVideo(VideoStatus.DRAFT, 1);

    await expect(service.cleanupAbandoned()).resolves.toBe(0);

    await expect(
      videoRepository.findOneBy({ id: recent.id }),
    ).resolves.not.toBeNull();
    await expect(listedUploadIds(recent)).resolves.toContain(recent.upload_id);
  });

  it('should never touch old processing, ready or failed videos', async () => {
    const others = await Promise.all(
      [VideoStatus.PROCESSING, VideoStatus.READY, VideoStatus.FAILED].map(
        (status) => seedVideo(status, 48),
      ),
    );

    await expect(service.cleanupAbandoned()).resolves.toBe(0);

    const remaining = await videoRepository.findBy({ channel_id: channel.id });
    expect(remaining.map((v) => v.id).sort()).toEqual(
      others.map((v) => v.id).sort(),
    );
  });

  it('should remove nothing on a second run', async () => {
    await seedVideo(VideoStatus.DRAFT, 30);

    await expect(service.cleanupAbandoned()).resolves.toBe(1);
    await expect(service.cleanupAbandoned()).resolves.toBe(0);
  });
});
