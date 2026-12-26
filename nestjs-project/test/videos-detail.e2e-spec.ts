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

interface VideoDetailBody {
  publicId: string;
  title: string;
  status: string;
  failureReason: string | null;
  originalFilename: string;
  contentType: string;
  sizeBytes: number;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  thumbnailUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

describe('videos-detail', () => {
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

  function seedVideo(
    channelId: string,
    overrides: Partial<Video> & { withThumbnail?: boolean },
  ): Promise<Video> {
    return seedVideoRow(ctx.dataSource, ctx.storage, channelId, overrides);
  }

  function getDetail(publicId: string, token: string | null) {
    const req = request(ctx.app.getHttpServer()).get(`/videos/${publicId}`);
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.send();
  }

  // 1. Consultar o estado do vídeo

  it('detail-video-processing', async () => {
    const video = await seedVideo(owner.channelId, {
      status: VideoStatus.PROCESSING,
    });

    const res = await getDetail(video.public_id, owner.accessToken);

    expect(res.status).toBe(200);
    const body = bodyOf<VideoDetailBody>(res);
    expect(body).toMatchObject({
      publicId: video.public_id,
      title: video.title,
      status: 'processing',
      originalFilename: 'clip.mp4',
      contentType: 'video/mp4',
      sizeBytes: 1024,
      durationSeconds: null,
      width: null,
      height: null,
      failureReason: null,
      thumbnailUrl: null,
    });
    expect(body.createdAt).toMatch(ISO_8601);
    expect(body.updatedAt).toMatch(ISO_8601);
  });

  it('detail-video-ready-com-thumbnail', async () => {
    const video = await seedVideo(owner.channelId, {
      status: VideoStatus.READY,
      withThumbnail: true,
    });

    const res = await getDetail(video.public_id, owner.accessToken);

    expect(res.status).toBe(200);
    const body = bodyOf<VideoDetailBody>(res);
    expect(body).toMatchObject({
      status: 'ready',
      durationSeconds: 2,
      width: 320,
      height: 240,
    });
    expect(body.thumbnailUrl).toMatch(/^http:\/\/minio:9000\//);

    const thumbnail = await fetch(body.thumbnailUrl!);
    expect(thumbnail.status).toBe(200);
    expect(thumbnail.headers.get('content-type')).toBe('image/jpeg');
  });

  it('detail-video-failed-com-motivo', async () => {
    const video = await seedVideo(owner.channelId, {
      status: VideoStatus.FAILED,
      failure_reason: 'NOT_A_VIDEO',
    });

    const res = await getDetail(video.public_id, owner.accessToken);

    expect(res.status).toBe(200);
    expect(bodyOf<VideoDetailBody>(res)).toMatchObject({
      status: 'failed',
      failureReason: 'NOT_A_VIDEO',
    });
  });

  // 2. Autorização

  it('detail-de-outro-usuario-ou-inexistente-retorna-404', async () => {
    const video = await seedVideo(owner.channelId, {
      status: VideoStatus.READY,
    });

    const foreign = await getDetail(video.public_id, other.accessToken);
    const missing = await getDetail('naoexiste01', owner.accessToken);

    expect(foreign.status).toBe(404);
    expect(bodyOf<ErrorBody>(foreign).error).toBe('VIDEO_NOT_FOUND');
    expect(missing.status).toBe(404);
    expect(bodyOf<ErrorBody>(missing).error).toBe('VIDEO_NOT_FOUND');
    expect(bodyOf<ErrorBody>(foreign).message).toBe(
      bodyOf<ErrorBody>(missing).message,
    );
  });

  it('detail-exige-autenticacao', async () => {
    const video = await seedVideo(owner.channelId, {
      status: VideoStatus.READY,
    });

    const res = await getDetail(video.public_id, null);

    expect(res.status).toBe(401);
  });
});
