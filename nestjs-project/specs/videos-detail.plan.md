---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.11
target_file: test/videos-detail.e2e-spec.ts
---

# GET /videos/{publicId} — Test Plan

## Application Overview

`GET /videos/{publicId}` devolve ao dono o estado do vídeo pela sua URL única: `status` (`draft | processing | ready | failed`), `failureReason`, nome e tipo do arquivo, `sizeBytes`, metadados extraídos pelo worker (`durationSeconds`, `width`, `height`) e `thumbnailUrl` pré-assinada (ou `null` enquanto não há thumbnail). É como o cliente acompanha o ciclo de processamento. Não-donos e `publicId` inexistente recebem 404.

## Test Scenarios

### 1. Consultar o estado do vídeo

**Setup:** `beforeAll` define `process.env.S3_PUBLIC_ENDPOINT = 'http://minio:9000'`, compila `AppModule`, reproduz `main.ts` (pipes + filtros globais) e obtém `StorageService` e o repositório `Video`; `beforeEach` executa `cleanAllTables` e cria dois usuários confirmados com canal (dono e outro) e seus `access_token`s. Helper `seedVideo(channelId, overrides)` insere uma linha `videos` diretamente (com `public_id` gerado) para estados `processing`, `ready` e `failed`; para `ready`, grava um JPEG pequeno em `videos/{id}/thumbnail.jpg` via `StorageService.putObject` e preenche `thumbnail_key`, `duration_seconds = 2.0`, `width = 320`, `height = 240`.

#### 1.1. detail-video-processing

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. `seedVideo` do dono com `status = 'processing'`
  2. GET /videos/{publicId} com o token do dono
    - expect: status `200` com `publicId`, `title`, `status: "processing"`, `originalFilename`, `contentType`, `sizeBytes` (number), `createdAt` e `updatedAt` ISO-8601
    - expect: `durationSeconds`, `width`, `height`, `failureReason` e `thumbnailUrl` são `null`

#### 1.2. detail-video-ready-com-thumbnail

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. `seedVideo` do dono com `status = 'ready'` e thumbnail gravada
  2. GET /videos/{publicId} com o token do dono
    - expect: status `200` com `status: "ready"`, `durationSeconds: 2`, `width: 320`, `height: 240`
    - expect: `thumbnailUrl` é string iniciando em `http://minio:9000/`
  3. `GET` (fetch) na `thumbnailUrl`
    - expect: status `200` com `Content-Type: image/jpeg`

#### 1.3. detail-video-failed-com-motivo

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. `seedVideo` do dono com `status = 'failed'` e `failure_reason = 'NOT_A_VIDEO'`
  2. GET /videos/{publicId} com o token do dono
    - expect: status `200` com `status: "failed"` e `failureReason: "NOT_A_VIDEO"`

### 2. Autorização

**Setup:** mesmo do grupo 1.

#### 2.1. detail-de-outro-usuario-ou-inexistente-retorna-404

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. `seedVideo` do dono com `status = 'ready'`
  2. GET /videos/{publicId} com o token do outro usuário
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"` e mensagem idêntica à de um `publicId` inexistente
  3. GET /videos/naoexiste01 com o token do dono
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`

#### 2.2. detail-exige-autenticacao

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. GET /videos/{publicId} sem header `Authorization`
    - expect: status `401`
