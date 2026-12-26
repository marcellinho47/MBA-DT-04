import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import redisConfig from '../../config/redis.config';
import storageConfig from '../../config/storage.config';
import videosConfig from '../../config/videos.config';
import { MediaProbeService } from '../../media/media-probe.service';
import {
  PROCESS_VIDEO_JOB,
  VIDEO_PROCESSING_QUEUE,
} from '../../queue/queue.constants';
import { QueueModule } from '../../queue/queue.module';
import { StorageService } from '../../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import {
  generateTestMp4,
  seedProcessingVideo,
} from '../../test/video-test-media';
import { User } from '../../users/entities/user.entity';
import { Video } from '../entities/video.entity';
import { VideoStatus } from '../video-status.enum';
import { VideoProcessingWorkerModule } from './video-processing-worker.module';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];
const POLL_INTERVAL_MS = 200;
const WAIT_TIMEOUT_MS = 20_000;

describe('VideoProcessingProcessor (integration, Redis + DB + MinIO + ffmpeg)', () => {
  let moduleRef: TestingModule;
  let queue: Queue;
  let storage: StorageService;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  const createdKeys: string[] = [];

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, redisConfig, videosConfig],
        }),
        TypeOrmModule.forRoot(
          createTestDataSource(ALL_ENTITIES, { synchronize: false }).options,
        ),
        QueueModule,
        VideoProcessingWorkerModule,
      ],
    }).compile();
    await moduleRef.init();
    queue = moduleRef.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    storage = moduleRef.get(StorageService);
    dataSource = moduleRef.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    // Clean up while the connections are still open, then close the module
    // (which closes the worker, the queue and the DataSource).
    await queue.obliterate({ force: true });
    await Promise.all(createdKeys.map((key) => storage.deleteObject(key)));
    await cleanAllTables(dataSource);
    await moduleRef.close();
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    await queue.obliterate({ force: true });
    await cleanAllTables(dataSource);
  });

  async function seed(body: Buffer): Promise<Video> {
    const video = await seedProcessingVideo(dataSource, storage, body);
    createdKeys.push(video.source_key, `videos/${video.id}/thumbnail.jpg`);
    return video;
  }

  async function waitForStatus(
    id: string,
    status: VideoStatus,
  ): Promise<Video> {
    const deadline = Date.now() + WAIT_TIMEOUT_MS;
    for (;;) {
      const video = await videoRepository.findOneByOrFail({ id });
      if (video.status === status) return video;
      if (Date.now() > deadline) {
        throw new Error(
          `Video ${id} stayed ${video.status}, expected ${status}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  }

  it('should consume an enqueued process-video job and bring the video to ready', async () => {
    const video = await seed(await generateTestMp4());

    await queue.add(
      PROCESS_VIDEO_JOB,
      { videoId: video.id },
      { jobId: video.id },
    );

    const ready = await waitForStatus(video.id, VideoStatus.READY);
    expect(ready.thumbnail_key).toBe(`videos/${video.id}/thumbnail.jpg`);
    expect(ready.duration_seconds).toBeGreaterThan(0);
  });

  it('should mark the video failed with PROCESSING_FAILED after the third failed attempt', async () => {
    const video = await seed(await generateTestMp4());
    const probe = jest
      .spyOn(moduleRef.get(MediaProbeService), 'probe')
      .mockRejectedValue(new Error('storage temporarily unavailable'));

    // Production backoff is exponential from 5 s; a short fixed delay keeps
    // the same 3-attempt policy within the test timeout.
    await queue.add(
      PROCESS_VIDEO_JOB,
      { videoId: video.id },
      { jobId: video.id, attempts: 3, backoff: { type: 'fixed', delay: 50 } },
    );

    const failed = await waitForStatus(video.id, VideoStatus.FAILED);
    expect(failed.failure_reason).toBe(
      'PROCESSING_FAILED: storage temporarily unavailable',
    );
    expect(probe).toHaveBeenCalledTimes(3);
  });
});
