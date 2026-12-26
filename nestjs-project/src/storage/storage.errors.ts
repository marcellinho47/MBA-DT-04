import {
  MULTIPART_REJECTION_ERROR_NAMES,
  NOT_FOUND_ERROR_NAMES,
} from './storage.constants';

/**
 * Raised when storage refuses to assemble a multipart upload (missing or
 * invalid part, wrong ETag, parts too small, upload no longer exists).
 * Keeps domain services independent from AWS SDK error types.
 */
export class StorageMultipartRejectedError extends Error {
  constructor(
    public readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = 'StorageMultipartRejectedError';
  }
}

function errorName(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null || !('name' in err)) {
    return undefined;
  }
  const { name } = err as { name: unknown };
  return typeof name === 'string' ? name : undefined;
}

export function isMultipartRejection(err: unknown): boolean {
  const name = errorName(err);
  return (
    name !== undefined &&
    (MULTIPART_REJECTION_ERROR_NAMES as readonly string[]).includes(name)
  );
}

export function isNoSuchUpload(err: unknown): boolean {
  return errorName(err) === 'NoSuchUpload';
}

export function isNotFound(err: unknown): boolean {
  const name = errorName(err);
  return (
    name !== undefined &&
    (NOT_FOUND_ERROR_NAMES as readonly string[]).includes(name)
  );
}

export function toMultipartRejectedError(
  err: unknown,
): StorageMultipartRejectedError {
  const name = errorName(err) ?? 'Unknown';
  const message = err instanceof Error ? err.message : String(err);
  return new StorageMultipartRejectedError(name, message);
}
