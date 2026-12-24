---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 0
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-24T09:41:02-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-24T09:28:29-03:00"
issues:
  - id: AMB-1
    status: resolved
    summary: "Origem do título do vídeo no pré-cadastro como rascunho não definida"
    resolved_by: phase-03-videos/TD-04
  - id: AMB-2
    status: resolved
    summary: "Formatos/tipos de vídeo aceitos no início do upload não definidos"
    resolved_by: phase-03-videos/TD-04
  - id: AMB-3
    status: resolved
    summary: "Destino de upload cancelado, abandonado ou rejeitado no complete não definido"
    resolved_by: phase-03-videos/TD-04
  - id: AMB-4
    status: resolved
    summary: "TTLs das URLs pré-assinadas (upload, stream, download) não quantificados"
    resolved_by: phase-03-videos/TD-04
  - id: AMB-5
    status: resolved
    summary: "Conjunto e forma de persistência dos metadados extraídos não definidos"
    resolved_by: phase-03-videos/TD-07
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

_None._

### Missing Decisions

_None._

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

## Resolved Issues

- **AMB-1** _(resolved_by phase-03-videos/TD-04)_ — Título enviado pelo cliente no início do upload (1–100 caracteres), obrigatório; editável a partir da Fase 04. Registrado como Revision em TD-04.
- **AMB-2** _(resolved_by phase-03-videos/TD-04)_ — Aceitos `video/mp4`, `video/quicktime`, `video/webm`, `video/x-matroska` no início; `ffprobe` no worker é a verificação final (não-vídeo → `failed`). Revision em TD-04.
- **AMB-3** _(resolved_by phase-03-videos/TD-04)_ — Endpoint de cancelamento aborta o multipart e remove o rascunho; `complete` rejeitado aborta/apaga o objeto e marca `failed` com motivo; job agendado no BullMQ remove rascunhos parados há mais de 24h. Revisions em TD-04 e TD-10.
- **AMB-4** _(resolved_by phase-03-videos/TD-04)_ — TTL de 6h para URLs de `UploadPart` e de 1h para stream/download, configuráveis por env validado no Joi. Revisions em TD-04 e TD-09.
- **AMB-5** _(resolved_by phase-03-videos/TD-07)_ — Colunas tipadas (duração, largura, altura, tamanho em bytes, content type) + coluna `jsonb` com a saída resumida do `ffprobe`. Revision em TD-07.
