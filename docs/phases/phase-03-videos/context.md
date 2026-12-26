---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-04T11:07:38-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-24T09:53:38-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-04T11:07:38-03:00"
  docs/phases/phase-01-configuracao-base/context.md: "2026-12-04T11:07:38-03:00"
  docs/phases/phase-02-auth/context.md: "2026-12-04T11:07:38-03:00"
  docs/phases/phase-02-auth-frontend/context.md: "2026-12-04T11:07:38-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-04T11:07:37-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Capabilities** (literal, `docs/project-plan.md`):

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** _Not specified._
**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.
**Affected subprojects:** _None explicitly named in the phase body._
**Deferred subprojects:** _None._
**Sequencing notes:** "> Depende de: Fase 01, Fase 02"

**Neighbors (for boundary detection only):**

- **Phase 02:** Fase 02 — Cadastro, Login e Gerenciamento de Conta (Depende de: Fase 01). "Fluxo completo de criação de conta, confirmação por e-mail, login, logout e recuperação de senha."
- **Phase 04:** Fase 04 — Gerenciamento de Vídeos e Canal (Depende de: Fase 02, Fase 03). "Edição das informações do vídeo, fluxo de rascunho e publicação, painel de administração do canal e página pública."

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | phase | Backend | Background Job Queue Technology | decided | A (BullMQ on Redis) | bullmq, @nestjs/bullmq, ioredis |
| phase-03-videos/TD-02 | phase | Repo-wide | Local Object Storage Image | decided | A (Chainguard MinIO) | — |
| phase-03-videos/TD-03 | phase | Backend | Storage Access Model (buckets, keys, endpoints) | decided | A (One private bucket, per-video key prefix, presigned access only, two endpoints) | @aws-sdk/client-s3 |
| phase-03-videos/TD-04 | phase | Cross-layer | 10GB Upload Protocol | decided | A (Presigned S3 multipart upload, client → storage directly) | @aws-sdk/client-s3, @aws-sdk/s3-request-presigner |
|     └─ Last revision: 2026-12-24 — `UploadPart` presigned URL TTL = 6h, configurable via env (Joi-validated) | | | | | | |
| phase-03-videos/TD-05 | phase | Backend | Processing Trigger After Upload | decided | A (API completion endpoint enqueues) | — |
| phase-03-videos/TD-06 | phase | Repo-wide | Video Worker Runtime and Deployment | decided | A (Same codebase, second entrypoint, separate Compose service, shared image with FFmpeg) | — |
| phase-03-videos/TD-07 | phase | Backend | FFmpeg Integration for Metadata and Thumbnail | decided | A (`execFile` on ffprobe/ffmpeg, reading the object via presigned GET URL) | — |
|     └─ Last revision: 2026-12-24 — Persisted metadata: typed columns for duration, width, height, size in bytes… | | | | | | |
| phase-03-videos/TD-08 | phase | Cross-layer | Unique Public Video Identifier (URL) | decided | B (Separate 11-char base64url `public_id`) | — |
| phase-03-videos/TD-09 | phase | Cross-layer | Streaming and Download Delivery | decided | B (Presigned GET URLs; storage serves Range/206 natively) | @aws-sdk/s3-request-presigner |
|     └─ Last revision: 2026-12-24 — Stream and download presigned URL TTL = 1h, configurable via env (Joi-validated) | | | | | | |
| phase-03-videos/TD-10 | phase | Backend | Video Status Lifecycle and Failure Handling | decided | A (Single status enum `draft \| processing \| ready \| failed` + bounded retries) | — |
|     └─ Last revision: 2026-12-24 — Transitions added: rejected `complete` → `failed` (with reason); cancelled… | | | | | | |
| phase-03-videos/TD-11 | phase | Backend | Access Policy for Stream and Download in Phase 03 | decided | A (Owner-only until Phase 04 publishes) | — |

_Source files:_

- phase-03-videos — `docs/decisions/technical-decisions-phase-03-videos.md` (scope_type: phase)

## Capability Coverage

| Capability (from project-plan.md) | Covered by |
|-----------------------------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-02, phase-03-videos/TD-03 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01, phase-03-videos/TD-06 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-04 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-04, phase-03-videos/TD-10 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-05, phase-03-videos/TD-06, phase-03-videos/TD-07, phase-03-videos/TD-10 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-06, phase-03-videos/TD-07, phase-03-videos/TD-10 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-08 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-09, phase-03-videos/TD-11 |
| Download do vídeo pelo usuário | phase-03-videos/TD-09, phase-03-videos/TD-11 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** it is the only option that gives a first-class NestJS integration *and* a real, separate queue container as drawn in `docs/diagrams/software-arch.mermaid`, with retries/backoff/stalled recovery built in; the cost is one Redis service in Compose. Option B is a credible alternative if avoiding a new service is preferred, at the price of running on a backend released five months ago.
**Libraries:** bullmq, @nestjs/bullmq, ioredis

### phase-03-videos/TD-02

**Recommendation:** keeps MinIO exactly as the project plan and challenge describe, with a maintained build that works today; the `:latest`-only drawback is acceptable for a local dev image and is mitigated by recording the observed release in `library-refs.md`. Production remains AWS S3, unaffected by this choice.
**Libraries:** —

### phase-03-videos/TD-03

**Recommendation:** keeps draft content private (Phase 03 has no publish flow yet), requires no bucket policies and is the only model consistent with direct-to-storage upload (TD-04) and presigned delivery (TD-09). The bucket is created by a one-shot `minio-client` Compose service. Note for the Docker Networking rule: `S3_PUBLIC_ENDPOINT` is not a service-to-service host — it is only written into URLs returned to browsers; all server-side calls use `S3_ENDPOINT=http://minio:9000`.
**Libraries:** @aws-sdk/client-s3

### phase-03-videos/TD-04

**Recommendation:** the only option where the API never carries video bytes while still working on AWS S3 for 10GB. Parameters to fix in planning: max size 10 GiB (10 737 418 240 bytes) validated at initiate and re-checked via `HeadObject` at completion; part size 64 MiB (10 GiB → 160 parts); presigned URL TTL bounded; incomplete uploads aborted on cancel/expiry. Depends on TD-03.
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

**Revisions:**
- 2026-12-24 — Initiate (`POST /videos/uploads`) requires a client-provided `title` (1–100 chars); Phase 04 makes it editable. Rationale: resolves AMB-1 — the draft row needs a title before Phase 04 editing exists.
- 2026-12-24 — Initiate accepts only `video/mp4`, `video/quicktime`, `video/webm` and `video/x-matroska` (declared content type); `ffprobe` in the worker is the final check and a non-video ends in `failed`. Rationale: resolves AMB-2 — early rejection of non-video files with the worker as the source of truth.
- 2026-12-24 — Cancel endpoint aborts the multipart upload and deletes the draft row; a rejected `complete` (size mismatch with the declared size or above 10 GiB via `HeadObject`) aborts/deletes the object and marks the video `failed` with the reason; a repeatable BullMQ cleanup job aborts multipart uploads and deletes drafts left in `draft` for more than 24h. Rationale: resolves AMB-3 — defines cancel, rejection and abandonment outcomes.
- 2026-12-24 — `UploadPart` presigned URL TTL = 6h, configurable via env (Joi-validated). Rationale: resolves AMB-4 — covers 64 MiB parts on slow connections.

### phase-03-videos/TD-05

**Recommendation:** with TD-04 the API already performs `CompleteMultipartUpload`, so it is the natural, storage-agnostic point to enqueue; it keeps the flow identical between MinIO and S3.
**Libraries:** —

### phase-03-videos/TD-06

**Recommendation:** gives the diagram's separate worker container while reusing the existing NestJS/TypeORM foundation and keeping a single DoD pipeline; the worker writes status/metadata directly to the DB, as the diagram states ("updates DB and storage").
**Libraries:** —

### phase-03-videos/TD-07

**Recommendation:** no deprecated dependency and no 10GB temp copy; Option C remains the fallback for files FFmpeg cannot seek over HTTP. Thumbnail frame at ~10% of duration (clamped for very short videos), JPEG, stored at `videos/{videoId}/thumbnail.jpg` (TD-03).
**Libraries:** —

**Revisions:**
- 2026-12-24 — Persisted metadata: typed columns for duration, width, height, size in bytes and content type, plus a `jsonb` column with the summarized `ffprobe` output (format and streams: codecs, bitrate, container). Rationale: resolves AMB-5 — typed columns for queryable fields, jsonb for the rest.

### phase-03-videos/TD-08

**Recommendation:** short, non-enumerable URLs with uniqueness enforced by a DB unique index, without adding a dependency; keeps the internal UUID PK pattern used by `users`/`channels`.
**Libraries:** —

### phase-03-videos/TD-09

**Recommendation:** satisfies "no full download" through native Range support in storage while keeping the API out of the byte path; returning JSON (instead of a 302) keeps it compatible with the Bearer-token auth from Phase 02. HLS is a candidate for a future phase, not this one.
**Libraries:** @aws-sdk/s3-request-presigner

**Revisions:**
- 2026-12-24 — Stream and download presigned URL TTL = 1h, configurable via env (Joi-validated). Rationale: resolves AMB-4 — covers one playback session.

### phase-03-videos/TD-10

**Recommendation:** matches the required lifecycle one-to-one, keeps a single source of truth in the DB, and leaves publication state to Phase 04 as its own field.
**Libraries:** —

**Revisions:**
- 2026-12-24 — Transitions added: rejected `complete` → `failed` (with reason); cancelled drafts and drafts abandoned for more than 24h are deleted (not a status). Rationale: resolves AMB-3 — keeps the enum `draft | processing | ready | failed` unchanged.

### phase-03-videos/TD-11

**Recommendation:** keeps the draft semantics coherent with Phase 04 while fully delivering the Phase 03 capabilities (streaming and download for the uploading user).
**Libraries:** —

## Inherited Decisions Detail

### phase-01-configuracao-base/TD-01

**Recommendation:** Option A (@nestjs/config) — Official, core-team-maintained, guaranteed NestJS 11 compatibility. The `registerAs()` factory pattern solves the TypeORM CLI sharing problem: the factory function can be imported as a plain function by `data-source.ts` while also serving as a DI injection token inside NestJS. Building a custom module recreates solved functionality; third-party packages carry maintenance risk.
**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Option A (Joi) — First-class integration with `@nestjs/config` via `validationSchema`, requiring zero custom wiring. Handles string-to-number coercion natively. Using a different tool for env validation vs. request validation is reasonable — env config is validated once at startup, DTOs are validated per-request. Zod is elegant but adds a third validation paradigm to the project.
**Libraries:** `joi@^17.x`

### phase-01-configuracao-base/TD-03

**Recommendation:** Option B (Namespaced/grouped with registerAs) — The project roadmap explicitly calls for auth, email, and storage in upcoming phases. Namespaced configs provide clear file boundaries per domain, typed injection via `ConfigType<typeof databaseConfig>`, and natural scalability. The `registerAs()` factory is dual-purpose: DI token inside NestJS and plain importable function for `data-source.ts`. Initial files for Phase 01: `src/config/database.config.ts`, `src/config/app.config.ts`.
**Libraries:** —

### phase-01-configuracao-base/TD-04

**Recommendation:** Option A (Shared registerAs factory) — Natural outcome of choosing `@nestjs/config` with `registerAs`. The factory is already callable by design. `data-source.ts` imports it, calls `dotenv.config()`, then calls the factory. Zero duplication, minimal code, no extra abstraction.
**Libraries:** `dotenv` (transitive via `@nestjs/config`)

### phase-02-auth/TD-01

**Recommendation:** Argon2id — For a greenfield project in 2026, Argon2id is the OWASP-recommended choice. The native build dependency is a one-time Docker setup cost. The project has no legacy constraints favoring bcrypt. OWASP minimum: 19MiB memory, 2 iterations.
**Libraries:** `argon2@^0.41.x`

### phase-02-auth/TD-02

**Recommendation:** Option A (@nestjs/passport) — The project plan includes only email/password auth for now, but the plugin architecture costs little and future phases may add social login. Aligns with official NestJS docs, making onboarding and maintenance easier.
**Note:** Decision deliberately diverged from the Recommendation during implementation — custom guards were preferred over `@nestjs/passport` to keep the dependency surface smaller; social login is not on the near-term roadmap, so the plugin-architecture benefit did not justify the extra abstraction layer.
**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-03

**Recommendation:** Option A (Refresh Token Rotation) — Provides the strongest security model with automatic theft detection. The DB write overhead is acceptable for a video platform (auth refresh is infrequent vs. video operations). PostgreSQL is already in the stack, so no new infrastructure needed. Race conditions can be mitigated with a short grace period for the old token.
**Libraries:** —

### phase-02-auth/TD-04

**Recommendation:** Option B (Random Opaque Tokens in DB) — Revocability is important: when a user requests a new password reset, previous tokens should be invalidated. The DB table is trivial to implement, and the tokens table can also serve future needs (e.g., API keys). Keeps email tokens decoupled from the JWT auth system.
**Libraries:** —

### phase-02-auth/TD-05

**Recommendation:** Option A (@nestjs-modules/mailer) — Best NestJS integration with minimal boilerplate. Supports SMTP (matching the architecture diagram), works with MailHog/Mailpit for local development without external dependencies, and scales to any SMTP provider in production. Template engine support (Handlebars) simplifies email formatting. No vendor lock-in.
**Libraries:** `@nestjs-modules/mailer@^2.x`, `handlebars@^4.x`

### phase-02-auth/TD-06

**Recommendation:** Option A (class-validator + class-transformer) — This is a backend-only project (no shared schemas with frontend), so Zod's single-source-of-truth advantage is less impactful. class-validator is the documented NestJS approach, and the project already uses decorators extensively (TypeORM entities, NestJS DI). Fewer integration surprises with NestJS 11.
**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** Option A (Custom Domain Exception Filter) — Provides machine-readable error codes that the Next.js frontend can switch on, without the overhead of RFC 9457's URI-based type system. The project is single-consumer (first-party frontend), so a simple `{ statusCode, error, message }` format with domain codes balances clarity and simplicity. The custom filter cost is low — two small files.
**Libraries:** —

### phase-02-auth/TD-08

**Recommendation:** Option A (@nestjs/throttler) — Native NestJS integration is decisive: the guard system allows scoping rate limiting to `AuthModule` only via module-level `APP_GUARD`, with `@SkipThrottle()` for exemptions. The project is single-instance with no distributed requirements, so in-memory storage is sufficient. Using express-rate-limit would bypass NestJS's DI and guard lifecycle for no clear benefit.
**Libraries:** `@nestjs/throttler@^6.x`

### phase-02-auth/TD-09

**Recommendation:** Option B (Opaque) — Since DB lookup is mandatory (TD-03), JWT signature adds no security value. Opaque tokens are shorter, leak no data, and are simpler to generate.
**Note:** Decision deliberately diverged from the Recommendation — JWT was kept to reuse the access-token signing/verification infrastructure (`@nestjs/jwt`), trading token size and base64-readability for a single token format across the codebase.
**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-10

**Recommendation:** Option A — The platform is a video sharing service with URL-based channel handles. A strict `[a-z0-9_]` allowlist is the simplest and most portable choice: no extra dependencies, no edge cases around hyphen positioning, and the `user_<random>` fallback provides a valid handle even for extreme email prefixes. Hyphens can always be added in a future iteration if user feedback justifies it.
**Libraries:** —

### phase-02-auth-frontend/TD-01

**Recommendation:** Three reasons. (1) **Architectural fit.** The strict-BFF model in `next-frontend-config-base/TD-03` already nominates the Route Handler as the only NestJS caller; cookie-based sessions are the natural match, and Auth.js's framework adds layers between the BFF and the cookie that buy nothing because the backend is the auth authority. (2) **Smaller blast radius.** A ~50-LOC session helper is grep-friendly, debuggable, and test-friendly via the existing MSW+BFF integration test pattern. (3) **Compatibility with Next.js 16 / React 19.** Built-in `next/headers` `cookies()` is the canonical primitive both runtimes already use. Option C is rejected as unsafe (`localStorage` for refresh tokens) and architecturally regressive.
**Libraries:** —

### phase-02-auth-frontend/TD-02

**Recommendation:** Three reasons. (1) **Defense in depth on the cookie content** — `httpOnly` blocks JS, encryption blocks accidental log/proxy inspection. (2) **Single cookie to manage** simplifies logout. (3) **Room to carry minimal user metadata** (`userId`, `email`, `channelSlug`) lets `app/layout.tsx` RSC render the authenticated chrome without a per-render `/auth/me` round-trip. Option A is a viable downgrade; Option C is rejected.
**Libraries:** iron-session

### phase-02-auth-frontend/TD-03

**Recommendation:** The single-flight detail is non-trivial and goes in the helper from day one — tested by MSW with a "two concurrent intercepted upstream calls; one refresh expected" assertion. Option B's client-driven pattern is rejected because it doesn't replace Option A. Option C's pre-emptive timer is rejected because the failure modes (multiple tabs, sleep/wake) outweigh the latency saving.
**Libraries:** —

### phase-02-auth-frontend/TD-04

**Recommendation:** Three reasons. (1) **Decoupled from TD-05**. (2) **Aligned with shadcn's canonical form primitive** (`npx shadcn@latest add form` produces react-hook-form wrappers). (3) **Zod-first developer ergonomics match the rest of the FE foundation**. Option B is rejected for impedance with shadcn's primitive; Option C for per-field boilerplate.
**Libraries:** react-hook-form, @hookform/resolvers

### phase-02-auth-frontend/TD-05

**Recommendation:** Three reasons. (1) **Strict-BFF alignment** — every mutation visible under `app/api/**`. (2) **Test scaffold already exists**. (3) **Single mutation surface** — Phase 02 sets the precedent for Phases 03–07. Option B fragments the BFF surface; A is the safer default.
**Libraries:** —

### phase-02-auth-frontend/TD-06

**Recommendation:** Two reinforcing reasons. (1) **No first-render flicker, no round-trip** — the session is delivered in the same response as the page HTML. (2) **No new BFF endpoint** — the cookie is the source of truth. Option B is rejected for the double-read-and-flicker; Option C is dominated by Option B.
**Libraries:** —

### phase-02-auth-frontend/TD-07

**Recommendation:** Three reasons. (1) **First-paint-correct**. (2) **Single integration pattern across both flows** — "RSC owns the token, Client Component owns the input". (3) **Email-prefetch behavior** is solved at the backend's idempotent-confirmation level. Option B adds redirects for no clean gain; Option C is dominated.
**Libraries:** —

### openapi-docs-nestjs/TD-01

**Recommendation:** **Option A (`@nestjs/swagger`)** — é a única opção que preserva as decisões anteriores (`class-validator` em TD-06 de phase-02-auth) sem re-platform; o CLI plugin com `classValidatorShim: true` aproveita os decoradores `class-validator` existentes para inferir schemas, mantendo o boilerplate baixo. Nestia tem mérito técnico real mas o custo de migração do stack de validação inviabiliza-a sem uma decisão upstream de supersede de TD-06. Manual authoring é descartado.
**Libraries:** @nestjs/swagger
**Revisions:**
- 2026-05-12 — Esclarece que o CLI plugin (`classValidatorShim: true`) cobre apenas inferência de schemas de DTOs a partir de `class-validator`; documentação de operações, respostas tipadas por status code, contratos de erro (alinhados ao envelope de phase-02-auth/TD-07) e exemplos exigem decoradores explícitos (`@ApiOperation`, `@ApiResponse`, `@ApiBody`, `@ApiParam`, `@ApiQuery`, `@ApiExtraModels`). _Rationale:_ openapi.json gerado pelo bootstrap atual está genérico — sem detalhes de parâmetros, schemas de retorno por status, nem contratos de erro — porque a base instalada se apoiou só na introspecção automática. Esta revisão fixa que enriquecimento via decoradores explícitos faz parte da Option A escolhida, não é trabalho fora do escopo do TD.

### openapi-docs-nestjs/TD-02

**Recommendation:** **Option C (Ambos)** — o custo marginal sobre Option A é apenas um npm script (~15 linhas) e o benefício é uma fundação correta para futura integração FE (codegen offline) sem perder a UI interativa que dev/QA usam. Option B sozinho pune a experiência de desenvolvimento em dev/local; Option A sozinho compromete o pipeline de codegen futuro. Combinar é dominante.
**Libraries:** —

### openapi-docs-nestjs/TD-03

**Recommendation:** **Option B (Apenas em dev/staging)** — alinha com a postura defensiva já estabelecida em phase 02 e não compromete consumidores legítimos (o `openapi.json` commitado em TD-02 cumpre o papel de "spec consultável fora da UI"). Re-abrir como Option A ou C é trivial no futuro se um caso de uso de API pública aparecer.
**Libraries:** —

## Inherited Conventions

- Backend config uses `@nestjs/config` with namespaced `registerAs(name, () => ({...}))` factories — one file per domain in `src/config/`. _(from phase 02)_
- Env variables are validated by a Joi schema in `src/config/env.validation.ts`, passed to `ConfigModule.forRoot({ validationSchema, validationOptions: { allowUnknown: true, abortEarly: false } })`. _(from phase 02)_
- Config is injected into modules via `ConfigType<typeof xxxConfig>` and `@Inject(xxxConfig.KEY)`; the same factory is importable as a plain function for non-DI contexts (e.g., TypeORM CLI). _(from phase 02)_
- `data-source.ts` loads `.env` via `import 'dotenv/config'` at the top, then imports `databaseConfig` and calls it as a plain function. _(from phase 02)_
- Database connection parameters (host, port, etc.) are sourced from a single `databaseConfig` factory — never duplicated between `AppModule` and `data-source.ts`. _(from phase 02)_
- `TypeOrmModule.forRootAsync` is used (not `forRoot`), with `imports: [ConfigModule]`, `inject: [databaseConfig.KEY]`, `useFactory` returning options including `autoLoadEntities: true`, `synchronize: false`. _(from phase 02)_

## Inherited Deferred Capabilities

| Capability | Status | Origin phase | Rationale |
|-----------|--------|--------------|-----------|
| Telas de frontend | deferred | phase-01-configuracao-base | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| Telas de cadastro, login, confirmação de conta e recuperação de senha | deferred | phase-02-auth | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| "Confirmação de conta via e-mail com link de ativação" | deferred | phase-02-auth-frontend | deferred_to_next_phase — UI landing screen de-scoped 2026-05-14; FE confirmation flow (TD-07) picked up by a future phase. BE side unchanged in `phase-02-auth`. |
| "Logout" | deferred | phase-02-auth-frontend | deferred_to_next_phase — logout button lives inside authenticated chrome (typically Phase 04). Phase 02 still implements POST `/api/auth/logout` (BFF route handler + `session.destroy()`) so the contract is ready when the chrome lands. |
| "Recuperação de senha (destination screen / set-new-password)" | deferred | phase-02-auth-frontend | deferred_to_next_phase — `/forgot-password` ships this phase sending the e-mail; the reset-password destination screen is absent from Figma → link destination remains a 404 until a later phase delivers the screen via `/screen-inventory` extension run. Documented as a known gap. |
| "Telas de cadastro, login, confirmação de conta e recuperação de senha" | deferred | phase-02-auth-frontend | the umbrella bullet's full coverage requires the confirmação and reset-password destination screens; both are deferred. The 3 ship-this-phase telas (signup, login, forgot-password) are inventoried and covered by their own verbs; the umbrella bullet itself is deferred to the phase that lands the missing screens. |

## Non-UI / Deferred Capabilities

_None._

## Testing Requirements

### nestjs-project

_(from `testing-guide-nestjs-project` § 3 — Feature Implementation Checklist)_

| Artifact type | Required layers |
|---------------|-----------------|
| Entity (`*.entity.ts`) | Integration: constraints, defaults, `select: false` |
| Service with branching + DB | Unit: branch logic (mock repo) + Integration: DB contract |
| Service with DB only (no branching) | Integration: DB contract |
| Service with configured lib (JWT, cache) | Unit: real lib with test config |
| Service with side-effect dep (email, storage) | Integration: real capture service (Mailpit) or local adapter |
| Module with configured imports | Unit: compilation test |
| Controller | E2E only — do NOT write unit tests |
| DTO | E2E: one validation wiring test per endpoint |
| Guard (delegates to service for business logic) | E2E + Unit if complex internal logic |
| Guard (simple, delegates to Passport) | E2E only |
| Strategy (Passport) | E2E via guard |
| Pipe (custom transformation/validation) | Unit |
| Interceptor (response transform, logging) | Unit and/or E2E |
| Exception Filter | Unit + E2E |
| Middleware | E2E |
