import { readFileSync } from 'fs';
import { join } from 'path';
import { summarizeFfprobe } from './ffprobe-summary';

// Real ffprobe 5.1 output captured from files generated with ffmpeg lavfi.
function fixture(name: string): unknown {
  return JSON.parse(
    readFileSync(join(__dirname, '__fixtures__', name), 'utf8'),
  ) as unknown;
}

describe('summarizeFfprobe', () => {
  it('should extract typed columns and the jsonb summary from an MP4', () => {
    const summary = summarizeFfprobe(fixture('ffprobe-mp4.json'));

    expect(summary.hasVideoStream).toBe(true);
    expect(summary.durationSeconds).toBe(2);
    expect(summary.width).toBe(320);
    expect(summary.height).toBe(240);
    expect(summary.metadata).toEqual({
      format: {
        formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
        durationSeconds: 2,
        bitRate: 118924,
        sizeBytes: 29731,
      },
      streams: [
        {
          index: 0,
          codecType: 'video',
          codecName: 'h264',
          width: 320,
          height: 240,
          bitRate: 39164,
          frameRate: '10/1',
        },
        {
          index: 1,
          codecType: 'audio',
          codecName: 'aac',
          bitRate: 69671,
          sampleRate: 44100,
          channels: 1,
        },
      ],
    });
  });

  it('should report no video stream for an audio-only file', () => {
    const summary = summarizeFfprobe(fixture('ffprobe-audio-only.json'));

    expect(summary.hasVideoStream).toBe(false);
    expect(summary.width).toBeNull();
    expect(summary.height).toBeNull();
    expect(summary.durationSeconds).toBeCloseTo(1.044898);
    expect(summary.metadata.streams).toEqual([
      {
        index: 0,
        codecType: 'audio',
        codecName: 'mp3',
        bitRate: 64000,
        sampleRate: 44100,
        channels: 1,
      },
    ]);
  });

  it('should never persist the probed URL from format.filename', () => {
    const raw = fixture('ffprobe-mp4.json') as {
      format: { filename: string };
    };
    raw.format.filename = 'http://minio:9000/bucket/key?X-Amz-Signature=secret';

    const serialized = JSON.stringify(summarizeFfprobe(raw).metadata);

    expect(serialized).not.toContain('X-Amz-Signature');
  });

  it('should tolerate malformed output without throwing', () => {
    const summary = summarizeFfprobe({ streams: 'nope' });

    expect(summary.hasVideoStream).toBe(false);
    expect(summary.metadata.streams).toEqual([]);
    expect(summary.durationSeconds).toBeNull();
  });
});
