# phase-03-videos — Progress

**Status:** in_progress
**SIs:** 2/15 completed

### SI-03.1 — Infra: dependências, namespaces de configuração, Redis e MinIO no Compose
- **Status:** completed
- **Tests:** 10/10 passing (env.validation.spec.ts); ACs checked: services healthy, minio-init exit 0 (idempotent on rerun), `redis-cli ping` → PONG, ffprobe/ffmpeg 5.1.9 in the image, Joi rejects missing `S3_ACCESS_KEY_ID`
- **Observations:**
  - **Version deviation:** installed `ioredis@^5.11.1` instead of `^6.2.0` (plan/library-refs). `typeorm@0.3.28` declares `peerOptional ioredis@^5.0.4`, so `^6` fails with ERESOLVE; BullMQ 6.9.1 accepts `ioredis >=5.0.0`. Follow-up: refresh `library-refs.md` via `/plan-resolve` so docs match the installed version.
  - The Chainguard MinIO image has `bash` but no `curl`/`wget`/`grep`: the healthcheck probes `/minio/health/live` via `/dev/tcp` with an HTTP/1.1 request (HTTP/1.0 without `Host` returns 400). The `mc` image has no shell: the alias goes through `MC_HOST_local`, so the bootstrap is the single command `mc mb --ignore-existing`.
  - `mc mb --ignore-existing` prints "Bucket created successfully" even when the bucket already exists (exit 0) — expected behavior, not an error.
  - The local `.env` (not versioned) got the new variables copied from `.env.example`.

### SI-03.2 — Serviço de armazenamento de objetos (StorageModule)
- **Status:** completed
- **Tests:** 11/11 passing (storage.service.integration-spec.ts against real MinIO, storage.module.spec.ts); tsc and lint clean
- **Observations:**
  - `headObject` returns `null` for a missing object (`NotFound`/`NoSuchKey`) instead of throwing — used by the `complete` check (SI-03.6) and by the tests.
  - Within the Docker network both clients point at `minio:9000` in the tests (public override), so the "public vs internal host" AC is checked by comparing against `S3_ENDPOINT` / `S3_PUBLIC_ENDPOINT`, not against distinct hosts.
  - Fixed two lint problems introduced in SI-03.1 while running lint for this SI: Prettier formatting in `env.validation.ts` (an LF edit inside a CRLF file) and `any` destructuring in `env.validation.spec.ts`.

### SI-03.3 — Entidade Video e migration CreateVideos
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.4 — Fila de processamento (BullMQ) e produtor de jobs
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.5 — Endpoint POST /videos/uploads (iniciar upload com pré-cadastro em rascunho)
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.6 — Endpoint POST /videos/{publicId}/upload/complete (finalizar upload e enfileirar processamento)
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.7 — Endpoint DELETE /videos/{publicId}/upload (cancelar upload)
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.8 — Worker de vídeo: segundo entrypoint, serviço no Compose e integração com FFmpeg
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.9 — Processamento automático: metadados, thumbnail e ciclo de status
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.10 — Limpeza automática de uploads abandonados
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.11 — Endpoint GET /videos/{publicId} (detalhe e acompanhamento de status)
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.12 — Endpoints GET /videos/{publicId}/stream e GET /videos/{publicId}/download
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.13 — Documentação OpenAPI dos endpoints de vídeo
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.14 — Pipeline ponta a ponta: upload → processamento → streaming
- **Status:** pending
- **Tests:** —
- **Observations:** none

### SI-03.15 — Atualizar CLAUDE.md com a seção de vídeos
- **Status:** pending
- **Tests:** —
- **Observations:** none
