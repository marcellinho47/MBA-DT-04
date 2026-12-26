import { registerAs } from '@nestjs/config';

// S3_ENDPOINT is the service-to-service host (Compose service name).
// S3_PUBLIC_ENDPOINT is only written into presigned URLs returned to browsers,
// so it is the one documented exception to the "no localhost" Docker rule.
export default registerAs('storage', () => ({
  endpoint: process.env.S3_ENDPOINT || 'http://minio:9000',
  publicEndpoint: process.env.S3_PUBLIC_ENDPOINT || 'http://localhost:9000',
  region: process.env.S3_REGION || 'us-east-1',
  accessKeyId: process.env.S3_ACCESS_KEY_ID ?? '',
  secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? '',
  bucket: process.env.S3_BUCKET || 'streamtube-videos',
}));
