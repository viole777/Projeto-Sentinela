# Almoxarifado — materiais gerais (TCC)

Módulo de estoque de materiais **não-medicamentosos** de uma unidade: luvas,
seringas, gazes, álcool 70%, EPIs, limpeza e escritório. Medicamentos
continuam em `medication_lots` + dispensação versionada (FEFO), na
migration `20261112_clinical_platform.sql` — mas um medicamento pode ser
**vinculado** a um item do almoxarifado (ver "Integração com a
dispensação"), e o almoxarifado tem **pedidos de compra** próprios (ver
"Pedidos de compra").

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
- **Integração com a dispensação**: um medicamento (código RENAME) pode ser
  vinculado a um item do almoxarifado (`POST
  /api/v1/warehouse-medication-links`); quando uma prescrição aprovada
  desse medicamento é dispensada, a mesma transação baixa o item vinculado
  via FEFO e registra `warehouse_movements` com `prescriptionRecordId` e
  `dispensationRecordId`. Sem vínculo, a dispensação baixa só
  `medication_lots`, como antes. Sem estoque válido no almoxarifado, a
  dispensação é recusada com `409 INSUFFICIENT_WAREHOUSE_STOCK` e nada é
  baixado em nenhum dos dois lados.
- **Pedidos de compra**: fornecedor, data prevista e linhas (item +
  quantidade + lote) — `POST /api/v1/warehouse-purchase-orders`; o
  recebimento cria os lotes e as entradas em uma única transação
  (`POST /api/v1/warehouse-purchase-orders/:id/receive`). Status
  `draft → ordered → received` (ou `cancelled` a partir de `draft`/`ordered`).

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
| `GET /api/v1/warehouse-movements` | `warehouse.read` | Histórico; filtros `itemId`, `lotId`, `type`, `prescriptionId`, `dispensationId` |
| `POST /api/v1/warehouse-movements` | `warehouse.write` | Entrada/saída/perda/ajuste |
| `GET /api/v1/warehouse-summary` | `warehouse.read` | Totais, críticos, vencidos, a vencer |
| `GET /api/v1/warehouse-medication-links` | `warehouse.read` | Vínculos medicamento ↔ item |
| `POST /api/v1/warehouse-medication-links` | `warehouse.write` | Cria vínculo `{ itemId, medicationCode }` |
| `DELETE /api/v1/warehouse-medication-links/:id` | `warehouse.write` | Remove vínculo |
| `POST /api/v1/warehouse-purchase-orders` | `warehouse.write` | Cria pedido (draft) com linhas |
| `GET /api/v1/warehouse-purchase-orders` | `warehouse.read` | Lista; filtro `status` |
| `GET /api/v1/warehouse-purchase-orders/:id` | `warehouse.read` | Pedido com linhas |
| `POST /api/v1/warehouse-purchase-orders/:id/order` | `warehouse.write` | `draft → ordered` |
| `POST /api/v1/warehouse-purchase-orders/:id/receive` | `warehouse.write` | Recebe (cria lotes + entradas) |
| `POST /api/v1/warehouse-purchase-orders/:id/cancel` | `warehouse.write` | `draft`/`ordered → cancelled` |

Códigos de erro: `400 WAREHOUSE_VALIDATION_ERROR`, `404
WAREHOUSE_ITEM_NOT_FOUND` / `WAREHOUSE_LOT_NOT_FOUND` /
`WAREHOUSE_PURCHASE_ORDER_NOT_FOUND` /
`WAREHOUSE_PURCHASE_ORDER_LINE_NOT_FOUND` /
`WAREHOUSE_MEDICATION_LINK_NOT_FOUND`, `409
WAREHOUSE_ITEM_EXISTS` / `WAREHOUSE_LOT_EXISTS` / `INSUFFICIENT_STOCK` /
`EXPIRED_LOT_RECEIPT` / `WAREHOUSE_MEDICATION_LINK_EXISTS` /
`INVALID_PURCHASE_ORDER_TRANSITION`, `503 CLINICAL_PLATFORM_SCHEMA_UNAVAILABLE` (sem banco).
Na dispensação, a falta de estoque do item vinculado retorna `409
INSUFFICIENT_WAREHOUSE_STOCK` (a baixa em `medication_lots` também é desfeita).

## Tabelas (migration `20261205_warehouse.sql`)

- `warehouse_items`: `unit_id`, `name`, `category`, `unit_of_measure`,
  `minimum_quantity`, `active`, `created_by` — único `(name, unit_id)`.
- `warehouse_lots`: `item_id`, `batch_number`, `manufacturer`, `expires_on`,
  `quantity_available` — único `(item_id, batch_number, unit_id)`; índice
  FEFO `(unit_id, item_id, expires_on, id)`.
- `warehouse_movements`: `lot_id`, `item_id`, `unit_id`, `movement_type`
  (`receipt`/`issue`/`loss`/`adjustment`), `quantity`, `delta` (sinal
  coerente com o tipo, por CHECK), `reason`, `created_by`,
  `created_by_role` — append-only por trigger. Baixas originadas na
  dispensação trazem `prescription_record_id` e `dispensation_record_id`
  (migration `20261206_warehouse_dispensing_link.sql`).
- `warehouse_item_medications`: `unit_id`, `warehouse_item_id`,
  `medication_code` — único `(unit_id, medication_code)` e único
  `(unit_id, warehouse_item_id)` (migration
  `20261206_warehouse_dispensing_link.sql`).
- `warehouse_purchase_orders`: `unit_id`, `supplier`, `status`
  (`draft`/`ordered`/`received`/`cancelled`), `expected_date`, `notes`,
  `created_by`, `received_at`, `received_by` — migration
  `20261206_warehouse_purchases.sql`.
- `warehouse_purchase_order_items`: `order_id`, `item_id`, `quantity`,
  `batch_number`, `manufacturer`, `expires_on`, `received_quantity` —
  migration `20261206_warehouse_purchases.sql`.

## Integração com a dispensação — decisão documentada

O almoxarifado e os medicamentos são dois estoques separados por decisão
de domínio (materiais gerais vs. `medication_lots`), e esta PR **não**
cria um terceiro sistema: a baixa do almoxarifado na dispensação usa a
mesma função FEFO da saída manual (`backend/src/services/warehouseStock.js`)
e as mesmas tabelas, na mesma transação da dispensação.

- O vínculo é explícito e opcional: um código de medicamento ↔ um item
  por unidade, criado por quem tem `warehouse.write`. Sem vínculo, nada
  muda na dispensação.
- O vínculo declara que aquele item do almoxarifado é a visão de
  almoxarifado do mesmo estoque físico do medicamento: dispensar baixa os
  dois saldos. Se o almoxarifado não tem estoque válido suficiente, a
  dispensação inteira é recusada (`409 INSUFFICIENT_WAREHOUSE_STOCK`) —
  o paciente não recebe o medicamento sem a baixa correspondente, e a
  baixa em `medication_lots` é desfeita junto.
- O vínculo **não** sincroniza os dois estoques fora da dispensação:
  entrar medicamento por `POST /api/v1/medication-lots` não aumenta o
  almoxarifado, e entrar material no almoxarifado não aumenta
  `medication_lots`. A entrada de medicamentos no almoxarifado deve ser
  feita por pedido de compra (recebimento) ou movimentação. Para
  desfazer o acoplamento, basta remover o vínculo.
- A resposta da dispensação inclui `warehouse: { itemId, allocations }`
  só quando houve baixa no almoxarifado; a auditoria da dispensação
  registra `warehouseItemId` e `warehouseAllocations` no metadata.

## Pedidos de compra — o que existe e o que não existe

- Criação em `draft`, ordenação (`ordered`), recebimento (`received`) e
  cancelamento (`cancelled` a partir de `draft`/`ordered`). Transição
  fora dessa ordem: `409 INVALID_PURCHASE_ORDER_TRANSITION`.
- O recebimento é total (todas as linhas, nas quantidades pedidas) e
  atômico: cria um lote por linha — ou soma ao lote existente de mesmo
  número para o item — e registra uma entrada (`receipt`) por linha, com
  motivo `Recebimento do pedido de compra #<id> (fornecedor <nome>)`. O
  lote pode ser informado no pedido ou só no recebimento (por linha, em
  `{ lines: [{ lineId, batchNumber, manufacturer, expiresOn }] }`). Lote
  vencido na data do recebimento: `409 EXPIRED_LOT_RECEIPT`, pedido
  continua no status anterior e nenhum lote é criado.
- Não existe recebimento parcial, nem integração automática com
  `purchase_requests` (solicitação com aprovação, na plataforma clínica):
  um pedido de compra é a execução da compra no almoxarifado, e a
  solicitação aprovada virar pedido continua sendo trabalho futuro.

## Banco de dados — o que falta (Neon, 07/12/2026)

O Neon está fora até **07/12/2026** (cota gratuita). Sem banco ativo, o
backend sobe sem Postgres e as rotas do almoxarifado respondem **503** —
isso é esperado, não é bug. Quando o Neon voltar:

1. Testar `GET https://projeto-sentinela-rwir.onrender.com/health`
   (esperado: 200 com `database: "connected"`).
2. Verificar se o banco voltou com as tabelas. Se voltou vazio, aplicar as
   **13 migrations** em ordem alfabética (agora incluindo
   `20261205_warehouse.sql`, `20261206_warehouse_dispensing_link.sql` e
   `20261206_warehouse_purchases.sql`):
   ```bash
   for f in database/migrations/*.sql; do echo "== $f"; psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$f"; done
   ```
3. (Opcional, demo) aplicar o seed sintético:
   ```bash
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f database/seeds-warehouse.sql
   ```
4. Testar a demo: login `admin: 123` → `/app/almoxarifado`.

Se o Neon não voltar, o caminho é o Prisma Postgres, documentado em
`docs/PRISMA_POSTGRES_SETUP.md` (criar/claim em até 72h, aplicar as 13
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
  `npm run test:unit`): validadores de item, de movimentação, de vínculo
  medicamento ↔ item e de pedido de compra/recebimento.
- `tests/warehouse-e2e.test.js` — HTTP contra servidor real (roda em
  `npm test`, depois de `tests/dispensing-e2e.test.js`): RBAC (médico só
  consulta, triagem nem consulta), cadastro + duplicado + inválido, lotes
  (inclui lote vencido recusado), saída FEFO em dois lotes, rollback após
  cada falha (saldo não muda), entrada/perda/ajustes, histórico completo e
  saldo final. Usuários de CI: `admin`, `ci.medico`, `ci.farmacia`,
  `ci.triagem` (unidade `ci-unit`).
- `tests/warehouse-integration-e2e.test.js` — HTTP contra servidor real
  (roda em `npm test`, depois de `tests/warehouse-e2e.test.js`, 3 logins:
  `admin`, `ci.medico`, `ci.farmacia` — dentro do limite pós-restart, ver
  `scripts/restart-server-for-ci.js`): vínculo medicamento ↔ item
  (duplicado, médico sem permissão, item inexistente), dispensação
  aprovada baixando os dois estoques via FEFO com movimentos vinculados à
  prescrição/dispensação, rollback total com almoxarifado insuficiente
  (`INSUFFICIENT_WAREHOUSE_STOCK`), lote vencido e prescrição rejeitada,
  medicamento sem vínculo e remoção do vínculo, pedidos de compra
  (criação/validação/RBAC, ordenação, recebimento com criação de lotes e
  entradas, transições inválidas, linha desconhecida, cancelamento e
  recebimento de lote vencido com rollback).

## Limitações (declaradas, não escondidas)

- Não há transferência de estoque entre unidades.
- Não há desativação de item pela interface (só `active` no banco).
- Não há integração automática com solicitação de compras
  (`purchase_requests`): o pedido de compra é criado à parte, e uma
  solicitação aprovada não vira pedido sozinha. O item crítico aparece no
  resumo, mas a compra continua manual até essa integração existir.
- Não há recebimento parcial de pedido de compra, nem interface React
  para vínculos e pedidos de compra (só API v1; a página
  `/app/almoxarifado` continua cobrindo itens, lotes e movimentações).
- Aceite do almoxarife/farmacêutico e validação clínica continuam pendentes,
  como o restante do TCC.
