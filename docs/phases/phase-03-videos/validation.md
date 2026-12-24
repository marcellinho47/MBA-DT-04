---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 5
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-24T09:41:02-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-24T09:28:29-03:00"
issues:
  - id: AMB-1
    status: open
    summary: "Origem do título do vídeo no pré-cadastro como rascunho não definida"
  - id: AMB-2
    status: open
    summary: "Formatos/tipos de vídeo aceitos no início do upload não definidos"
  - id: AMB-3
    status: open
    summary: "Destino de upload cancelado, abandonado ou rejeitado no complete não definido"
  - id: AMB-4
    status: open
    summary: "TTLs das URLs pré-assinadas (upload, stream, download) não quantificados"
  - id: AMB-5
    status: open
    summary: "Conjunto e forma de persistência dos metadados extraídos não definidos"
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

- **AMB-1** — A capacidade "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload" cria a linha `videos` em `POST /videos/uploads` (`phase-03-videos/TD-04`), e o modelo de dados exige título, mas nenhuma fonte diz de onde ele vem: a edição de título só chega na Fase 04 ("Edição das informações do vídeo: título, descrição, categoria e thumbnail customizada"). Explicit choice: definir se o título é (a) enviado pelo cliente no início do upload (obrigatório, com limite de tamanho), (b) derivado do nome do arquivo, ou (c) opcional/nulo até a Fase 04.
- **AMB-2** — A capacidade "Upload de vídeos com suporte a arquivos de até 10GB" fixa o tamanho (`phase-03-videos/TD-04`: 10 GiB), mas não quais arquivos são aceitos. Sem isso o DTO de início não tem regra de validação de tipo, e um arquivo que não é vídeo só falharia no `ffprobe` do worker (`phase-03-videos/TD-07`, `phase-03-videos/TD-10`). Explicit choice: definir (a) uma lista de MIME types/extensões aceitos validada no início, com o `ffprobe` como verificação final, ou (b) aceitar qualquer arquivo e deixar o `ffprobe` decidir (vídeo vai para `failed`).
- **AMB-3** — `phase-03-videos/TD-04` diz "incomplete uploads aborted on cancel/expiry" e "re-checked via `HeadObject` at completion", mas não define o mecanismo nem o efeito sobre o rascunho: se existe um endpoint de cancelamento, quem detecta upload expirado (job agendado, regra de ciclo de vida do storage ou nada nesta fase) e o que acontece com a linha `videos` quando o `complete` é rejeitado por tamanho (fica `draft`, vai para `failed` ou é removida). O ciclo de `phase-03-videos/TD-10` só cobre `draft → processing → ready/failed`. Explicit choice: definir o comportamento de cancelamento, de expiração e de `complete` rejeitado, incluindo o status resultante e a limpeza do multipart/objeto.
- **AMB-4** — `phase-03-videos/TD-04` ("presigned URL TTL bounded") e `phase-03-videos/TD-09` ("short-lived presigned GET URLs") não quantificam as validades. Elas são contrato entre o env schema (Joi), o `.env.example` e a resposta `{ url, expiresAt }`. Um TTL curto demais nas URLs de parte quebra uploads lentos de 10GB; um TTL de stream curto demais interrompe a reprodução. Explicit choice: fixar os valores (ou faixas) de TTL para as URLs de `UploadPart`, de stream e de download, e se são configuráveis por variável de ambiente.
- **AMB-5** — A capacidade "Processamento automático do vídeo após upload (extração de duração e metadados)" não diz quais metadados persistir além da duração, nem como (`phase-03-videos/TD-07` só define a extração via `ffprobe` JSON). Isso define o Data Model da tabela `videos`. Explicit choice: definir os campos (ex.: duração, largura/altura, codecs de vídeo/áudio, bitrate, tamanho, container) e se ficam em colunas tipadas, em uma coluna `jsonb` ou em uma combinação das duas.

### Missing Decisions

_None._

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

## Resolved Issues

_No issues resolved yet._
