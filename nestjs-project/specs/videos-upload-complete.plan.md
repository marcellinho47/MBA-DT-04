---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.6
target_file: test/videos-upload-complete.e2e-spec.ts
---

# POST /videos/{publicId}/upload/complete — Test Plan

## Application Overview

`POST /videos/{publicId}/upload/complete` recebe os `ETag`s das partes que o cliente enviou direto ao storage, executa `CompleteMultipartUpload`, confere o tamanho real do objeto (`HeadObject`) contra o `sizeBytes` declarado e, se tudo bate, move o vídeo de `draft` para `processing` e enfileira o job `process-video` (`jobId = videoId`) na fila BullMQ `video-processing`. É idempotente para vídeos já `processing`/`ready`. Tamanho divergente deixa o vídeo `failed` e remove o objeto; partes inválidas mantêm `draft`. Só o dono pode chamar — os demais recebem 404.

## Test Scenarios

### 1. Finalizar upload e enfileirar processamento

**Setup:** `beforeAll` define `process.env.S3_PUBLIC_ENDPOINT = 'http://minio:9000'`, compila `AppModule`, reproduz `main.ts` (pipes + filtros globais) e obtém a `Queue` `video-processing` via `getQueueToken('video-processing')`; `beforeEach` executa `cleanAllTables`, `queue.obliterate({ force: true })`, cria dois usuários confirmados com canal (dono e outro) e seus `access_token`s. Helper `initiateAndUpload(token, bytes, declaredSize)` chama `POST /videos/uploads` e faz `PUT` dos bytes em `parts[0].url`, retornando `publicId` e `etag`. Nenhum worker consome a fila neste arquivo.

#### 1.1. complete-move-para-processing-e-enfileira

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. `initiateAndUpload` com 1024 bytes declarados e enviados
  2. POST /videos/{publicId}/upload/complete com `{ parts: [{ partNumber: 1, etag }] }`
    - expect: status `200` com body `{ publicId, status: "processing" }`
    - expect: na tabela `videos` a linha tem `status = 'processing'` e `upload_id IS NULL`
    - expect: `queue.getJob(video.id)` retorna o job `process-video` com `data = { videoId: video.id }`

#### 1.2. complete-idempotente-sem-segundo-job

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. Executar o cenário 1.1 até o `complete` bem-sucedido
  2. Repetir POST /videos/{publicId}/upload/complete com o mesmo body
    - expect: status `200` com `status: "processing"`
    - expect: a fila `video-processing` contém exatamente 1 job (`queue.getJobCounts()` somando `waiting` + `delayed` + `active` = 1)

### 2. Rejeições do upload

**Setup:** mesmo do grupo 1.

#### 2.1. complete-tamanho-divergente-marca-failed

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. `initiateAndUpload` declarando `sizeBytes: 2048` e enviando apenas 1024 bytes
  2. POST /videos/{publicId}/upload/complete com o `etag` da parte
    - expect: status `422` com `error: "UPLOAD_SIZE_MISMATCH"`
    - expect: na tabela `videos` a linha tem `status = 'failed'` e `failure_reason` não nulo
    - expect: `HeadObject` em `videos/{id}/source` responde `NotFound`
    - expect: nenhum job enfileirado

#### 2.2. complete-parts-invalidas-mantem-draft

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. `initiateAndUpload` com 1024 bytes
  2. POST /videos/{publicId}/upload/complete com `{ parts: [{ partNumber: 1, etag: "\"00000000000000000000000000000000\"" }] }`
    - expect: status `400` com `error: "INVALID_UPLOAD_PARTS"`
    - expect: a linha continua `status = 'draft'` com `upload_id` não nulo
    - expect: nenhum job enfileirado

#### 2.3. complete-video-failed-retorna-409

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. Executar o cenário 2.1 (vídeo fica `failed`)
  2. POST /videos/{publicId}/upload/complete novamente
    - expect: status `409` com `error: "VIDEO_NOT_IN_DRAFT"`

#### 2.4. complete-valida-body

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. POST /videos/{publicId}/upload/complete com `{ parts: [] }`
    - expect: status `400` com `error: "VALIDATION_ERROR"`
  2. POST /videos/{publicId}/upload/complete com `partNumber` duplicado
    - expect: status `400` com `error: "VALIDATION_ERROR"`

### 3. Autorização

**Setup:** mesmo do grupo 1.

#### 3.1. complete-de-outro-usuario-retorna-404

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. Dono faz `initiateAndUpload` com 1024 bytes
  2. Outro usuário chama POST /videos/{publicId}/upload/complete com o `etag` correto
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
    - expect: a linha continua `draft`
  3. POST /videos/inexistente1/upload/complete com o token do dono
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  4. POST sem `Authorization`
    - expect: status `401`
