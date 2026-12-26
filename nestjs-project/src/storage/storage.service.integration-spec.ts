import { randomBytes, randomUUID } from 'crypto';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import storageConfig from '../config/storage.config';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';
import { StorageMultipartRejectedError } from './storage.errors';

// Presigned URLs are signed for S3_PUBLIC_ENDPOINT. Inside the Docker network
// `localhost` does not reach MinIO, so tests sign against the service host.
process.env.S3_PUBLIC_ENDPOINT = 'http://minio:9000';

const MIN_PART_SIZE = 5 * 1024 * 1024;

async function putPart(url: string, body: Buffer): Promise<string> {
  const res = await fetch(url, { method: 'PUT', body: new Uint8Array(body) });
  expect(res.status).toBe(200);
  const etag = res.headers.get('etag');
  expect(etag).toBeTruthy();
  return etag as string;
}

describe('StorageService (integration, MinIO)', () => {
  let moduleRef: TestingModule;
  let storage: StorageService;
  const createdKeys: string[] = [];

  function newKey(): string {
    const key = `tests/${randomUUID()}/source`;
    createdKeys.push(key);
    return key;
  }

  async function uploadSmallObject(body: Buffer): Promise<string> {
    const key = newKey();
    await storage.putObject(key, body, 'video/mp4');
    return key;
  }

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();
    storage = moduleRef.get(StorageService);
  });

  afterAll(async () => {
    await Promise.all(createdKeys.map((key) => storage.deleteObject(key)));
    await moduleRef.close();
  });

  describe('multipart upload through presigned part URLs', () => {
    it('should assemble the parts into an object with the exact uploaded size', async () => {
      const key = newKey();
      const firstPart = randomBytes(MIN_PART_SIZE);
      const lastPart = randomBytes(10);

      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      const parts = await storage.presignUploadParts(key, uploadId, 2, 600);

      expect(parts.map((p) => p.partNumber)).toEqual([1, 2]);
      const etags = [
        await putPart(parts[0].url, firstPart),
        await putPart(parts[1].url, lastPart),
      ];

      // Out-of-order input is accepted: the service sorts by part number.
      await storage.completeMultipartUpload(key, uploadId, [
        { partNumber: 2, etag: etags[1] },
        { partNumber: 1, etag: etags[0] },
      ]);

      const head = await storage.headObject(key);
      expect(head).toEqual({
        sizeBytes: MIN_PART_SIZE + 10,
        contentType: 'video/mp4',
      });
    });

    it('should sign part URLs on the public endpoint host', async () => {
      const key = newKey();
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');

      const [part] = await storage.presignUploadParts(key, uploadId, 1, 600);

      expect(new URL(part.url).origin).toBe('http://minio:9000');
      expect(part.url).toContain(`uploadId=${encodeURIComponent(uploadId)}`);
      await storage.abortMultipartUpload(key, uploadId);
    });

    it('should raise StorageMultipartRejectedError when an ETag does not match', async () => {
      const key = newKey();
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      const [part] = await storage.presignUploadParts(key, uploadId, 1, 600);
      await putPart(part.url, randomBytes(1024));

      await expect(
        storage.completeMultipartUpload(key, uploadId, [
          { partNumber: 1, etag: '"00000000000000000000000000000000"' },
        ]),
      ).rejects.toBeInstanceOf(StorageMultipartRejectedError);

      await storage.abortMultipartUpload(key, uploadId);
    });

    it('should raise StorageMultipartRejectedError when the upload no longer exists', async () => {
      const key = newKey();
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      await storage.abortMultipartUpload(key, uploadId);

      await expect(
        storage.completeMultipartUpload(key, uploadId, [
          { partNumber: 1, etag: '"00000000000000000000000000000000"' },
        ]),
      ).rejects.toBeInstanceOf(StorageMultipartRejectedError);
    });

    it('should not throw when aborting an already aborted upload', async () => {
      const key = newKey();
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');

      await storage.abortMultipartUpload(key, uploadId);

      await expect(
        storage.abortMultipartUpload(key, uploadId),
      ).resolves.toBeUndefined();
    });
  });

  describe('object reads', () => {
    it('should answer a Range request on the presigned GET URL with 206 and the requested bytes', async () => {
      const body = randomBytes(4096);
      const key = await uploadSmallObject(body);

      const url = await storage.presignGetUrl(key, 600);
      const res = await fetch(url, { headers: { Range: 'bytes=0-9' } });

      expect(new URL(url).origin).toBe('http://minio:9000');
      expect(res.status).toBe(206);
      expect(res.headers.get('content-range')).toBe('bytes 0-9/4096');
      const received = Buffer.from(await res.arrayBuffer());
      expect(received.equals(body.subarray(0, 10))).toBe(true);
    });

    it('should force a download with Content-Disposition attachment when a filename is given', async () => {
      const body = randomBytes(128);
      const key = await uploadSmallObject(body);

      const url = await storage.presignGetUrl(key, 600, {
        downloadFilename: 'my-video.mp4',
      });
      const res = await fetch(url);

      expect(res.status).toBe(200);
      expect(res.headers.get('content-disposition')).toBe(
        'attachment; filename="my-video.mp4"',
      );
      expect(Buffer.from(await res.arrayBuffer()).equals(body)).toBe(true);
    });

    it('should sign internal GET URLs on the internal endpoint', async () => {
      const key = await uploadSmallObject(randomBytes(16));

      const url = await storage.presignInternalGetUrl(key, 600);
      const res = await fetch(url);

      expect(new URL(url).origin).toBe(
        new URL(process.env.S3_ENDPOINT ?? 'http://minio:9000').origin,
      );
      expect(res.status).toBe(200);
    });

    it('should return null from headObject when the object does not exist', async () => {
      await expect(
        storage.headObject(`tests/${randomUUID()}/missing`),
      ).resolves.toBeNull();
    });

    it('should delete an object', async () => {
      const key = await uploadSmallObject(randomBytes(16));

      await storage.deleteObject(key);

      await expect(storage.headObject(key)).resolves.toBeNull();
    });
  });
});
