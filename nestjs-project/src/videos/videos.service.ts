import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import videosConfig from '../config/videos.config';
import { StorageService } from '../storage/storage.service';
import type { SignedUrlResponseDto } from './dto/signed-url-response.dto';
import type { VideoDetailResponseDto } from './dto/video-detail-response.dto';
import { toDownloadFilename } from './download-filename.util';
import { Video } from './entities/video.entity';
import { VideoStatus } from './video-status.enum';
import {
  VideoNotFoundException,
  VideoNotReadyException,
} from './videos.exceptions';

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
    @Inject(videosConfig.KEY)
    private readonly config: ConfigType<typeof videosConfig>,
  ) {}

  /**
   * Owner view of a video, used to follow draft → processing → ready | failed.
   * The thumbnail is exposed only as a short-lived presigned URL (TD-09).
   */
  async getDetail(
    userId: string,
    publicId: string,
  ): Promise<VideoDetailResponseDto> {
    const video = await this.findOwnedOrFail(userId, publicId);
    const thumbnailUrl = video.thumbnail_key
      ? await this.storageService.presignGetUrl(
          video.thumbnail_key,
          this.config.playbackUrlTtlSeconds,
        )
      : null;
    return {
      publicId: video.public_id,
      title: video.title,
      status: video.status,
      failureReason: video.failure_reason,
      originalFilename: video.original_filename,
      contentType: video.content_type,
      sizeBytes: video.size_bytes,
      durationSeconds: video.duration_seconds,
      width: video.width,
      height: video.height,
      thumbnailUrl,
      createdAt: video.created_at.toISOString(),
      updatedAt: video.updated_at.toISOString(),
    };
  }

  /**
   * Owner-only lookup used by every `/videos/{publicId}` route. A video of
   * another channel is reported as missing so drafts are not revealed (TD-11).
   */
  async findOwnedOrFail(userId: string, publicId: string): Promise<Video> {
    const video = await this.videoRepository.findOne({
      where: { public_id: publicId, channel: { user_id: userId } },
    });
    if (!video) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  /**
   * Presigned playback URL: the player reads the object straight from
   * storage, which serves Range requests (206), so no bytes go through the
   * API (TD-09). Only `ready` videos can be played.
   */
  async getStreamUrl(
    userId: string,
    publicId: string,
  ): Promise<SignedUrlResponseDto> {
    const video = await this.findReadyOwnedOrFail(userId, publicId);
    return this.signSource(video);
  }

  /** Same as the stream URL, but the storage answers with `attachment`. */
  async getDownloadUrl(
    userId: string,
    publicId: string,
  ): Promise<SignedUrlResponseDto> {
    const video = await this.findReadyOwnedOrFail(userId, publicId);
    return this.signSource(video, toDownloadFilename(video.original_filename));
  }

  async findById(id: string): Promise<Video | null> {
    return this.videoRepository.findOneBy({ id });
  }

  /**
   * Guarded status transition (TD-10): applies `changes` only while the row
   * is still in `from`. Returns whether this call performed the transition.
   */
  async transition(
    id: string,
    from: VideoStatus,
    changes: QueryDeepPartialEntity<Video>,
  ): Promise<boolean> {
    const result = await this.videoRepository.update(
      { id, status: from },
      changes,
    );
    return result.affected === 1;
  }

  /**
   * Removes the row only while it is still `draft`, so a draft that a
   * concurrent call already completed is never deleted (TD-10).
   */
  async deleteDraft(id: string): Promise<boolean> {
    const result = await this.videoRepository.delete({
      id,
      status: VideoStatus.DRAFT,
    });
    return result.affected === 1;
  }

  /** Drafts created before `createdBefore` (served by the (status, created_at) index). */
  async findDraftsCreatedBefore(createdBefore: Date): Promise<Video[]> {
    return this.videoRepository.find({
      where: { status: VideoStatus.DRAFT, created_at: LessThan(createdBefore) },
      order: { created_at: 'ASC' },
    });
  }

  private async findReadyOwnedOrFail(
    userId: string,
    publicId: string,
  ): Promise<Video> {
    const video = await this.findOwnedOrFail(userId, publicId);
    if (video.status !== VideoStatus.READY) {
      throw new VideoNotReadyException();
    }
    return video;
  }

  private async signSource(
    video: Video,
    downloadFilename?: string,
  ): Promise<SignedUrlResponseDto> {
    const ttlSeconds = this.config.playbackUrlTtlSeconds;
    const url = await this.storageService.presignGetUrl(
      video.source_key,
      ttlSeconds,
      downloadFilename === undefined ? {} : { downloadFilename },
    );
    return {
      url,
      expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
    };
  }
}
