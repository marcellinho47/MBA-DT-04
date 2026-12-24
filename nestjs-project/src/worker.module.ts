import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  rootConfigModuleOptions,
  rootTypeOrmModuleOptions,
} from './config/root-modules.options';
import { MediaModule } from './media/media.module';
import { QueueModule } from './queue/queue.module';
import { StorageModule } from './storage/storage.module';
import { UploadCleanupWorkerModule } from './videos/upload-cleanup/upload-cleanup-worker.module';
import { VideoProcessingWorkerModule } from './videos/video-processing/video-processing-worker.module';

/**
 * Root module of the video worker process (TD-06): same code base and
 * configuration as the API, but no HTTP server — it only consumes queue jobs.
 */
@Module({
  imports: [
    ConfigModule.forRoot(rootConfigModuleOptions),
    TypeOrmModule.forRootAsync(rootTypeOrmModuleOptions),
    QueueModule,
    StorageModule,
    MediaModule,
    VideoProcessingWorkerModule,
    UploadCleanupWorkerModule,
  ],
})
export class WorkerModule {}
