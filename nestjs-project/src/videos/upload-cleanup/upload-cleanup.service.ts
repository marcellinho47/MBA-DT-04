import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import videosConfig from '../../config/videos.config';
import { StorageService } from '../../storage/storage.service';
import { VideosService } from '../videos.service';
import { HOUR_MS } from './upload-cleanup.constants';

@Injectable()
export class UploadCleanupService {
  private readonly logger = new Logger(UploadCleanupService.name);

  constructor(
    private readonly videosService: VideosService,
    private readonly storageService: StorageService,
    @Inject(videosConfig.KEY)
    private readonly config: ConfigType<typeof videosConfig>,
  ) {}

  /**
   * Aborts the multipart upload and deletes every draft older than
   * `VIDEO_DRAFT_TTL_HOURS` (TD-04). Safe to re-run: aborting a missing upload
   * is ignored and the delete only matches rows still in `draft` (TD-10).
   * Returns how many drafts were removed.
   */
  async cleanupAbandoned(now: Date = new Date()): Promise<number> {
    const createdBefore = new Date(
      now.getTime() - this.config.draftTtlHours * HOUR_MS,
    );
    const drafts =
      await this.videosService.findDraftsCreatedBefore(createdBefore);

    let removed = 0;
    for (const draft of drafts) {
      if (draft.upload_id) {
        await this.storageService.abortMultipartUpload(
          draft.source_key,
          draft.upload_id,
        );
      }
      if (await this.videosService.deleteDraft(draft.id)) {
        removed++;
      }
    }

    if (removed > 0) {
      this.logger.log(`Removed ${removed} abandoned upload(s)`);
    }
    return removed;
  }
}
