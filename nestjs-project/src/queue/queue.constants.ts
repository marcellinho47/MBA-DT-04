// Queue and job names (phase-03-videos § Events/Messages).
export const VIDEO_PROCESSING_QUEUE = 'video-processing';
export const PROCESS_VIDEO_JOB = 'process-video';
export const VIDEO_CLEANUP_QUEUE = 'video-cleanup';
export const CLEANUP_ABANDONED_UPLOADS_JOB = 'cleanup-abandoned-uploads';

export interface ProcessVideoJobData {
  videoId: string;
}
