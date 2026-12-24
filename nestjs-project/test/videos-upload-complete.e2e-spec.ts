import request from 'supertest';
import { Repository } from 'typeorm';
import { Video } from '../src/videos/entities/video.entity';
import { VideoStatus } from '../src/videos/video-status.enum';
import {
  bodyOf,
  createUserWithToken,
  createVideosE2eApp,
  initiateAndUpload,
  queuedJobCount,
  resetVideosState,
  type E2eUser,
  type ErrorBody,
  type VideosE2eContext,
} from './helpers/videos-e2e';

interface CompleteUploadBody {
  publicId: string;
  status: string;
}

describe('videos-upload-complete', () => {
  let ctx: VideosE2eContext;
  let videoRepository: Repository<Video>;
  let owner: E2eUser;
  let other: E2eUser;

  beforeAll(async () => {
    ctx = await createVideosE2eApp();
    videoRepository = ctx.dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await resetVideosState(ctx);
    owner = await createUserWithToken(ctx, 'owner@example.com');
    other = await createUserWithToken(ctx, 'other@example.com');
  });

  function complete(publicId: string, body: object, token: string | null) {
    const req = request(ctx.app.getHttpServer()).post(
      `/videos/${publicId}/upload/complete`,
    );
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.send(body);
  }

  // 1. Finalizar upload e enfileirar processamento

  it('complete-move-para-processing-e-enfileira', async () => {
    const { publicId, etag } = await initiateAndUpload(
      ctx,
      owner.accessToken,
      1024,
    );

    const res = await complete(
      publicId,
      { parts: [{ partNumber: 1, etag }] },
      owner.accessToken,
    ).expect(200);

    expect(bodyOf<CompleteUploadBody>(res)).toEqual({
      publicId,
      status: 'processing',
    });
    const video = await videoRepository.findOneByOrFail({
      public_id: publicId,
    });
    expect(video.status).toBe(VideoStatus.PROCESSING);
    expect(video.upload_id).toBeNull();
    const job = await ctx.queue.getJob(video.id);
    expect(job?.name).toBe('process-video');
    expect(job?.data).toEqual({ videoId: video.id });
  });

  it('complete-idempotente-sem-segundo-job', async () => {
    const { publicId, etag } = await initiateAndUpload(
      ctx,
      owner.accessToken,
      1024,
    );
    const body = { parts: [{ partNumber: 1, etag }] };
    await complete(publicId, body, owner.accessToken).expect(200);

    const res = await complete(publicId, body, owner.accessToken).expect(200);

    expect(bodyOf<CompleteUploadBody>(res).status).toBe('processing');
    await expect(queuedJobCount(ctx.queue)).resolves.toBe(1);
  });

  // 2. Rejeições do upload

  it('complete-tamanho-divergente-marca-failed', async () => {
    const { publicId, etag } = await initiateAndUpload(
      ctx,
      owner.accessToken,
      2048,
      1024,
    );

    const res = await complete(
      publicId,
      { parts: [{ partNumber: 1, etag }] },
      owner.accessToken,
    ).expect(422);

    expect(bodyOf<ErrorBody>(res).error).toBe('UPLOAD_SIZE_MISMATCH');
    const video = await videoRepository.findOneByOrFail({
      public_id: publicId,
    });
    expect(video.status).toBe(VideoStatus.FAILED);
    expect(video.failure_reason).not.toBeNull();
    await expect(ctx.storage.headObject(video.source_key)).resolves.toBeNull();
    await expect(queuedJobCount(ctx.queue)).resolves.toBe(0);
  });

  it('complete-parts-invalidas-mantem-draft', async () => {
    const { publicId } = await initiateAndUpload(ctx, owner.accessToken, 1024);

    const res = await complete(
      publicId,
      {
        parts: [{ partNumber: 1, etag: '"00000000000000000000000000000000"' }],
      },
      owner.accessToken,
    ).expect(400);

    expect(bodyOf<ErrorBody>(res).error).toBe('INVALID_UPLOAD_PARTS');
    const video = await videoRepository.findOneByOrFail({
      public_id: publicId,
    });
    expect(video.status).toBe(VideoStatus.DRAFT);
    expect(video.upload_id).not.toBeNull();
    await expect(queuedJobCount(ctx.queue)).resolves.toBe(0);
  });

  it('complete-video-failed-retorna-409', async () => {
    const { publicId, etag } = await initiateAndUpload(
      ctx,
      owner.accessToken,
      2048,
      1024,
    );
    const body = { parts: [{ partNumber: 1, etag }] };
    await complete(publicId, body, owner.accessToken).expect(422);

    const res = await complete(publicId, body, owner.accessToken).expect(409);

    expect(bodyOf<ErrorBody>(res).error).toBe('VIDEO_NOT_IN_DRAFT');
  });

  it('complete-valida-body', async () => {
    const { publicId, etag } = await initiateAndUpload(
      ctx,
      owner.accessToken,
      1024,
    );

    const empty = await complete(
      publicId,
      { parts: [] },
      owner.accessToken,
    ).expect(400);
    const duplicated = await complete(
      publicId,
      {
        parts: [
          { partNumber: 1, etag },
          { partNumber: 1, etag },
        ],
      },
      owner.accessToken,
    ).expect(400);

    expect(bodyOf<ErrorBody>(empty).error).toBe('VALIDATION_ERROR');
    expect(bodyOf<ErrorBody>(duplicated).error).toBe('VALIDATION_ERROR');
  });

  // 3. Autorização

  it('complete-de-outro-usuario-retorna-404', async () => {
    const { publicId, etag } = await initiateAndUpload(
      ctx,
      owner.accessToken,
      1024,
    );
    const body = { parts: [{ partNumber: 1, etag }] };

    const foreign = await complete(publicId, body, other.accessToken).expect(
      404,
    );
    expect(bodyOf<ErrorBody>(foreign).error).toBe('VIDEO_NOT_FOUND');
    const video = await videoRepository.findOneByOrFail({
      public_id: publicId,
    });
    expect(video.status).toBe(VideoStatus.DRAFT);

    const missing = await complete(
      'inexistente1',
      body,
      owner.accessToken,
    ).expect(404);
    expect(bodyOf<ErrorBody>(missing).error).toBe('VIDEO_NOT_FOUND');

    await complete(publicId, body, null).expect(401);
  });
});
