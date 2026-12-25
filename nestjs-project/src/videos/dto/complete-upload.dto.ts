import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';

export class CompletedPartDto {
  /** Part number as listed in the initiate response (1-based). */
  @ApiProperty({ example: 1, minimum: 1 })
  @IsInt()
  @Min(1)
  partNumber: number;

  /** `ETag` response header returned by the part PUT. */
  @ApiProperty({
    example: '"9b2cf535f27731c974343645a3985328"',
    description: 'ETag response header returned by the part PUT',
  })
  @IsString()
  @IsNotEmpty()
  etag: string;
}

export class CompleteUploadDto {
  /** Every uploaded part with its ETag. */
  @ApiProperty({
    type: [CompletedPartDto],
    minItems: 1,
    maxItems: 10000,
    description: 'Every uploaded part with its ETag; partNumber must be unique',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10000)
  @ArrayUnique((part: CompletedPartDto) => part.partNumber, {
    message: 'parts must not contain duplicated partNumber values',
  })
  @ValidateNested({ each: true })
  @Type(() => CompletedPartDto)
  parts: CompletedPartDto[];
}
