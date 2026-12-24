---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.12
target_file: test/videos-stream-download.e2e-spec.ts
---

# GET /videos/{publicId}/stream e /download — Test Plan

## Application Overview

`GET /videos/{publicId}/stream` e `GET /videos/{publicId}/download` entregam reprodução e download sem passar bytes pela API: devolvem `{ url, expiresAt }` com uma URL pré-assinada de `GetObject` no storage (`S3_PUBLIC_ENDPOINT`), válida por ~1h. O storage atende `Range` com `206 Partial Content`, permitindo streaming sem download completo; a URL de download força `Content-Disposition: attachment` com o nome original do arquivo. Só o dono acessa, e só quando o vídeo está `ready` (409 caso contrário); não-donos recebem 404.

## Test Scenarios

### 1. Streaming e download de vídeo pronto

**Setup:** `beforeAll` define `process.env.S3_PUBLIC_ENDPOINT = 'http://minio:9000'`, compila `AppModule`, reproduz `main.ts` (pipes + filtros globais) e obtém `StorageService` e o repositório `Video`; `beforeEach` executa `cleanAllTables` e cria dois usuários confirmados com canal (dono e outro) e seus `access_token`s. Helper `seedReadyVideo(channelId)` grava 4096 bytes conhecidos em `videos/{id}/source` via `StorageService.putObject` e insere a linha com `status = 'ready'`, `original_filename = 'meu "vídeo".mp4'`, `size_bytes = 4096`.

#### 1.1. stream-url-atende-range-206

**Covers AC:** #1, #5
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. `seedReadyVideo` do dono
  2. GET /videos/{publicId}/stream com o token do dono
    - expect: status `200` com `url` iniciando em `http://minio:9000/` (host do storage, não da API) e `expiresAt` ISO-8601 entre 59 e 61 minutos no futuro
  3. `GET` (fetch) na `url` com header `Range: bytes=0-1023`
    - expect: status `206` com `Accept-Ranges: bytes`, `Content-Range: bytes 0-1023/4096` e corpo de 1024 bytes iguais aos primeiros bytes gravados

#### 1.2. download-url-forca-attachment

**Covers AC:** #2, #5
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. `seedReadyVideo` do dono
  2. GET /videos/{publicId}/download com o token do dono
    - expect: status `200` com `url` iniciando em `http://minio:9000/` e `expiresAt`
  3. `GET` (fetch) na `url` sem `Range`
    - expect: status `200` com corpo de 4096 bytes idênticos aos gravados
    - expect: `Content-Disposition` começa com `attachment; filename="` e o nome não contém aspas internas nem caracteres fora de ASCII imprimível

### 2. Rejeições

**Setup:** mesmo do grupo 1.

#### 2.1. stream-e-download-de-video-nao-pronto-retornam-409

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. Inserir vídeo do dono com `status = 'processing'`
  2. GET /videos/{publicId}/stream com o token do dono
    - expect: status `409` com `error: "VIDEO_NOT_READY"`
  3. GET /videos/{publicId}/download com o token do dono
    - expect: status `409` com `error: "VIDEO_NOT_READY"`

#### 2.2. stream-de-outro-usuario-retorna-404

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. `seedReadyVideo` do dono
  2. GET /videos/{publicId}/stream com o token do outro usuário
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  3. GET /videos/{publicId}/download com o token do outro usuário
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  4. GET /videos/{publicId}/stream sem `Authorization`
    - expect: status `401`
