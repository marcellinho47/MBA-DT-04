import type { INestApplicationContext } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { MailService } from '../src/mail/mail.service';
import { VIDEO_CLEANUP_QUEUE } from '../src/queue/queue.constants';
import { WorkerModule } from '../src/worker.module';
import {
  FIXTURE_DURATION_SECONDS,
  FIXTURE_HEIGHT,
  FIXTURE_WIDTH,
  generateFixtureMp4,
} from './helpers/video-fixture';
import {
  bodyOf,
  createVideosE2eApp,
  resetVideosState,
  type InitiateUploadBody,
  type VideosE2eContext,
} from './helpers/videos-e2e';

interface VideoDetailBody {
  status: string;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  thumbnailUrl: string | null;
  failureReason: string | null;
}

interface SignedUrlBody {
  url: string;
}

const EMAIL = 'pipeline@example.com';
const PASSWORD = 'password123';
const STORAGE_URL = /^http:\/\/minio:9000\//;
const POLL_INTERVAL_MS = 500;
const POLL_TIMEOUT_MS = 90_000;

describe('videos-pipeline', () => {
  let ctx: VideosE2eContext;
  let worker: INestApplicationContext;
  let fixture: Buffer;

  beforeAll(async () => {
    fixture = await generateFixtureMp4();
    // API and worker share the queue prefix set by the Jest setup file, so
    // this in-process worker (not the Compose one) consumes the job.
    ctx = await createVideosE2eApp();
    const workerRef = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    worker = await workerRef.init();
  }, 120_000);

  afterAll(async () => {
    await resetVideosState(ctx);
    await worker
      .get<Queue>(getQueueToken(VIDEO_CLEANUP_QUEUE))
      .obliterate({ force: true });
    await worker.close();
    await ctx.close();
  });

  beforeEach(async () => {
    await resetVideosState(ctx);
  });

  function api() {
    return request(ctx.app.getHttpServer());
  }

  async function registerConfirmAndLogin(): Promise<string> {
    let confirmationToken = '';
    jest
      .spyOn(ctx.app.get(MailService), 'sendConfirmationEmail')
      .mockImplementationOnce(
        (_email: string, _name: string, token: string) => {
          confirmationToken = token;
          return Promise.resolve();
        },
      );
    await api()
      .post('/auth/register')
      .send({ email: EMAIL, password: PASSWORD })
      .expect(201);
    await api()
      .get('/auth/confirm-email')
      .query({ token: confirmationToken })
      .expect(204);
    const login = await api()
      .post('/auth/login')
      .send({ email: EMAIL, password: PASSWORD })
      .expect(200);
    return bodyOf<{ access_token: string }>(login).access_token;
  }

  async function getDetail(
    publicId: string,
    token: string,
  ): Promise<VideoDetailBody> {
    const res = await api()
      .get(`/videos/${publicId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    return bodyOf<VideoDetailBody>(res);
  }

  async function pollUntilSettled(
    publicId: string,
    token: string,
    observed: string[],
  ): Promise<VideoDetailBody> {
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    for (;;) {
      const detail = await getDetail(publicId, token);
      observed.push(detail.status);
      if (detail.status === 'ready' || detail.status === 'failed') {
        return detail;
      }
      if (Date.now() > deadline) {
        throw new Error(`video still ${detail.status} after polling`);
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  }

  it('upload-processamento-e-streaming-ponta-a-ponta', async () => {
    const token = await registerConfirmAndLogin();
    const observed: string[] = [];

    // 1. Pre-register the draft: the API only hands out presigned part URLs.
    const initiate = await api()
      .post('/videos/uploads')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'Pipeline video',
        fileName: 'pipeline.mp4',
        contentType: 'video/mp4',
        sizeBytes: fixture.length,
      })
      .expect(201);
    const { publicId, partSize, parts } = bodyOf<InitiateUploadBody>(initiate);
    observed.push((await getDetail(publicId, token)).status);

    // 2. PUT every part straight to the storage, never through the API.
    const completedParts: { partNumber: number; etag: string }[] = [];
    for (const part of parts) {
      expect(part.url).toMatch(STORAGE_URL);
      const start = (part.partNumber - 1) * partSize;
      const put = await fetch(part.url, {
        method: 'PUT',
        body: new Uint8Array(fixture.subarray(start, start + partSize)),
      });
      expect(put.status).toBe(200);
      completedParts.push({
        partNumber: part.partNumber,
        etag: put.headers.get('etag') ?? '',
      });
    }

    // 3. Complete: the draft moves to processing and a job is queued.
    const complete = await api()
      .post(`/videos/${publicId}/upload/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send({ parts: completedParts })
      .expect(200);
    observed.push(bodyOf<{ status: string }>(complete).status);

    // 4. The worker probes the file, extracts the thumbnail and marks ready.
    const ready = await pollUntilSettled(publicId, token, observed);
    expect(ready.failureReason).toBeNull();
    expect(ready.status).toBe('ready');
    expect(ready.durationSeconds).toBeCloseTo(FIXTURE_DURATION_SECONDS, 0);
    expect(ready.width).toBe(FIXTURE_WIDTH);
    expect(ready.height).toBe(FIXTURE_HEIGHT);
    expect(ready.thumbnailUrl).toMatch(STORAGE_URL);
    const thumbnail = await fetch(ready.thumbnailUrl!);
    expect(thumbnail.status).toBe(200);
    expect(thumbnail.headers.get('content-type')).toBe('image/jpeg');

    expect(observed.filter((s, i) => s !== observed[i - 1])).toEqual([
      'draft',
      'processing',
      'ready',
    ]);

    // 5. Stream with Range (206) and download the whole file as attachment.
    const stream = await api()
      .get(`/videos/${publicId}/stream`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const streamUrl = bodyOf<SignedUrlBody>(stream).url;
    expect(streamUrl).toMatch(STORAGE_URL);
    const ranged = await fetch(streamUrl, {
      headers: { Range: 'bytes=0-1023' },
    });
    expect(ranged.status).toBe(206);
    const rangedBody = Buffer.from(await ranged.arrayBuffer());
    expect(rangedBody.equals(fixture.subarray(0, 1024))).toBe(true);

    const download = await api()
      .get(`/videos/${publicId}/download`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const downloadUrl = bodyOf<SignedUrlBody>(download).url;
    expect(downloadUrl).toMatch(STORAGE_URL);
    const file = await fetch(downloadUrl);
    expect(file.status).toBe(200);
    expect(file.headers.get('content-disposition')).toBe(
      'attachment; filename="pipeline.mp4"',
    );
    expect(Buffer.from(await file.arrayBuffer()).equals(fixture)).toBe(true);
  }, 180_000);
});
