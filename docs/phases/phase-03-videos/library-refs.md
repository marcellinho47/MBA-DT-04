---
libs:
  "bullmq":
    version: "^6.9.1"
    context7_id: "/websites/bullmq_io"
    fetched_at: "2026-12-24T09:55:00-03:00"
  "@nestjs/bullmq":
    version: "^12.1.0"
    context7_id: "/nestjs/bull"
    fetched_at: "2026-12-24T09:55:00-03:00"
  "ioredis":
    version: "^6.2.0"
    context7_id: "/redis/ioredis"
    fetched_at: "2026-12-24T09:55:00-03:00"
  "@aws-sdk/client-s3":
    version: "^3.1197.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-24T09:55:00-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1197.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-24T09:55:00-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-24T09:53:38-03:00"
---

# Library References — Phase 03 (Videos)

Versions are the latest published on npm on 2026-12-24 and are compatible with the installed stack (`@nestjs/common ^11`, `typescript ^5.7`, Node `25.6.0` in `Dockerfile.dev`). Excerpts are distilled from Context7 for the surfaces used by `phase-03-videos` TDs.

Non-npm runtime dependencies (not libraries, recorded for traceability):

- **MinIO** (`phase-03-videos/TD-02`) — image `cgr.dev/chainguard/minio:latest`, observed release `RELEASE.2026-12-21T00-09-29Z` (checked 2026-12-24); bucket bootstrap via `cgr.dev/chainguard/minio-client:latest`. Official `minio/minio` and `quay.io/minio/minio` images are no longer pullable.
- **Redis** (`phase-03-videos/TD-01`) — image `redis:8-alpine` (pull verified 2026-12-24). BullMQ requires Redis ≥ 6.2.
- **FFmpeg / ffprobe** (`phase-03-videos/TD-06`, `TD-07`) — installed via `apt` in the Debian-based `node:25.6.0-slim` image; invoked with `child_process.execFile`. `fluent-ffmpeg` is deprecated ("no longer maintained and no longer works properly with recent ffmpeg versions") and must not be used.

### bullmq

- Retries: `queue.add(name, data, { attempts: 3, backoff: { type: 'exponential', delay: 1000 } })`. Without `attempts` a failed job is not retried; without `backoff` it retries immediately.
- Stalled jobs: a job whose lock expires (worker crash) is moved back to wait, or to failed after `maxStalledCount` (default 1).
- Auto-removal: `removeOnComplete` / `removeOnFail` accept `{ age, count, limit }`; removal is lazy.
- Repeatable jobs: `queue.upsertJobScheduler(schedulerId, { every: ms } | { pattern: cron }, { name, data, opts })` — custom job ids are not allowed for scheduled jobs; discriminate by job name. Used for the 24h abandoned-draft cleanup (`TD-04` revision).
- Graceful shutdown: `worker.close()` waits for active jobs (no built-in timeout in TypeScript).
- Connections: ioredis is the default Redis client but is an **optional peer dependency** in v6 — it must be installed explicitly. Worker connections require `maxRetriesPerRequest: null` (BullMQ sets it by default and warns if overridden).
- v6 also offers a PostgreSQL backend (`createPostgresBackend`) — **not used** (`TD-01` chose Redis).

### @nestjs/bullmq

- Root config: `BullModule.forRootAsync({ inject: [...], useFactory: (...) => ({ connection: { host, port } }) })` — fits the project's `registerAs` config pattern (inject `redisConfig.KEY`).
- Queue registration: `BullModule.registerQueue({ name, defaultJobOptions })` / `registerQueueAsync`. DI token `BullQueue_${name}`; inject with `@InjectQueue(name) queue: Queue`.
- Consumer: class decorated with `@Processor(name, workerOptions?)` extending `WorkerHost`, implementing `async process(job: Job)`. Throwing fails the job and triggers retries per job options. `this.worker` is available from `onApplicationBootstrap`.
- Events: `@OnWorkerEvent('failed') onFailed(job, err)` / `'completed'` — used to mark the video `failed` after the last attempt (`TD-10`).
- Peers: `bullmq ^3–^6`, `@nestjs/common` / `@nestjs/core` `^10 || ^11 || ^12`.

### ioredis

- v6 breaking changes: requires Node.js ≥ 20 and uses RESP3 by default (`protocol: 2` keeps the v5 wire protocol). BullMQ 6.9.1 is developed against ioredis 6.1.x.
- Options: `{ host, port, username?, password?, db? }`; `maxRetriesPerRequest` defaults to 20 — `null` disables the limit (required for workers).

### @aws-sdk/client-s3

- Client for MinIO/S3: `new S3Client({ endpoint, region, forcePathStyle: true, credentials: { accessKeyId, secretAccessKey } })`. Two clients per `TD-03`: one on `S3_ENDPOINT` (`http://minio:9000`, server-side calls) and one on `S3_PUBLIC_ENDPOINT` used only for signing client-facing URLs.
- Multipart: `CreateMultipartUploadCommand` → `UploadId`; `CompleteMultipartUploadCommand({ Bucket, Key, UploadId, MultipartUpload: { Parts: [{ PartNumber, ETag }] } })`; `AbortMultipartUploadCommand({ Bucket, Key, UploadId })`.
- Verification: `HeadObjectCommand` returns `ContentLength`, `ContentType`, `ETag` — used for the 10 GiB / declared-size check at completion.
- Range read: `GetObjectCommand({ Range: 'bytes=0-9' })` returns `ContentRange`, `AcceptRanges: 'bytes'` (S3 does not support multiple ranges per GET).
- Limits (MinIO docs): 10,000 parts per upload; part size 5 MiB–5 GiB (last part may be smaller). AWS S3 caps a single `PUT` at 5 GB.
- Data integrity defaults (since v3.729.0): `requestChecksumCalculation` / `responseChecksumValidation` default to `WHEN_SUPPORTED`; with `WHEN_REQUIRED`, `UploadPart` without `ChecksumAlgorithm` carries no automatic checksum — set `WHEN_REQUIRED` on the S3 clients so presigned `UploadPart` URLs do not require checksum headers from the client.

### @aws-sdk/s3-request-presigner

- `getSignedUrl(client, command, { expiresIn })` — `expiresIn` in seconds, default 900. Works for `UploadPartCommand` (part URLs, TTL 6h per `TD-04` revision) and `GetObjectCommand` (stream/download, TTL 1h per `TD-09` revision).
- Download: `GetObjectCommand({ ResponseContentDisposition: 'attachment; filename="..."' })` makes the presigned URL force a download.
- Headers that must be enforced by the signature (e.g. `x-amz-checksum-*`) go in `unhoistableHeaders`.
- The signature includes the host, so client-facing URLs must be signed by the client built on `S3_PUBLIC_ENDPOINT` (`TD-03`).
