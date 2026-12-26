import { execFile } from 'child_process';
import { promisify } from 'util';
import { Injectable } from '@nestjs/common';
import { MediaNotRecognizedError } from './media.errors';

const execFileAsync = promisify(execFile);

const PROBE_TIMEOUT_MS = 60_000;
const PROBE_MAX_BUFFER_BYTES = 10 * 1024 * 1024;
const FRAME_TIMEOUT_MS = 120_000;
const FRAME_MAX_BUFFER_BYTES = 20 * 1024 * 1024;
// ffprobe's message when the bytes are readable but are not media; any other
// failure (network, storage, timeout) is treated as transient by callers.
const INVALID_DATA_MARKER = 'Invalid data found when processing input';

function stderrOf(err: unknown): string {
  const stderr = (err as { stderr?: unknown } | null)?.stderr;
  if (typeof stderr === 'string') return stderr;
  if (Buffer.isBuffer(stderr)) return stderr.toString('utf8');
  return '';
}

/**
 * Thin wrapper over the ffprobe/ffmpeg binaries. Both read the video straight
 * from a presigned storage URL (HTTP range requests), so the file is never
 * copied to local disk (TD-07).
 */
@Injectable()
export class MediaProbeService {
  /**
   * Raw `ffprobe` JSON (format + streams). Rejects with
   * `MediaNotRecognizedError` when the input is not media.
   */
  async probe(url: string): Promise<unknown> {
    try {
      return await this.runProbe(url);
    } catch (err) {
      const stderr = stderrOf(err);
      if (stderr.includes(INVALID_DATA_MARKER)) {
        throw new MediaNotRecognizedError(INVALID_DATA_MARKER);
      }
      throw err;
    }
  }

  private async runProbe(url: string): Promise<unknown> {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        url,
      ],
      { timeout: PROBE_TIMEOUT_MS, maxBuffer: PROBE_MAX_BUFFER_BYTES },
    );
    return JSON.parse(stdout) as unknown;
  }

  /** One video frame at `atSeconds`, encoded as JPEG, read from stdout. */
  async extractFrameJpeg(url: string, atSeconds: number): Promise<Buffer> {
    const { stdout } = await execFileAsync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-ss',
        atSeconds.toFixed(3),
        '-i',
        url,
        '-frames:v',
        '1',
        '-f',
        'image2',
        '-c:v',
        'mjpeg',
        'pipe:1',
      ],
      {
        encoding: 'buffer',
        timeout: FRAME_TIMEOUT_MS,
        maxBuffer: FRAME_MAX_BUFFER_BYTES,
      },
    );
    if (stdout.length === 0) {
      throw new Error(`ffmpeg produced no frame at ${atSeconds}s`);
    }
    return stdout;
  }
}
