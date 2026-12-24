import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import videosConfig from '../config/videos.config';
import { StorageService } from '../storage/storage.service';
import type { InitiateUploadDto } from './dto/initiate-upload.dto';
import { Video } from './entities/video.entity';
import {
  MAX_VIDEO_SIZE_BYTES,
  PUBLIC_ID_MAX_ATTEMPTS,
  UPLOAD_PART_SIZE_BYTES,
} from './upload.constants';
import { VideoUploadsService } from './video-uploads.service';

function publicIdCollision(): QueryFailedError {
  const err = new QueryFailedError('INSERT', [], new Error('duplicate key'));
  Object.assign(err, {
    code: '23505',
    detail: 'Key (public_id)=(abc) already exists.',
  });
  return err;
}

describe('VideoUploadsService', () => {
  const channel = { id: 'channel-1', user_id: 'user-1' };
  const videoRepository = {
    create: jest.fn((fields: Partial<Video>) => fields),
    save: jest.fn((video: Partial<Video>) => Promise.resolve(video)),
  };
  const channelsService = { findByUserId: jest.fn() };
  const storageService = {
    createMultipartUpload: jest.fn(),
    presignUploadParts: jest.fn(),
    abortMultipartUpload: jest.fn(),
  };
  let service: VideoUploadsService;

  const dto: InitiateUploadDto = {
    title: 'My video',
    fileName: 'video.mp4',
    contentType: 'video/mp4',
    sizeBytes: 1,
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    channelsService.findByUserId.mockResolvedValue(channel);
    storageService.createMultipartUpload.mockResolvedValue('upload-1');
    storageService.presignUploadParts.mockImplementation(
      (_key: string, _uploadId: string, count: number) =>
        Promise.resolve(
          Array.from({ length: count }, (_, i) => ({
            partNumber: i + 1,
            url: `http://minio:9000/part-${i + 1}`,
          })),
        ),
    );
    storageService.abortMultipartUpload.mockResolvedValue(undefined);

    const moduleRef = await Test.createTestingModule({
      providers: [
        VideoUploadsService,
        { provide: getRepositoryToken(Video), useValue: videoRepository },
        { provide: ChannelsService, useValue: channelsService },
        { provide: StorageService, useValue: storageService },
        {
          provide: videosConfig.KEY,
          useValue: { uploadUrlTtlSeconds: 21600 },
        },
      ],
    }).compile();
    service = moduleRef.get(VideoUploadsService);
  });

  it('should sign a single part for a 1-byte file', async () => {
    const result = await service.initiate('user-1', dto);

    expect(result.parts).toHaveLength(1);
    expect(result.partSize).toBe(UPLOAD_PART_SIZE_BYTES);
    expect(storageService.presignUploadParts).toHaveBeenCalledWith(
      expect.stringMatching(/^videos\/[0-9a-f-]{36}\/source$/),
      'upload-1',
      1,
      21600,
    );
  });

  it('should sign 160 parts for a 10 GiB file', async () => {
    const result = await service.initiate('user-1', {
      ...dto,
      sizeBytes: MAX_VIDEO_SIZE_BYTES,
    });

    expect(result.parts).toHaveLength(160);
  });

  it('should retry with a new public id when the generated one collides', async () => {
    videoRepository.save
      .mockRejectedValueOnce(publicIdCollision())
      .mockImplementationOnce((video: Partial<Video>) =>
        Promise.resolve(video),
      );

    const result = await service.initiate('user-1', dto);

    expect(videoRepository.save).toHaveBeenCalledTimes(2);
    const [first, second] = videoRepository.create.mock.calls.map(
      ([fields]) => fields.public_id,
    );
    expect(first).not.toBe(second);
    expect(result.publicId).toBe(second);
    expect(storageService.abortMultipartUpload).not.toHaveBeenCalled();
  });

  it('should give up and abort the multipart upload after the max public id attempts', async () => {
    videoRepository.save.mockRejectedValue(publicIdCollision());

    await expect(service.initiate('user-1', dto)).rejects.toThrow(
      QueryFailedError,
    );

    expect(videoRepository.save).toHaveBeenCalledTimes(PUBLIC_ID_MAX_ATTEMPTS);
    expect(storageService.abortMultipartUpload).toHaveBeenCalledWith(
      expect.stringMatching(/^videos\/.+\/source$/),
      'upload-1',
    );
    videoRepository.save.mockReset();
    videoRepository.save.mockImplementation((video: Partial<Video>) =>
      Promise.resolve(video),
    );
  });

  it('should abort the multipart upload when persisting the draft fails', async () => {
    videoRepository.save.mockRejectedValueOnce(new Error('db down'));

    await expect(service.initiate('user-1', dto)).rejects.toThrow('db down');

    expect(storageService.abortMultipartUpload).toHaveBeenCalledTimes(1);
    expect(storageService.presignUploadParts).not.toHaveBeenCalled();
  });
});
