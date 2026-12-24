import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { ListMultipartUploadsCommand, S3Client } from '@aws-sdk/client-s3';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { ChannelsModule } from '../channels/channels.module';
import { ChannelsService } from '../channels/channels.service';
import { Channel } from '../channels/entities/channel.entity';
import redisConfig from '../config/redis.config';
import storageConfig from '../config/storage.config';
import videosConfig from '../config/videos.config';
import { QueueModule } from '../queue/queue.module';
import { VIDEO_PROCESSING_QUEUE } from '../queue/queue.constants';
import { STORAGE_CLIENTS } from '../storage/storage.constants';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import { VideoProcessingQueueModule } from './video-processing/video-processing-queue.module';
import { VideoStatus } from './video-status.enum';
import { VideoUploadsService } from './video-uploads.service';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideoUploadsService (integration, DB + MinIO + Redis)', () => {
  let moduleRef: TestingModule;
  let service: VideoUploadsService;
  let storage: StorageService;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let channel: Channel;
  let queue: Queue;
  const originalPublicEndpoint = process.env.S3_PUBLIC_ENDPOINT;

  beforeAll(async () => {
    // Presigned URLs embed the signing host; sign against the Compose host so
    // the test (inside the container) can PUT to them.
    process.env.S3_PUBLIC_ENDPOINT = 'http://minio:9000';
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, videosConfig, redisConfig],
        }),
        TypeOrmModule.forRoot(
          createTestDataSource(ALL_ENTITIES, { synchronize: false }).options,
        ),
        TypeOrmModule.forFeature([Video]),
        ChannelsModule,
        StorageModule,
        QueueModule,
        VideoProcessingQueueModule,
      ],
      providers: [VideosService, VideoUploadsService],
    }).compile();
    service = moduleRef.get(VideoUploadsService);
    storage = moduleRef.get(StorageService);
    dataSource = moduleRef.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    queue = moduleRef.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await moduleRef.close();
    process.env.S3_PUBLIC_ENDPOINT = originalPublicEndpoint;
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
    await cleanAllTables(dataSource);
    const user = await dataSource
      .getRepository(User)
      .save({ email: 'uploader@example.com', password: 'hashed' });
    channel = await moduleRef
      .get(ChannelsService)
      .createChannel(user.id, user.email);
  });

  it("should persist a draft in the user's channel before any byte is uploaded", async () => {
    const result = await service.initiate(channel.user_id, {
      title: 'Integration video',
      fileName: 'clip.mp4',
      contentType: 'video/mp4',
      sizeBytes: 1024,
    });

    const video = await videoRepository.findOneByOrFail({
      public_id: result.publicId,
    });
    expect(video.status).toBe(VideoStatus.DRAFT);
    expect(video.channel_id).toBe(channel.id);
    expect(video.upload_id).toEqual(expect.any(String));
    expect(video.source_key).toBe(`videos/${video.id}/source`);
    expect(video.size_bytes).toBe(1024);

    await storage.abortMultipartUpload(video.source_key, video.upload_id!);
  });

  it('should return part URLs that accept a PUT of the part body', async () => {
    const result = await service.initiate(channel.user_id, {
      title: 'Put video',
      fileName: 'clip.webm',
      contentType: 'video/webm',
      sizeBytes: 1024,
    });

    const response = await fetch(result.parts[0].url, {
      method: 'PUT',
      body: new Uint8Array(1024),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('etag')).toBeTruthy();

    const video = await videoRepository.findOneByOrFail({
      public_id: result.publicId,
    });
    await storage.abortMultipartUpload(video.source_key, video.upload_id!);
  });

  async function initiateAndUpload(
    declaredSize: number,
    uploadedSize: number,
  ): Promise<{ publicId: string; etag: string }> {
    const result = await service.initiate(channel.user_id, {
      title: 'Complete video',
      fileName: 'clip.mp4',
      contentType: 'video/mp4',
      sizeBytes: declaredSize,
    });
    const response = await fetch(result.parts[0].url, {
      method: 'PUT',
      body: new Uint8Array(uploadedSize),
    });
    return { publicId: result.publicId, etag: response.headers.get('etag')! };
  }

  it('should move the uploaded draft to processing, clear upload_id and enqueue the job', async () => {
    const { publicId, etag } = await initiateAndUpload(1024, 1024);

    const result = await service.complete(channel.user_id, publicId, {
      parts: [{ partNumber: 1, etag }],
    });

    expect(result.status).toBe(VideoStatus.PROCESSING);
    const video = await videoRepository.findOneByOrFail({
      public_id: publicId,
    });
    expect(video.status).toBe(VideoStatus.PROCESSING);
    expect(video.upload_id).toBeNull();
    const job = await queue.getJob(video.id);
    expect(job?.data).toEqual({ videoId: video.id });

    await storage.deleteObject(video.source_key);
  });

  it('should mark the video failed and remove the object when the size differs', async () => {
    const { publicId, etag } = await initiateAndUpload(2048, 1024);

    await expect(
      service.complete(channel.user_id, publicId, {
        parts: [{ partNumber: 1, etag }],
      }),
    ).rejects.toMatchObject({ errorCode: 'UPLOAD_SIZE_MISMATCH' });

    const video = await videoRepository.findOneByOrFail({
      public_id: publicId,
    });
    expect(video.status).toBe(VideoStatus.FAILED);
    expect(video.failure_reason).toContain('UPLOAD_SIZE_MISMATCH');
    expect(video.upload_id).toBeNull();
    await expect(storage.headObject(video.source_key)).resolves.toBeNull();
    await expect(queue.getJob(video.id)).resolves.toBeUndefined();
  });

  it('should delete the draft and abort its multipart upload on cancel', async () => {
    const { publicId } = await initiateAndUpload(1024, 1024);
    const video = await videoRepository.findOneByOrFail({
      public_id: publicId,
    });

    const listUploadIds = async (): Promise<(string | undefined)[]> => {
      const listed = await moduleRef
        .get<S3Client>(STORAGE_CLIENTS.INTERNAL)
        .send(
          new ListMultipartUploadsCommand({
            Bucket: storageConfig().bucket,
            // MinIO lists multipart uploads only for an exact object key.
            Prefix: video.source_key,
          }),
        );
      return (listed.Uploads ?? []).map((u) => u.UploadId);
    };
    await expect(listUploadIds()).resolves.toContain(video.upload_id);

    await service.cancel(channel.user_id, publicId);

    await expect(
      videoRepository.findOneBy({ id: video.id }),
    ).resolves.toBeNull();
    await expect(listUploadIds()).resolves.not.toContain(video.upload_id);
  });
});
