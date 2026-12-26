import { Processor, WorkerHost } from '@nestjs/bullmq';
import { VIDEO_CLEANUP_QUEUE } from '../../queue/queue.constants';
import { UploadCleanupService } from './upload-cleanup.service';

/** Consumer of `video-cleanup`, registered only in the worker (TD-06). */
@Processor(VIDEO_CLEANUP_QUEUE)
export class UploadCleanupProcessor extends WorkerHost {
  constructor(private readonly uploadCleanupService: UploadCleanupService) {
    super();
  }

  async process(): Promise<{ removed: number }> {
    const removed = await this.uploadCleanupService.cleanupAbandoned();
    return { removed };
  }
}
