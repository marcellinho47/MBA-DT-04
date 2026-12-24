// phase-03-videos/TD-04: direct multipart upload to object storage.
export const MAX_VIDEO_SIZE_BYTES = 10737418240; // 10 GiB
export const UPLOAD_PART_SIZE_BYTES = 67108864; // 64 MiB → at most 160 parts

export const ACCEPTED_VIDEO_CONTENT_TYPES = [
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-matroska',
] as const;

export const PUBLIC_ID_MAX_ATTEMPTS = 5;

export function videoSourceKey(videoId: string): string {
  return `videos/${videoId}/source`;
}

export function videoThumbnailKey(videoId: string): string {
  return `videos/${videoId}/thumbnail.jpg`;
}
