import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Channel } from '../../channels/entities/channel.entity';
import { VIDEO_CLEANUP_QUEUE } from '../../queue/queue.constants';
import { StorageModule } from '../../storage/storage.module';
import { User } from '../../users/entities/user.entity';
import { Video } from '../entities/video.entity';
import { VideosService } from '../videos.service';
import { UploadCleanupSchedulerService } from './upload-cleanup-scheduler.service';
import { UploadCleanupProcessor } from './upload-cleanup.processor';
import { UploadCleanupService } from './upload-cleanup.service';

/** Hourly cleanup of abandoned uploads; imported only by `WorkerModule`. */
@Module({
  imports: [
    BullModule.registerQueue({
      name: VIDEO_CLEANUP_QUEUE,
      defaultJobOptions: {
        removeOnComplete: { age: 86400 },
        removeOnFail: { age: 604800 },
      },
    }),
    // Full relation graph of Video for autoLoadEntities (see
    // VideoProcessingWorkerModule).
    TypeOrmModule.forFeature([Video, Channel, User]),
    StorageModule,
  ],
  providers: [
    VideosService,
    UploadCleanupService,
    UploadCleanupProcessor,
    UploadCleanupSchedulerService,
  ],
})
export class UploadCleanupWorkerModule {}
