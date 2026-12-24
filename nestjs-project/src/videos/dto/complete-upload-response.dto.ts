import { ApiProperty } from '@nestjs/swagger';
import { VideoStatus } from '../video-status.enum';

export class CompleteUploadResponseDto {
  @ApiProperty({ example: 'aZ3_x9Kq-01' })
  publicId: string;

  @ApiProperty({
    enum: [VideoStatus.PROCESSING, VideoStatus.READY],
    example: VideoStatus.PROCESSING,
    description:
      'Current status; repeated calls on a processing/ready video return it unchanged',
  })
  status: VideoStatus;
}
