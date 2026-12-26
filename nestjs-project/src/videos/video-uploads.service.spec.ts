import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import videosConfig from '../config/videos.config';
import { StorageMultipartRejectedError } from '../storage/storage.errors';
import { StorageService } from '../storage/storage.service';
import type { InitiateUploadDto } from './dto/initiate-upload.dto';
import { Video } from './entities/video.entity';
import {
  MAX_VIDEO_SIZE_BYTES,
  PUBLIC_ID_MAX_ATTEMPTS,
  UPLOAD_PART_SIZE_BYTES,
} from './upload.constants';
import { VideoProcessingQueue } from './video-processing/video-processing.queue';
import { VideoStatus } from './video-status.enum';
import { VideoUploadsService } from './video-uploads.service';
import { VideoNotInDraftException } from './videos.exceptions';
import { VideosService } from './videos.service';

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
    completeMultipartUpload: jest.fn(),
    headObject: jest.fn(),
    deleteObject: jest.fn(),
  };
  const videosService = {
    findOwnedOrFail: jest.fn(),
    findById: jest.fn(),
    transition: jest.fn(),
    deleteDraft: jest.fn(),
  };
  const videoProcessingQueue = { enqueue: jest.fn() };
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
        { provide: VideosService, useValue: videosService },
        { provide: VideoProcessingQueue, useValue: videoProcessingQueue },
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

  describe('complete', () => {
    const parts = [{ partNumber: 1, etag: '"etag-1"' }];

    function draftVideo(overrides: Partial<Video> = {}): Partial<Video> {
      return {
        id: 'video-1',
        public_id: 'pub-1',
        status: VideoStatus.DRAFT,
        size_bytes: 1024,
        source_key: 'videos/video-1/source',
        upload_id: 'upload-1',
        ...overrides,
      };
    }

    beforeEach(() => {
      videosService.findOwnedOrFail.mockResolvedValue(draftVideo());
      storageService.completeMultipartUpload.mockResolvedValue(undefined);
      storageService.headObject.mockResolvedValue({ sizeBytes: 1024 });
      storageService.deleteObject.mockResolvedValue(undefined);
      videosService.transition.mockResolvedValue(true);
      videoProcessingQueue.enqueue.mockResolvedValue(undefined);
    });

    it('should move the draft to processing and enqueue the job', async () => {
      const result = await service.complete('user-1', 'pub-1', { parts });

      expect(result).toEqual({
        publicId: 'pub-1',
        status: VideoStatus.PROCESSING,
      });
      expect(videosService.transition).toHaveBeenCalledWith(
        'video-1',
        VideoStatus.DRAFT,
        { status: VideoStatus.PROCESSING, upload_id: null },
      );
      expect(videoProcessingQueue.enqueue).toHaveBeenCalledWith('video-1');
    });

    it.each([VideoStatus.PROCESSING, VideoStatus.READY])(
      'should return the current status without enqueuing when the video is %s',
      async (status) => {
        videosService.findOwnedOrFail.mockResolvedValue(
          draftVideo({ status, upload_id: null }),
        );

        const result = await service.complete('user-1', 'pub-1', { parts });

        expect(result.status).toBe(status);
        expect(storageService.completeMultipartUpload).not.toHaveBeenCalled();
        expect(videoProcessingQueue.enqueue).not.toHaveBeenCalled();
      },
    );

    it('should reject a failed video with VIDEO_NOT_IN_DRAFT', async () => {
      videosService.findOwnedOrFail.mockResolvedValue(
        draftVideo({ status: VideoStatus.FAILED, upload_id: null }),
      );

      await expect(
        service.complete('user-1', 'pub-1', { parts }),
      ).rejects.toMatchObject({ errorCode: 'VIDEO_NOT_IN_DRAFT' });
    });

    it('should map rejected parts to INVALID_UPLOAD_PARTS without changing the status', async () => {
      storageService.completeMultipartUpload.mockRejectedValue(
        new StorageMultipartRejectedError('InvalidPart', 'bad etag'),
      );

      await expect(
        service.complete('user-1', 'pub-1', { parts }),
      ).rejects.toMatchObject({ errorCode: 'INVALID_UPLOAD_PARTS' });
      expect(videosService.transition).not.toHaveBeenCalled();
      expect(videoProcessingQueue.enqueue).not.toHaveBeenCalled();
    });

    it('should mark the video failed and delete the object when the size differs', async () => {
      storageService.headObject.mockResolvedValue({ sizeBytes: 512 });

      await expect(
        service.complete('user-1', 'pub-1', { parts }),
      ).rejects.toMatchObject({ errorCode: 'UPLOAD_SIZE_MISMATCH' });
      expect(storageService.deleteObject).toHaveBeenCalledWith(
        'videos/video-1/source',
      );
      const [id, from, changes] = videosService.transition.mock.calls[0] as [
        string,
        VideoStatus,
        Partial<Video>,
      ];
      expect([id, from]).toEqual(['video-1', VideoStatus.DRAFT]);
      expect(changes.status).toBe(VideoStatus.FAILED);
      expect(changes.upload_id).toBeNull();
      expect(changes.failure_reason).toContain('UPLOAD_SIZE_MISMATCH');
      expect(videoProcessingQueue.enqueue).not.toHaveBeenCalled();
    });

    it('should not enqueue when a concurrent call already performed the transition', async () => {
      videosService.transition.mockResolvedValue(false);
      videosService.findById.mockResolvedValue(
        draftVideo({ status: VideoStatus.PROCESSING, upload_id: null }),
      );

      const result = await service.complete('user-1', 'pub-1', { parts });

      expect(result.status).toBe(VideoStatus.PROCESSING);
      expect(videoProcessingQueue.enqueue).not.toHaveBeenCalled();
    });
  });

  describe('cancel', () => {
    const draft: Partial<Video> = {
      id: 'video-1',
      public_id: 'pub-1',
      status: VideoStatus.DRAFT,
      source_key: 'videos/video-1/source',
      upload_id: 'upload-1',
    };

    beforeEach(() => {
      storageService.abortMultipartUpload.mockResolvedValue(undefined);
      videosService.deleteDraft.mockResolvedValue(true);
    });

    it('should abort the multipart and delete the draft', async () => {
      videosService.findOwnedOrFail.mockResolvedValue(draft);

      await service.cancel('user-1', 'pub-1');

      expect(storageService.abortMultipartUpload).toHaveBeenCalledWith(
        'videos/video-1/source',
        'upload-1',
      );
      expect(videosService.deleteDraft).toHaveBeenCalledWith('video-1');
    });

    it.each([VideoStatus.PROCESSING, VideoStatus.READY, VideoStatus.FAILED])(
      'should reject a %s video without touching storage or the row',
      async (status) => {
        videosService.findOwnedOrFail.mockResolvedValue({ ...draft, status });

        await expect(service.cancel('user-1', 'pub-1')).rejects.toBeInstanceOf(
          VideoNotInDraftException,
        );
        expect(storageService.abortMultipartUpload).not.toHaveBeenCalled();
        expect(videosService.deleteDraft).not.toHaveBeenCalled();
      },
    );

    it('should reject when a concurrent call moved the video out of draft', async () => {
      videosService.findOwnedOrFail.mockResolvedValue(draft);
      videosService.deleteDraft.mockResolvedValue(false);

      await expect(service.cancel('user-1', 'pub-1')).rejects.toBeInstanceOf(
        VideoNotInDraftException,
      );
    });
  });
});
