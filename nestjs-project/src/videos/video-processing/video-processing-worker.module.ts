import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Channel } from '../../channels/entities/channel.entity';
import { MediaModule } from '../../media/media.module';
import { StorageModule } from '../../storage/storage.module';
import { User } from '../../users/entities/user.entity';
import { Video } from '../entities/video.entity';
import { VideosService } from '../videos.service';
import { VideoProcessingQueueModule } from './video-processing-queue.module';
import { VideoProcessingProcessor } from './video-processing.processor';
import { VideoProcessingService } from './video-processing.service';

/**
 * Consumer side of `video-processing`. Imported only by `WorkerModule`: the
 * API registers no consumers (TD-06).
 */
@Module({
  imports: [
    // autoLoadEntities only knows entities registered via forFeature; Video's
    // relation graph (Video → Channel ↔ User) must be complete for TypeORM to
    // build its metadata in the worker process.
    TypeOrmModule.forFeature([Video, Channel, User]),
    MediaModule,
    StorageModule,
    VideoProcessingQueueModule,
  ],
  providers: [VideosService, VideoProcessingService, VideoProcessingProcessor],
})
export class VideoProcessingWorkerModule {}
