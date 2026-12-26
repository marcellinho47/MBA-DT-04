import { ApiProperty } from '@nestjs/swagger';
import { VideoStatus } from '../video-status.enum';

export class UploadPartUrlDto {
  @ApiProperty({ example: 1 })
  partNumber: number;

  @ApiProperty({ description: 'Presigned UploadPart URL (PUT the part body)' })
  url: string;
}

export class InitiateUploadResponseDto {
  @ApiProperty({ example: 'aZ3_x9Kq-01', minLength: 11, maxLength: 11 })
  publicId: string;

  @ApiProperty({ enum: [VideoStatus.DRAFT], example: VideoStatus.DRAFT })
  status: VideoStatus;

  @ApiProperty({
    example: 67108864,
    description: 'Every part except the last must have exactly this size',
  })
  partSize: number;

  @ApiProperty({ type: [UploadPartUrlDto] })
  parts: UploadPartUrlDto[];

  @ApiProperty({ format: 'date-time' })
  expiresAt: string;
}
