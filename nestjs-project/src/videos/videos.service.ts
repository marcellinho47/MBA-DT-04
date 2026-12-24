import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { Video } from './entities/video.entity';
import { VideoStatus } from './video-status.enum';
import { VideoNotFoundException } from './videos.exceptions';

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
  ) {}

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
}
