// Video lifecycle (phase-03-videos/TD-10). Publication state is a separate
// concern introduced by Phase 04, never a value of this enum.
export enum VideoStatus {
  DRAFT = 'draft',
  PROCESSING = 'processing',
  READY = 'ready',
  FAILED = 'failed',
}
