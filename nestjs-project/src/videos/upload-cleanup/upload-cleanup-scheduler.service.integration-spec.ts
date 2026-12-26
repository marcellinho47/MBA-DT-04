import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import redisConfig from '../../config/redis.config';
import { VIDEO_CLEANUP_QUEUE } from '../../queue/queue.constants';
import { QueueModule } from '../../queue/queue.module';
import { UploadCleanupSchedulerService } from './upload-cleanup-scheduler.service';

describe('UploadCleanupSchedulerService (integration, Redis)', () => {
  async function bootScheduler(): Promise<TestingModule> {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [redisConfig] }),
        QueueModule,
        BullModule.registerQueue({ name: VIDEO_CLEANUP_QUEUE }),
      ],
      providers: [UploadCleanupSchedulerService],
    }).compile();
    await moduleRef.init();
    return moduleRef;
  }

  let moduleRef: TestingModule;
  let queue: Queue;

  beforeEach(async () => {
    moduleRef = await bootScheduler();
    queue = moduleRef.get<Queue>(getQueueToken(VIDEO_CLEANUP_QUEUE));
    await queue.obliterate({ force: true });
  });

  afterEach(async () => {
    await queue.obliterate({ force: true });
    await moduleRef.close();
  });

  it('should register the hourly cleanup-abandoned-uploads scheduler on bootstrap', async () => {
    await moduleRef.get(UploadCleanupSchedulerService).onApplicationBootstrap();

    const schedulers = await queue.getJobSchedulers();
    expect(schedulers).toHaveLength(1);
    expect(schedulers[0]).toMatchObject({
      key: 'cleanup-abandoned-uploads',
      name: 'cleanup-abandoned-uploads',
      every: 3600000,
    });
  });

  it('should keep a single scheduler when the worker boots again', async () => {
    await moduleRef.get(UploadCleanupSchedulerService).onApplicationBootstrap();
    const restarted = await bootScheduler();
    try {
      const schedulers = await queue.getJobSchedulers();
      expect(schedulers).toHaveLength(1);
      expect(schedulers[0].key).toBe('cleanup-abandoned-uploads');
    } finally {
      await restarted.close();
    }
  });
});
