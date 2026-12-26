import { Test } from '@nestjs/testing';
import { UnrecoverableError } from 'bullmq';
import { MediaNotRecognizedError } from '../../media/media.errors';
import { MediaProbeService } from '../../media/media-probe.service';
import { StorageService } from '../../storage/storage.service';
import type { Video } from '../entities/video.entity';
import { VideoStatus } from '../video-status.enum';
import { VideosService } from '../videos.service';
import {
  VideoProcessingService,
  thumbnailAtSeconds,
} from './video-processing.service';

function ffprobeOutput(
  durationSeconds: number,
  streams: object[] = [
    {
      index: 0,
      codec_type: 'video',
      codec_name: 'h264',
      width: 320,
      height: 240,
    },
  ],
): unknown {
  return {
    format: { format_name: 'mp4', duration: String(durationSeconds) },
    streams,
  };
}

describe('VideoProcessingService', () => {
  const videosService = {
    findById: jest.fn(),
    transition: jest.fn(),
  };
  const storageService = {
    presignInternalGetUrl: jest.fn(),
    putObject: jest.fn(),
  };
  const mediaProbeService = {
    probe: jest.fn(),
    extractFrameJpeg: jest.fn(),
  };
  let service: VideoProcessingService;

  const processingVideo: Partial<Video> = {
    id: 'video-1',
    status: VideoStatus.PROCESSING,
    source_key: 'videos/video-1/source',
  };
  const jpeg = Buffer.from([0xff, 0xd8, 0xff]);

  beforeEach(async () => {
    jest.clearAllMocks();
    videosService.findById.mockResolvedValue(processingVideo);
    videosService.transition.mockResolvedValue(true);
    storageService.presignInternalGetUrl.mockResolvedValue('http://signed');
    storageService.putObject.mockResolvedValue(undefined);
    mediaProbeService.probe.mockResolvedValue(ffprobeOutput(100));
    mediaProbeService.extractFrameJpeg.mockResolvedValue(jpeg);

    const moduleRef = await Test.createTestingModule({
      providers: [
        VideoProcessingService,
        { provide: VideosService, useValue: videosService },
        { provide: StorageService, useValue: storageService },
        { provide: MediaProbeService, useValue: mediaProbeService },
      ],
    }).compile();
    service = moduleRef.get(VideoProcessingService);
  });

  it.each([VideoStatus.DRAFT, VideoStatus.READY, VideoStatus.FAILED])(
    'should ignore a %s video (duplicated or redelivered job)',
    async (status) => {
      videosService.findById.mockResolvedValue({ ...processingVideo, status });

      await service.process('video-1');

      expect(mediaProbeService.probe).not.toHaveBeenCalled();
      expect(storageService.putObject).not.toHaveBeenCalled();
      expect(videosService.transition).not.toHaveBeenCalled();
    },
  );

  it('should ignore a video that no longer exists', async () => {
    videosService.findById.mockResolvedValue(null);

    await expect(service.process('video-1')).resolves.toBeUndefined();
    expect(mediaProbeService.probe).not.toHaveBeenCalled();
  });

  it('should store the thumbnail and move the video to ready with its metadata', async () => {
    await service.process('video-1');

    expect(mediaProbeService.extractFrameJpeg).toHaveBeenCalledWith(
      'http://signed',
      10,
    );
    expect(storageService.putObject).toHaveBeenCalledWith(
      'videos/video-1/thumbnail.jpg',
      jpeg,
      'image/jpeg',
    );
    const [id, from, changes] = videosService.transition.mock.calls[0] as [
      string,
      VideoStatus,
      Partial<Video>,
    ];
    expect([id, from]).toEqual(['video-1', VideoStatus.PROCESSING]);
    expect(changes).toMatchObject({
      status: VideoStatus.READY,
      duration_seconds: 100,
      width: 320,
      height: 240,
      thumbnail_key: 'videos/video-1/thumbnail.jpg',
    });
    expect(changes.processed_at).toBeInstanceOf(Date);
    expect(changes.metadata?.streams[0].codecName).toBe('h264');
  });

  it('should fail as NOT_A_VIDEO without retry when there is no video stream', async () => {
    mediaProbeService.probe.mockResolvedValue(
      ffprobeOutput(3, [{ index: 0, codec_type: 'audio', codec_name: 'mp3' }]),
    );

    await expect(service.process('video-1')).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(videosService.transition).toHaveBeenCalledWith(
      'video-1',
      VideoStatus.PROCESSING,
      { status: VideoStatus.FAILED, failure_reason: 'NOT_A_VIDEO' },
    );
    expect(mediaProbeService.extractFrameJpeg).not.toHaveBeenCalled();
  });

  it('should fail as NOT_A_VIDEO without retry when ffprobe does not recognize the file', async () => {
    mediaProbeService.probe.mockRejectedValue(
      new MediaNotRecognizedError('Invalid data'),
    );

    await expect(service.process('video-1')).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(videosService.transition).toHaveBeenCalledWith(
      'video-1',
      VideoStatus.PROCESSING,
      { status: VideoStatus.FAILED, failure_reason: 'NOT_A_VIDEO' },
    );
  });

  it('should propagate an ffmpeg error so the job is retried', async () => {
    mediaProbeService.extractFrameJpeg.mockRejectedValue(
      new Error('ffmpeg exited with code 1'),
    );

    const error: unknown = await service
      .process('video-1')
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(UnrecoverableError);
    expect(videosService.transition).not.toHaveBeenCalled();
  });

  it('should mark the video failed only while it is processing', async () => {
    await service.markFailed('video-1', 'PROCESSING_FAILED: boom');

    expect(videosService.transition).toHaveBeenCalledWith(
      'video-1',
      VideoStatus.PROCESSING,
      { status: VideoStatus.FAILED, failure_reason: 'PROCESSING_FAILED: boom' },
    );
  });

  describe('thumbnailAtSeconds', () => {
    it.each([
      [0.05, 0],
      [100, 10],
      [2, 0.2],
      [0, 0],
      [null, 0],
    ])('duration %p → %p s', (duration, expected) => {
      expect(thumbnailAtSeconds(duration)).toBeCloseTo(expected);
    });
  });
});
