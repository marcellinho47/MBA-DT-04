// DI tokens for the two S3 clients (phase-03-videos/TD-03).
// INTERNAL: server-side calls on S3_ENDPOINT (Compose service name).
// PUBLIC: only signs URLs returned to the browser, on S3_PUBLIC_ENDPOINT.
export const STORAGE_CLIENTS = {
  INTERNAL: Symbol('STORAGE_INTERNAL_S3_CLIENT'),
  PUBLIC: Symbol('STORAGE_PUBLIC_S3_CLIENT'),
} as const;

export const MULTIPART_REJECTION_ERROR_NAMES = [
  'InvalidPart',
  'InvalidPartOrder',
  'EntityTooSmall',
  'NoSuchUpload',
] as const;

export const NOT_FOUND_ERROR_NAMES = ['NotFound', 'NoSuchKey'] as const;
