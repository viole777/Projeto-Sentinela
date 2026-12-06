# Almoxarifado — materiais gerais (TCC)

Módulo de estoque de materiais **não-medicamentosos** de uma unidade: luvas,
seringas, gazes, álcool 70%, EPIs, limpeza e escritório. Medicamentos
continuam em `medication_lots` + dispensação versionada (FEFO), na
migration `20261112_clinical_platform.sql`.

## O que existe

- **Cadastro de itens**: nome, categoria, unidade de medida, quantidade
  mínima, responsável (quem criou) — `POST /api/v1/warehouse-items`.
- **Lotes**: número do lote, fabricante, validade, quantidade inicial —
  `POST /api/v1/warehouse-lots` (a criação já registra uma entrada).
- **Movimentações**: entrada (`receipt`), saída (`issue`), perda (`loss`) e
  ajuste (`adjustment`), sempre com motivo e responsável —
  `POST /api/v1/warehouse-movements`.
- **Saldo atual** por item (soma dos lotes) e por lote — `GET /api/v1/warehouse-items`,
  `GET /api/v1/warehouse-items/:id`, `GET /api/v1/warehouse-lots`.
- **Itens críticos** (saldo abaixo do mínimo), **lotes vencidos** e **lotes
  a vencer em 30 dias** — `GET /api/v1/warehouse-summary`.
- **Baixa FEFO**: a saída consome primeiro os lotes de validade mais
  próxima (não vencidos), em uma única transação com `SELECT ... FOR UPDATE`.
  Sem estoque válido suficiente, nada é baixado (`409 INSUFFICIENT_STOCK`).
- **Auditoria**: toda movimentação é append-only (trigger na migration) e
  também registrada em `clinical_audit_events` (sem dados de paciente — o
  almoxarifado não lida com dados clínicos). Histórico em
  `GET /api/v1/warehouse-movements`.

## RBAC

| Perfil | Ler | Movimentar |
|---|---|---|
| admin | sim | sim |
| almoxarife | sim | sim |
| farmacia | sim | sim |
| medico | sim | não |
| cardiologist | sim | não |
| enfermagem | sim | não |
| direcao | sim | não |
| triagem, atendimento, recepcao, supervisor_cadastro | não | não |

Permissões: `warehouse.read` e `warehouse.write` (ver `ROLE_PERMISSIONS` em
`backend/src/db.js` e a migration `20261205_warehouse.sql`).

**Decisão documentada — admin pode movimentar:** o `admin` do Sentinela é
um administrador técnico sem acesso clínico (é 403 em `/pacientes` e no
`/estoque` legado), mas o almoxarifado lida só com materiais operacionais,
sem dados de paciente. Por isso `admin` (a conta principal da demo do TCC,
`admin: 123`) pode movimentar o estoque. O novo papel `almoxarife` existe
para a operação real. Sem unidade ativa, qualquer rota responde
`409 UNIT_CONTEXT_REQUIRED`.

## Rotas

| Rota | Permissão | Descrição |
|---|---|---|
| `GET /api/v1/warehouse-items` | `warehouse.read` | Lista com saldo, lotes, vencidos; filtros `q`, `category`, `critical`, `expired` |
| `POST /api/v1/warehouse-items` | `warehouse.write` | Cria item |
| `GET /api/v1/warehouse-items/:id` | `warehouse.read` | Item + lotes + últimas 50 movimentações |
| `GET /api/v1/warehouse-lots` | `warehouse.read` | Lotes; filtros `itemId`, `expired`, `expiringDays` |
| `POST /api/v1/warehouse-lots` | `warehouse.write` | Cria lote com estoque inicial |
| `GET /api/v1/warehouse-movements` | `warehouse.read` | Histórico; filtros `itemId`, `lotId`, `type` |
| `POST /api/v1/warehouse-movements` | `warehouse.write` | Entrada/saída/perda/ajuste |
| `GET /api/v1/warehouse-summary` | `warehouse.read` | Totais, críticos, vencidos, a vencer |

Códigos de erro: `400 WAREHOUSE_VALIDATION_ERROR`, `404
WAREHOUSE_ITEM_NOT_FOUND` / `WAREHOUSE_LOT_NOT_FOUND`, `409
WAREHOUSE_ITEM_EXISTS` / `WAREHOUSE_LOT_EXISTS` / `INSUFFICIENT_STOCK` /
`EXPIRED_LOT_RECEIPT`, `503 CLINICAL_PLATFORM_SCHEMA_UNAVAILABLE` (sem banco).

## Tabelas (migration `20261205_warehouse.sql`)

- `warehouse_items`: `unit_id`, `name`, `category`, `unit_of_measure`,
  `minimum_quantity`, `active`, `created_by` — único `(name, unit_id)`.
- `warehouse_lots`: `item_id`, `batch_number`, `manufacturer`, `expires_on`,
  `quantity_available` — único `(item_id, batch_number, unit_id)`; índice
  FEFO `(unit_id, item_id, expires_on, id)`.
- `warehouse_movements`: `lot_id`, `item_id`, `unit_id`, `movement_type`
  (`receipt`/`issue`/`loss`/`adjustment`), `quantity`, `delta` (sinal
  coerente com o tipo, por CHECK), `reason`, `created_by`,
  `created_by_role` — append-only por trigger.

## Banco de dados — o que falta (Neon, 07/12/2026)

O Neon está fora até **07/12/2026** (cota gratuita). Sem banco ativo, o
backend sobe sem Postgres e as rotas do almoxarifado respondem **503** —
isso é esperado, não é bug. Quando o Neon voltar:

1. Testar `GET https://projeto-sentinela-rwir.onrender.com/health`
   (esperado: 200 com `database: "connected"`).
2. Verificar se o banco voltou com as tabelas. Se voltou vazio, aplicar as
   **11 migrations** em ordem alfabética (agora incluindo
   `20261205_warehouse.sql`):
   ```bash
   for f in database/migrations/*.sql; do echo "== $f"; psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$f"; done
   ```
3. (Opcional, demo) aplicar o seed sintético:
   ```bash
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f database/seeds-warehouse.sql
   ```
4. Testar a demo: login `admin: 123` → `/app/almoxarifado`.

Se o Neon não voltar, o caminho é o Prisma Postgres, documentado em
`docs/PRISMA_POSTGRES_SETUP.md` (criar/claim em até 72h, aplicar as 11
migrations em um Codespace, `DATABASE_URL` como secret no Render).

## O erro `integracoes_externas` (42P01)

Na exploração da demo apareceu `ERROR: 42P01: relation
"integracoes_externas" does not exist`, com sugestão de rodar
`migrations/035_create_integracoes_externas.sql`. **Não existe** tabela
`integracoes_externas` nem migration 035 no repositório (busca: 0
ocorrências). O mais próximo é `external_integration_registry`, criado
pela migration `20261112_clinical_platform.sql` e exposto em
`GET /api/v1/integrations/status`. O erro é, portanto, **banco inativo /
migration não aplicada — não código**: com o Neon fora, o backend não
consegue ler as tabelas versionadas. Ele deve sumir quando o banco voltar
com as migrations aplicadas; se persistir, é um ponto a corrigir na
plataforma clínica, fora do escopo do almoxarifado.

## Testes

- `tests/warehouse-validation.test.js` — unitário, sem banco (roda em
  `npm run test:unit`): validadores de item e de movimentação.
- `tests/warehouse-e2e.test.js` — HTTP contra servidor real (roda em
  `npm test`, depois de `tests/dispensing-e2e.test.js`): RBAC (médico só
  consulta, triagem nem consulta), cadastro + duplicado + inválido, lotes
  (inclui lote vencido recusado), saída FEFO em dois lotes, rollback após
  cada falha (saldo não muda), entrada/perda/ajustes, histórico completo e
  saldo final. Usuários de CI: `admin`, `ci.medico`, `ci.farmacia`,
  `ci.triagem` (unidade `ci-unit`).

## Limitações (declaradas, não escondidas)

- Não há transferência de estoque entre unidades.
- Não há desativação de item pela interface (só `active` no banco).
- Não há integração com solicitação de compras (`purchase_requests`): o
  item crítico aparece no resumo, mas a compra continua manual.
- A página React (`/app/almoxarifado`) é a PR #100; esta PR é só backend.
- Aceite do almoxarife/farmacêutico e validação clínica continuam pendentes,
  como o restante do TCC.
