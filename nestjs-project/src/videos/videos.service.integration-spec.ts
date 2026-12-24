import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import videosConfig from '../config/videos.config';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { seedChannel, seedVideoRow } from '../test/video-test-media';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import { VideoStatus } from './video-status.enum';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideosService (integration, DB + MinIO)', () => {
  let moduleRef: TestingModule;
  let service: VideosService;
  let storage: StorageService;
  let dataSource: DataSource;
  let channel: Channel;
  const thumbnailKeys: string[] = [];
  const originalPublicEndpoint = process.env.S3_PUBLIC_ENDPOINT;

  beforeAll(async () => {
    // Presigned URLs embed the signing host; sign against the Compose host so
    // the test (inside the container) can fetch them.
    process.env.S3_PUBLIC_ENDPOINT = 'http://minio:9000';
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
      providers: [VideosService],
    }).compile();
    service = moduleRef.get(VideosService);
    storage = moduleRef.get(StorageService);
    dataSource = moduleRef.get(DataSource);
  });

  afterAll(async () => {
    await Promise.all(thumbnailKeys.map((key) => storage.deleteObject(key)));
    await cleanAllTables(dataSource);
    await moduleRef.close();
    process.env.S3_PUBLIC_ENDPOINT = originalPublicEndpoint;
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    channel = await seedChannel(dataSource);
  });

  describe('getDetail', () => {
    it('should return a thumbnailUrl that serves the JPEG for a ready video', async () => {
      const video = await seedVideoRow(dataSource, storage, channel.id, {
        status: VideoStatus.READY,
        withThumbnail: true,
      });
      thumbnailKeys.push(video.thumbnail_key!);

      const detail = await service.getDetail(channel.user_id, video.public_id);

      expect(detail).toMatchObject({
        publicId: video.public_id,
        status: VideoStatus.READY,
        durationSeconds: 2,
        width: 320,
        height: 240,
        sizeBytes: 1024,
      });
      const response = await fetch(detail.thumbnailUrl!);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('image/jpeg');
    });

    it('should return thumbnailUrl null for a draft', async () => {
      const video = await seedVideoRow(dataSource, storage, channel.id, {
        status: VideoStatus.DRAFT,
      });

      const detail = await service.getDetail(channel.user_id, video.public_id);

      expect(detail.status).toBe(VideoStatus.DRAFT);
      expect(detail.thumbnailUrl).toBeNull();
      expect(detail.durationSeconds).toBeNull();
    });

    it("should report another channel's video as VIDEO_NOT_FOUND", async () => {
      const other = await seedChannel(dataSource);
      const video = await seedVideoRow(dataSource, storage, other.id);

      await expect(
        service.getDetail(channel.user_id, video.public_id),
      ).rejects.toMatchObject({ errorCode: 'VIDEO_NOT_FOUND' });
    });
  });
});
