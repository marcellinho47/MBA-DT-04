import request from 'supertest';
import { seedVideoRow } from '../src/test/video-test-media';
import type { Video } from '../src/videos/entities/video.entity';
import { VideoStatus } from '../src/videos/video-status.enum';
import {
  bodyOf,
  createUserWithToken,
  createVideosE2eApp,
  resetVideosState,
  type E2eUser,
  type ErrorBody,
  type VideosE2eContext,
} from './helpers/videos-e2e';

interface SignedUrlBody {
  url: string;
  expiresAt: string;
}

const SOURCE_BYTES = Buffer.from(
  Array.from({ length: 4096 }, (_, i) => (i * 7) % 256),
);
const MINUTE_MS = 60 * 1000;

describe('videos-stream-download', () => {
  let ctx: VideosE2eContext;
  let owner: E2eUser;
  let other: E2eUser;

  beforeAll(async () => {
    ctx = await createVideosE2eApp();
  });

  afterAll(async () => {
    await resetVideosState(ctx);
    await ctx.close();
  });

  beforeEach(async () => {
    await resetVideosState(ctx);
    owner = await createUserWithToken(ctx, 'owner@example.com');
    other = await createUserWithToken(ctx, 'other@example.com');
  });

  async function seedReadyVideo(channelId: string): Promise<Video> {
    const video = await seedVideoRow(ctx.dataSource, ctx.storage, channelId, {
      status: VideoStatus.READY,
      original_filename: 'meu "vídeo".mp4',
      size_bytes: SOURCE_BYTES.length,
    });
    await ctx.storage.putObject(video.source_key, SOURCE_BYTES, 'video/mp4');
    return video;
  }

  function get(path: string, token: string | null) {
    const req = request(ctx.app.getHttpServer()).get(path);
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.send();
  }

  // 1. Streaming e download de vídeo pronto

  it('stream-url-atende-range-206', async () => {
    const video = await seedReadyVideo(owner.channelId);

    const before = Date.now();
    const res = await get(
      `/videos/${video.public_id}/stream`,
      owner.accessToken,
    );

    expect(res.status).toBe(200);
    const { url, expiresAt } = bodyOf<SignedUrlBody>(res);
    expect(url).toMatch(/^http:\/\/minio:9000\//);
    const expiresIn = Date.parse(expiresAt) - before;
    expect(expiresIn).toBeGreaterThanOrEqual(59 * MINUTE_MS);
    expect(expiresIn).toBeLessThanOrEqual(61 * MINUTE_MS);

    const ranged = await fetch(url, { headers: { Range: 'bytes=0-1023' } });
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get('accept-ranges')).toBe('bytes');
    expect(ranged.headers.get('content-range')).toBe('bytes 0-1023/4096');
    const body = Buffer.from(await ranged.arrayBuffer());
    expect(body.length).toBe(1024);
    expect(body.equals(SOURCE_BYTES.subarray(0, 1024))).toBe(true);
  });

  it('download-url-forca-attachment', async () => {
    const video = await seedReadyVideo(owner.channelId);

    const res = await get(
      `/videos/${video.public_id}/download`,
      owner.accessToken,
    );

    expect(res.status).toBe(200);
    const { url, expiresAt } = bodyOf<SignedUrlBody>(res);
    expect(url).toMatch(/^http:\/\/minio:9000\//);
    expect(Number.isNaN(Date.parse(expiresAt))).toBe(false);

    const download = await fetch(url);
    expect(download.status).toBe(200);
    const body = Buffer.from(await download.arrayBuffer());
    expect(body.equals(SOURCE_BYTES)).toBe(true);
    const disposition = download.headers.get('content-disposition') ?? '';
    expect(disposition.startsWith('attachment; filename="')).toBe(true);
    const filename = disposition.slice('attachment; filename="'.length, -1);
    expect(filename).not.toContain('"');
    expect(filename).toMatch(/^[\x20-\x7e]+$/);
  });

  // 2. Rejeições

  it('stream-e-download-de-video-nao-pronto-retornam-409', async () => {
    const video = await seedVideoRow(
      ctx.dataSource,
      ctx.storage,
      owner.channelId,
      { status: VideoStatus.PROCESSING },
    );

    const stream = await get(
      `/videos/${video.public_id}/stream`,
      owner.accessToken,
    );
    const download = await get(
      `/videos/${video.public_id}/download`,
      owner.accessToken,
    );

    expect(stream.status).toBe(409);
    expect(bodyOf<ErrorBody>(stream).error).toBe('VIDEO_NOT_READY');
    expect(download.status).toBe(409);
    expect(bodyOf<ErrorBody>(download).error).toBe('VIDEO_NOT_READY');
  });

  it('stream-de-outro-usuario-retorna-404', async () => {
    const video = await seedReadyVideo(owner.channelId);

    const stream = await get(
      `/videos/${video.public_id}/stream`,
      other.accessToken,
    );
    const download = await get(
      `/videos/${video.public_id}/download`,
      other.accessToken,
    );
    const anonymous = await get(`/videos/${video.public_id}/stream`, null);

    expect(stream.status).toBe(404);
    expect(bodyOf<ErrorBody>(stream).error).toBe('VIDEO_NOT_FOUND');
    expect(download.status).toBe(404);
    expect(bodyOf<ErrorBody>(download).error).toBe('VIDEO_NOT_FOUND');
    expect(anonymous.status).toBe(401);
  });
});
