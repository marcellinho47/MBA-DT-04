import { Module } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { BullModule } from '@nestjs/bullmq';
import redisConfig from '../config/redis.config';

// Shared BullMQ connection to the Compose `redis` service (phase-03-videos/TD-01).
// Queues are registered by the feature modules that own them.
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [redisConfig.KEY],
      useFactory: (cfg: ConfigType<typeof redisConfig>) => ({
        connection: { host: cfg.host, port: cfg.port },
        prefix: cfg.queuePrefix,
      }),
    }),
  ],
})
export class QueueModule {}
