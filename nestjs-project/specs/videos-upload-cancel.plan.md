---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.7
target_file: test/videos-upload-cancel.e2e-spec.ts
---

# DELETE /videos/{publicId}/upload — Test Plan

## Application Overview

`DELETE /videos/{publicId}/upload` permite ao dono desistir de um upload em andamento: aborta o multipart no storage (`AbortMultipartUpload`) e remove a linha `draft`, sem deixar partes órfãs nem rascunhos. Só vale enquanto o vídeo está `draft`; depois do `complete` retorna 409. Não-donos recebem 404.

## Test Scenarios

### 1. Cancelar upload em rascunho

**Setup:** `beforeAll` define `process.env.S3_PUBLIC_ENDPOINT = 'http://minio:9000'`, compila `AppModule`, reproduz `main.ts` (pipes + filtros globais) e obtém um `S3Client` interno (`S3_ENDPOINT`) para inspecionar multiparts; `beforeEach` executa `cleanAllTables`, limpa a fila `video-processing` e cria dois usuários confirmados com canal (dono e outro) e seus `access_token`s.

#### 1.1. cancel-aborta-multipart-e-remove-draft

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. Dono chama POST /videos/uploads (1024 bytes) e faz `PUT` de 1024 bytes em `parts[0].url`
  2. DELETE /videos/{publicId}/upload com o token do dono
    - expect: status `204` com corpo vazio
    - expect: a tabela `videos` não tem linha com esse `public_id`
    - expect: `ListMultipartUploads` com `Prefix: videos/{id}/` não lista o `upload_id` do vídeo
  3. GET /videos/{publicId} com o token do dono
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`

### 2. Rejeições

**Setup:** mesmo do grupo 1.

#### 2.1. cancel-apos-complete-retorna-409

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. Dono inicia o upload, envia a parte e chama POST /videos/{publicId}/upload/complete (vídeo fica `processing`)
  2. DELETE /videos/{publicId}/upload
    - expect: status `409` com `error: "VIDEO_NOT_IN_DRAFT"`
    - expect: a linha continua com `status = 'processing'`

#### 2.2. cancel-de-outro-usuario-retorna-404

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. Dono chama POST /videos/uploads
  2. Outro usuário chama DELETE /videos/{publicId}/upload
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
    - expect: a linha do dono continua `draft` com `upload_id` não nulo
  3. DELETE sem `Authorization`
    - expect: status `401`
