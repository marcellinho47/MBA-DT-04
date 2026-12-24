import * as argon2 from 'argon2';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../../src/app.module';
import { ChannelsService } from '../../src/channels/channels.service';
import { DomainExceptionFilter } from '../../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../../src/common/filters/validation-exception.filter';
import { VIDEO_PROCESSING_QUEUE } from '../../src/queue/queue.constants';
import { StorageService } from '../../src/storage/storage.service';
import { cleanAllTables } from '../../src/test/create-test-data-source';
import { User } from '../../src/users/entities/user.entity';
import { Video } from '../../src/videos/entities/video.entity';

/** Shared bootstrap for the `/videos` e2e suites. */
export interface VideosE2eContext {
  app: INestApplication<App>;
  dataSource: DataSource;
  storage: StorageService;
  queue: Queue;
  close(): Promise<void>;
}

export interface E2eUser {
  userId: string;
  channelId: string;
  accessToken: string;
}

export interface InitiateUploadBody {
  publicId: string;
  status: string;
  partSize: number;
  parts: { partNumber: number; url: string }[];
  expiresAt: string;
}

export interface ErrorBody {
  statusCode: number;
  error: string;
  message: string | string[];
}

const PASSWORD = 'password123';

export function bodyOf<T>(res: request.Response): T {
  return res.body as T;
}

export async function createVideosE2eApp(): Promise<VideosE2eContext> {
  // Presigned URLs embed the signing host; sign against the Compose host so
  // the tests (inside the container) can reach them.
  const originalPublicEndpoint = process.env.S3_PUBLIC_ENDPOINT;
  process.env.S3_PUBLIC_ENDPOINT = 'http://minio:9000';

  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = moduleFixture.createNestApplication<INestApplication<App>>();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(
    new DomainExceptionFilter(),
    new ValidationExceptionFilter(),
  );
  await app.init();

  const context: VideosE2eContext = {
    app,
    dataSource: moduleFixture.get(DataSource),
    storage: moduleFixture.get(StorageService),
    queue: moduleFixture.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE)),
    close: async () => {
      await resetVideosState(context);
      await app.close();
      process.env.S3_PUBLIC_ENDPOINT = originalPublicEndpoint;
    },
  };
  return context;
}

/**
 * Leaves DB, storage, queue and rate limiter clean: aborts multipart uploads
 * and deletes source/thumbnail objects of every video before truncating.
 */
export async function resetVideosState(ctx: VideosE2eContext): Promise<void> {
  const videos = await ctx.dataSource.getRepository(Video).find();
  for (const video of videos) {
    if (video.upload_id) {
      await ctx.storage.abortMultipartUpload(video.source_key, video.upload_id);
    }
    await ctx.storage.deleteObject(video.source_key);
    if (video.thumbnail_key) {
      await ctx.storage.deleteObject(video.thumbnail_key);
    }
  }
  await ctx.queue.obliterate({ force: true });
  await cleanAllTables(ctx.dataSource);
  ctx.app.get<ThrottlerStorageService>(ThrottlerStorage).storage.clear();
}

/** Confirmed user with its channel, logged in through `POST /auth/login`. */
export async function createUserWithToken(
  ctx: VideosE2eContext,
  email: string,
): Promise<E2eUser> {
  const user = await ctx.dataSource.getRepository(User).save({
    email,
    password: await argon2.hash(PASSWORD),
    is_confirmed: true,
  });
  const channel = await ctx.app
    .get(ChannelsService)
    .createChannel(user.id, email);
  const login = await request(ctx.app.getHttpServer())
    .post('/auth/login')
    .send({ email, password: PASSWORD })
    .expect(200);
  return {
    userId: user.id,
    channelId: channel.id,
    accessToken: bodyOf<{ access_token: string }>(login).access_token,
  };
}

/**
 * Starts an upload of `declaredSize` bytes and PUTs `uploadedSize` bytes to
 * the first part URL (single-part uploads only).
 */
export async function initiateAndUpload(
  ctx: VideosE2eContext,
  token: string,
  declaredSize: number,
  uploadedSize = declaredSize,
): Promise<{ publicId: string; etag: string }> {
  const res = await request(ctx.app.getHttpServer())
    .post('/videos/uploads')
    .set('Authorization', `Bearer ${token}`)
    .send({
      title: 'E2E video',
      fileName: 'video.mp4',
      contentType: 'video/mp4',
      sizeBytes: declaredSize,
    })
    .expect(201);
  const { publicId, parts } = bodyOf<InitiateUploadBody>(res);
  const put = await fetch(parts[0].url, {
    method: 'PUT',
    body: new Uint8Array(uploadedSize),
  });
  return { publicId, etag: put.headers.get('etag') ?? '' };
}

export async function queuedJobCount(queue: Queue): Promise<number> {
  const counts = await queue.getJobCounts('waiting', 'delayed', 'active');
  return Object.values(counts).reduce((sum, n) => sum + n, 0);
}
