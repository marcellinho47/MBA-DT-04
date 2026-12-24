import { registerAs } from '@nestjs/config';

export default registerAs('videos', () => ({
  uploadUrlTtlSeconds: parseInt(
    process.env.VIDEO_UPLOAD_URL_TTL_SECONDS || '21600',
    10,
  ),
  playbackUrlTtlSeconds: parseInt(
    process.env.VIDEO_PLAYBACK_URL_TTL_SECONDS || '3600',
    10,
  ),
  draftTtlHours: parseInt(process.env.VIDEO_DRAFT_TTL_HOURS || '24', 10),
}));
