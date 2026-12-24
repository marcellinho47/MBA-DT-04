import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  ACCEPTED_VIDEO_CONTENT_TYPES,
  MAX_VIDEO_SIZE_BYTES,
} from '../upload.constants';

export class InitiateUploadDto {
  /** Video title shown to the owner. */
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  title: string;

  /** Original file name, kept as the download name. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  fileName: string;

  /** Declared MIME type; ffprobe in the worker is the final check. */
  @IsIn(ACCEPTED_VIDEO_CONTENT_TYPES)
  contentType: string;

  /** Exact file size in bytes (max 10 GiB). */
  @IsInt()
  @Min(1)
  @Max(MAX_VIDEO_SIZE_BYTES)
  sizeBytes: number;
}
