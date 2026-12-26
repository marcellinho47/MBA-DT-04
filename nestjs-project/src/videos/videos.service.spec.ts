import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import videosConfig from '../config/videos.config';
import { StorageService } from '../storage/storage.service';
import { toDownloadFilename } from './download-filename.util';
import { Video } from './entities/video.entity';
import { VideoStatus } from './video-status.enum';
import { VideoNotReadyException } from './videos.exceptions';
import { VideosService } from './videos.service';

describe('VideosService', () => {
  const videoRepository = { findOne: jest.fn() };
  const storageService = { presignGetUrl: jest.fn() };
  let service: VideosService;

  function video(overrides: Partial<Video> = {}): Partial<Video> {
    return {
      id: 'video-1',
      public_id: 'pub-1',
      status: VideoStatus.READY,
      source_key: 'videos/video-1/source',
      original_filename: 'clip.mp4',
      ...overrides,
    };
  }

  beforeEach(async () => {
    jest.clearAllMocks();
    storageService.presignGetUrl.mockResolvedValue('http://minio:9000/signed');
    const moduleRef = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: videoRepository },
        { provide: StorageService, useValue: storageService },
        {
          provide: videosConfig.KEY,
          useValue: { playbackUrlTtlSeconds: 3600 },
        },
      ],
    }).compile();
    service = moduleRef.get(VideosService);
  });

  describe.each([
    ['getStreamUrl', (s: VideosService) => s.getStreamUrl('user-1', 'pub-1')],
    [
      'getDownloadUrl',
      (s: VideosService) => s.getDownloadUrl('user-1', 'pub-1'),
    ],
  ])('%s', (_name, call) => {
    it.each([VideoStatus.DRAFT, VideoStatus.PROCESSING, VideoStatus.FAILED])(
      'should reject a %s video with VIDEO_NOT_READY without signing',
      async (status) => {
        videoRepository.findOne.mockResolvedValue(video({ status }));

        await expect(call(service)).rejects.toBeInstanceOf(
          VideoNotReadyException,
        );
        expect(storageService.presignGetUrl).not.toHaveBeenCalled();
      },
    );

    it('should sign the source object for the playback TTL', async () => {
      videoRepository.findOne.mockResolvedValue(video());
      const before = Date.now();

      const result = await call(service);

      expect(result.url).toBe('http://minio:9000/signed');
      const expiresIn = Date.parse(result.expiresAt) - before;
      expect(expiresIn).toBeGreaterThanOrEqual(3600 * 1000 - 1000);
      expect(expiresIn).toBeLessThanOrEqual(3600 * 1000 + 1000);
      const [key, ttl] = storageService.presignGetUrl.mock.calls[0] as [
        string,
        number,
      ];
      expect([key, ttl]).toEqual(['videos/video-1/source', 3600]);
    });
  });

  it('should pass the sanitized original filename only for downloads', async () => {
    videoRepository.findOne.mockResolvedValue(
      video({ original_filename: 'meu "vídeo".mp4' }),
    );

    await service.getStreamUrl('user-1', 'pub-1');
    await service.getDownloadUrl('user-1', 'pub-1');

    const [, , streamOptions] = storageService.presignGetUrl.mock.calls[0] as [
      string,
      number,
      object,
    ];
    const [, , downloadOptions] = storageService.presignGetUrl.mock
      .calls[1] as [string, number, object];
    expect(streamOptions).toEqual({});
    expect(downloadOptions).toEqual({ downloadFilename: 'meu video.mp4' });
  });

  describe('toDownloadFilename', () => {
    it.each([
      ['meu "vídeo".mp4', 'meu video.mp4'],
      ['ação e coração.webm', 'acao e coracao.webm'],
      ['clip\r\nInjected: header.mp4', 'clip Injected: header.mp4'],
      ['back\\slash.mov', 'backslash.mov'],
      ['日本語.mkv', '.mkv'],
      ['"""', 'video'],
    ])('%j → %j', (input, expected) => {
      expect(toDownloadFilename(input)).toBe(expected);
    });
  });
});
