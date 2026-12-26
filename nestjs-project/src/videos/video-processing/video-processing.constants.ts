// Presigned GET used by ffprobe/ffmpeg inside the worker (internal endpoint).
export const PROCESSING_SOURCE_URL_TTL_SECONDS = 3600;

// Thumbnail frame at 10% of the duration, kept clear of the last frame.
export const THUMBNAIL_POSITION_RATIO = 0.1;
export const THUMBNAIL_END_MARGIN_SECONDS = 0.1;

export const THUMBNAIL_CONTENT_TYPE = 'image/jpeg';

export const FAILURE_REASONS = {
  NOT_A_VIDEO: 'NOT_A_VIDEO',
  PROCESSING_FAILED: 'PROCESSING_FAILED',
} as const;
