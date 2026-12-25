const FALLBACK_FILENAME = 'video';

/**
 * Filename safe to place inside `Content-Disposition: attachment;
 * filename="..."`: accents are folded to their base letter, quotes,
 * backslashes and anything outside printable ASCII are dropped (TD-09).
 */
export function toDownloadFilename(originalFilename: string): string {
  const ascii = originalFilename
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    // Line breaks and tabs become spaces before control characters go away.
    .replace(/\s+/g, ' ')
    .replace(/["\\]/g, '')
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return ascii === '' ? FALLBACK_FILENAME : ascii;
}
