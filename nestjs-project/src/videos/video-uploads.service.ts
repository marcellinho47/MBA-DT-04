import { randomUUID } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import videosConfig from '../config/videos.config';
import { StorageMultipartRejectedError } from '../storage/storage.errors';
import { StorageService } from '../storage/storage.service';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import { InitiateUploadDto } from './dto/initiate-upload.dto';
import { InitiateUploadResponseDto } from './dto/initiate-upload-response.dto';
import { Video } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import { VideoProcessingQueue } from './video-processing/video-processing.queue';
import {
  MAX_VIDEO_SIZE_BYTES,
  PUBLIC_ID_MAX_ATTEMPTS,
  UPLOAD_PART_SIZE_BYTES,
  videoSourceKey,
} from './upload.constants';
import { VideoStatus } from './video-status.enum';
import {
  InvalidUploadPartsException,
  UploadSizeMismatchException,
  VideoNotFoundException,
  VideoNotInDraftException,
} from './videos.exceptions';
import { VideosService } from './videos.service';

const PG_UNIQUE_VIOLATION = '23505';
const PUBLIC_ID_COLUMN = 'public_id';

function isPublicIdCollision(err: unknown): boolean {
  if (!(err instanceof QueryFailedError)) return false;
  // TypeORM copies the pg driver error fields onto QueryFailedError untyped.
  const { code, detail } = err as QueryFailedError & {
    code?: unknown;
    detail?: unknown;
  };
  return (
    code === PG_UNIQUE_VIOLATION &&
    typeof detail === 'string' &&
    detail.includes(PUBLIC_ID_COLUMN)
  );
}

@Injectable()
export class VideoUploadsService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
    private readonly videosService: VideosService,
    private readonly videoProcessingQueue: VideoProcessingQueue,
    @Inject(videosConfig.KEY)
    private readonly config: ConfigType<typeof videosConfig>,
  ) {}

  /**
   * Pre-registers the draft and returns presigned part URLs: the video bytes
   * go straight to object storage, never through the API (TD-04).
   */
  async initiate(
    userId: string,
    dto: InitiateUploadDto,
  ): Promise<InitiateUploadResponseDto> {
    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) {
      // Every user gets a channel at registration (phase 02); a missing one is
      // a data-integrity bug, not a client error.
      throw new Error(`User ${userId} has no channel`);
    }

    const id = randomUUID();
    const sourceKey = videoSourceKey(id);
    const uploadId = await this.storageService.createMultipartUpload(
      sourceKey,
      dto.contentType,
    );

    let video: Video;
    try {
      video = await this.persistDraft({
        id,
        channel_id: channel.id,
        title: dto.title,
        original_filename: dto.fileName,
        content_type: dto.contentType,
        size_bytes: dto.sizeBytes,
        source_key: sourceKey,
        upload_id: uploadId,
      });
    } catch (err) {
      await this.storageService.abortMultipartUpload(sourceKey, uploadId);
      throw err;
    }

    const ttlSeconds = this.config.uploadUrlTtlSeconds;
    const partCount = Math.ceil(dto.sizeBytes / UPLOAD_PART_SIZE_BYTES);
    const parts = await this.storageService.presignUploadParts(
      sourceKey,
      uploadId,
      partCount,
      ttlSeconds,
    );

    return {
      publicId: video.public_id,
      status: VideoStatus.DRAFT,
      partSize: UPLOAD_PART_SIZE_BYTES,
      parts,
      expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
    };
  }

  /**
   * Assembles the uploaded parts, checks the real object size against the
   * declared one and moves the video to `processing`, which publishes the
   * processing job (TD-05). Idempotent for `processing`/`ready` videos.
   */
  async complete(
    userId: string,
    publicId: string,
    dto: CompleteUploadDto,
  ): Promise<CompleteUploadResponseDto> {
    const video = await this.videosService.findOwnedOrFail(userId, publicId);

    if (
      video.status === VideoStatus.PROCESSING ||
      video.status === VideoStatus.READY
    ) {
      return { publicId: video.public_id, status: video.status };
    }
    if (video.status !== VideoStatus.DRAFT || !video.upload_id) {
      throw new VideoNotInDraftException();
    }

    try {
      await this.storageService.completeMultipartUpload(
        video.source_key,
        video.upload_id,
        dto.parts,
      );
    } catch (err) {
      if (err instanceof StorageMultipartRejectedError) {
        throw new InvalidUploadPartsException();
      }
      throw err;
    }

    const stored = await this.storageService.headObject(video.source_key);
    const actualSize = stored?.sizeBytes ?? 0;
    if (actualSize !== video.size_bytes || actualSize > MAX_VIDEO_SIZE_BYTES) {
      await this.storageService.deleteObject(video.source_key);
      await this.videosService.transition(video.id, VideoStatus.DRAFT, {
        status: VideoStatus.FAILED,
        failure_reason: `UPLOAD_SIZE_MISMATCH: declared ${video.size_bytes} bytes, received ${actualSize}`,
        upload_id: null,
      });
      throw new UploadSizeMismatchException();
    }

    const moved = await this.videosService.transition(
      video.id,
      VideoStatus.DRAFT,
      { status: VideoStatus.PROCESSING, upload_id: null },
    );
    if (moved) {
      await this.videoProcessingQueue.enqueue(video.id);
      return { publicId: video.public_id, status: VideoStatus.PROCESSING };
    }

    // A concurrent call changed the status first: report what it left.
    const current = await this.videosService.findById(video.id);
    if (!current) {
      throw new VideoNotFoundException();
    }
    return { publicId: current.public_id, status: current.status };
  }

  /**
   * Gives up an upload in progress: aborts the multipart so no orphan parts
   * stay in storage, then removes the draft row (TD-04).
   */
  async cancel(userId: string, publicId: string): Promise<void> {
    const video = await this.videosService.findOwnedOrFail(userId, publicId);
    if (video.status !== VideoStatus.DRAFT) {
      throw new VideoNotInDraftException();
    }

    if (video.upload_id) {
      await this.storageService.abortMultipartUpload(
        video.source_key,
        video.upload_id,
      );
    }

    const deleted = await this.videosService.deleteDraft(video.id);
    if (!deleted) {
      // A concurrent call moved the video out of draft first.
      throw new VideoNotInDraftException();
    }
  }

  private async persistDraft(
    fields: Omit<Partial<Video>, 'public_id'>,
  ): Promise<Video> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.videoRepository.save(
          this.videoRepository.create({
            ...fields,
            public_id: generatePublicId(),
          }),
        );
      } catch (err) {
        if (!isPublicIdCollision(err) || attempt >= PUBLIC_ID_MAX_ATTEMPTS) {
          throw err;
        }
      }
    }
  }
}
