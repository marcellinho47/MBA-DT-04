import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import { InitiateUploadDto } from './dto/initiate-upload.dto';
import { InitiateUploadResponseDto } from './dto/initiate-upload-response.dto';
import { SignedUrlResponseDto } from './dto/signed-url-response.dto';
import { VideoDetailResponseDto } from './dto/video-detail-response.dto';
import { VideoUploadsService } from './video-uploads.service';
import { VideosService } from './videos.service';

@ApiTags('videos')
@ApiBearerAuth('access-token')
@Controller('videos')
export class VideosController {
  constructor(
    private readonly videoUploadsService: VideoUploadsService,
    private readonly videosService: VideosService,
  ) {}

  @Post('uploads')
  @HttpCode(HttpStatus.CREATED)
  @ApiBody({ type: InitiateUploadDto })
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      "Validates the file metadata, registers the video as a draft in the caller's channel and returns one presigned URL per 64 MiB part. The client uploads the bytes directly to object storage.",
  })
  @ApiResponse({
    status: 201,
    description: 'Draft created; part upload URLs returned',
    type: InitiateUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async initiateUpload(
    @CurrentUser() user: JwtPayload,
    @Body() dto: InitiateUploadDto,
  ): Promise<InitiateUploadResponseDto> {
    return this.videoUploadsService.initiate(user.sub, dto);
  }

  @Post(':publicId/upload/complete')
  @HttpCode(HttpStatus.OK)
  @ApiBody({ type: CompleteUploadDto })
  @ApiParam({
    name: 'publicId',
    description: 'Public 11-character id from the video URL',
    example: 'aZ3_x9Kq-01',
  })
  @ApiOperation({
    summary: 'Complete a video upload',
    description:
      'Assembles the uploaded parts, checks the stored size against the declared size and moves the video to processing, which enqueues the processing job. Idempotent for videos already processing or ready.',
  })
  @ApiResponse({
    status: 200,
    description: 'Upload completed; processing queued (or already queued)',
    type: CompleteUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed or storage rejected the parts',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not owned by the caller',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video upload is no longer in draft',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description: 'Uploaded file size does not match the declared size',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: CompleteUploadDto,
  ): Promise<CompleteUploadResponseDto> {
    return this.videoUploadsService.complete(user.sub, publicId, dto);
  }

  @Delete(':publicId/upload')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiParam({
    name: 'publicId',
    description: 'Public 11-character id from the video URL',
    example: 'aZ3_x9Kq-01',
  })
  @ApiOperation({
    summary: 'Cancel a video upload',
    description:
      'Aborts the multipart upload in object storage and deletes the draft. Only allowed while the video is still a draft.',
  })
  @ApiResponse({
    status: 204,
    description: 'Upload aborted and draft deleted',
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not owned by the caller',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video upload is no longer in draft',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async cancelUpload(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<void> {
    await this.videoUploadsService.cancel(user.sub, publicId);
  }

  @Get(':publicId')
  @ApiParam({
    name: 'publicId',
    description: 'Public 11-character id from the video URL',
    example: 'aZ3_x9Kq-01',
  })
  @ApiOperation({
    summary: 'Get a video',
    description:
      "Returns the owner's view of a video: status (draft, processing, ready or failed), failure reason, file data, extracted metadata and a short-lived thumbnail URL. Used to follow the processing cycle.",
  })
  @ApiResponse({
    status: 200,
    description: 'Video found',
    type: VideoDetailResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not owned by the caller',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getVideo(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<VideoDetailResponseDto> {
    return this.videosService.getDetail(user.sub, publicId);
  }

  @Get(':publicId/stream')
  @ApiParam({
    name: 'publicId',
    description: 'Public 11-character id from the video URL',
    example: 'aZ3_x9Kq-01',
  })
  @ApiOperation({
    summary: 'Get a streaming URL',
    description:
      'Returns a short-lived presigned URL on object storage. The storage serves Range requests with 206 Partial Content, so a player can seek without downloading the whole file. Only ready videos.',
  })
  @ApiResponse({
    status: 200,
    description: 'Presigned streaming URL',
    type: SignedUrlResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not owned by the caller',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not ready',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getStreamUrl(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<SignedUrlResponseDto> {
    return this.videosService.getStreamUrl(user.sub, publicId);
  }

  @Get(':publicId/download')
  @ApiParam({
    name: 'publicId',
    description: 'Public 11-character id from the video URL',
    example: 'aZ3_x9Kq-01',
  })
  @ApiOperation({
    summary: 'Get a download URL',
    description:
      'Returns a short-lived presigned URL on object storage whose response forces Content-Disposition: attachment with the original file name. Only ready videos.',
  })
  @ApiResponse({
    status: 200,
    description: 'Presigned download URL',
    type: SignedUrlResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not owned by the caller',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not ready',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getDownloadUrl(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<SignedUrlResponseDto> {
    return this.videosService.getDownloadUrl(user.sub, publicId);
  }
}
