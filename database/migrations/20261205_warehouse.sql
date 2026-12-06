-- Almoxarifado (materiais gerais, não-medicamentosos) — TCC Sentinela.
--
-- Domínio separado dos lotes de medicamentos (medication_lots, migration
-- 20261112_clinical_platform.sql): aqui ficam materiais como luvas,
-- seringas, gazes, álcool 70%, EPIs e itens de limpeza/escritório.
-- Todas as tabelas são escopadas por unidade (unit_id) e idempotentes
-- (IF NOT EXISTS / ON CONFLICT DO NOTHING), no padrão das migrations
-- existentes. Movimentações são append-only (trigger): correção se faz com
-- um movimento novo, nunca com UPDATE/DELETE.
--
-- Aplicação: psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f database/migrations/20261205_warehouse.sql
-- (ou via scripts/apply-clinical-platform-migration.js, que inclui este arquivo).
-- Sem banco ativo (Neon fora até 07/12/2026), esta migration fica pendente:
-- o backend responde 503 CLINICAL_PLATFORM_SCHEMA_UNAVAILABLE até ela ser aplicada.

CREATE TABLE IF NOT EXISTS warehouse_items (
  id BIGSERIAL PRIMARY KEY,
  unit_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 200),
  category TEXT NOT NULL CHECK (category IN ('material_medico', 'epi', 'limpeza', 'higiene', 'escritorio', 'manutencao', 'outros')),
  unit_of_measure TEXT NOT NULL CHECK (unit_of_measure IN ('unidade', 'caixa', 'pacote', 'litro', 'kg', 'metro', 'rolo', 'frasco')),
  minimum_quantity NUMERIC(14, 3) NOT NULL DEFAULT 0 CHECK (minimum_quantity >= 0),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (name, unit_id)
);
CREATE INDEX IF NOT EXISTS idx_warehouse_items_unit_name ON warehouse_items (unit_id, name);
CREATE INDEX IF NOT EXISTS idx_warehouse_items_unit_category ON warehouse_items (unit_id, category);

CREATE TABLE IF NOT EXISTS warehouse_lots (
  id BIGSERIAL PRIMARY KEY,
  item_id BIGINT NOT NULL REFERENCES warehouse_items (id),
  batch_number TEXT NOT NULL CHECK (length(btrim(batch_number)) BETWEEN 1 AND 120),
  manufacturer TEXT CHECK (manufacturer IS NULL OR length(manufacturer) <= 200),
  expires_on DATE,
  quantity_available NUMERIC(14, 3) NOT NULL CHECK (quantity_available >= 0),
  unit_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (item_id, batch_number, unit_id)
);
CREATE INDEX IF NOT EXISTS idx_warehouse_lots_fefo ON warehouse_lots (unit_id, item_id, expires_on NULLS LAST, id);
CREATE INDEX IF NOT EXISTS idx_warehouse_lots_item ON warehouse_lots (item_id, expires_on);

CREATE TABLE IF NOT EXISTS warehouse_movements (
  id BIGSERIAL PRIMARY KEY,
  lot_id BIGINT NOT NULL REFERENCES warehouse_lots (id),
  item_id BIGINT NOT NULL REFERENCES warehouse_items (id),
  unit_id TEXT NOT NULL,
  movement_type TEXT NOT NULL CHECK (movement_type IN ('receipt', 'issue', 'loss', 'adjustment')),
  quantity NUMERIC(14, 3) NOT NULL CHECK (quantity > 0),
  delta NUMERIC(14, 3) NOT NULL CHECK (delta <> 0),
  reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 2000),
  created_by TEXT NOT NULL,
  created_by_role TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (movement_type = 'receipt' AND delta = quantity)
    OR (movement_type = 'issue' AND delta = -quantity)
    OR (movement_type = 'loss' AND delta = -quantity)
    OR (movement_type = 'adjustment' AND ABS(delta) = quantity)
  )
);
CREATE INDEX IF NOT EXISTS idx_warehouse_movements_unit_created ON warehouse_movements (unit_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_warehouse_movements_lot ON warehouse_movements (lot_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_warehouse_movements_item ON warehouse_movements (item_id, created_at DESC);

CREATE OR REPLACE FUNCTION sentinela_reject_warehouse_movement_mutation() RETURNS trigger LANGUAGE plpgsql AS $warehouse$
BEGIN
  RAISE EXCEPTION 'warehouse movements are append-only; record a compensating movement';
END;
$warehouse$;
DROP TRIGGER IF EXISTS warehouse_movements_immutable ON warehouse_movements;
CREATE TRIGGER warehouse_movements_immutable BEFORE UPDATE OR DELETE ON warehouse_movements
FOR EACH ROW EXECUTE FUNCTION sentinela_reject_warehouse_movement_mutation();

-- Permissões do módulo (espelham ROLE_PERMISSIONS em backend/src/db.js;
-- syncBuiltInRolePermissions reconcilia as concessões a cada boot).
INSERT INTO permissions (name) VALUES ('warehouse.read'), ('warehouse.write') ON CONFLICT (name) DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM roles r
  JOIN permissions p ON
    (r.name IN ('admin', 'almoxarife', 'farmacia') AND p.name IN ('warehouse.read', 'warehouse.write'))
    OR (r.name IN ('cardiologist', 'medico', 'enfermagem', 'direcao') AND p.name = 'warehouse.read')
ON CONFLICT DO NOTHING;
