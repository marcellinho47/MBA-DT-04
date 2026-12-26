import { ApiProperty } from '@nestjs/swagger';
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
  @ApiProperty({ example: 'My first video', minLength: 1, maxLength: 100 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  title: string;

  /** Original file name, kept as the download name. */
  @ApiProperty({ example: 'holiday.mp4', minLength: 1, maxLength: 255 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  fileName: string;

  /** Declared MIME type; ffprobe in the worker is the final check. */
  @ApiProperty({ enum: ACCEPTED_VIDEO_CONTENT_TYPES, example: 'video/mp4' })
  @IsIn(ACCEPTED_VIDEO_CONTENT_TYPES)
  contentType: string;

  /** Exact file size in bytes (max 10 GiB). */
  @ApiProperty({
    example: 104857600,
    minimum: 1,
    maximum: MAX_VIDEO_SIZE_BYTES,
    description: 'Exact file size in bytes (max 10 GiB)',
  })
  @IsInt()
  @Min(1)
  @Max(MAX_VIDEO_SIZE_BYTES)
  sizeBytes: number;
}
