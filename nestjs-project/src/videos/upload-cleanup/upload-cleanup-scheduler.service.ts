import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import {
  CLEANUP_ABANDONED_UPLOADS_JOB,
  VIDEO_CLEANUP_QUEUE,
} from '../../queue/queue.constants';
import {
  CLEANUP_EVERY_MS,
  CLEANUP_SCHEDULER_ID,
} from './upload-cleanup.constants';

/**
 * Registers the hourly cleanup when the worker boots. `upsertJobScheduler`
 * is keyed by id, so restarts keep exactly one scheduler.
 */
@Injectable()
export class UploadCleanupSchedulerService implements OnApplicationBootstrap {
  constructor(
    @InjectQueue(VIDEO_CLEANUP_QUEUE) private readonly queue: Queue,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      CLEANUP_SCHEDULER_ID,
      { every: CLEANUP_EVERY_MS },
      { name: CLEANUP_ABANDONED_UPLOADS_JOB },
    );
  }
}
