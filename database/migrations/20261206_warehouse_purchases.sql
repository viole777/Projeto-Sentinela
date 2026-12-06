-- Pedidos de compra do almoxarifado — TCC Sentinela.
--
-- Sistema básico de compras, escopado por unidade como o restante do
-- almoxarifado: um pedido tem fornecedor, data prevista, linhas (item do
-- almoxarifado + quantidade + lote/fabricante/validade) e status
-- draft → ordered → received (ou cancelled a partir de draft/ordered).
-- O recebimento cria lotes (ou soma ao lote existente de mesmo número) e
-- registra entradas (receipt) em warehouse_movements, em uma única
-- transação com a mudança de status — sem lote criado, sem recebimento.
-- Não há recebimento parcial nesta versão: todas as linhas são recebidas
-- nas quantidades pedidas (o lote pode ser informado no pedido ou só no
-- recebimento, por linha).
--
-- Não confundir com purchase_requests (solicitação de compra com fluxo de
-- aprovação, migration 20261123_purchasing_professional_shifts.sql):
-- o pedido de compra é a execução da compra no almoxarifado; a
-- integração solicitação aprovada → pedido de compra é trabalho futuro.
--
-- Aplicação: psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f database/migrations/20261206_warehouse_purchases.sql
-- (ou via scripts/apply-clinical-platform-migration.js, que inclui este arquivo).
-- Idempotente (IF NOT EXISTS), no padrão das migrations existentes.
-- Requer a migration 20261205_warehouse.sql (warehouse_items/warehouse_lots).

CREATE TABLE IF NOT EXISTS warehouse_purchase_orders (
  id BIGSERIAL PRIMARY KEY,
  unit_id TEXT NOT NULL,
  supplier TEXT NOT NULL CHECK (length(btrim(supplier)) BETWEEN 2 AND 200),
  status TEXT NOT NULL CHECK (status IN ('draft', 'ordered', 'received', 'cancelled')) DEFAULT 'draft',
  expected_date DATE,
  notes TEXT CHECK (notes IS NULL OR length(notes) <= 2000),
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  received_at TIMESTAMPTZ,
  received_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_warehouse_purchase_orders_unit_status
  ON warehouse_purchase_orders (unit_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS warehouse_purchase_order_items (
  id BIGSERIAL PRIMARY KEY,
  order_id BIGINT NOT NULL REFERENCES warehouse_purchase_orders (id),
  item_id BIGINT NOT NULL REFERENCES warehouse_items (id),
  quantity NUMERIC(14, 3) NOT NULL CHECK (quantity > 0),
  batch_number TEXT CHECK (batch_number IS NULL OR length(btrim(batch_number)) BETWEEN 1 AND 120),
  manufacturer TEXT CHECK (manufacturer IS NULL OR length(manufacturer) <= 200),
  expires_on DATE,
  received_quantity NUMERIC(14, 3) NOT NULL DEFAULT 0 CHECK (received_quantity >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_warehouse_purchase_order_items_order
  ON warehouse_purchase_order_items (order_id);
