import { Injectable, Logger } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import { summarizeFfprobe } from '../../media/ffprobe-summary';
import { MediaNotRecognizedError } from '../../media/media.errors';
import { MediaProbeService } from '../../media/media-probe.service';
import { StorageService } from '../../storage/storage.service';
import { videoThumbnailKey } from '../upload.constants';
import { VideoStatus } from '../video-status.enum';
import { VideosService } from '../videos.service';
import {
  FAILURE_REASONS,
  PROCESSING_SOURCE_URL_TTL_SECONDS,
  THUMBNAIL_CONTENT_TYPE,
  THUMBNAIL_END_MARGIN_SECONDS,
  THUMBNAIL_POSITION_RATIO,
} from './video-processing.constants';

/** Frame position for the thumbnail: 10% in, clamped to [0, duration - 0.1]. */
export function thumbnailAtSeconds(durationSeconds: number | null): number {
  if (durationSeconds === null || durationSeconds <= 0) return 0;
  const upperBound = Math.max(
    0,
    durationSeconds - THUMBNAIL_END_MARGIN_SECONDS,
  );
  return Math.min(
    Math.max(durationSeconds * THUMBNAIL_POSITION_RATIO, 0),
    upperBound,
  );
}

@Injectable()
export class VideoProcessingService {
  private readonly logger = new Logger(VideoProcessingService.name);

  constructor(
    private readonly videosService: VideosService,
    private readonly storageService: StorageService,
    private readonly mediaProbeService: MediaProbeService,
  ) {}

  /**
   * Extracts metadata and the thumbnail and moves the video to `ready`.
   * Every write is guarded by `status = 'processing'` (TD-10), so a
   * duplicated or redelivered job is a no-op. Transient errors propagate so
   * BullMQ retries; a file without a video stream fails without retry.
   */
  async process(videoId: string): Promise<void> {
    const video = await this.videosService.findById(videoId);
    if (!video || video.status !== VideoStatus.PROCESSING) {
      this.logger.log(`Skipping video ${videoId}: not processing`);
      return;
    }

    const sourceUrl = await this.storageService.presignInternalGetUrl(
      video.source_key,
      PROCESSING_SOURCE_URL_TTL_SECONDS,
    );

    let rawProbe: unknown;
    try {
      rawProbe = await this.mediaProbeService.probe(sourceUrl);
    } catch (err) {
      if (err instanceof MediaNotRecognizedError) {
        await this.failAsNotAVideo(videoId);
      }
      throw err;
    }

    const summary = summarizeFfprobe(rawProbe);
    if (!summary.hasVideoStream) {
      await this.failAsNotAVideo(videoId);
    }

    const jpeg = await this.mediaProbeService.extractFrameJpeg(
      sourceUrl,
      thumbnailAtSeconds(summary.durationSeconds),
    );
    const thumbnailKey = videoThumbnailKey(videoId);
    await this.storageService.putObject(
      thumbnailKey,
      jpeg,
      THUMBNAIL_CONTENT_TYPE,
    );

    const moved = await this.videosService.transition(
      videoId,
      VideoStatus.PROCESSING,
      {
        status: VideoStatus.READY,
        duration_seconds: summary.durationSeconds,
        width: summary.width,
        height: summary.height,
        metadata: summary.metadata,
        thumbnail_key: thumbnailKey,
        processed_at: new Date(),
      },
    );
    if (!moved) {
      this.logger.warn(`Video ${videoId} left processing before completion`);
    }
  }

  /** Terminal failure after the last attempt; ignored unless still processing. */
  async markFailed(videoId: string, reason: string): Promise<void> {
    await this.videosService.transition(videoId, VideoStatus.PROCESSING, {
      status: VideoStatus.FAILED,
      failure_reason: reason,
    });
  }

  private async failAsNotAVideo(videoId: string): Promise<never> {
    await this.markFailed(videoId, FAILURE_REASONS.NOT_A_VIDEO);
    throw new UnrecoverableError(FAILURE_REASONS.NOT_A_VIDEO);
  }
}
