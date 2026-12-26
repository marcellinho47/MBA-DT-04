import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { MediaProbeService } from './media/media-probe.service';
import { StorageService } from './storage/storage.service';
import { WorkerModule } from './worker.module';

describe('WorkerModule', () => {
  it('should compile with config, TypeORM, BullMQ, storage and media probe wired', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    await moduleRef.init();

    const dataSource = moduleRef.get<DataSource>(getDataSourceToken());
    expect(dataSource.isInitialized).toBe(true);
    expect(dataSource.options).toMatchObject({ host: 'db' });
    expect(moduleRef.get(StorageService)).toBeInstanceOf(StorageService);
    expect(moduleRef.get(MediaProbeService)).toBeInstanceOf(MediaProbeService);

    await moduleRef.close();
  });
});
