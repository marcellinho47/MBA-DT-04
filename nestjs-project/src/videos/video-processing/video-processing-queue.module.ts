import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { VIDEO_PROCESSING_QUEUE } from '../../queue/queue.constants';
import { VideoProcessingQueue } from './video-processing.queue';

// Producer side of the `video-processing` queue. Retry policy per
// phase-03-videos/TD-10: 3 attempts with exponential backoff.
@Module({
  imports: [
    BullModule.registerQueue({
      name: VIDEO_PROCESSING_QUEUE,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: { age: 86400 },
        removeOnFail: { age: 604800 },
      },
    }),
  ],
  providers: [VideoProcessingQueue],
  exports: [VideoProcessingQueue, BullModule],
})
export class VideoProcessingQueueModule {}
