-- Vínculo medicamento (prescrição) ↔ item do almoxarifado — TCC Sentinela.
--
-- Permite que a dispensação de uma prescrição aprovada baixe também o
-- estoque do almoxarifado, na mesma transação, reutilizando a baixa FEFO
-- de warehouse_lots/warehouse_movements (backend/src/services/warehouseStock.js).
-- O vínculo é explícito (um código de medicamento ↔ um item por unidade),
-- nunca por adivinhação de nome: sem vínculo, a dispensação continua
-- baixando só medication_lots, como antes.
--
-- warehouse_movements ganha as colunas opcionais prescription_record_id e
-- dispensation_record_id (FK para clinical_records) para ligar cada baixa
-- do almoxarifado à prescrição/dispensação que a originou.
--
-- Aplicação: psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f database/migrations/20261206_warehouse_dispensing_link.sql
-- (ou via scripts/apply-clinical-platform-migration.js, que inclui este arquivo).
-- Idempotente (IF NOT EXISTS / ADD COLUMN IF NOT EXISTS), no padrão das migrations
-- existentes. Requer a migration 20261112_clinical_platform.sql (clinical_records)
-- e a 20261205_warehouse.sql (warehouse_items/warehouse_lots/warehouse_movements).

CREATE TABLE IF NOT EXISTS warehouse_item_medications (
  id BIGSERIAL PRIMARY KEY,
  unit_id TEXT NOT NULL,
  warehouse_item_id BIGINT NOT NULL REFERENCES warehouse_items (id),
  medication_code TEXT NOT NULL CHECK (length(btrim(medication_code)) BETWEEN 1 AND 120),
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (unit_id, medication_code),
  UNIQUE (unit_id, warehouse_item_id)
);
CREATE INDEX IF NOT EXISTS idx_warehouse_item_medications_unit_code
  ON warehouse_item_medications (unit_id, medication_code);

ALTER TABLE warehouse_movements
  ADD COLUMN IF NOT EXISTS prescription_record_id BIGINT REFERENCES clinical_records (id);
ALTER TABLE warehouse_movements
  ADD COLUMN IF NOT EXISTS dispensation_record_id BIGINT REFERENCES clinical_records (id);
CREATE INDEX IF NOT EXISTS idx_warehouse_movements_prescription
  ON warehouse_movements (prescription_record_id);
CREATE INDEX IF NOT EXISTS idx_warehouse_movements_dispensation
  ON warehouse_movements (dispensation_record_id);
