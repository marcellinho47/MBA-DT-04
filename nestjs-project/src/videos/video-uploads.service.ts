import { randomUUID } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import videosConfig from '../config/videos.config';
import { StorageService } from '../storage/storage.service';
import { InitiateUploadDto } from './dto/initiate-upload.dto';
import { InitiateUploadResponseDto } from './dto/initiate-upload-response.dto';
import { Video } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import {
  PUBLIC_ID_MAX_ATTEMPTS,
  UPLOAD_PART_SIZE_BYTES,
  videoSourceKey,
} from './upload.constants';
import { VideoStatus } from './video-status.enum';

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
