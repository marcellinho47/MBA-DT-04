// Summarized ffprobe output persisted in videos.metadata (phase-03-videos/TD-07).
export interface VideoMetadataFormat {
  formatName: string | null;
  durationSeconds: number | null;
  bitRate: number | null;
  sizeBytes: number | null;
}

export interface VideoMetadataStream {
  index: number;
  codecType: string | null;
  codecName: string | null;
  width?: number;
  height?: number;
  bitRate?: number;
  frameRate?: string;
  sampleRate?: number;
  channels?: number;
}

export interface VideoMetadata {
  format: VideoMetadataFormat;
  streams: VideoMetadataStream[];
}
