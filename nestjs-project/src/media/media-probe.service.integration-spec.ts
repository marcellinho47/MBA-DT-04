import { randomUUID } from 'crypto';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import storageConfig from '../config/storage.config';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import { generateTestMp4 } from '../test/video-test-media';
import { summarizeFfprobe } from './ffprobe-summary';
import { MediaNotRecognizedError } from './media.errors';
import { MediaModule } from './media.module';
import { MediaProbeService } from './media-probe.service';

const URL_TTL_SECONDS = 300;

describe('MediaProbeService (integration, ffmpeg + MinIO)', () => {
  let moduleRef: TestingModule;
  let probeService: MediaProbeService;
  let storage: StorageService;
  const keys: string[] = [];

  async function uploadAndSign(
    body: Buffer,
    contentType: string,
  ): Promise<string> {
    const key = `test/media-probe/${randomUUID()}`;
    keys.push(key);
    await storage.putObject(key, body, contentType);
    return storage.presignInternalGetUrl(key, URL_TTL_SECONDS);
  }

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
        MediaModule,
      ],
    }).compile();
    probeService = moduleRef.get(MediaProbeService);
    storage = moduleRef.get(StorageService);
  });

  afterAll(async () => {
    await Promise.all(keys.map((key) => storage.deleteObject(key)));
    await moduleRef.close();
  });

  it('should probe duration and resolution straight from the presigned URL', async () => {
    const url = await uploadAndSign(await generateTestMp4(), 'video/mp4');

    const summary = summarizeFfprobe(await probeService.probe(url));

    expect(summary.hasVideoStream).toBe(true);
    expect(summary.durationSeconds).toBeGreaterThanOrEqual(1.9);
    expect(summary.durationSeconds).toBeLessThanOrEqual(2.1);
    expect(summary.width).toBe(320);
    expect(summary.height).toBe(240);
  });

  it('should extract a JPEG frame from the presigned URL', async () => {
    const url = await uploadAndSign(await generateTestMp4(), 'video/mp4');

    const jpeg = await probeService.extractFrameJpeg(url, 0.2);

    expect(jpeg.length).toBeGreaterThan(0);
    expect(jpeg.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  });

  it('should reject when the object is not a media file', async () => {
    const url = await uploadAndSign(
      Buffer.from('definitely not a video\n'.repeat(64)),
      'video/mp4',
    );

    await expect(probeService.probe(url)).rejects.toBeInstanceOf(
      MediaNotRecognizedError,
    );
  });

  it('should keep storage failures distinct from unrecognized media', async () => {
    const url = await storage.presignInternalGetUrl(
      `test/media-probe/missing-${randomUUID()}`,
      URL_TTL_SECONDS,
    );

    const error: unknown = await probeService
      .probe(url)
      .catch((e: unknown) => e);

    // execFile errors come from Node's realm, so check the shape rather than
    // `instanceof Error`.
    expect(String((error as { message?: unknown }).message)).toContain(
      'ffprobe',
    );
    expect(error).not.toBeInstanceOf(MediaNotRecognizedError);
  });
});
