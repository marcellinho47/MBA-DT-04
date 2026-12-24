---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-24T09:55:52-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-24T09:55:40-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-24T09:53:38-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-04T11:07:38-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Deliver the video upload and processing foundation — object storage and a background processing queue, direct-to-storage upload of files up to 10GB with automatic draft pre-registration, automatic extraction of duration/metadata and thumbnail generation, a unique URL per video, and streaming and download — so that upload de até 10GB, processamento automático, streaming e URLs únicas work end to end.

---

## Step Implementations

### SI-03.1 — Infra: dependências, namespaces de configuração, Redis e MinIO no Compose

**Description:** Instala as bibliotecas da fase, cria os namespaces de configuração `storage`, `redis` e `videos` seguindo o padrão `registerAs` + Joi herdado, adiciona FFmpeg à imagem e sobe Redis, MinIO e o bootstrap do bucket no Docker Compose — a fundação de armazenamento e fila sobre a qual todos os SIs seguintes rodam.

**Technical actions:**

1. Instalar em `nestjs-project` as dependências de produção `bullmq@^6.9.1`, `@nestjs/bullmq@^12.1.0`, `ioredis@^6.2.0` (peer opcional do BullMQ 6, instalação explícita obrigatória), `@aws-sdk/client-s3@^3.1197.0` e `@aws-sdk/s3-request-presigner@^3.1197.0` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-03`, `phase-03-videos/TD-04`, `phase-03-videos/TD-09`)
2. Criar `src/config/storage.config.ts` (`registerAs('storage')`: `S3_ENDPOINT` default `http://minio:9000`, `S3_PUBLIC_ENDPOINT` default `http://localhost:9000`, `S3_REGION` default `us-east-1`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET` default `streamtube-videos`), `src/config/redis.config.ts` (`registerAs('redis')`: `REDIS_HOST` default `redis`, `REDIS_PORT` default `6379`) e `src/config/videos.config.ts` (`registerAs('videos')`: `VIDEO_UPLOAD_URL_TTL_SECONDS` default `21600`, `VIDEO_PLAYBACK_URL_TTL_SECONDS` default `3600`, `VIDEO_DRAFT_TTL_HOURS` default `24`); carregá-los em `ConfigModule.forRoot({ load })` do `AppModule` (per `phase-01-configuracao-base/TD-03`, `phase-03-videos/TD-04` e `phase-03-videos/TD-09` revisions)
3. Estender `src/config/env.validation.ts` com as novas variáveis (`S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY` obrigatórias; `S3_ENDPOINT`/`S3_PUBLIC_ENDPOINT` `uri()`; TTLs `integer().positive()`) e atualizar `.env.example` com valores compatíveis com o Compose — hosts pelo nome do serviço (`minio`, `redis`); `S3_PUBLIC_ENDPOINT` é a única exceção documentada porque só entra em URLs devolvidas ao navegador (per `phase-01-configuracao-base/TD-02`, `phase-03-videos/TD-03`)
4. Adicionar `ffmpeg` ao `apt-get install` do `Dockerfile.dev` (imagem compartilhada por API e worker) (per `phase-03-videos/TD-06`, `phase-03-videos/TD-07`)
5. Adicionar ao `compose.yaml` os serviços `redis` (`redis:8-alpine`, healthcheck `redis-cli ping`), `minio` (`cgr.dev/chainguard/minio:latest`, `server /data --console-address :9001`, portas `9000`/`9001`, `MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD`, volume nomeado, healthcheck) e `minio-init` (`cgr.dev/chainguard/minio-client:latest`, one-shot: `mc alias set` + `mc mb --ignore-existing` do bucket); `nestjs-api` passa a depender de `redis` (healthy) e `minio-init` (`service_completed_successfully`) (per `phase-03-videos/TD-01`, `phase-03-videos/TD-02`, `phase-03-videos/TD-03`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `envValidationSchema` | Unit: novas variáveis obrigatórias rejeitadas quando ausentes; defaults aplicados; TTL não positivo rejeitado | `src/config/env.validation.spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- `docker compose up -d` deixa `db`, `redis` e `minio` em `running`/`healthy` e `minio-init` termina com exit code 0
- `docker compose exec redis redis-cli ping` responde `PONG`
- O bucket `streamtube-videos` existe no MinIO após o bootstrap, e um segundo `docker compose up -d` não falha por bucket já existente
- `docker compose exec nestjs-api ffprobe -version` e `ffmpeg -version` respondem com sucesso dentro do container
- Iniciar a aplicação sem `S3_ACCESS_KEY_ID` falha no bootstrap com erro de validação Joi

---

### SI-03.2 — Serviço de armazenamento de objetos (StorageModule)

**Description:** Encapsula todo o acesso ao object storage num `StorageService` reutilizável por API e worker — multipart, verificação de tamanho, URLs pré-assinadas e escrita/remoção de objetos —, de modo que nenhum outro módulo fale com o SDK S3 diretamente.

**Technical actions:**

1. Criar `src/storage/storage.module.ts` com dois providers de `S3Client` (`forcePathStyle: true`, `requestChecksumCalculation: 'WHEN_REQUIRED'`, `responseChecksumValidation: 'WHEN_REQUIRED'`): o interno em `S3_ENDPOINT` para chamadas server-side e o público em `S3_PUBLIC_ENDPOINT` usado **apenas** para assinar URLs devolvidas ao cliente; exportar `StorageService` (per `phase-03-videos/TD-03`)
2. Criar `src/storage/storage.service.ts` com `createMultipartUpload(key, contentType)`, `presignUploadParts(key, uploadId, partCount, ttlSeconds)`, `completeMultipartUpload(key, uploadId, parts)`, `abortMultipartUpload(key, uploadId)` (ignora `NoSuchUpload`) e `headObject(key)` → `{ sizeBytes, contentType }` (per `phase-03-videos/TD-04`)
3. Adicionar `presignGetUrl(key, ttlSeconds, { downloadFilename? })` (cliente público; `ResponseContentDisposition: attachment; filename="..."` quando `downloadFilename` é informado), `presignInternalGetUrl(key, ttlSeconds)` (cliente interno, consumido pelo FFmpeg no worker), `putObject(key, body, contentType)` e `deleteObject(key)` (per `phase-03-videos/TD-07`, `phase-03-videos/TD-09`)
4. Criar `src/storage/storage.errors.ts` com o mapeamento dos erros de multipart do SDK (`InvalidPart`, `InvalidPartOrder`, `EntityTooSmall`, `NoSuchUpload`) para um `StorageMultipartRejectedError` próprio, para que serviços de domínio não dependam de tipos do SDK

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageService` | Integration: MinIO real — multipart iniciado, parte enviada via URL pré-assinada, `complete` + `headObject` com tamanho correto, `abort` idempotente, GET pré-assinado com `Range: bytes=0-9` retorna `206`, download com `Content-Disposition: attachment`, parts inválidas → `StorageMultipartRejectedError` | `src/storage/storage.service.integration-spec.ts` |
| `StorageModule` | Unit: compilação do módulo com `ConfigModule` e os namespaces reais | `src/storage/storage.module.spec.ts` |

O teste de integração roda dentro do container com `S3_PUBLIC_ENDPOINT=http://minio:9000` (override no próprio arquivo antes de compilar o módulo), porque a assinatura inclui o host e `localhost` não alcança o MinIO de dentro da rede Docker.

**Dependencies:** SI-03.1 — dependências AWS SDK, namespace `storage` e MinIO no Compose

**Acceptance criteria:**

- Um objeto montado por `CompleteMultipartUpload` a partir de partes enviadas por `PUT` nas URLs pré-assinadas fica disponível no bucket com o tamanho exato enviado
- Um `GET` na URL pré-assinada de leitura com header `Range: bytes=0-9` retorna `206 Partial Content` com 10 bytes
- A URL de download responde com `Content-Disposition: attachment; filename="<nome>"`
- URLs devolvidas ao cliente usam o host de `S3_PUBLIC_ENDPOINT`; chamadas server-side usam `S3_ENDPOINT`
- Abortar um multipart já abortado ou inexistente não lança erro

---

### SI-03.3 — Entidade Video e migration CreateVideos

**Description:** Cria a tabela `videos` vinculada ao canal, com o enum de status, o `public_id` único e as colunas de metadados, e o `VideosModule` que é dono da entidade — a base persistente do ciclo `draft → processing → ready | failed`.

**Technical actions:**

1. Criar `src/videos/entities/video.entity.ts` com todas as colunas de `### Data Model → Video` (`public_id` unique, `status` enum `video_status` default `draft`, `size_bytes` bigint com transformer para `number`, `metadata` jsonb, `channel_id` FK `ON DELETE CASCADE`) e o enum `VideoStatus` em `src/videos/video-status.enum.ts` (per `phase-03-videos/TD-07` revision, `phase-03-videos/TD-08`, `phase-03-videos/TD-10`)
2. Adicionar o lado inverso `@OneToMany(() => Video, (video) => video.channel)` em `src/channels/entities/channel.entity.ts`
3. Criar a migration `src/database/migrations/<timestamp>-CreateVideos.ts` — enum type, tabela, FK, check de `size_bytes`, unique em `public_id`, índice em `channel_id`, índice composto `(status, created_at)`; `down` remove a tabela e depois o enum
4. Criar `src/videos/videos.module.ts` com `TypeOrmModule.forFeature([Video])` e registrá-lo no `AppModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: default `status = draft`, unique de `public_id`, FK para `channels`, cascade ao remover o canal, check de `size_bytes` (> 10 GiB rejeitado), round-trip de `size_bytes` como `number` e de `metadata` jsonb | `src/videos/entities/video.entity.integration-spec.ts` |
| Migrations | Integration: `CreateVideos` aplica e reverte (tabela e enum `video_status` removidos no `down`) | `src/database/migrations.integration-spec.ts` |
| `VideosModule` | Unit: compilação do módulo | `src/videos/videos.module.spec.ts` |

**Dependencies:** SI-03.1 — ambiente Compose atualizado

**Acceptance criteria:**

- `npm run migration:run` cria a tabela `videos` e o tipo `video_status`; `npm run migration:revert` remove ambos
- Inserir um vídeo sem `status` persiste `draft`
- Inserir dois vídeos com o mesmo `public_id` viola a constraint unique
- Inserir um vídeo com `channel_id` inexistente viola a FK; remover o canal remove seus vídeos
- Inserir `size_bytes = 10737418241` é rejeitado pelo check constraint

---

### SI-03.4 — Fila de processamento (BullMQ) e produtor de jobs

**Description:** Configura a conexão BullMQ com o Redis do Compose, registra as filas `video-processing` e `video-cleanup` e cria o produtor `VideoProcessingQueue`, que é o único ponto da API que publica jobs de processamento.

**Technical actions:**

1. Criar `src/queue/queue.module.ts` com `BullModule.forRootAsync({ inject: [redisConfig.KEY], useFactory: (cfg) => ({ connection: { host: cfg.host, port: cfg.port } }) })` (per `phase-03-videos/TD-01`, `phase-01-configuracao-base/TD-03`)
2. Criar `src/queue/queue.constants.ts` com os nomes `VIDEO_PROCESSING_QUEUE = 'video-processing'`, `PROCESS_VIDEO_JOB = 'process-video'`, `VIDEO_CLEANUP_QUEUE = 'video-cleanup'`, `CLEANUP_ABANDONED_UPLOADS_JOB = 'cleanup-abandoned-uploads'` e o tipo do payload `{ videoId: string }` (per `### Events/Messages`)
3. Registrar `video-processing` com `BullModule.registerQueue({ name, defaultJobOptions: { attempts: 3, backoff: { type: 'exponential', delay: 5000 }, removeOnComplete: { age: 86400 }, removeOnFail: { age: 604800 } } })` num `src/videos/video-processing/video-processing-queue.module.ts` (per `phase-03-videos/TD-10`)
4. Criar `src/videos/video-processing/video-processing.queue.ts` (`VideoProcessingQueue.enqueue(videoId)` → `queue.add(PROCESS_VIDEO_JOB, { videoId }, { jobId: videoId })`, enfileiramento repetido ignorado pelo `jobId`) e exportá-lo (per `phase-03-videos/TD-05`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingQueue` | Integration: Redis real — `enqueue` cria o job `process-video` com payload `{ videoId }`, `attempts: 3` e backoff exponencial; segundo `enqueue` com o mesmo `videoId` não cria job duplicado | `src/videos/video-processing/video-processing.queue.integration-spec.ts` |
| `QueueModule` + `VideoProcessingQueueModule` | Unit: compilação com `ConfigModule` e conexão configurada | `src/queue/queue.module.spec.ts` |

**Dependencies:** SI-03.1 — BullMQ instalado, namespace `redis` e serviço `redis` no Compose

**Acceptance criteria:**

- `enqueue(videoId)` deixa na fila `video-processing` exatamente um job `process-video` com `jobId = videoId` e payload `{ videoId }`
- Chamar `enqueue` duas vezes para o mesmo vídeo mantém um único job na fila
- O job criado carrega `attempts: 3` e backoff `exponential` com `delay: 5000`
- A conexão aponta para o host `redis` (nome do serviço Compose), nunca `localhost`

---

### SI-03.5 — Endpoint POST /videos/uploads (iniciar upload com pré-cadastro em rascunho)

**Route:** POST /videos/uploads
**Test Specs:** see `nestjs-project/specs/videos-uploads-initiate.plan.md`
**Authorization:** Authenticated (draft criado no canal do próprio usuário)

**Description:** Inicia o upload direto ao storage: valida título, tipo e tamanho, cria o vídeo como `draft` com `public_id` único antes de qualquer byte trafegar e devolve as URLs pré-assinadas das partes — a API nunca recebe o conteúdo do vídeo.

**Technical actions:**

1. Criar `src/videos/videos.exceptions.ts` com as `DomainException`s do `### Error Catalog`: `VideoNotFoundException` (`VIDEO_NOT_FOUND`, 404), `VideoNotInDraftException` (`VIDEO_NOT_IN_DRAFT`, 409), `InvalidUploadPartsException` (`INVALID_UPLOAD_PARTS`, 400), `UploadSizeMismatchException` (`UPLOAD_SIZE_MISMATCH`, 422), `VideoNotReadyException` (`VIDEO_NOT_READY`, 409) (per `phase-02-auth/TD-07`)
2. Criar `src/videos/public-id.util.ts` — `generatePublicId()` = `crypto.randomBytes(8).toString('base64url')` (11 caracteres) — e adicionar `ChannelsService.findByUserId(userId)` em `src/channels/channels.service.ts` (o canal é de `ChannelsModule`; `VideosModule` o importa) (per `phase-03-videos/TD-08`)
3. Criar `src/videos/dto/initiate-upload.dto.ts` (`title`, `fileName`, `contentType`, `sizeBytes`, regras de `#### Validation Rules — Upload`) e `src/videos/upload.constants.ts` (`MAX_VIDEO_SIZE_BYTES = 10737418240`, `UPLOAD_PART_SIZE_BYTES = 67108864`, `ACCEPTED_VIDEO_CONTENT_TYPES`) (per `phase-03-videos/TD-04` + revisions)
4. Criar `src/videos/video-uploads.service.ts` com `initiate(userId, dto)`: resolve o canal, gera o `id` (uuid) e o `public_id` (até 5 tentativas em violação de unique de `public_id`), chama `createMultipartUpload('videos/{id}/source')`, persiste o `draft` com `upload_id` e assina `ceil(sizeBytes / 67108864)` URLs com TTL `VIDEO_UPLOAD_URL_TTL_SECONDS`; se a persistência falhar após o `CreateMultipartUpload`, aborta o multipart (per `phase-03-videos/TD-03`, `phase-03-videos/TD-04`, `phase-03-videos/TD-10`)
5. Criar `src/videos/videos.controller.ts` com `POST /videos/uploads` → `201` no shape de `### API Contracts → POST /videos/uploads`; importar `ChannelsModule`, `StorageModule` e `VideoProcessingQueueModule` no `VideosModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `generatePublicId` | Unit: 11 caracteres no alfabeto base64url, valores distintos em chamadas sucessivas | `src/videos/public-id.util.spec.ts` |
| `VideoUploadsService.initiate` | Unit: retry de `public_id` em colisão, cálculo de partes (1 byte → 1 parte; 10 GiB → 160 partes), abort do multipart quando a persistência falha (repo e `StorageService` mockados) | `src/videos/video-uploads.service.spec.ts` |
| `VideoUploadsService.initiate` | Integration: DB + MinIO reais — draft persistido no canal do usuário com `upload_id`, `source_key` `videos/{id}/source` e `status = draft`; URLs aceitam `PUT` de parte | `src/videos/video-uploads.service.integration-spec.ts` |
| `ChannelsService.findByUserId` | Integration: retorna o canal do usuário e `null` para usuário sem canal | `src/channels/channels.service.integration-spec.ts` |

**Dependencies:** SI-03.2 — `StorageService`; SI-03.3 — entidade `Video` e `VideosModule`; SI-03.4 — `VideoProcessingQueueModule` importado pelo módulo

**Acceptance criteria:**

- `POST /videos/uploads` com título, nome, tipo `video/mp4` e `sizeBytes` 200 MiB retorna `201` com `publicId` de 11 caracteres, `status: "draft"`, `partSize: 67108864`, 4 entradas em `parts` e `expiresAt` ~6h no futuro
- Logo após a resposta, existe na tabela `videos` uma linha `draft` ligada ao canal do usuário — antes de qualquer byte enviado
- `POST /videos/uploads` com `sizeBytes: 10737418241` retorna `400` com `error: "VALIDATION_ERROR"`
- `POST /videos/uploads` com `contentType: "application/pdf"` retorna `400` com `error: "VALIDATION_ERROR"`
- `POST /videos/uploads` sem título (ou com título de 101 caracteres) retorna `400` com `error: "VALIDATION_ERROR"`
- `POST /videos/uploads` sem `Authorization` retorna `401`
- Dois uploads iniciados em sequência recebem `publicId` diferentes

---

### SI-03.6 — Endpoint POST /videos/{publicId}/upload/complete (finalizar upload e enfileirar processamento)

**Route:** POST /videos/{publicId}/upload/complete
**Test Specs:** see `nestjs-project/specs/videos-upload-complete.plan.md`
**Authorization:** Owner

**Description:** Finaliza o multipart, confere o tamanho real do objeto contra o declarado e, se tudo bate, move o vídeo de `draft` para `processing` e publica o job — é o gatilho automático do processamento.

**Technical actions:**

1. Criar `src/videos/dto/complete-upload.dto.ts` (`parts: { partNumber, etag }[]`, `ArrayMinSize(1)`, `ArrayMaxSize(10000)`, `ValidateNested`, `partNumber` único) (per `#### Validation Rules — Upload`)
2. Criar `src/videos/videos.service.ts` com `findOwnedOrFail(userId, publicId)` (vídeo inexistente ou de outro canal → `VideoNotFoundException`; reutilizado por todas as rotas `/videos/{publicId}`) e, em `VideoUploadsService`, `complete(userId, publicId, dto)`: `processing`/`ready` → retorna o status atual sem reenfileirar; `failed` → `VideoNotInDraftException` (per `phase-03-videos/TD-05`, `phase-03-videos/TD-11`)
3. Em `complete`, chamar `completeMultipartUpload` (`StorageMultipartRejectedError` → `InvalidUploadPartsException`, vídeo continua `draft`) e `headObject`; tamanho ≠ `size_bytes` ou > 10 GiB → `deleteObject`, `UPDATE ... SET status = 'failed', failure_reason = ..., upload_id = NULL WHERE id = $1 AND status = 'draft'` e `UploadSizeMismatchException` (per `phase-03-videos/TD-04` revision, `phase-03-videos/TD-10` revision)
4. Em caso de sucesso, `UPDATE ... SET status = 'processing', upload_id = NULL WHERE id = $1 AND status = 'draft'`; só quando a transição afeta 1 linha, `VideoProcessingQueue.enqueue(video.id)` (per `phase-03-videos/TD-05`, `phase-03-videos/TD-10`)
5. Adicionar `POST /videos/:publicId/upload/complete` (`@HttpCode(200)`) ao `VideosController` no shape de `### API Contracts → POST /videos/{publicId}/upload/complete`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoUploadsService.complete` | Unit: ramos idempotente (`processing`/`ready`), `failed` → `VIDEO_NOT_IN_DRAFT`, parts rejeitadas → `INVALID_UPLOAD_PARTS` sem mudança de status, tamanho divergente → `failed` + objeto removido, transição concorrente (0 linhas) não enfileira (repo, `StorageService` e `VideoProcessingQueue` mockados) | `src/videos/video-uploads.service.spec.ts` |
| `VideoUploadsService.complete` | Integration: DB + MinIO + Redis reais — upload real de 1 parte, `complete` muda para `processing`, `upload_id` limpo e job `process-video` presente; tamanho divergente deixa `failed` com `failure_reason` e objeto inexistente | `src/videos/video-uploads.service.integration-spec.ts` |

**Dependencies:** SI-03.5 — draft, `VideoUploadsService` e `VideosController`

**Acceptance criteria:**

- `POST /videos/{publicId}/upload/complete` com os `ETag`s de todas as partes enviadas retorna `200` com `status: "processing"`, e um job `process-video` com o `id` do vídeo passa a existir na fila
- Repetir a mesma chamada retorna `200` com o status atual e não cria um segundo job
- Quando o objeto montado tem tamanho diferente do `sizeBytes` declarado, a chamada retorna `422` com `error: "UPLOAD_SIZE_MISMATCH"`, o vídeo fica `failed` com `failure_reason` preenchido e o objeto não existe mais no bucket
- `ETag` inválido ou parte ausente retorna `400` com `error: "INVALID_UPLOAD_PARTS"` e o vídeo permanece `draft`
- Chamar com o `publicId` de um vídeo de outro usuário retorna `404` com `error: "VIDEO_NOT_FOUND"`
- Chamar para um vídeo `failed` retorna `409` com `error: "VIDEO_NOT_IN_DRAFT"`

---

### SI-03.7 — Endpoint DELETE /videos/{publicId}/upload (cancelar upload)

**Route:** DELETE /videos/{publicId}/upload
**Test Specs:** see `nestjs-project/specs/videos-upload-cancel.plan.md`
**Authorization:** Owner

**Description:** Permite ao dono desistir de um upload em andamento: aborta o multipart no storage e remove o rascunho, sem deixar partes órfãs nem linhas `draft` no banco.

**Technical actions:**

1. Adicionar `cancel(userId, publicId)` em `VideoUploadsService`: `findOwnedOrFail`; status ≠ `draft` → `VideoNotInDraftException`; `abortMultipartUpload(source_key, upload_id)` quando `upload_id` existir; `DELETE FROM videos WHERE id = $1 AND status = 'draft'` (per `phase-03-videos/TD-04` revision, `phase-03-videos/TD-10` revision)
2. Adicionar `DELETE /videos/:publicId/upload` (`@HttpCode(204)`) ao `VideosController` (per `### API Contracts → DELETE /videos/{publicId}/upload`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoUploadsService.cancel` | Unit: `draft` → abort + delete; não-`draft` → `VIDEO_NOT_IN_DRAFT` sem chamar o storage | `src/videos/video-uploads.service.spec.ts` |
| `VideoUploadsService.cancel` | Integration: DB + MinIO reais — após cancelar, a linha não existe e `ListMultipartUploads` não lista o `upload_id` | `src/videos/video-uploads.service.integration-spec.ts` |

**Dependencies:** SI-03.6 — `VideosService.findOwnedOrFail` e rotas `/videos/:publicId/...` no `VideosController`

**Acceptance criteria:**

- `DELETE /videos/{publicId}/upload` de um vídeo `draft` próprio retorna `204`; em seguida a linha não existe na tabela `videos` e o multipart não aparece mais no MinIO
- `DELETE /videos/{publicId}/upload` de um vídeo `processing` retorna `409` com `error: "VIDEO_NOT_IN_DRAFT"` e o vídeo permanece inalterado
- `DELETE /videos/{publicId}/upload` com o `publicId` de outro usuário retorna `404` com `error: "VIDEO_NOT_FOUND"`

---

### SI-03.8 — Worker de vídeo: segundo entrypoint, serviço no Compose e integração com FFmpeg

**Description:** Cria o processo consumidor separado (mesmo código, segundo entrypoint, container próprio no Compose) e o `MediaProbeService`, que lê o vídeo direto do storage por URL pré-assinada e extrai metadados e frames com `ffprobe`/`ffmpeg` sem cópia temporária do arquivo.

**Technical actions:**

1. Criar `src/worker.ts` (`NestFactory.createApplicationContext(WorkerModule)`, `enableShutdownHooks()` para `worker.close()` gracioso) e `src/worker.module.ts` (`ConfigModule` com os mesmos namespaces e Joi, `TypeOrmModule.forRootAsync` igual ao `AppModule`, `QueueModule`, `StorageModule`) — sem servidor HTTP (per `phase-03-videos/TD-06`)
2. Adicionar os scripts `start:worker` (`node dist/worker`) e `start:worker:dev` (`nest start --watch --entryFile worker`) ao `package.json`, e o serviço `video-worker` ao `compose.yaml` (mesmo `build`/volume do `nestjs-api`, `command: npm run start:worker:dev`, `depends_on` `db` healthy, `redis` healthy e `minio-init` concluído) (per `phase-03-videos/TD-06`)
3. Criar `src/media/media-probe.service.ts` com `probe(url)` → `execFile('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', url])` com timeout e `maxBuffer` limitados, e `extractFrameJpeg(url, atSeconds)` → `execFile('ffmpeg', ['-ss', t, '-i', url, '-frames:v', '1', '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1'], { encoding: 'buffer' })` (per `phase-03-videos/TD-07`)
4. Criar `src/media/ffprobe-summary.ts` — converte a saída do `ffprobe` no resumo `metadata` de `### Data Model → Video` e extrai `durationSeconds`, `width`, `height` do primeiro stream de vídeo; `hasVideoStream = false` quando nenhum stream tem `codec_type: "video"` (per `phase-03-videos/TD-07` revision)
5. Criar `src/media/media.module.ts` exportando `MediaProbeService` e importá-lo no `WorkerModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `summarizeFfprobe` | Unit: saída real capturada de um MP4 e de um arquivo só-áudio → campos tipados, resumo jsonb e `hasVideoStream` | `src/media/ffprobe-summary.spec.ts` |
| `MediaProbeService` | Integration: ffmpeg real — vídeo de 2s gerado com `ffmpeg -f lavfi -i testsrc=duration=2:size=320x240:rate=10` e servido pelo MinIO; `probe` retorna duração ~2s e 320x240; `extractFrameJpeg` retorna JPEG (`FF D8`); arquivo de texto → erro do ffprobe | `src/media/media-probe.service.integration-spec.ts` |
| `WorkerModule` | Unit: compilação do módulo com `ConfigModule`, TypeORM, BullMQ e Storage | `src/worker.module.spec.ts` |

**Dependencies:** SI-03.2 — `StorageModule`; SI-03.3 — entidade `Video`; SI-03.4 — `QueueModule`

**Acceptance criteria:**

- `docker compose up -d` sobe o serviço `video-worker` em `running`, separado do `nestjs-api`, e seus logs mostram a conexão com Redis e PostgreSQL sem erro
- O container `video-worker` não expõe porta HTTP
- `probe` sobre a URL pré-assinada de um MP4 de 2s retorna duração entre 1,9 e 2,1 segundos e resolução 320x240, sem gravar o vídeo em disco
- `extractFrameJpeg` retorna um buffer JPEG válido
- `docker compose stop video-worker` encerra o processo de forma graciosa (exit code 0)

---

### SI-03.9 — Processamento automático: metadados, thumbnail e ciclo de status

**Description:** Consome o job `process-video` no worker, extrai duração e metadados, gera a thumbnail a partir de um frame e conclui o ciclo de status no banco (`processing → ready | failed`), com retries limitados e escritas idempotentes.

**Technical actions:**

1. Criar `src/videos/video-processing/video-processing.service.ts` com `process(videoId)`: carrega o vídeo; status ≠ `processing` → retorna sem efeito (job duplicado/reentregue); `presignInternalGetUrl(source_key)` → `MediaProbeService.probe` → `summarizeFfprobe`; sem stream de vídeo → `UPDATE ... SET status = 'failed', failure_reason = 'NOT_A_VIDEO' WHERE id = $1 AND status = 'processing'` e lança `UnrecoverableError` (per `phase-03-videos/TD-07`, `phase-03-videos/TD-10`)
2. Em `process`, calcular o instante da thumbnail (`10%` da duração, limitado a `[0, max(0, duration - 0.1)]`), `extractFrameJpeg`, `putObject('videos/{id}/thumbnail.jpg', jpeg, 'image/jpeg')` e gravar `duration_seconds`, `width`, `height`, `metadata`, `thumbnail_key`, `processed_at` com `status = 'ready'` via `UPDATE ... WHERE id = $1 AND status = 'processing'` (per `phase-03-videos/TD-07`, `phase-03-videos/TD-10`)
3. Adicionar `markFailed(videoId, reason)` (guardado por `status = 'processing'`) usado após a última tentativa (per `phase-03-videos/TD-10`)
4. Criar `src/videos/video-processing/video-processing.processor.ts` — `@Processor('video-processing')` estendendo `WorkerHost`, `process(job)` delega para o serviço; `@OnWorkerEvent('failed')` chama `markFailed(videoId, 'PROCESSING_FAILED: <message>')` quando `job.attemptsMade >= job.opts.attempts` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-10`)
5. Criar `src/videos/video-processing/video-processing-worker.module.ts` (forFeature `Video`, `MediaModule`, `StorageModule`, fila `video-processing`, processor + serviço) e importá-lo **somente** no `WorkerModule` — a API não registra consumidores (per `phase-03-videos/TD-06`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingService` | Unit: vídeo fora de `processing` é ignorado; sem stream de vídeo → `failed`/`NOT_A_VIDEO` + `UnrecoverableError`; cálculo do instante da thumbnail (vídeo de 0,05s → 0; 100s → 10s); erro do ffmpeg propaga para retry (repo, storage e `MediaProbeService` mockados) | `src/videos/video-processing/video-processing.service.spec.ts` |
| `VideoProcessingService` | Integration: DB + MinIO + ffmpeg reais — MP4 gerado vira `ready` com `duration_seconds`, `width`, `height`, `metadata` e `thumbnail_key` cujo objeto JPEG existe; arquivo de texto vira `failed` com `NOT_A_VIDEO` | `src/videos/video-processing/video-processing.service.integration-spec.ts` |
| `VideoProcessingProcessor` | Integration: Redis real — job `process-video` enfileirado é consumido pelo worker de teste e o vídeo chega a `ready`; job que falha nas 3 tentativas deixa `failed` com `PROCESSING_FAILED` | `src/videos/video-processing/video-processing.processor.integration-spec.ts` |

**Dependencies:** SI-03.6 — vídeo em `processing` + job enfileirado; SI-03.8 — `WorkerModule` e `MediaProbeService`

**Acceptance criteria:**

- Após `complete` de um MP4 válido, o vídeo chega a `ready` sem ação do usuário, com `duration_seconds`, `width`, `height` e `metadata` preenchidos
- Após o processamento, existe o objeto `videos/{id}/thumbnail.jpg` (`image/jpeg`) e a coluna `thumbnail_key` aponta para ele
- Um arquivo declarado como `video/mp4` mas sem stream de vídeo termina em `failed` com `failure_reason = 'NOT_A_VIDEO'`, sem novas tentativas
- Uma falha transitória é retentada; após a 3ª tentativa falha, o vídeo fica `failed` com `failure_reason` iniciando em `PROCESSING_FAILED`
- Reprocessar um job de um vídeo que já está `ready` não altera a linha nem a thumbnail

---

### SI-03.10 — Limpeza automática de uploads abandonados

**Description:** Agenda no worker um job recorrente que aborta multiparts e remove rascunhos parados em `draft` há mais de 24h, para que uploads interrompidos não acumulem partes órfãs no storage nem linhas no banco.

**Technical actions:**

1. Criar `src/videos/upload-cleanup/upload-cleanup.service.ts` com `cleanupAbandoned(now)`: seleciona `status = 'draft' AND created_at < now - VIDEO_DRAFT_TTL_HOURS` (usa o índice `(status, created_at)`), para cada um `abortMultipartUpload` (ignora `NoSuchUpload`) e `DELETE ... WHERE id = $1 AND status = 'draft'`; retorna a contagem removida (per `phase-03-videos/TD-04` revision, `phase-03-videos/TD-10` revision)
2. Criar `src/videos/upload-cleanup/upload-cleanup.processor.ts` — `@Processor('video-cleanup')` estendendo `WorkerHost`, delegando para o serviço (per `phase-03-videos/TD-01`)
3. Criar `src/videos/upload-cleanup/upload-cleanup-scheduler.service.ts` — em `onApplicationBootstrap`, `queue.upsertJobScheduler('cleanup-abandoned-uploads', { every: 3600000 }, { name: 'cleanup-abandoned-uploads' })` (idempotente entre reinícios do worker) (per `### Events/Messages → video-cleanup / cleanup-abandoned-uploads`)
4. Criar `src/videos/upload-cleanup/upload-cleanup-worker.module.ts` (fila `video-cleanup`, forFeature `Video`, `StorageModule`, processor, serviço e scheduler) e importá-lo no `WorkerModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `UploadCleanupService` | Integration: DB + MinIO reais — draft com `created_at` de 25h atrás e multipart real é removido e o multipart abortado; draft de 1h atrás é mantido; vídeos `processing`/`ready`/`failed` antigos não são tocados; segunda execução remove 0 | `src/videos/upload-cleanup/upload-cleanup.service.integration-spec.ts` |
| `UploadCleanupSchedulerService` | Integration: Redis real — após o bootstrap existe o job scheduler `cleanup-abandoned-uploads` com `every: 3600000`; bootstrap repetido mantém um único scheduler | `src/videos/upload-cleanup/upload-cleanup-scheduler.service.integration-spec.ts` |

**Dependencies:** SI-03.5 — drafts com `upload_id`; SI-03.8 — `WorkerModule`

**Acceptance criteria:**

- Um vídeo em `draft` criado há mais de 24h é removido da tabela `videos` na execução da limpeza e seu multipart deixa de ser listado no MinIO
- Um vídeo em `draft` criado há menos de 24h permanece intacto
- Vídeos antigos em `processing`, `ready` ou `failed` nunca são removidos pela limpeza
- Com o `video-worker` em execução, a fila `video-cleanup` tem exatamente um job scheduler `cleanup-abandoned-uploads` a cada 1h, mesmo após reiniciar o worker

---

### SI-03.11 — Endpoint GET /videos/{publicId} (detalhe e acompanhamento de status)

**Route:** GET /videos/{publicId}
**Test Specs:** see `nestjs-project/specs/videos-detail.plan.md`
**Authorization:** Owner

**Description:** Expõe ao dono o estado do vídeo pela sua URL única — status, motivo de falha, metadados e thumbnail —, que é como o cliente acompanha o ciclo `draft → processing → ready | failed`.

**Technical actions:**

1. Adicionar `getDetail(userId, publicId)` em `VideosService` (sobre `findOwnedOrFail`), que monta a resposta e assina `thumbnailUrl` com TTL `VIDEO_PLAYBACK_URL_TTL_SECONDS` quando `thumbnail_key` existe (per `phase-03-videos/TD-09`, `phase-03-videos/TD-11`)
2. Criar `src/videos/dto/video-detail.response.ts` com os campos de `### API Contracts → GET /videos/{publicId}` (camelCase no wire: `publicId`, `failureReason`, `originalFilename`, `sizeBytes`, `durationSeconds`, `thumbnailUrl`, ...)
3. Adicionar `GET /videos/:publicId` ao `VideosController` (per `phase-03-videos/TD-08`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.getDetail` | Integration: DB + MinIO reais — vídeo `ready` com thumbnail retorna `thumbnailUrl` que responde `200` `image/jpeg`; vídeo `draft` retorna `thumbnailUrl: null`; vídeo de outro canal → `VIDEO_NOT_FOUND` | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.9 — vídeos `ready` com metadados e thumbnail

**Acceptance criteria:**

- `GET /videos/{publicId}` de um vídeo próprio em `processing` retorna `200` com `status: "processing"`, `durationSeconds: null` e `thumbnailUrl: null`
- `GET /videos/{publicId}` de um vídeo próprio `ready` retorna `200` com `durationSeconds`, `width`, `height` e `thumbnailUrl` acessível
- `GET /videos/{publicId}` de um vídeo `failed` retorna `200` com `failureReason` preenchido
- `GET /videos/{publicId}` com o `publicId` de outro usuário, ou inexistente, retorna `404` com `error: "VIDEO_NOT_FOUND"`
- `GET /videos/{publicId}` sem `Authorization` retorna `401`

---

### SI-03.12 — Endpoints GET /videos/{publicId}/stream e GET /videos/{publicId}/download

**Route:** GET /videos/{publicId}/stream, GET /videos/{publicId}/download
**Test Specs:** see `nestjs-project/specs/videos-stream-download.plan.md`
**Authorization:** Owner (somente vídeo `ready`)

**Description:** Entrega reprodução por streaming e download sem passar bytes pela API: devolve URLs pré-assinadas de leitura em que o storage atende `Range`/`206`, e uma variante com `Content-Disposition: attachment` para baixar o arquivo.

**Technical actions:**

1. Adicionar `getStreamUrl(userId, publicId)` em `VideosService`: `findOwnedOrFail`; status ≠ `ready` → `VideoNotReadyException`; `presignGetUrl(source_key, VIDEO_PLAYBACK_URL_TTL_SECONDS)` → `{ url, expiresAt }` (per `phase-03-videos/TD-09`, `phase-03-videos/TD-11`)
2. Adicionar `getDownloadUrl(userId, publicId)` em `VideosService` com `downloadFilename` derivado de `original_filename` (ASCII imprimível, aspas removidas) (per `phase-03-videos/TD-09`)
3. Criar `src/videos/dto/signed-url.response.ts` (`url`, `expiresAt`) e adicionar `GET /videos/:publicId/stream` e `GET /videos/:publicId/download` ao `VideosController`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.getStreamUrl` / `getDownloadUrl` | Unit: status `draft`/`processing`/`failed` → `VIDEO_NOT_READY`; sanitização do nome do arquivo (aspas, acentos, caracteres de controle) | `src/videos/videos.service.spec.ts` |
| `VideosService.getStreamUrl` / `getDownloadUrl` | Integration: DB + MinIO reais — URL de stream com `Range: bytes=0-1023` retorna `206` com 1024 bytes; URL de download retorna `Content-Disposition: attachment; filename="..."` | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.11 — `VideosService` e `findOwnedOrFail`

**Acceptance criteria:**

- `GET /videos/{publicId}/stream` de um vídeo próprio `ready` retorna `200` com `url` e `expiresAt` ~1h no futuro; um `GET` nessa URL com `Range: bytes=0-1023` responde `206 Partial Content` e `Accept-Ranges: bytes`
- `GET /videos/{publicId}/download` de um vídeo próprio `ready` retorna `200` com uma `url` cujo `GET` responde com `Content-Disposition: attachment` e o conteúdo completo do arquivo
- `GET /videos/{publicId}/stream` ou `/download` de um vídeo em `processing` retorna `409` com `error: "VIDEO_NOT_READY"`
- `GET /videos/{publicId}/stream` com o `publicId` de outro usuário retorna `404` com `error: "VIDEO_NOT_FOUND"`
- As URLs devolvidas apontam para o storage (`S3_PUBLIC_ENDPOINT`), nunca para a API

---

### SI-03.13 — Documentação OpenAPI dos endpoints de vídeo

**Description:** Documenta os seis endpoints de vídeo no Swagger com decoradores explícitos (operações, parâmetros, respostas por status e contratos de erro no envelope padrão) e regenera o `openapi.json` versionado, mantendo o contrato consultável fora da UI.

**Technical actions:**

1. Decorar `VideosController` com `@ApiTags('videos')`, `@ApiBearerAuth()`, `@ApiOperation`, `@ApiParam('publicId')`, `@ApiBody` e `@ApiResponse` por status (`201`/`200`/`204`, `400`, `401`, `404`, `409`, `422`) usando o schema de erro já existente (per `openapi-docs-nestjs/TD-01` revision)
2. Anotar DTOs de request/response de vídeo (`InitiateUploadDto`, `CompleteUploadDto`, resposta do initiate com `parts`, `VideoDetailResponse`, `SignedUrlResponse`) com `@ApiProperty` onde a inferência do CLI plugin não cobre (enums, arrays aninhados, `nullable`) (per `openapi-docs-nestjs/TD-01`)
3. Regenerar o artefato com `npm run openapi:export` e commitar o `openapi.json` atualizado (per `openapi-docs-nestjs/TD-02`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Documento OpenAPI | E2E: `/api/docs-json` contém os seis paths de vídeo com `security` bearer e as respostas de erro documentadas | `test/swagger.e2e-spec.ts` |

**Dependencies:** SI-03.12 — todos os endpoints de vídeo existentes

**Acceptance criteria:**

- Com `SWAGGER_ENABLED=true`, `/api/docs` lista a tag `videos` com os seis endpoints de `### API Contracts`
- Cada endpoint documenta as respostas de sucesso e os códigos de erro do `### Error Catalog` que pode emitir
- O `openapi.json` commitado é idêntico ao gerado por `npm run openapi:export`

---

### SI-03.14 — Pipeline ponta a ponta: upload → processamento → streaming

**Description:** Prova, com toda a infraestrutura real do Compose (PostgreSQL, MinIO, Redis e consumidor BullMQ), que o fluxo completo da fase funciona encadeado — algo que os testes por endpoint não cobrem isoladamente.

**Technical actions:**

1. Criar `test/helpers/video-fixture.ts` que gera um MP4 curto com `ffmpeg -f lavfi -i testsrc=duration=2:size=320x240:rate=10 -pix_fmt yuv420p` num diretório temporário (sem binário versionado) (per `phase-03-videos/TD-07`)
2. Criar `test/videos-pipeline.e2e-spec.ts` que sobe a API (com `main.ts` reproduzido: `ValidationPipe` e filtros globais) e, no mesmo processo, um `WorkerModule` de teste consumindo a fila; `S3_PUBLIC_ENDPOINT=http://minio:9000` antes do bootstrap (per `phase-03-videos/TD-06`, `phase-03-videos/TD-03`)
3. Cobrir no cenário: registrar + confirmar + logar usuário → `POST /videos/uploads` → `PUT` das partes nas URLs → `complete` → polling de `GET /videos/{publicId}` até `ready` → `stream` com `Range` → `download` (per `phase-03-videos/TD-04`, `phase-03-videos/TD-05`, `phase-03-videos/TD-09`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Pipeline de vídeo | E2E: fluxo completo com infraestrutura real e status final `ready` com duração, resolução e thumbnail | `test/videos-pipeline.e2e-spec.ts` |

**Dependencies:** SI-03.12 — endpoints de stream e download; SI-03.10 — `WorkerModule` completo

**Acceptance criteria:**

- Um MP4 enviado em partes diretamente ao storage pelas URLs devolvidas por `POST /videos/uploads` chega a `ready` após `complete`, sem nenhum byte do vídeo atravessar a API
- O vídeo `ready` tem `durationSeconds` ~2, `width: 320`, `height: 240` e `thumbnailUrl` que responde `image/jpeg`
- A URL de stream do vídeo processado responde `206` a um `GET` com `Range`, e a de download entrega o arquivo completo com `Content-Disposition: attachment`
- O status observado ao longo do fluxo segue `draft → processing → ready`

---

### SI-03.15 — Atualizar CLAUDE.md com a seção de vídeos

**Description:** Registra no `CLAUDE.md` da raiz e do `nestjs-project` a arquitetura de vídeos tal como implementada (serviços do Compose, worker, variáveis, fluxo e comandos), para que agentes e pessoas trabalhem a partir do estado real do código.

**Technical actions:**

1. Atualizar `CLAUDE.md` da raiz: `Message Queue` deixa de ser TBD (BullMQ/Redis), `Object Storage` = MinIO (Chainguard) em dev, e a exceção documentada da regra de Docker Networking para `S3_PUBLIC_ENDPOINT` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-02`, `phase-03-videos/TD-03`)
2. Atualizar `nestjs-project/CLAUDE.md`: novos serviços (`redis`, `minio`, `minio-init`, `video-worker`) com checagens de prontidão, scripts `start:worker`/`start:worker:dev`, seção "Videos" (fluxo initiate → PUT de partes → complete → worker → stream/download, limites 10 GiB / partes de 64 MiB, TTLs, status, filas e jobs) e a regra de override de `S3_PUBLIC_ENDPOINT` nos testes (per `phase-03-videos/TD-04`, `phase-03-videos/TD-06`, `phase-03-videos/TD-10`)

**Tests:** _(empty — documentation only; consistency checked against the code in the ACs)_

**Dependencies:** SI-03.14 — implementação completa e verificada

**Acceptance criteria:**

- Todo nome de serviço, variável de ambiente, script npm, fila e endpoint citado na seção de vídeos existe com o mesmo nome em `compose.yaml`, `.env.example`, `package.json` e no código
- Os comandos de verificação documentados (`docker compose ps`, `redis-cli ping`, checagem do MinIO, logs do `video-worker`) funcionam como descritos no ambiente atual
- Nenhuma seção do `CLAUDE.md` ainda descreve a fila como "TBD"

---

## Technical Specifications

### Data Model

#### Video

| Column | Type | Constraints | Notes |
|--------|------|-------------|-------|
| id | uuid | PK, generated | Internal identifier; also the storage key prefix (`videos/{id}/...`, phase-03-videos/TD-03) and the queue job payload |
| public_id | varchar(11) | unique, not null | 11-char base64url from `crypto.randomBytes(8)`; used in every route (`/videos/{publicId}`) — phase-03-videos/TD-08 |
| channel_id | uuid | FK → channels.id, not null, `ON DELETE CASCADE` | Owning channel; ownership check for every endpoint (phase-03-videos/TD-11) |
| title | varchar(100) | not null | Client-provided at initiate, 1–100 chars (phase-03-videos/TD-04 revision); editable in Phase 04 |
| status | enum `video_status` (`draft`, `processing`, `ready`, `failed`) | not null, default `draft` | Lifecycle per phase-03-videos/TD-10; transitions guarded with `UPDATE ... WHERE status = <expected>` |
| failure_reason | text | nullable | Set when `status = failed` (rejected `complete`, non-video file, last processing attempt failed) |
| original_filename | varchar(255) | not null | Client-declared file name; used in the download `Content-Disposition` |
| content_type | varchar(100) | not null | Declared at initiate; one of `video/mp4`, `video/quicktime`, `video/webm`, `video/x-matroska` |
| size_bytes | bigint | not null, check `size_bytes > 0 AND size_bytes <= 10737418240` | Declared size at initiate; re-checked with `HeadObject` at `complete`. Mapped to `number` with a column transformer (values ≤ 10 GiB are safe integers) |
| source_key | varchar(255) | not null | `videos/{id}/source` |
| upload_id | varchar(255) | nullable | S3 multipart `UploadId`; set at initiate, cleared (`null`) after `CompleteMultipartUpload` or abort |
| thumbnail_key | varchar(255) | nullable | `videos/{id}/thumbnail.jpg`; set by the worker |
| duration_seconds | double precision | nullable | From `ffprobe` `format.duration` |
| width | integer | nullable | From the first video stream |
| height | integer | nullable | From the first video stream |
| metadata | jsonb | nullable | Summarized `ffprobe` output: `{ format: { formatName, durationSeconds, bitRate, sizeBytes }, streams: [{ index, codecType, codecName, width?, height?, bitRate?, frameRate?, sampleRate?, channels? }] }` (phase-03-videos/TD-07 revision) |
| processed_at | timestamptz | nullable | Set when the worker moves the video to `ready` |
| created_at | timestamptz | not null, default now() | `@CreateDateColumn`; drafts older than 24h are deleted by the cleanup job |
| updated_at | timestamptz | not null, default now() | `@UpdateDateColumn` |

**Relations:** `Video` → `Channel` (many-to-one via `channel_id`); `Channel` has many `Video` (one-to-many, inverse side added to the `Channel` entity).
**Indexes:** unique on `public_id`; index on `channel_id`; composite index on `(status, created_at)` for the abandoned-draft cleanup query.
**Migration:** `CreateVideos` — creates the `video_status` enum type, the `videos` table, the FK to `channels` and the indexes; `down` drops the table and then the enum type.

**Status transitions (phase-03-videos/TD-10):**

| From | To | Actor | Trigger |
|------|----|-------|---------|
| — | `draft` | API | `POST /videos/uploads` (row created before any byte is uploaded) |
| `draft` | `processing` | API | `POST /videos/{publicId}/upload/complete` succeeds; job enqueued |
| `draft` | `failed` | API | `complete` rejected: stored size ≠ declared size, or stored size > 10 GiB (object deleted) |
| `draft` | _(row deleted)_ | API | `DELETE /videos/{publicId}/upload` (multipart aborted) |
| `draft` | _(row deleted)_ | Worker | Cleanup job: draft older than 24h (multipart aborted) |
| `processing` | `ready` | Worker | Metadata extracted and thumbnail stored |
| `processing` | `failed` | Worker | `ffprobe` finds no video stream (no retry), or the last of 3 attempts fails

### API Contracts

All endpoints require `Authorization: Bearer <access_token>` (global `JwtAuthGuard` from Phase 02) and return errors in the inherited `{ statusCode, error, message }` envelope (phase-02-auth/TD-07). Routes address videos by `publicId` (phase-03-videos/TD-08). Video bytes never pass through the API (phase-03-videos/TD-04, TD-09).

#### POST /videos/uploads (SI-03.5)

**Request headers:**
- Authorization: Bearer <access_token>
- Content-Type: application/json

**Request body:**
- title: string, required — trimmed, 1–100 characters
- fileName: string, required — 1–255 characters
- contentType: string, required — one of `video/mp4`, `video/quicktime`, `video/webm`, `video/x-matroska`
- sizeBytes: integer, required — 1 to 10737418240 (10 GiB)

**Response 201:**
- publicId: string (11 chars)
- status: `"draft"`
- partSize: number — 67108864 (64 MiB); every part except the last must have exactly this size
- parts: array of `{ partNumber: number, url: string }` — one presigned `UploadPart` URL per part (`ceil(sizeBytes / partSize)` entries, max 160), signed against `S3_PUBLIC_ENDPOINT`
- expiresAt: string (ISO-8601) — part URLs expire after `VIDEO_UPLOAD_URL_TTL_SECONDS` (default 21600 = 6h)

The client `PUT`s each part body to its `url` and keeps the `ETag` response header of every part.

**Error responses:**
- 400 VALIDATION_ERROR: body fails validation (missing/empty title, title > 100 chars, unsupported `contentType`, `sizeBytes` ≤ 0 or > 10737418240, unknown properties)
- 401 (inherited): missing or invalid access token

---

#### POST /videos/{publicId}/upload/complete (SI-03.6)

**Request headers:**
- Authorization: Bearer <access_token>
- Content-Type: application/json

**Request path parameters:**
- publicId: string — the video's public identifier

**Request body:**
- parts: array, required, 1–10000 items, unique `partNumber`
  - partNumber: integer, required — ≥ 1
  - etag: string, required — the `ETag` header returned by the part `PUT`

**Response 200:**
- publicId: string
- status: `"processing"`

Idempotent: when the video is already `processing` or `ready`, returns 200 with the current `status` and does not enqueue again.

**Error responses:**
- 404 VIDEO_NOT_FOUND: no video with `publicId`, or the caller does not own it
- 409 VIDEO_NOT_IN_DRAFT: the video is `failed`
- 400 INVALID_UPLOAD_PARTS: storage rejects `CompleteMultipartUpload` (missing/invalid part, wrong `ETag`, parts too small, upload no longer exists); the video stays `draft` so the client can retry or cancel
- 422 UPLOAD_SIZE_MISMATCH: `HeadObject` size differs from the declared `sizeBytes` or exceeds 10 GiB; the object is deleted and the video moves to `failed` with the reason
- 400 VALIDATION_ERROR: body fails validation

---

#### DELETE /videos/{publicId}/upload (SI-03.7)

**Request headers:**
- Authorization: Bearer <access_token>

**Request path parameters:**
- publicId: string

**Response 204:** No content. The multipart upload is aborted and the draft row is deleted.

**Error responses:**
- 404 VIDEO_NOT_FOUND: no video with `publicId`, or the caller does not own it
- 409 VIDEO_NOT_IN_DRAFT: the video is not `draft` (upload already completed)

---

#### GET /videos/{publicId} (SI-03.11)

**Request headers:**
- Authorization: Bearer <access_token>

**Request path parameters:**
- publicId: string

**Response 200:**
- publicId: string
- title: string
- status: `"draft" | "processing" | "ready" | "failed"`
- failureReason: string | null
- originalFilename: string
- contentType: string
- sizeBytes: number
- durationSeconds: number | null
- width: number | null
- height: number | null
- thumbnailUrl: string | null — presigned `GetObject` URL for the thumbnail (TTL `VIDEO_PLAYBACK_URL_TTL_SECONDS`) when `thumbnail_key` is set, else `null`
- createdAt: string (ISO-8601)
- updatedAt: string (ISO-8601)

Used by the uploader to follow the `draft → processing → ready | failed` cycle.

**Error responses:**
- 404 VIDEO_NOT_FOUND: no video with `publicId`, or the caller does not own it

---

#### GET /videos/{publicId}/stream (SI-03.11)

**Request headers:**
- Authorization: Bearer <access_token>

**Request path parameters:**
- publicId: string

**Response 200:**
- url: string — presigned `GetObject` URL on `S3_PUBLIC_ENDPOINT`; storage answers `Range` requests with `206 Partial Content`, so a player can seek without downloading the whole file
- expiresAt: string (ISO-8601) — after `VIDEO_PLAYBACK_URL_TTL_SECONDS` (default 3600 = 1h)

**Error responses:**
- 404 VIDEO_NOT_FOUND: no video with `publicId`, or the caller does not own it
- 409 VIDEO_NOT_READY: the video is not `ready`

---

#### GET /videos/{publicId}/download (SI-03.11)

**Request headers:**
- Authorization: Bearer <access_token>

**Request path parameters:**
- publicId: string

**Response 200:**
- url: string — presigned `GetObject` URL with `ResponseContentDisposition: attachment; filename="<original_filename>"` (filename sanitized to printable ASCII, quotes stripped)
- expiresAt: string (ISO-8601)

**Error responses:**
- 404 VIDEO_NOT_FOUND: no video with `publicId`, or the caller does not own it
- 409 VIDEO_NOT_READY: the video is not `ready`

---

#### Validation Rules — Upload

- `title`: required, string, trimmed, 1–100 characters
- `fileName`: required, string, 1–255 characters
- `contentType`: required, `IsIn(['video/mp4', 'video/quicktime', 'video/webm', 'video/x-matroska'])`; `ffprobe` in the worker is the final check (a non-video ends in `failed`)
- `sizeBytes`: required, integer, `Min(1)`, `Max(10737418240)`
- `parts`: required, non-empty array (`ArrayMaxSize(10000)`), nested validation; `partNumber` integer ≥ 1, `etag` non-empty string; duplicated `partNumber` rejected with 400 VALIDATION_ERROR
- `publicId` path parameter: not validated by format — any value that matches no owned video yields 404 VIDEO_NOT_FOUND

### Authorization Matrix

| Endpoint | Anonymous | Authenticated (non-owner) | Owner | Notes |
|----------|-----------|---------------------------|-------|-------|
| POST /videos/uploads | ✗ (401) | ✓ | — | Draft is created in the caller's own channel |
| POST /videos/{publicId}/upload/complete | ✗ (401) | ✗ (404) | ✓ | Ownership = `video.channel_id` is the caller's channel (looked up by JWT `sub`) |
| DELETE /videos/{publicId}/upload | ✗ (401) | ✗ (404) | ✓ | Only while `draft` |
| GET /videos/{publicId} | ✗ (401) | ✗ (404) | ✓ | Any status |
| GET /videos/{publicId}/stream | ✗ (401) | ✗ (404) | ✓ | Only when `ready` (phase-03-videos/TD-11) |
| GET /videos/{publicId}/download | ✗ (401) | ✗ (404) | ✓ | Only when `ready` (phase-03-videos/TD-11) |

Non-owners receive 404 (never 403) so the existence of drafts is not revealed. Public access is introduced by Phase 04's publication flow, not here.

### Error Catalog

Error response format is inherited from phase 02 (`{ statusCode, error, message }`); validation errors keep `error: "VALIDATION_ERROR"` with an array `message`.

| Code | HTTP | Message | Trigger |
|------|------|---------|---------|
| VIDEO_NOT_FOUND | 404 | Video not found | Any `/videos/{publicId}...` route when no video has that `publicId` or the caller does not own it |
| VIDEO_NOT_IN_DRAFT | 409 | Video upload is no longer in draft | `complete` on a `failed` video; `DELETE .../upload` on a non-`draft` video |
| INVALID_UPLOAD_PARTS | 400 | Uploaded parts could not be assembled | Storage rejects `CompleteMultipartUpload` (`InvalidPart`, `InvalidPartOrder`, `EntityTooSmall`, `NoSuchUpload`) |
| UPLOAD_SIZE_MISMATCH | 422 | Uploaded file size does not match the declared size | `HeadObject` after completion: size ≠ declared `sizeBytes` or > 10 GiB; video marked `failed` |
| VIDEO_NOT_READY | 409 | Video is not ready | `stream` / `download` while status is `draft`, `processing` or `failed` |

Worker-side failure reasons (stored in `failure_reason`, not HTTP errors): `NOT_A_VIDEO` (no video stream reported by `ffprobe`; job not retried) and `PROCESSING_FAILED: <message>` (last of 3 attempts failed).

### Events/Messages

Queue infrastructure: BullMQ on Redis (phase-03-videos/TD-01), root connection from the `redis` config namespace (`REDIS_HOST=redis`, `REDIS_PORT=6379`). The API only produces; the `video-worker` Compose service (second entrypoint `src/worker.ts`) consumes.

#### video-processing / process-video

**Payload:**

```json
{ "videoId": "uuid" }
```

**Producer:** `VideoProcessingQueue` (wraps `@InjectQueue('video-processing')`), called by `VideoUploadsService.complete` after the `draft → processing` transition (per phase-03-videos/TD-05)
**Consumer:** `VideoProcessingProcessor` (`@Processor('video-processing')` in the worker) — `ffprobe` → typed columns + `metadata` jsonb → `ffmpeg` frame at ~10% of duration (clamped to `[0, duration - 0.1]`) → JPEG `PutObject` at `videos/{id}/thumbnail.jpg` → `processing → ready` (per phase-03-videos/TD-06, TD-07)
**Trigger:** a successful `POST /videos/{publicId}/upload/complete`
**Job options:** `jobId = videoId` (duplicate enqueues are ignored), `attempts: 3`, `backoff: { type: 'exponential', delay: 5000 }`, `removeOnComplete: { age: 86400 }`, `removeOnFail: { age: 604800 }`
**Failure handling:** a file with no video stream throws BullMQ `UnrecoverableError` (no retry) and the video moves to `failed` with `NOT_A_VIDEO`; any other error is retried; after the last attempt the `failed` worker event moves the video to `failed` with `PROCESSING_FAILED: <message>` (per phase-03-videos/TD-10)
**Delivery semantics:** at-least-once (per phase-03-videos/TD-01) — the consumer is idempotent: it skips a job whose video is no longer `processing`, and every status write is guarded by `WHERE status = 'processing'`

#### video-cleanup / cleanup-abandoned-uploads

**Payload:**

```json
{}
```

**Producer:** BullMQ job scheduler `cleanup-abandoned-uploads` upserted by the worker on bootstrap with `queue.upsertJobScheduler('cleanup-abandoned-uploads', { every: 3600000 }, { name: 'cleanup-abandoned-uploads' })` (per phase-03-videos/TD-04 revision)
**Consumer:** `UploadCleanupProcessor` (`@Processor('video-cleanup')` in the worker) — selects videos with `status = 'draft'` and `created_at < now() - VIDEO_DRAFT_TTL_HOURS` (default 24), aborts each multipart upload (ignoring `NoSuchUpload`) and deletes the row with `DELETE ... WHERE id = $1 AND status = 'draft'`
**Trigger:** every hour
**Delivery semantics:** at-least-once — re-running the cleanup is harmless (abort of a missing upload is ignored; the guarded delete affects zero rows)

---

## Dependency Map

```
SI-03.1 (root — deps, config, Redis/MinIO/FFmpeg)
├── SI-03.2 — StorageModule
├── SI-03.3 — Video entity + migration
└── SI-03.4 — BullMQ queues + producer

SI-03.2 + SI-03.3 + SI-03.4
├── SI-03.5 — POST /videos/uploads
│   └── SI-03.6 — POST /videos/{publicId}/upload/complete
│       └── SI-03.7 — DELETE /videos/{publicId}/upload
└── SI-03.8 — worker entrypoint + video-worker + MediaProbeService

SI-03.6 + SI-03.8
└── SI-03.9 — processing: metadata, thumbnail, status
    └── SI-03.11 — GET /videos/{publicId}
        └── SI-03.12 — GET /videos/{publicId}/stream + /download
            └── SI-03.13 — OpenAPI docs

SI-03.5 + SI-03.8
└── SI-03.10 — abandoned-upload cleanup

SI-03.12 + SI-03.10
└── SI-03.14 — end-to-end pipeline
    └── SI-03.15 — CLAUDE.md
```

Linearized implementation order: SI-03.1 → SI-03.2, SI-03.3, SI-03.4 (parallel) → SI-03.5 → SI-03.6 → SI-03.7, SI-03.8 (parallel) → SI-03.9, SI-03.10 (parallel) → SI-03.11 → SI-03.12 → SI-03.13 → SI-03.14 → SI-03.15

---

## Deliverables

- [ ] SI-03.1 — Infra: dependências, namespaces de configuração, Redis e MinIO no Compose
- [ ] SI-03.2 — Serviço de armazenamento de objetos (StorageModule)
- [ ] SI-03.3 — Entidade Video e migration CreateVideos
- [ ] SI-03.4 — Fila de processamento (BullMQ) e produtor de jobs
- [ ] SI-03.5 — Endpoint POST /videos/uploads (iniciar upload com pré-cadastro em rascunho)
- [ ] SI-03.6 — Endpoint POST /videos/{publicId}/upload/complete (finalizar upload e enfileirar processamento)
- [ ] SI-03.7 — Endpoint DELETE /videos/{publicId}/upload (cancelar upload)
- [ ] SI-03.8 — Worker de vídeo: segundo entrypoint, serviço no Compose e integração com FFmpeg
- [ ] SI-03.9 — Processamento automático: metadados, thumbnail e ciclo de status
- [ ] SI-03.10 — Limpeza automática de uploads abandonados
- [ ] SI-03.11 — Endpoint GET /videos/{publicId} (detalhe e acompanhamento de status)
- [ ] SI-03.12 — Endpoints GET /videos/{publicId}/stream e GET /videos/{publicId}/download
- [ ] SI-03.13 — Documentação OpenAPI dos endpoints de vídeo
- [ ] SI-03.14 — Pipeline ponta a ponta: upload → processamento → streaming
- [ ] SI-03.15 — Atualizar CLAUDE.md com a seção de vídeos

**Full test suites:**

- [ ] Backend tests pass (`cd nestjs-project && docker compose exec nestjs-api npm test`)
- [ ] E2E tests pass (`cd nestjs-project && docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type/compilation checks pass (`cd nestjs-project && docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`cd nestjs-project && docker compose exec nestjs-api npm run lint`)
- [ ] Project builds successfully (`cd nestjs-project && docker compose exec nestjs-api npm run build`)
