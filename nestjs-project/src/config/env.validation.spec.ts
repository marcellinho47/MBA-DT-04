import { envValidationSchema } from './env.validation';

const validationOptions = { allowUnknown: true, abortEarly: false };

function baseEnv(): Record<string, string> {
  return {
    DB_USERNAME: 'streamtube',
    DB_PASSWORD: 'streamtube',
    DB_NAME: 'streamtube',
    JWT_SECRET: 'secret',
    JWT_REFRESH_SECRET: 'refresh-secret',
    S3_ACCESS_KEY_ID: 'access-key',
    S3_SECRET_ACCESS_KEY: 'secret-key',
  };
}

function validate(env: Record<string, string>): {
  error?: { details: { path: (string | number)[] }[] };
  value: Record<string, unknown>;
} {
  const result = envValidationSchema.validate(env, validationOptions);
  return {
    error: result.error,
    value: result.value as Record<string, unknown>,
  };
}

function errorKeys(env: Record<string, string>): string[] {
  const { error } = validate(env);
  return error?.details.map((detail) => String(detail.path[0])) ?? [];
}

describe('envValidationSchema — phase 03 variables', () => {
  it('should accept the minimal environment and apply storage, queue and video defaults', () => {
    const { error, value } = validate(baseEnv());

    expect(error).toBeUndefined();
    expect(value).toMatchObject({
      S3_ENDPOINT: 'http://minio:9000',
      S3_PUBLIC_ENDPOINT: 'http://localhost:9000',
      S3_REGION: 'us-east-1',
      S3_BUCKET: 'streamtube-videos',
      REDIS_HOST: 'redis',
      REDIS_PORT: 6379,
      VIDEO_UPLOAD_URL_TTL_SECONDS: 21600,
      VIDEO_PLAYBACK_URL_TTL_SECONDS: 3600,
      VIDEO_DRAFT_TTL_HOURS: 24,
    });
  });

  it.each(['S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'])(
    'should reject the environment when %s is missing',
    (key) => {
      const env = baseEnv();
      delete env[key];

      expect(errorKeys(env)).toContain(key);
    },
  );

  it.each([
    'VIDEO_UPLOAD_URL_TTL_SECONDS',
    'VIDEO_PLAYBACK_URL_TTL_SECONDS',
    'VIDEO_DRAFT_TTL_HOURS',
  ])('should reject a non-positive %s', (key) => {
    expect(errorKeys({ ...baseEnv(), [key]: '0' })).toContain(key);
    expect(errorKeys({ ...baseEnv(), [key]: '-5' })).toContain(key);
  });

  it('should reject a non-integer TTL', () => {
    expect(
      errorKeys({ ...baseEnv(), VIDEO_UPLOAD_URL_TTL_SECONDS: '1.5' }),
    ).toContain('VIDEO_UPLOAD_URL_TTL_SECONDS');
  });

  it.each(['S3_ENDPOINT', 'S3_PUBLIC_ENDPOINT'])(
    'should reject %s when it is not a URI',
    (key) => {
      expect(errorKeys({ ...baseEnv(), [key]: 'not a uri' })).toContain(key);
    },
  );

  it('should coerce numeric strings for REDIS_PORT', () => {
    const { error, value } = validate({ ...baseEnv(), REDIS_PORT: '6380' });

    expect(error).toBeUndefined();
    expect(value).toMatchObject({ REDIS_PORT: 6380 });
  });
});
