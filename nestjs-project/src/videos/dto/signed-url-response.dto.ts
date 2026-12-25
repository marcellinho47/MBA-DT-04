import { ApiProperty } from '@nestjs/swagger';

export class SignedUrlResponseDto {
  @ApiProperty({
    description:
      'Presigned GET URL on object storage (never the API); the storage answers Range requests with 206 Partial Content',
  })
  url: string;

  @ApiProperty({
    format: 'date-time',
    description: 'When the URL stops working',
  })
  expiresAt: string;
}
