import { ListMultipartUploadsCommand, S3Client } from '@aws-sdk/client-s3';
import request from 'supertest';
import { Repository } from 'typeorm';
import storageConfig from '../src/config/storage.config';
import { STORAGE_CLIENTS } from '../src/storage/storage.constants';
import { Video } from '../src/videos/entities/video.entity';
import { VideoStatus } from '../src/videos/video-status.enum';
import {
  bodyOf,
  createUserWithToken,
  createVideosE2eApp,
  initiateAndUpload,
  resetVideosState,
  type E2eUser,
  type ErrorBody,
  type VideosE2eContext,
} from './helpers/videos-e2e';

describe('videos-upload-cancel', () => {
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

  function cancel(publicId: string, token: string | null) {
    const req = request(ctx.app.getHttpServer()).delete(
      `/videos/${publicId}/upload`,
    );
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.send();
  }

  async function listedUploadIds(sourceKey: string): Promise<string[]> {
    const listed = await ctx.app.get<S3Client>(STORAGE_CLIENTS.INTERNAL).send(
      new ListMultipartUploadsCommand({
        Bucket: storageConfig().bucket,
        // MinIO lists multipart uploads only for an exact object key.
        Prefix: sourceKey,
      }),
    );
    return (listed.Uploads ?? []).map((u) => u.UploadId ?? '');
  }

  // 1. Cancelar upload em rascunho

  it('cancel-aborta-multipart-e-remove-draft', async () => {
    const { publicId } = await initiateAndUpload(ctx, owner.accessToken, 1024);
    const video = await videoRepository.findOneByOrFail({
      public_id: publicId,
    });
    await expect(listedUploadIds(video.source_key)).resolves.toContain(
      video.upload_id,
    );

    const res = await cancel(publicId, owner.accessToken);

    expect(res.status).toBe(204);
    expect(res.text).toBe('');
    await expect(
      videoRepository.findOneBy({ public_id: publicId }),
    ).resolves.toBeNull();
    await expect(listedUploadIds(video.source_key)).resolves.not.toContain(
      video.upload_id,
    );

    // GET /videos/{publicId} arrives in SI-03.11; until then the 404 comes
    // from the missing route rather than from VIDEO_NOT_FOUND.
    const detail = await request(ctx.app.getHttpServer())
      .get(`/videos/${publicId}`)
      .set('Authorization', `Bearer ${owner.accessToken}`);
    expect(detail.status).toBe(404);
  });

  // 2. Rejeições

  it('cancel-apos-complete-retorna-409', async () => {
    const { publicId, etag } = await initiateAndUpload(
      ctx,
      owner.accessToken,
      1024,
    );
    const completed = await request(ctx.app.getHttpServer())
      .post(`/videos/${publicId}/upload/complete`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ parts: [{ partNumber: 1, etag }] });
    expect(completed.status).toBe(200);

    const res = await cancel(publicId, owner.accessToken);

    expect(res.status).toBe(409);
    expect(bodyOf<ErrorBody>(res).error).toBe('VIDEO_NOT_IN_DRAFT');
    const video = await videoRepository.findOneByOrFail({
      public_id: publicId,
    });
    expect(video.status).toBe(VideoStatus.PROCESSING);
  });

  it('cancel-de-outro-usuario-retorna-404', async () => {
    const { publicId } = await initiateAndUpload(ctx, owner.accessToken, 1024);

    const res = await cancel(publicId, other.accessToken);

    expect(res.status).toBe(404);
    expect(bodyOf<ErrorBody>(res).error).toBe('VIDEO_NOT_FOUND');
    const video = await videoRepository.findOneByOrFail({
      public_id: publicId,
    });
    expect(video.status).toBe(VideoStatus.DRAFT);
    expect(video.upload_id).not.toBeNull();

    const anonymous = await cancel(publicId, null);
    expect(anonymous.status).toBe(401);
  });
});
