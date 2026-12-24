import { registerAs } from '@nestjs/config';

export default registerAs('redis', () => ({
  host: process.env.REDIS_HOST || 'redis',
  port: parseInt(process.env.REDIS_PORT || '6379', 10),
  // BullMQ key prefix. Tests use their own prefix so the Compose worker never
  // consumes jobs enqueued by a test run (and vice versa).
  queuePrefix: process.env.QUEUE_PREFIX || 'bull',
}));
