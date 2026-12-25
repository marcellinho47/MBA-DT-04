# CLAUDE.md

## Environment Startup Verification

**Default behavior:** starting the environment means starting **only infrastructure services** (database, mail, etc.) — **never** start the NestJS application server unless the user explicitly asks to run/serve the project (e.g., "rode o projeto", "suba o servidor", "run the app").

After starting infrastructure, always confirm the containers are up before proceeding:

```bash
docker compose ps   # all services must show status "running"
```

Then verify each infrastructure service is actually ready to accept connections — not just running:

- **PostgreSQL:** `docker compose exec db pg_isready -U streamtube` — expect `accepting connections`
- **Redis:** `docker compose exec redis redis-cli ping` — expect `PONG`
- **MinIO:** `docker compose ps minio` — expect `(healthy)` (the healthcheck probes `/minio/health/live`); `docker compose ps -a minio-init` — expect `Exited (0)` (bucket `streamtube-videos` created)
- **Video worker:** `docker compose logs video-worker` — expect `Video worker started` (the first compile on a Windows bind mount can take ~10–13 min)

`video-worker` is infrastructure for this project: it starts with `docker compose up -d` and is not the NestJS API server.

Only start the NestJS dev server (`npm run start:dev`) when the user **explicitly** asks to run the application — never as part of "start the environment".

## Development Environment

This project runs inside Docker. Always use the container for development:

```bash
# Start containers
docker compose up -d

# Install dependencies (first time only)
docker compose exec nestjs-api npm install

# Run the dev server (watch mode)
docker compose exec nestjs-api npm run start:dev
```

Services:
- `nestjs-api` — NestJS API, port `3000`
- `video-worker` — second entrypoint of the same codebase (`src/worker.ts`, `npm run start:worker:dev`), consumes the BullMQ queues; no ports. Same image and bind mount as `nestjs-api`
- `db` — PostgreSQL 17, port `5432`, database `streamtube`, user/password `streamtube`
- `mailpit` — SMTP `1025`, web UI `8025`
- `redis` — Redis 8 for BullMQ, port `6379`
- `minio` — S3-compatible storage (Chainguard image), API `9000`, console `9001`, user/password `streamtube` / `streamtube-secret`
- `minio-init` — one-shot job that creates the `streamtube-videos` bucket, then exits

All verification and teardown commands run on the **host machine**:

```bash
# Verify NestJS is running (expect 200 + "Hello World!")
curl http://localhost:3000

# Verify PostgreSQL is ready (runs inside the db container)
docker compose exec db pg_isready -U streamtube

# Check container logs
docker compose logs nestjs-api
docker compose logs db
docker compose logs video-worker

# Tear down the entire environment
docker compose down
```

## Commands

**Strict rule:** every `npm`, `npx`, `node`, `tsc`, and test command runs **inside the container**, never on the host. Running on the host causes env-var divergence (`DB_HOST` resolves to `localhost` instead of the Compose service), uses a different Node version, and produces results that do not reflect what runs in CI/prod.

### Container-only commands (always prefix with `docker compose exec nestjs-api`)

```bash
npm run start:dev                        # Dev server with hot-reload
npm run build                            # Compile to dist/
npm run start:prod                       # Run compiled build
npm run start:worker:dev                 # Video worker in watch mode (what the video-worker service runs; compiles to dist-worker/)
npm run start:worker                     # Run the compiled worker (node dist/worker)
npm run openapi:export                   # Regenerate the versioned openapi.json

npm test                                 # Unit tests
npm run test:watch                       # Unit tests in watch mode
npm run test:cov                         # Coverage report
npm run test:e2e                         # End-to-end tests (serial via maxWorkers: 1)

npx tsc --noEmit                         # Type-check (required before declaring a task done)
npm run lint                             # ESLint with auto-fix
npm run format                           # Prettier formatting
```

### Host-only commands (Docker / connectivity probes)

```bash
docker compose ps
docker compose logs nestjs-api
docker compose exec db pg_isready -U streamtube
docker compose exec redis redis-cli ping
docker compose logs video-worker
curl http://localhost:3000
```

### Test execution

Integration and e2e suites share a single test database, so they **must** run serially. This is enforced in the Jest config (`maxWorkers: 1` in `package.json` and `test/jest-e2e.json`, which Jest treats as `--runInBand`) — no extra flag needed:

```bash
docker compose exec nestjs-api npm test
docker compose exec nestjs-api npm run test:e2e
```

Parallel execution causes FK violations, deadlocks, and cross-suite contamination because suites truncate or seed shared tables concurrently. Do not override `maxWorkers` to run them in parallel.

Both configs also set `testTimeout: 30000`: integration/e2e hooks compile a Nest module and connect to real services, which exceeds Jest's 5 s default on slower hosts (e.g. Docker Desktop on Windows with bind mounts).

During active development, run only the tests related to the file being changed (`npm test -- path/to/file.spec.ts`). Before declaring a task done, run the full suite — see the global `CLAUDE.md` → "Definition of Done (Technical)".

## Long-running Processes

Commands that never exit (dev server, watch modes) must be run in background in the Bash tool — otherwise the agent blocks indefinitely waiting for the process to return.

This applies to: `start:dev`, `start:prod`, `start:worker`, `start:worker:dev`, `test:watch`, and any other persistent process.

On the Windows bind mount, the watch process inside the containers does not see host file changes. After changing worker code, run `docker compose restart video-worker` and wait for a new `Video worker started` line (`docker compose logs --since <restart time> video-worker`).

## Test Type Selection

Choose the suffix by what the test really does, not by where the code under test lives. The suffix is a contract that drives Jest config (`testRegex`, parallelism), CI steps, and reader expectations.

| Suffix                  | Purpose                                                              | DB / external I/O | Location                     |
|-------------------------|----------------------------------------------------------------------|-------------------|------------------------------|
| `*.spec.ts`             | **Unit** — pure logic, all collaborators mocked                      | Forbidden         | Next to the source file      |
| `*.integration-spec.ts` | **Integration** — exercises real DB, real repositories, real modules | Required          | Next to the source file      |
| `*.e2e-spec.ts`         | **End-to-end** — full HTTP cycle via `supertest`                     | Required          | `nestjs-project/test/`       |

A test that constructs a `TypeOrmModule.forRoot`, opens a connection, or hits the `db` service **must** be `*.integration-spec.ts`, never `*.spec.ts`. A test that boots the full Nest application and makes HTTP calls **must** be `*.e2e-spec.ts`.

Conventions for **how to write** each kind of test (mocking patterns, AAA structure, override strategies for global guards, etc.) live in `.claude/rules/nestjs-testing.md` and load when you edit a test file.

## Jest Configuration

These settings are required in `package.json` (jest config) and `test/jest-e2e.json` for the project's tests to work correctly:

- `setupFiles: ["dotenv/config"]` — without this, `.env` is not loaded inside the Jest process. `DB_HOST`, `JWT_SECRET`, etc. fall back to undefined or to the host's `localhost`, breaking container-to-container DNS.
- `setupFiles` also loads `src/test/jest-setup-env.ts`, which sets `QUEUE_PREFIX=streamtube-test` so test jobs never reach the Compose `video-worker` (which uses the default `bull` prefix).
- `testRegex: '.*\\.(spec|integration-spec)\\.ts$'` — covers both unit (`*.spec.ts`) and integration (`*.integration-spec.ts`) suffixes.

Do not add new test-file suffixes; if a new test type is needed, update the regex deliberately.

## Environment File Conventions

`.env` is parsed by both Docker Compose and `dotenv` — values containing shell-special characters (`<`, `>`, `|`, `&`, spaces) **must be quoted** or rewritten:

```dotenv
# Wrong — the unquoted angle brackets are shell redirection syntax and break parsing
MAIL_FROM=StreamTube <noreply@streamtube.local>

# Right — quote the value
MAIL_FROM="StreamTube <noreply@streamtube.local>"
```

Whenever possible, prefer storing only the bare address in `.env` and composing display names in code (e.g., in `mail.config.ts`) so the file stays shell-safe.

## Build Assets

`tsc` (and therefore `nest build`) only emits compiled `.ts` files to `dist/`. Any non-TypeScript runtime asset — Handlebars templates (`.hbs`), JSON fixtures, static config files, etc. — must be declared in `nest-cli.json` under `compilerOptions.assets` (with `watchAssets: true` for dev). Without that, the file exists in `src/` but is missing in `dist/` and runtime fails only after build.

## Architecture

NestJS with standard module structure. Source lives in `src/`, compiled output in `dist/`.

- Each domain feature gets its own module (e.g., `UsersModule`, `VideosModule`) registered in `AppModule`
- Controllers handle HTTP routing; Services hold business logic; both are scoped to their module

## Videos

Module `src/videos/` (API side) plus the worker side under `src/videos/video-processing/` and `src/videos/upload-cleanup/`, wired by `src/worker.module.ts`. Storage access goes through `src/storage/` (AWS SDK v3, two S3 clients: internal `S3_ENDPOINT` and public `S3_PUBLIC_ENDPOINT` for signing browser URLs); ffprobe/ffmpeg calls live in `src/media/`.

**Flow** (all endpoints require a bearer token and are owner-only):

1. `POST /videos/uploads` — creates a `draft` row in the caller's channel and starts an S3 multipart upload; returns `publicId`, `partSize` and one presigned `PUT` URL per part (`VIDEO_UPLOAD_URL_TTL_SECONDS`, default 6 h).
2. The client `PUT`s each part straight to storage and keeps every `ETag` — the video bytes never pass through the API.
3. `POST /videos/{publicId}/upload/complete` with `parts: [{ partNumber, etag }]` — completes the multipart upload, checks the object size against the declared `sizeBytes`, moves the video to `processing` and enqueues job `process-video` (`jobId = videoId`) on queue `video-processing`.
4. The worker reads the object through a presigned internal URL: `ffprobe` extracts duration, resolution and a whitelisted metadata `jsonb`, `ffmpeg` grabs a JPEG frame at 10 % of the duration (`videos/{id}/thumbnail.jpg`), and the video becomes `ready`. A non-video input fails at once with `NOT_A_VIDEO`; other errors retry 3 times with exponential backoff, then end as `failed` with `PROCESSING_FAILED: ...`.
5. `GET /videos/{publicId}` — status, failure reason, file data, metadata and a presigned `thumbnailUrl`.
6. `GET /videos/{publicId}/stream` and `GET /videos/{publicId}/download` — `{ url, expiresAt }` presigned `GET` on storage (`VIDEO_PLAYBACK_URL_TTL_SECONDS`, default 1 h). Storage answers `Range` with `206`; the download URL forces `Content-Disposition: attachment` with a sanitized ASCII filename. Only `ready` videos (`409 VIDEO_NOT_READY` otherwise).
- `DELETE /videos/{publicId}/upload` — cancels a `draft`: aborts the multipart upload and deletes the row (`204`).

**Status cycle:** `draft → processing → ready | failed`, persisted in `videos.status`. Every transition is a guarded `UPDATE ... WHERE status = <expected>`, so retries and concurrent requests cannot move a video backwards.

**Limits:** max `10 GiB` (`MAX_VIDEO_SIZE_BYTES`), parts of `64 MiB` (`UPLOAD_PART_SIZE_BYTES`, at most 160 parts), content types `video/mp4`, `video/quicktime`, `video/webm`, `video/x-matroska` (ffprobe in the worker is the final check).

**Abandoned uploads:** the worker registers job scheduler `cleanup-abandoned-uploads` on queue `video-cleanup` (every hour); it aborts the multipart upload and deletes drafts older than `VIDEO_DRAFT_TTL_HOURS` (default 24).

**Authorization:** a video of another user, or an unknown `publicId`, both answer `404 VIDEO_NOT_FOUND` with the same message, so ids cannot be probed. Error codes: `VIDEO_NOT_FOUND` (404), `VIDEO_NOT_IN_DRAFT` (409), `VIDEO_NOT_READY` (409), `INVALID_UPLOAD_PARTS` (400), `UPLOAD_SIZE_MISMATCH` (422).

**Environment variables:** `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET`, `REDIS_HOST`, `REDIS_PORT`, `QUEUE_PREFIX`, `VIDEO_UPLOAD_URL_TTL_SECONDS`, `VIDEO_PLAYBACK_URL_TTL_SECONDS`, `VIDEO_DRAFT_TTL_HOURS` (see `.env.example`).

**Testing rules:**
- Tests that fetch presigned URLs must set `process.env.S3_PUBLIC_ENDPOINT = 'http://minio:9000'` **before** compiling the module (`test/helpers/videos-e2e.ts` does it), because `localhost:9000` is unreachable from inside the container.
- Test media is generated at runtime with ffmpeg (`generateTestMp4` in `src/test/video-test-media.ts`); no binary fixture is versioned.
- MinIO's `ListMultipartUploads` only returns an upload when `Prefix` is the exact object key — list by `video.source_key`.
- Worker-side modules must register the whole relation graph in `TypeOrmModule.forFeature` (`Video`, `Channel`, `User`).

## Code Conventions

- **TypeScript:** `nodenext` module resolution, `ES2023` target, `strictNullChecks` on, `noImplicitAny` off
- **Decorators:** `emitDecoratorMetadata` + `experimentalDecorators` enabled — required for NestJS DI
- **Prettier:** single quotes, trailing commas everywhere
- **ESLint:** `no-explicit-any` allowed; `no-floating-promises` and `no-unsafe-argument` are warnings. In test files (`*.spec.ts`, `*.integration-spec.ts`, `*.e2e-spec.ts`), `@typescript-eslint/unbound-method` is replaced by `jest/unbound-method` (eslint-plugin-jest), which accepts mock methods passed to `expect()`

## REST Conventions

This is a RESTful API. All endpoints must follow standard REST conventions — correct HTTP methods, proper status codes, plural resource nouns, and consistent URL structure. Details are enforced via rules on controller files.
