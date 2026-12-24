---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.5
target_file: test/videos-uploads-initiate.e2e-spec.ts
---

# POST /videos/uploads — Test Plan

## Application Overview

`POST /videos/uploads` inicia o upload direto ao object storage: valida título, nome, tipo declarado e tamanho (até 10 GiB), cria o vídeo como `draft` no canal do usuário autenticado — antes de qualquer byte trafegar — e devolve `publicId` (11 caracteres base64url), `partSize` (64 MiB) e uma URL pré-assinada de `UploadPart` por parte, com expiração de ~6h. A API nunca recebe o conteúdo do vídeo. Erros seguem o envelope `{ statusCode, error, message }`.

## Test Scenarios

### 1. Iniciar upload com pré-cadastro em rascunho

**Setup:** `beforeAll` define `process.env.S3_PUBLIC_ENDPOINT = 'http://minio:9000'` antes de compilar `Test.createTestingModule({ imports: [AppModule] })`, reproduz `main.ts` (`ValidationPipe` com `whitelist`/`forbidNonWhitelisted`/`transform` + `DomainExceptionFilter` + `ValidationExceptionFilter`); `beforeEach` executa `cleanAllTables` e cria um usuário confirmado com canal, obtendo o `access_token` via `POST /auth/login`; limpa o storage do `ThrottlerStorage`.

#### 1.1. initiate-cria-draft-e-devolve-partes

**Covers AC:** #1, #2
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. POST /videos/uploads com `Authorization: Bearer <token>` e body `{ title: "Meu vídeo", fileName: "video.mp4", contentType: "video/mp4", sizeBytes: 209715200 }`
    - expect: status `201`
    - expect: `publicId` é string de 11 caracteres em `[A-Za-z0-9_-]`
    - expect: `status` é `"draft"` e `partSize` é `67108864`
    - expect: `parts` tem 4 entradas com `partNumber` 1..4 e `url` iniciando em `http://minio:9000/`
    - expect: `expiresAt` é ISO-8601 entre 5h59 e 6h01 no futuro
  2. Consultar a tabela `videos` pelo `public_id` retornado
    - expect: existe uma linha com `status = 'draft'`, `channel_id` igual ao canal do usuário, `title = 'Meu vídeo'`, `size_bytes = 209715200`, `upload_id` não nulo e `source_key = 'videos/{id}/source'`

#### 1.2. initiate-url-de-parte-aceita-put

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. POST /videos/uploads com `sizeBytes: 1024`, `contentType: "video/webm"`
    - expect: status `201` e `parts` com exatamente 1 entrada
  2. `PUT` de 1024 bytes na `parts[0].url` (fetch, sem headers de autenticação)
    - expect: status `200` com header `ETag` presente

#### 1.3. initiate-publicids-distintos

**Covers AC:** #7
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. POST /videos/uploads duas vezes em sequência com o mesmo body válido
    - expect: ambas retornam `201`
    - expect: os dois `publicId` são diferentes e a tabela `videos` tem 2 linhas `draft`

### 2. Validação e autenticação

**Setup:** mesmo do grupo 1.

#### 2.1. initiate-rejeita-tamanho-acima-de-10gib

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. POST /videos/uploads com `sizeBytes: 10737418241`
    - expect: status `400` com `error: "VALIDATION_ERROR"` e `message` array citando `sizeBytes`
    - expect: nenhuma linha criada na tabela `videos`

#### 2.2. initiate-rejeita-tipo-nao-suportado

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. POST /videos/uploads com `contentType: "application/pdf"`
    - expect: status `400` com `error: "VALIDATION_ERROR"` e `message` citando `contentType`
    - expect: nenhuma linha criada na tabela `videos`

#### 2.3. initiate-rejeita-titulo-invalido

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. POST /videos/uploads sem `title`
    - expect: status `400` com `error: "VALIDATION_ERROR"`
  2. POST /videos/uploads com `title` de 101 caracteres
    - expect: status `400` com `error: "VALIDATION_ERROR"`
  3. POST /videos/uploads com propriedade desconhecida `{ ..., foo: "bar" }`
    - expect: status `400` com `error: "VALIDATION_ERROR"`

#### 2.4. initiate-exige-autenticacao

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-24T13:53:00Z

**Steps:**
  1. POST /videos/uploads com body válido e sem header `Authorization`
    - expect: status `401`
    - expect: nenhuma linha criada na tabela `videos`
