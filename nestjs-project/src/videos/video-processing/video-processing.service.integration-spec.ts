import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UnrecoverableError } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import storageConfig from '../../config/storage.config';
import videosConfig from '../../config/videos.config';
import { MediaModule } from '../../media/media.module';
import { StorageModule } from '../../storage/storage.module';
import { StorageService } from '../../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import {
  NOT_A_VIDEO_BYTES,
  generateTestMp4,
  seedProcessingVideo,
} from '../../test/video-test-media';
import { User } from '../../users/entities/user.entity';
import { Video } from '../entities/video.entity';
import { VideoStatus } from '../video-status.enum';
import { VideosService } from '../videos.service';
import { VideoProcessingService } from './video-processing.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideoProcessingService (integration, DB + MinIO + ffmpeg)', () => {
  let moduleRef: TestingModule;
  let service: VideoProcessingService;
  let storage: StorageService;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  const createdKeys: string[] = [];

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
        MediaModule,
      ],
      providers: [VideosService, VideoProcessingService],
    }).compile();
    service = moduleRef.get(VideoProcessingService);
    storage = moduleRef.get(StorageService);
    dataSource = moduleRef.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await Promise.all(createdKeys.map((key) => storage.deleteObject(key)));
    await cleanAllTables(dataSource);
    await moduleRef.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  async function seed(body: Buffer): Promise<Video> {
    const video = await seedProcessingVideo(dataSource, storage, body);
    createdKeys.push(video.source_key, `videos/${video.id}/thumbnail.jpg`);
    return video;
  }

  it('should turn a generated MP4 into ready with metadata and a stored JPEG thumbnail', async () => {
    const video = await seed(await generateTestMp4());

    await service.process(video.id);

    const ready = await videoRepository.findOneByOrFail({ id: video.id });
    expect(ready.status).toBe(VideoStatus.READY);
    expect(ready.duration_seconds).toBeGreaterThanOrEqual(1.9);
    expect(ready.duration_seconds).toBeLessThanOrEqual(2.1);
    expect(ready.width).toBe(320);
    expect(ready.height).toBe(240);
    expect(ready.metadata?.streams[0]).toMatchObject({ codecType: 'video' });
    expect(ready.processed_at).toBeInstanceOf(Date);
    expect(ready.thumbnail_key).toBe(`videos/${video.id}/thumbnail.jpg`);
    await expect(storage.headObject(ready.thumbnail_key!)).resolves.toEqual({
      sizeBytes: expect.any(Number) as number,
      contentType: 'image/jpeg',
    });
  });

  it('should leave a ready video untouched when the job is processed again', async () => {
    const video = await seed(await generateTestMp4());
    await service.process(video.id);
    const ready = await videoRepository.findOneByOrFail({ id: video.id });
    const thumbnailBefore = await storage.headObject(ready.thumbnail_key!);

    await service.process(video.id);

    const again = await videoRepository.findOneByOrFail({ id: video.id });
    expect(again.updated_at).toEqual(ready.updated_at);
    expect(again.processed_at).toEqual(ready.processed_at);
    await expect(storage.headObject(ready.thumbnail_key!)).resolves.toEqual(
      thumbnailBefore,
    );
  });

  it('should fail a text file as NOT_A_VIDEO with an unrecoverable error', async () => {
    const video = await seed(NOT_A_VIDEO_BYTES);

    await expect(service.process(video.id)).rejects.toBeInstanceOf(
      UnrecoverableError,
    );

    const failed = await videoRepository.findOneByOrFail({ id: video.id });
    expect(failed.status).toBe(VideoStatus.FAILED);
    expect(failed.failure_reason).toBe('NOT_A_VIDEO');
    expect(failed.thumbnail_key).toBeNull();
  });
});
