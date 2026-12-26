import type {
  VideoMetadata,
  VideoMetadataStream,
} from '../videos/video-metadata.types';

export interface FfprobeSummary {
  /** Whitelisted summary persisted in `videos.metadata` (TD-07 revision). */
  metadata: VideoMetadata;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  hasVideoStream: boolean;
}

type RawRecord = Record<string, unknown>;

function asRecord(value: unknown): RawRecord {
  return value !== null && typeof value === 'object'
    ? (value as RawRecord)
    : {};
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function toText(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function summarizeStream(raw: RawRecord): VideoMetadataStream {
  const stream: VideoMetadataStream = {
    index: toNumber(raw.index) ?? 0,
    codecType: toText(raw.codec_type),
    codecName: toText(raw.codec_name),
  };
  const width = toNumber(raw.width);
  const height = toNumber(raw.height);
  const bitRate = toNumber(raw.bit_rate);
  const frameRate = toText(raw.avg_frame_rate);
  const sampleRate = toNumber(raw.sample_rate);
  const channels = toNumber(raw.channels);
  if (width !== null) stream.width = width;
  if (height !== null) stream.height = height;
  if (bitRate !== null) stream.bitRate = bitRate;
  if (frameRate !== null && frameRate !== '0/0') stream.frameRate = frameRate;
  if (sampleRate !== null) stream.sampleRate = sampleRate;
  if (channels !== null) stream.channels = channels;
  return stream;
}

/**
 * Reduces raw `ffprobe -show_format -show_streams` JSON to the fields the
 * product uses. Fields are whitelisted on purpose: `format.filename` holds the
 * presigned URL (with its signature) and must never be persisted.
 */
export function summarizeFfprobe(raw: unknown): FfprobeSummary {
  const root = asRecord(raw);
  const format = asRecord(root.format);
  const rawStreams = Array.isArray(root.streams) ? root.streams : [];
  const streams = rawStreams.map((s) => summarizeStream(asRecord(s)));

  const metadata: VideoMetadata = {
    format: {
      formatName: toText(format.format_name),
      durationSeconds: toNumber(format.duration),
      bitRate: toNumber(format.bit_rate),
      sizeBytes: toNumber(format.size),
    },
    streams,
  };

  const video = streams.find((s) => s.codecType === 'video');
  return {
    metadata,
    durationSeconds: metadata.format.durationSeconds,
    width: video?.width ?? null,
    height: video?.height ?? null,
    hasVideoStream: video !== undefined,
  };
}
