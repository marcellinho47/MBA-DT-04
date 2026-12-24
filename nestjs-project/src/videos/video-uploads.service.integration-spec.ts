import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { ChannelsModule } from '../channels/channels.module';
import { ChannelsService } from '../channels/channels.service';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import videosConfig from '../config/videos.config';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import { VideoStatus } from './video-status.enum';
import { VideoUploadsService } from './video-uploads.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideoUploadsService (integration, DB + MinIO)', () => {
  let moduleRef: TestingModule;
  let service: VideoUploadsService;
  let storage: StorageService;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let channel: Channel;
  const originalPublicEndpoint = process.env.S3_PUBLIC_ENDPOINT;

  beforeAll(async () => {
    // Presigned URLs embed the signing host; sign against the Compose host so
    // the test (inside the container) can PUT to them.
    process.env.S3_PUBLIC_ENDPOINT = 'http://minio:9000';
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, videosConfig],
        }),
        TypeOrmModule.forRoot(
          createTestDataSource(ALL_ENTITIES, { synchronize: false }).options,
        ),
        TypeOrmModule.forFeature([Video]),
        ChannelsModule,
        StorageModule,
      ],
      providers: [VideoUploadsService],
    }).compile();
    service = moduleRef.get(VideoUploadsService);
    storage = moduleRef.get(StorageService);
    dataSource = moduleRef.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await moduleRef.close();
    process.env.S3_PUBLIC_ENDPOINT = originalPublicEndpoint;
  });

  beforeEach(async () => {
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
});
