/** ffprobe could read the input but found no container/codec it recognizes. */
export class MediaNotRecognizedError extends Error {
  constructor(detail: string) {
    super(`Input is not a recognized media file: ${detail}`);
    this.name = 'MediaNotRecognizedError';
  }
}
