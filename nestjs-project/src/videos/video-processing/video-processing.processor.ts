import { Logger } from '@nestjs/common';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import {
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from '../../queue/queue.constants';
import { FAILURE_REASONS } from './video-processing.constants';
import { VideoProcessingService } from './video-processing.service';

/** Consumer of `video-processing`, registered only in the worker (TD-06). */
@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessingProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessingProcessor.name);

  constructor(private readonly videoProcessingService: VideoProcessingService) {
    super();
  }

  async process(job: Job<ProcessVideoJobData>): Promise<void> {
    await this.videoProcessingService.process(job.data.videoId);
  }

  /** After the last attempt the video is marked failed (TD-10). */
  @OnWorkerEvent('failed')
  async onFailed(
    job: Job<ProcessVideoJobData> | undefined,
    error: Error,
  ): Promise<void> {
    if (!job) return;
    const attempts = job.opts.attempts ?? 1;
    if (job.attemptsMade < attempts) {
      this.logger.warn(
        `Video ${job.data.videoId} attempt ${job.attemptsMade}/${attempts} failed: ${error.message}`,
      );
      return;
    }
    await this.videoProcessingService.markFailed(
      job.data.videoId,
      `${FAILURE_REASONS.PROCESSING_FAILED}: ${error.message}`,
    );
  }
}
