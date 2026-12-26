import * as argon2 from 'argon2';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { AppModule } from '../src/app.module';
import { ChannelsService } from '../src/channels/channels.service';
import type { Channel } from '../src/channels/entities/channel.entity';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { User } from '../src/users/entities/user.entity';
import { Video } from '../src/videos/entities/video.entity';
import { VideoStatus } from '../src/videos/video-status.enum';

// supertest types `res.body` as `any`; these mirror the API response contracts.
interface ErrorResponseBody {
  statusCode: number;
  error: string;
  message: string | string[];
}

interface InitiateUploadResponseBody {
  publicId: string;
  status: string;
  partSize: number;
  parts: { partNumber: number; url: string }[];
  expiresAt: string;
}

function bodyOf<T>(res: request.Response): T {
  return res.body as T;
}

const PASSWORD = 'password123';
const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const ONE_MINUTE_MS = 60 * 1000;

describe('videos-uploads-initiate', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let throttlerStorage: ThrottlerStorageService;
  let channel: Channel;
  let accessToken: string;
  const originalPublicEndpoint = process.env.S3_PUBLIC_ENDPOINT;

  const validBody = {
    title: 'Meu vídeo',
    fileName: 'video.mp4',
    contentType: 'video/mp4',
    sizeBytes: 209715200,
  };

  beforeAll(async () => {
    // Sign part URLs against the Compose host so the test can PUT to them.
    process.env.S3_PUBLIC_ENDPOINT = 'http://minio:9000';
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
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

    dataSource = moduleFixture.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    storage = moduleFixture.get(StorageService);
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
  });

  afterAll(async () => {
    await abortOpenUploads();
    await app.close();
    process.env.S3_PUBLIC_ENDPOINT = originalPublicEndpoint;
  });

  beforeEach(async () => {
    await abortOpenUploads();
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();

    const email = 'uploader@example.com';
    const user = await dataSource.getRepository(User).save({
      email,
      password: await argon2.hash(PASSWORD),
      is_confirmed: true,
    });
    channel = await app.get(ChannelsService).createChannel(user.id, email);
    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    accessToken = bodyOf<{ access_token: string }>(login).access_token;
  });

  // Drafts left by a test keep an open multipart upload in MinIO.
  async function abortOpenUploads(): Promise<void> {
    if (!videoRepository) return;
    const videos = await videoRepository.find();
    for (const video of videos) {
      if (video.upload_id) {
        await storage.abortMultipartUpload(video.source_key, video.upload_id);
      }
    }
  }

  function initiate(body: object, token: string | null = accessToken) {
    const req = request(app.getHttpServer()).post('/videos/uploads');
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.send(body);
  }

  // 1. Iniciar upload com pré-cadastro em rascunho

  it('initiate-cria-draft-e-devolve-partes', async () => {
    const before = Date.now();

    const res = await initiate(validBody).expect(201);

    const body = bodyOf<InitiateUploadResponseBody>(res);
    expect(body.publicId).toMatch(/^[A-Za-z0-9_-]{11}$/);
    expect(body.status).toBe('draft');
    expect(body.partSize).toBe(67108864);
    expect(body.parts.map((p) => p.partNumber)).toEqual([1, 2, 3, 4]);
    for (const part of body.parts) {
      expect(part.url.startsWith('http://minio:9000/')).toBe(true);
    }
    const expiresInMs = new Date(body.expiresAt).getTime() - before;
    expect(expiresInMs).toBeGreaterThan(SIX_HOURS_MS - ONE_MINUTE_MS);
    expect(expiresInMs).toBeLessThan(SIX_HOURS_MS + ONE_MINUTE_MS);

    const video = await videoRepository.findOneByOrFail({
      public_id: body.publicId,
    });
    expect(video.status).toBe('draft');
    expect(video.channel_id).toBe(channel.id);
    expect(video.title).toBe('Meu vídeo');
    expect(video.size_bytes).toBe(209715200);
    expect(video.upload_id).not.toBeNull();
    expect(video.source_key).toBe(`videos/${video.id}/source`);
  });

  it('initiate-url-de-parte-aceita-put', async () => {
    const res = await initiate({
      ...validBody,
      contentType: 'video/webm',
      sizeBytes: 1024,
    }).expect(201);
    const { parts } = bodyOf<InitiateUploadResponseBody>(res);
    expect(parts).toHaveLength(1);

    const put = await fetch(parts[0].url, {
      method: 'PUT',
      body: new Uint8Array(1024),
    });

    expect(put.status).toBe(200);
    expect(put.headers.get('etag')).toBeTruthy();
  });

  it('initiate-publicids-distintos', async () => {
    const first = await initiate(validBody).expect(201);
    const second = await initiate(validBody).expect(201);

    expect(bodyOf<InitiateUploadResponseBody>(first).publicId).not.toBe(
      bodyOf<InitiateUploadResponseBody>(second).publicId,
    );
    await expect(
      videoRepository.countBy({ status: VideoStatus.DRAFT }),
    ).resolves.toBe(2);
  });

  // 2. Validação e autenticação

  it('initiate-rejeita-tamanho-acima-de-10gib', async () => {
    const res = await initiate({ ...validBody, sizeBytes: 10737418241 }).expect(
      400,
    );

    const body = bodyOf<ErrorResponseBody>(res);
    expect(body.error).toBe('VALIDATION_ERROR');
    expect(Array.isArray(body.message)).toBe(true);
    expect((body.message as string[]).join(' ')).toContain('sizeBytes');
    await expect(videoRepository.count()).resolves.toBe(0);
  });

  it('initiate-rejeita-tipo-nao-suportado', async () => {
    const res = await initiate({
      ...validBody,
      contentType: 'application/pdf',
    }).expect(400);

    const body = bodyOf<ErrorResponseBody>(res);
    expect(body.error).toBe('VALIDATION_ERROR');
    expect((body.message as string[]).join(' ')).toContain('contentType');
    await expect(videoRepository.count()).resolves.toBe(0);
  });

  it('initiate-rejeita-titulo-invalido', async () => {
    const withoutTitle: Partial<typeof validBody> = { ...validBody };
    delete withoutTitle.title;

    const missing = await initiate(withoutTitle).expect(400);
    const tooLong = await initiate({
      ...validBody,
      title: 'a'.repeat(101),
    }).expect(400);
    const unknownProperty = await initiate({ ...validBody, foo: 'bar' }).expect(
      400,
    );

    for (const res of [missing, tooLong, unknownProperty]) {
      expect(bodyOf<ErrorResponseBody>(res).error).toBe('VALIDATION_ERROR');
    }
    await expect(videoRepository.count()).resolves.toBe(0);
  });

  it('initiate-exige-autenticacao', async () => {
    await initiate(validBody, null).expect(401);

    await expect(videoRepository.count()).resolves.toBe(0);
  });
});
