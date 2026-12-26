import { randomBytes, randomUUID } from 'crypto';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { VideoStatus } from '../video-status.enum';
import { Video } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];
const MAX_VIDEO_SIZE_BYTES = 10737418240;

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let userRepository: Repository<User>;
  let channelRepository: Repository<Channel>;
  let videoRepository: Repository<Video>;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    userRepository = dataSource.getRepository(User);
    channelRepository = dataSource.getRepository(Channel);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  let counter = 0;
  async function createChannel(): Promise<Channel> {
    const n = ++counter;
    const user = await userRepository.save(
      userRepository.create({
        email: `video_user_${n}@example.com`,
        password: 'hashed',
      }),
    );
    return channelRepository.save(
      channelRepository.create({
        name: `channel_${n}`,
        nickname: `video_channel_${n}`,
        user_id: user.id,
      }),
    );
  }

  function buildVideo(channelId: string, overrides: Partial<Video> = {}) {
    const id = randomUUID();
    return videoRepository.create({
      id,
      public_id: randomBytes(8).toString('base64url'),
      channel_id: channelId,
      title: 'My video',
      original_filename: 'video.mp4',
      content_type: 'video/mp4',
      size_bytes: 1024,
      source_key: `videos/${id}/source`,
      ...overrides,
    });
  }

  it('should persist draft as the default status', async () => {
    const channel = await createChannel();

    const saved = await videoRepository.save(buildVideo(channel.id));

    const found = await videoRepository.findOneByOrFail({ id: saved.id });
    expect(found.status).toBe(VideoStatus.DRAFT);
    expect(found.failure_reason).toBeNull();
    expect(found.upload_id).toBeNull();
    expect(found.created_at).toBeInstanceOf(Date);
  });

  it('should enforce a unique public_id', async () => {
    const channel = await createChannel();
    await videoRepository.save(
      buildVideo(channel.id, { public_id: 'dupPublicId' }),
    );

    await expect(
      videoRepository.save(
        buildVideo(channel.id, { public_id: 'dupPublicId' }),
      ),
    ).rejects.toThrow(QueryFailedError);
  });

  it('should reject a video whose channel does not exist', async () => {
    await expect(
      videoRepository.save(buildVideo(randomUUID())),
    ).rejects.toThrow(QueryFailedError);
  });

  it('should delete the videos of a channel when the channel is removed', async () => {
    const channel = await createChannel();
    const saved = await videoRepository.save(buildVideo(channel.id));

    await channelRepository.delete({ id: channel.id });

    await expect(
      videoRepository.findOneBy({ id: saved.id }),
    ).resolves.toBeNull();
  });

  it('should reject size_bytes above 10 GiB through the check constraint', async () => {
    const channel = await createChannel();

    await expect(
      videoRepository.save(
        buildVideo(channel.id, { size_bytes: MAX_VIDEO_SIZE_BYTES + 1 }),
      ),
    ).rejects.toThrow(/CHK_videos_size_bytes/);
  });

  it('should reject a non-positive size_bytes', async () => {
    const channel = await createChannel();

    await expect(
      videoRepository.save(buildVideo(channel.id, { size_bytes: 0 })),
    ).rejects.toThrow(/CHK_videos_size_bytes/);
  });

  it('should round-trip size_bytes as a number and metadata as jsonb', async () => {
    const channel = await createChannel();
    const metadata = {
      format: {
        formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
        durationSeconds: 2,
        bitRate: 123456,
        sizeBytes: MAX_VIDEO_SIZE_BYTES,
      },
      streams: [
        {
          index: 0,
          codecType: 'video',
          codecName: 'h264',
          width: 320,
          height: 240,
          frameRate: '10/1',
        },
      ],
    };

    const saved = await videoRepository.save(
      buildVideo(channel.id, { size_bytes: MAX_VIDEO_SIZE_BYTES, metadata }),
    );

    const found = await videoRepository.findOneByOrFail({ id: saved.id });
    expect(found.size_bytes).toBe(MAX_VIDEO_SIZE_BYTES);
    expect(typeof found.size_bytes).toBe('number');
    expect(found.metadata).toEqual(metadata);
  });
});
