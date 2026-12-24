import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import redisConfig from '../config/redis.config';
import { VideoProcessingQueueModule } from '../videos/video-processing/video-processing-queue.module';
import { VideoProcessingQueue } from '../videos/video-processing/video-processing.queue';
import { VIDEO_PROCESSING_QUEUE } from './queue.constants';
import { QueueModule } from './queue.module';

describe('QueueModule + VideoProcessingQueueModule', () => {
  it('should compile and register the video-processing queue on the redis service host', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [redisConfig] }),
        QueueModule,
        VideoProcessingQueueModule,
      ],
    }).compile();

    const queue = moduleRef.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    expect(moduleRef.get(VideoProcessingQueue)).toBeInstanceOf(
      VideoProcessingQueue,
    );
    expect(queue.name).toBe(VIDEO_PROCESSING_QUEUE);
    expect(queue.opts.connection).toMatchObject({ host: 'redis', port: 6379 });
    // jest-setup-env isolates test jobs from the Compose worker's queues.
    expect(queue.opts.prefix).toBe('streamtube-test');

    await moduleRef.close();
  });
});
