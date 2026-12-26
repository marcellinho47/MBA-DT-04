import { randomBytes } from 'crypto';

// phase-03-videos/TD-08: 8 random bytes → 11 base64url characters.
export function generatePublicId(): string {
  return randomBytes(8).toString('base64url');
}
