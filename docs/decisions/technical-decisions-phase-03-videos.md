---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-24
scope_description: "Backend foundation for video upload and processing: object storage usage, background job queue, direct-to-storage 10GB upload, processing trigger, FFmpeg worker, unique video URL, streaming/download delivery, status lifecycle and access policy."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — backend that owns the new `videos` module (upload handshake, status, stream/download endpoints), the video worker (FFmpeg) and the new Compose services (object storage, queue broker, worker). All TDs below cover it.
- `next-frontend/` — no open decision in this document: the video UI is explicitly out of scope for this phase (challenge statement: "a interface de vídeo não faz parte do escopo desta fase"). Cross-layer TDs (TD-04, TD-09) still define the HTTP contract that a future frontend phase will consume.

Stack constraints inherited from prior decisions and the project plan: NestJS 11 + TypeORM 0.3 + PostgreSQL 17 (`nestjs-project/package.json`); custom JWT guard with `@Public()` opt-out (`technical-decisions-phase-02-auth.md` TD-02); domain exception filter (TD-07); `class-validator` DTOs (TD-06); every service reached by its Compose service name (root `CLAUDE.md` → Docker Networking). Object storage is **given** as S3-compatible (S3 in production, MinIO locally) — this document decides how it is run and used, not which storage.

---

## TD-01: Background Job Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The architecture diagram leaves the Message Queue as "TBD". The API must publish a "process video" job after an upload completes and a separate worker must consume it with retries and crash recovery. The choice adds (or not) a new infrastructure service to `compose.yaml` and defines the producer/consumer library on both sides.

**Options:**

### Option A: BullMQ on Redis (`bullmq` + `@nestjs/bullmq`)
- Jobs live in a Redis container; the API registers a queue (`BullModule.registerQueue`) and the worker uses `@Processor` + `WorkerHost`. Retries via `attempts` + exponential `backoff`; stalled-job detection recovers jobs from crashed workers.
- **Pros:** Redis backend is the default and "most battle-tested" (BullMQ docs). First-class NestJS integration (`@nestjs/bullmq` 12.x peers `@nestjs/common ^11`, `bullmq ^6`). Queue is a real, visible Compose service, matching the diagram's separate "Message Queue" container.
- **Cons:** New infra service (Redis) to run, configure and keep healthy; jobs are not in the same transaction as the `videos` row (needs status-guarded idempotent handlers).

### Option B: BullMQ 6 on PostgreSQL (`createPostgresBackend`)
- Same BullMQ API, but jobs are stored in a `bullmq` schema of the existing PostgreSQL (requires PG ≥ 13; `pg` already installed). `@nestjs/bullmq` accepts it through `backendFactory`.
- **Pros:** No new infra service; jobs share the database already operated by the project.
- **Cons:** Backend shipped in BullMQ 6.0.0 (2026-07-30) — young compared with Redis; docs state ~1.5–2× lower throughput and recommend Redis as the battle-tested default. The "queue" would not be a separate Compose service, weakening the architecture's explicit Message Queue container.

### Option C: pg-boss
- PostgreSQL-native job queue (`pg-boss` 12.x) using `SKIP LOCKED`; queues with `retryLimit`, `retryBackoff` and dead-letter queues.
- **Pros:** No new infra; mature for Postgres-based queues; built-in dead-letter queue.
- **Cons:** No official NestJS module — a custom provider/lifecycle wrapper must be written; same "no separate queue container" concern as Option B.

### Option D: RabbitMQ (`@nestjs/microservices` RMQ transport or `amqplib`)
- A dedicated AMQP broker container; the worker is a Nest microservice consuming a durable queue.
- **Pros:** Real message broker with routing, DLX and acknowledgements; language-agnostic.
- **Cons:** Heaviest option to operate; retry with backoff requires DLX/TTL plumbing by hand; job state inspection (attempts, failure reason) is not built in like BullMQ's.

**Recommendation:** **Option A (BullMQ on Redis)** — it is the only option that gives a first-class NestJS integration *and* a real, separate queue container as drawn in `docs/diagrams/software-arch.mermaid`, with retries/backoff/stalled recovery built in; the cost is one Redis service in Compose. Option B is a credible alternative if avoiding a new service is preferred, at the price of running on a backend released five months ago.

**Decision:** A (BullMQ on Redis)

**Libraries:** bullmq, @nestjs/bullmq, ioredis

---

## TD-02: Local Object Storage Image

**Scope:** Repo-wide

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The project points to S3-compatible storage with MinIO locally. Verified on 2026-12-24: `minio/minio` (Docker Hub) and `quay.io/minio/minio` are no longer pullable — MinIO stopped publishing community images in October 2025 and put the community edition in maintenance mode (December 2025). Compose needs an image that actually starts, speaks the S3 API (multipart, presigned URLs, Range GET) and can be created/bootstrapped in a fresh clone.

**Options:**

### Option A: Chainguard MinIO (`cgr.dev/chainguard/minio` + `cgr.dev/chainguard/minio-client`)
- Chainguard builds MinIO from the AGPL source and publishes it free (`:latest` tag). Verified: image pulls without login and reports `RELEASE.2026-12-21T00-09-29Z`; a matching `minio-client` image exists for bucket bootstrap (`mc mb --ignore-existing`).
- **Pros:** Still MinIO — same server, same S3 API and docs the course and project plan assume. Patched builds.
- **Cons:** Free tier only exposes `:latest` (no version pinning without a paid plan, so a future pull may change the build); depends on a third-party rebuilder.

### Option B: SeaweedFS S3 gateway (`chrislusf/seaweedfs`)
- Open-source distributed store with an S3-compatible API, run as `weed server -s3`.
- **Pros:** Actively maintained, pinnable tags, Apache-2.0.
- **Cons:** Not MinIO — diverges from the project plan's stated local storage; S3 feature coverage (presigned multipart edge cases, CORS defaults) must be validated separately.

### Option C: Garage (`dxflrs/garage`)
- Lightweight self-hosted S3-compatible store.
- **Pros:** Small footprint, pinnable versions.
- **Cons:** Requires a cluster layout bootstrap step; partial S3 API (no full CORS/presign parity guarantees); not MinIO.

**Recommendation:** **Option A (Chainguard MinIO)** — keeps MinIO exactly as the project plan and challenge describe, with a maintained build that works today; the `:latest`-only drawback is acceptable for a local dev image and is mitigated by recording the observed release in `library-refs.md`. Production remains AWS S3, unaffected by this choice.

**Decision:** A (Chainguard MinIO)

**Note:** The official `minio/minio` and `quay.io/minio/minio` images are no longer pullable (checked 2026-12-24); Chainguard's build is the same MinIO server compiled from the official AGPL source, so the project plan's "MinIO locally" premise is kept without substituting the storage product.

---

## TD-03: Storage Access Model (buckets, keys, endpoints)

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** Video files and thumbnails must be stored and later served to browsers. Inside Docker the API reaches MinIO as `http://minio:9000`, but a browser can only reach the host-published port. Presigned URLs embed the host in the signature, so the URL handed to a client must be signed for the client-facing endpoint. This choice ties together `compose.yaml`, `.env.example`, the Joi env schema and the storage service — a cross-file contract.

**Options:**

### Option A: One private bucket, per-video key prefix, presigned access only, two endpoints
- Single private bucket (e.g. `streamtube-videos`) with keys `videos/{videoId}/source` and `videos/{videoId}/thumbnail.jpg`. All client access via short-lived presigned URLs. Env carries `S3_ENDPOINT` (internal, `http://minio:9000`) for server-side calls and `S3_PUBLIC_ENDPOINT` (browser-facing) used only to sign client URLs.
- **Pros:** Nothing public by default; deleting a video is one prefix; works unchanged on AWS S3 (public endpoint = internal endpoint).
- **Cons:** Two S3 client configurations; every thumbnail view needs a signed URL.

### Option B: Private bucket for videos + public-read bucket for thumbnails
- Same as A for videos, but thumbnails go to an anonymous-read bucket served by stable URLs.
- **Pros:** Cacheable, permanent thumbnail URLs.
- **Cons:** Two buckets and a bucket policy to manage; thumbnails of draft (unpublished) videos become publicly reachable.

### Option C: Proxy everything through the API (no presigned URLs)
- Storage never exposed to clients; API streams bytes for uploads and downloads.
- **Pros:** Single endpoint, no signing.
- **Cons:** Puts 10GB transfers through the API — conflicts with the 10GB non-blocking requirement (see TD-04, TD-09).

**Recommendation:** **Option A** — keeps draft content private (Phase 03 has no publish flow yet), requires no bucket policies and is the only model consistent with direct-to-storage upload (TD-04) and presigned delivery (TD-09). The bucket is created by a one-shot `minio-client` Compose service. Note for the Docker Networking rule: `S3_PUBLIC_ENDPOINT` is not a service-to-service host — it is only written into URLs returned to browsers; all server-side calls use `S3_ENDPOINT=http://minio:9000`.

**Decision:** A (One private bucket, per-video key prefix, presigned access only, two endpoints)

**Libraries:** @aws-sdk/client-s3

---

## TD-04: 10GB Upload Protocol

**Scope:** Cross-layer

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance; Pré-cadastro automático do vídeo como rascunho ao iniciar o upload

**Context:** A 10GB file must upload without holding API resources and must create the `videos` row as a draft at upload start. The handshake (who talks to storage, in which order) is a contract between backend and any client — hence Cross-layer, even though only the backend is built in this phase.

**Options:**

### Option A: Presigned S3 multipart upload, client → storage directly
- `POST /videos/uploads` validates declared size/type, creates the draft row and calls `CreateMultipartUpload`; the API returns presigned `UploadPart` URLs; the client PUTs parts straight to storage and then calls `POST /videos/:id/upload/complete` with the part ETags; the API calls `CompleteMultipartUpload`.
- **Pros:** Zero video bytes cross the API; parallel and retryable parts; standard S3 limits (5 MiB–5 GiB parts, 10,000 parts) easily cover 10 GiB; identical on MinIO and AWS S3.
- **Cons:** Multi-step handshake for clients; size can only be enforced by declared size + `HeadObject` check on completion; abandoned uploads need cleanup (`AbortMultipartUpload`).

### Option B: tus resumable protocol served by the API (`@tus/server` + `@tus/s3-store`)
- The API mounts a tus endpoint; the client uploads chunks to the API, which streams them into S3 multipart parts. `onUploadCreate`/`onUploadFinish` hooks create the draft and enqueue processing.
- **Pros:** Standard resumable protocol with mature clients (`tus-js-client`); single endpoint for the client.
- **Cons:** All 10GB pass through the API process (bandwidth, sockets and event-loop time held for the whole upload) — exactly what the requirement asks to avoid; needs a shared lock/cache across API instances.

### Option C: Single presigned `PUT` per file
- The API returns one presigned `PutObject` URL; the client uploads the whole file in one request.
- **Pros:** Simplest handshake.
- **Cons:** AWS S3 caps a single PUT at 5 GB, so 10GB fails in production; no part-level retry — a network blip restarts 10GB.

**Recommendation:** **Option A (presigned multipart, direct to storage)** — the only option where the API never carries video bytes while still working on AWS S3 for 10GB. Parameters to fix in planning: max size 10 GiB (10 737 418 240 bytes) validated at initiate and re-checked via `HeadObject` at completion; part size 64 MiB (10 GiB → 160 parts); presigned URL TTL bounded; incomplete uploads aborted on cancel/expiry. Depends on TD-03.

**Decision:** A (Presigned S3 multipart upload, client → storage directly)

**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

**Revisions:**

- 2026-12-24 — Initiate (`POST /videos/uploads`) requires a client-provided `title` (1–100 chars); Phase 04 makes it editable. Rationale: resolves AMB-1 — the draft row needs a title before Phase 04 editing exists.
- 2026-12-24 — Initiate accepts only `video/mp4`, `video/quicktime`, `video/webm` and `video/x-matroska` (declared content type); `ffprobe` in the worker is the final check and a non-video ends in `failed`. Rationale: resolves AMB-2 — early rejection of non-video files with the worker as the source of truth.
- 2026-12-24 — Cancel endpoint aborts the multipart upload and deletes the draft row; a rejected `complete` (size mismatch with the declared size or above 10 GiB via `HeadObject`) aborts/deletes the object and marks the video `failed` with the reason; a repeatable BullMQ cleanup job aborts multipart uploads and deletes drafts left in `draft` for more than 24h. Rationale: resolves AMB-3 — defines cancel, rejection and abandonment outcomes.
- 2026-12-24 — `UploadPart` presigned URL TTL = 6h, configurable via env (Joi-validated). Rationale: resolves AMB-4 — covers 64 MiB parts on slow connections.

---

## TD-05: Processing Trigger After Upload

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** Once the file is fully in storage, processing must start automatically. Someone has to notice "upload finished" and enqueue the job (TD-01). Depends on TD-04.

**Options:**

### Option A: API completion endpoint enqueues
- `POST /videos/:id/upload/complete` calls `CompleteMultipartUpload`, verifies size, moves status to `processing` and adds the job — in that order, idempotently.
- **Pros:** Single, testable code path owned by the `videos` module; ownership and size checks happen before enqueue; no storage-side configuration.
- **Cons:** If the client never calls complete, nothing is processed (the upload stays a draft — acceptable, it is incomplete anyway).

### Option B: MinIO bucket notification (webhook) to the API
- MinIO posts `s3:ObjectCreated:CompleteMultipartUpload` to an internal API webhook, which enqueues the job.
- **Pros:** Fires even if the client completes the multipart upload itself.
- **Cons:** MinIO-specific config (`MINIO_NOTIFY_WEBHOOK_*` + `mc event add`) that does not port to AWS S3 (SNS/SQS/EventBridge instead); a new unauthenticated-from-the-outside webhook to secure; harder to test end-to-end.

**Recommendation:** **Option A** — with TD-04 the API already performs `CompleteMultipartUpload`, so it is the natural, storage-agnostic point to enqueue; it keeps the flow identical between MinIO and S3.

**Decision:** A (API completion endpoint enqueues)

---

## TD-06: Video Worker Runtime and Deployment

**Scope:** Repo-wide

**Capability:** Transversal — covers: Serviço de processamento em segundo plano (filas); Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** The diagram defines a separate "Video Worker (FFmpeg)" container that consumes the queue and updates DB and storage. Where its code lives and how it is built affects `compose.yaml`, Dockerfiles, Jest configuration and how integration tests can run FFmpeg for real.

**Options:**

### Option A: Same `nestjs-project/` codebase, second entrypoint, separate Compose service, shared image with FFmpeg
- A `worker.ts` bootstraps a Nest standalone application context (no HTTP) importing only the processing module; Compose runs it as `video-worker` from the same image, which gains `ffmpeg` via `apt`.
- **Pros:** Reuses entities, config schema, TypeORM data source and test tooling; integration tests in `nestjs-api` can call real `ffprobe`/`ffmpeg`; one lint/tsc/test pipeline for the DoD.
- **Cons:** API image also carries FFmpeg (~larger image); module boundaries must keep HTTP code out of the worker context.

### Option B: Separate subproject (`video-worker/`) with its own package and image
- Independent Node project with its own dependencies and Dockerfile.
- **Pros:** Strong isolation; API image stays lean.
- **Cons:** Duplicates entity/config code or forces a shared package (monorepo tooling not in the stack); second test/lint/tsc pipeline; more surface for the DoD.

### Option C: Worker processors inside the API process
- `@Processor` classes registered in the API app itself.
- **Pros:** Simplest wiring.
- **Cons:** FFmpeg CPU load runs in the API container — contradicts the diagram's separate worker and the "sem impacto na performance" requirement.

**Recommendation:** **Option A** — gives the diagram's separate worker container while reusing the existing NestJS/TypeORM foundation and keeping a single DoD pipeline; the worker writes status/metadata directly to the DB, as the diagram states ("updates DB and storage").

**Decision:** A (Same codebase, second entrypoint, separate Compose service, shared image with FFmpeg)

---

## TD-07: FFmpeg Integration for Metadata and Thumbnail

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** The worker must extract duration/metadata and grab one frame as thumbnail. How Node drives FFmpeg and how the 10GB input reaches it determines disk needs and the library footprint. Depends on TD-06.

**Options:**

### Option A: `child_process.execFile` on `ffprobe`/`ffmpeg`, reading the object via presigned GET URL
- `ffprobe -v error -print_format json -show_format -show_streams <url>` for metadata; `ffmpeg -ss <t> -i <url> -frames:v 1` for the thumbnail. FFmpeg reads over HTTP with Range requests, so only the needed bytes are fetched.
- **Pros:** No extra dependency; JSON output is typed by our own interface; no 10GB temp copy in the worker.
- **Cons:** We own argument building, exit-code/stderr handling and timeouts.

### Option B: `fluent-ffmpeg`
- Fluent wrapper with `ffprobe()` and `screenshots()`.
- **Pros:** Familiar API, less glue code.
- **Cons:** Officially deprecated — README: "no longer maintained and no longer works properly with recent ffmpeg versions"; read-only repository.

### Option C: Download the object to a temp volume, then run FFmpeg locally
- Worker streams the object to disk first.
- **Pros:** Simplest FFmpeg invocation; tolerant to odd containers that seek a lot.
- **Cons:** Needs up to 10GB free disk per concurrent job and a full download before any work.

**Recommendation:** **Option A** — no deprecated dependency and no 10GB temp copy; Option C remains the fallback for files FFmpeg cannot seek over HTTP. Thumbnail frame at ~10% of duration (clamped for very short videos), JPEG, stored at `videos/{videoId}/thumbnail.jpg` (TD-03).

**Decision:** A (`execFile` on ffprobe/ffmpeg, reading the object via presigned GET URL)

**Revisions:**

- 2026-12-24 — Persisted metadata: typed columns for duration, width, height, size in bytes and content type, plus a `jsonb` column with the summarized `ffprobe` output (format and streams: codecs, bitrate, container). Rationale: resolves AMB-5 — typed columns for queryable fields, jsonb for the rest.

---

## TD-08: Unique Public Video Identifier (URL)

**Scope:** Cross-layer

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** Each video needs a unique, stable URL. The identifier format appears in the DB schema (unique column), API routes and future frontend routes — a cross-component contract.

**Options:**

### Option A: Expose the UUID primary key
- Routes use `/videos/{uuid}` (PK is already `uuid` across the project).
- **Pros:** No extra column; uniqueness guaranteed by the PK.
- **Cons:** 36-char URLs; couples public URLs to the internal PK.

### Option B: Separate short public id — 11-char base64url from `crypto.randomBytes`
- New `public_id` column (unique index), 8 random bytes → 11 base64url chars (64 bits); insert retries on the rare unique violation. Routes use `/videos/{publicId}`.
- **Pros:** Short, URL-safe, unguessable, decoupled from the PK; no dependency (Node `crypto`); DB unique index is the hard guarantee.
- **Cons:** Extra column and collision-retry logic.

### Option C: Slug from title + random suffix
- e.g. `meu-video-a1b2c3`.
- **Pros:** Human-readable.
- **Cons:** The title is not editable until Phase 04 (it would be derived from the file name); renames create stale URLs.

**Recommendation:** **Option B** — short, non-enumerable URLs with uniqueness enforced by a DB unique index, without adding a dependency; keeps the internal UUID PK pattern used by `users`/`channels`.

**Decision:** B (Separate 11-char base64url `public_id`)

---

## TD-09: Streaming and Download Delivery

**Scope:** Cross-layer

**Capability:** Reprodução via streaming (sem necessidade de download completo); Download do vídeo pelo usuário

**Context:** Playback must start without downloading the whole file (HTTP Range / `206 Partial Content`) and the user must be able to download the file. Whether bytes pass through the API defines both the endpoint contract and API load. Depends on TD-03.

**Options:**

### Option A: API proxies Range requests
- `GET /videos/:publicId/stream` reads the `Range` header, calls `GetObject` with that range and pipes the body back with `206`, `Content-Range`, `Accept-Ranges`.
- **Pros:** Storage fully hidden; single origin for clients.
- **Cons:** Every byte watched or downloaded flows through the API — same load problem as uploads, at view scale.

### Option B: API returns short-lived presigned GET URLs; storage serves Range/206 natively
- `GET /videos/:publicId/stream` and `/download` authorize the caller and return `{ url, expiresAt }`; the download URL is signed with `ResponseContentDisposition: attachment`. The browser's `<video>` issues Range requests directly to storage.
- **Pros:** API does only authorization and signing; S3/MinIO implement Range and 206 natively; same contract on AWS S3 (and CDN-ready later).
- **Cons:** URLs expire (clients must re-request); storage endpoint is visible to clients.

### Option C: HLS/DASH adaptive streaming (transcode into segments)
- Worker transcodes to segment ladders plus a playlist.
- **Pros:** Adaptive bitrate, best player experience.
- **Cons:** Transcoding is far beyond the phase's capabilities (only duration/metadata/thumbnail are required); multiplies worker CPU and storage.

**Recommendation:** **Option B** — satisfies "no full download" through native Range support in storage while keeping the API out of the byte path; returning JSON (instead of a 302) keeps it compatible with the Bearer-token auth from Phase 02. HLS is a candidate for a future phase, not this one.

**Decision:** B (Presigned GET URLs; storage serves Range/206 natively)

**Libraries:** @aws-sdk/s3-request-presigner

**Revisions:**

- 2026-12-24 — Stream and download presigned URL TTL = 1h, configurable via env (Joi-validated). Rationale: resolves AMB-4 — covers one playback session.

---

## TD-10: Video Status Lifecycle and Failure Handling

**Scope:** Backend

**Capability:** Transversal — covers: Pré-cadastro automático do vídeo como rascunho ao iniciar o upload; Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** The video goes draft → processing → ready/failed. The status set and transitions are shared by API, worker, DB enum and future UI; failure policy depends on queue retries (TD-01). Phase 04 will add a draft→publish flow, so this status must not be confused with publication.

**Options:**

### Option A: Single processing status enum `draft | processing | ready | failed` + bounded retries
- `draft` at upload start; `processing` when completion enqueues; worker sets `ready` with duration/metadata/thumbnail key, or `failed` with an error reason after the last attempt (e.g. 3 attempts, exponential backoff). Transitions are guarded (`UPDATE ... WHERE status = expected`) so retries and duplicate jobs are idempotent. Phase 04 publication is a separate field added then.
- **Pros:** Exactly the lifecycle in the phase description; simple DB enum; retries absorb transient storage errors; permanent errors end in an inspectable `failed` state.
- **Cons:** `failed` is terminal in this phase (re-processing/re-upload is out of scope).

### Option B: Separate `upload_status` and `processing_status` columns
- Tracks upload (`pending/completed/aborted`) and processing (`queued/running/succeeded/failed`) independently.
- **Pros:** Finer-grained diagnostics.
- **Cons:** More states than the capabilities need; two columns to keep consistent; diverges from the "rascunho → processando → pronto/erro" lifecycle.

**Recommendation:** **Option A** — matches the required lifecycle one-to-one, keeps a single source of truth in the DB, and leaves publication state to Phase 04 as its own field.

**Decision:** A (Single status enum `draft | processing | ready | failed` + bounded retries)

**Revisions:**

- 2026-12-24 — Transitions added: rejected `complete` → `failed` (with reason); cancelled drafts and drafts abandoned for more than 24h are deleted (not a status). Rationale: resolves AMB-3 — keeps the enum `draft | processing | ready | failed` unchanged.

---

## TD-11: Access Policy for Stream and Download in Phase 03

**Scope:** Backend

**Capability:** Reprodução via streaming (sem necessidade de download completo); Download do vídeo pelo usuário

**Context:** The platform allows anonymous viewing, but in Phase 03 every video is still a draft — the publish flow and public/unlisted visibility only arrive in Phase 04 (and anonymous viewing UI in Phase 05). The Authorization Matrix needs a rule for who may stream/download now.

**Options:**

### Option A: Owner-only until Phase 04 publishes
- Stream/download require JWT and channel ownership, and the video must be `ready`; others get 404 (no existence leak).
- **Pros:** Drafts stay private; no rule to undo later; Phase 04/05 add public/unlisted access on top.
- **Cons:** Anonymous playback cannot be demonstrated until Phase 04/05.

### Option B: Anyone with the unique URL once `ready` (`@Public()`)
- Treat every ready video as unlisted.
- **Pros:** Demonstrates anonymous streaming now.
- **Cons:** Exposes drafts publicly, contradicting Phase 04's draft → publish flow; would have to be reversed later.

**Recommendation:** **Option A** — keeps the draft semantics coherent with Phase 04 while fully delivering the Phase 03 capabilities (streaming and download for the uploading user).

**Decision:** A (Owner-only until Phase 04 publishes)

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|----------------|--------|
| TD-01 | Backend | Background job queue technology | A — BullMQ on Redis | A |
| TD-02 | Repo-wide | Local object storage image | A — Chainguard MinIO | A |
| TD-03 | Backend | Storage access model (buckets, keys, endpoints) | A — one private bucket, per-video prefix, internal + public endpoints | A |
| TD-04 | Cross-layer | 10GB upload protocol | A — presigned S3 multipart, direct to storage | A |
| TD-05 | Backend | Processing trigger after upload | A — API completion endpoint enqueues | A |
| TD-06 | Repo-wide | Video worker runtime and deployment | A — same codebase, second entrypoint, separate Compose service | A |
| TD-07 | Backend | FFmpeg integration | A — `execFile` ffprobe/ffmpeg over presigned URL | A |
| TD-08 | Cross-layer | Unique public video identifier | B — 11-char base64url `public_id` | B |
| TD-09 | Cross-layer | Streaming and download delivery | B — presigned GET URLs, native Range/206 | B |
| TD-10 | Backend | Status lifecycle and failure handling | A — `draft/processing/ready/failed` + bounded retries | A |
| TD-11 | Backend | Access policy for stream/download | A — owner-only until Phase 04 | A |
