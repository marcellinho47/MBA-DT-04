import { ApiProperty } from '@nestjs/swagger';
import { VideoStatus } from '../video-status.enum';

export class VideoDetailResponseDto {
  @ApiProperty({ example: 'aZ3_x9Kq-01', minLength: 11, maxLength: 11 })
  publicId: string;

  @ApiProperty({ example: 'My first video' })
  title: string;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.READY })
  status: VideoStatus;

  @ApiProperty({
    type: String,
    nullable: true,
    example: null,
    description: 'Why processing failed (e.g. NOT_A_VIDEO); null otherwise',
  })
  failureReason: string | null;

  @ApiProperty({ example: 'holiday.mp4' })
  originalFilename: string;

  @ApiProperty({ example: 'video/mp4' })
  contentType: string;

  @ApiProperty({ example: 104857600 })
  sizeBytes: number;

  @ApiProperty({ type: Number, nullable: true, example: 12.5 })
  durationSeconds: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1920 })
  width: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1080 })
  height: number | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Presigned GET URL of the JPEG thumbnail (short TTL); null until the video is processed',
  })
  thumbnailUrl: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt: string;
}
