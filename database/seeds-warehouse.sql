-- Seed sintético OPCIONAL do Almoxarifado (DEMO/TCC apenas — nunca dados reais).
-- Aplicar DEPOIS das migrations, quando o banco voltar (Neon, 07/12/2026):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f database/seeds-warehouse.sql
-- Cria itens/lotes de demonstração para cada unidade ativa, de forma
-- idempotente (ON CONFLICT DO NOTHING / NOT EXISTS). Não faz parte do CI:
-- os testes E2E criam os próprios dados sintéticos na unidade ci-unit.
-- Um dos lotes (N95-2025-009) nasce vencido de propósito, para a demo
-- mostrar a lista de vencidos; os demais vencem entre 20 e 365 dias.

INSERT INTO warehouse_items (unit_id, name, category, unit_of_measure, minimum_quantity, created_by)
SELECT unit_id, 'Luvas de procedimento', 'material_medico', 'caixa', 10, 'seed-tcc'
  FROM institutional_units WHERE active = TRUE
ON CONFLICT (name, unit_id) DO NOTHING;

INSERT INTO warehouse_items (unit_id, name, category, unit_of_measure, minimum_quantity, created_by)
SELECT unit_id, 'Seringa descartável 10 ml', 'material_medico', 'caixa', 20, 'seed-tcc'
  FROM institutional_units WHERE active = TRUE
ON CONFLICT (name, unit_id) DO NOTHING;

INSERT INTO warehouse_items (unit_id, name, category, unit_of_measure, minimum_quantity, created_by)
SELECT unit_id, 'Gaze estéril 7,5 x 7,5', 'material_medico', 'pacote', 30, 'seed-tcc'
  FROM institutional_units WHERE active = TRUE
ON CONFLICT (name, unit_id) DO NOTHING;

INSERT INTO warehouse_items (unit_id, name, category, unit_of_measure, minimum_quantity, created_by)
SELECT unit_id, 'Álcool 70% 1 L', 'limpeza', 'frasco', 12, 'seed-tcc'
  FROM institutional_units WHERE active = TRUE
ON CONFLICT (name, unit_id) DO NOTHING;

INSERT INTO warehouse_items (unit_id, name, category, unit_of_measure, minimum_quantity, created_by)
SELECT unit_id, 'Máscara N95', 'epi', 'unidade', 50, 'seed-tcc'
  FROM institutional_units WHERE active = TRUE
ON CONFLICT (name, unit_id) DO NOTHING;

INSERT INTO warehouse_lots (item_id, batch_number, manufacturer, expires_on, quantity_available, unit_id)
SELECT i.id, 'LUV-2026-001', 'Fornecedor Sintético', CURRENT_DATE + 180, 40, i.unit_id
  FROM warehouse_items i WHERE i.name = 'Luvas de procedimento'
ON CONFLICT (item_id, batch_number, unit_id) DO NOTHING;

INSERT INTO warehouse_lots (item_id, batch_number, manufacturer, expires_on, quantity_available, unit_id)
SELECT i.id, 'LUV-2025-014', 'Fornecedor Sintético', CURRENT_DATE + 20, 15, i.unit_id
  FROM warehouse_items i WHERE i.name = 'Luvas de procedimento'
ON CONFLICT (item_id, batch_number, unit_id) DO NOTHING;

INSERT INTO warehouse_lots (item_id, batch_number, manufacturer, expires_on, quantity_available, unit_id)
SELECT i.id, 'SER-2026-002', 'Fornecedor Sintético', CURRENT_DATE + 365, 100, i.unit_id
  FROM warehouse_items i WHERE i.name = 'Seringa descartável 10 ml'
ON CONFLICT (item_id, batch_number, unit_id) DO NOTHING;

INSERT INTO warehouse_lots (item_id, batch_number, manufacturer, expires_on, quantity_available, unit_id)
SELECT i.id, 'GAZ-2026-003', 'Fornecedor Sintético', CURRENT_DATE + 90, 50, i.unit_id
  FROM warehouse_items i WHERE i.name = 'Gaze estéril 7,5 x 7,5'
ON CONFLICT (item_id, batch_number, unit_id) DO NOTHING;

INSERT INTO warehouse_lots (item_id, batch_number, manufacturer, expires_on, quantity_available, unit_id)
SELECT i.id, 'ALC-2026-004', 'Fornecedor Sintético', CURRENT_DATE + 240, 24, i.unit_id
  FROM warehouse_items i WHERE i.name = 'Álcool 70% 1 L'
ON CONFLICT (item_id, batch_number, unit_id) DO NOTHING;

INSERT INTO warehouse_lots (item_id, batch_number, manufacturer, expires_on, quantity_available, unit_id)
SELECT i.id, 'N95-2026-005', 'Fornecedor Sintético', CURRENT_DATE + 300, 120, i.unit_id
  FROM warehouse_items i WHERE i.name = 'Máscara N95'
ON CONFLICT (item_id, batch_number, unit_id) DO NOTHING;

INSERT INTO warehouse_lots (item_id, batch_number, manufacturer, expires_on, quantity_available, unit_id)
SELECT i.id, 'N95-2025-009', 'Fornecedor Sintético', CURRENT_DATE - 10, 8, i.unit_id
  FROM warehouse_items i WHERE i.name = 'Máscara N95'
ON CONFLICT (item_id, batch_number, unit_id) DO NOTHING;

-- Uma entrada (receipt) por lote, para o histórico de movimentações da demo.
INSERT INTO warehouse_movements (lot_id, item_id, unit_id, movement_type, quantity, delta, reason, created_by, created_by_role)
SELECT l.id, l.item_id, l.unit_id, 'receipt', l.quantity_available, l.quantity_available,
       'Seed sintético de demonstração (TCC)', 'seed-tcc', 'admin'
  FROM warehouse_lots l
 WHERE l.batch_number IN ('LUV-2026-001', 'LUV-2025-014', 'SER-2026-002', 'GAZ-2026-003', 'ALC-2026-004', 'N95-2026-005', 'N95-2025-009')
   AND NOT EXISTS (
     SELECT 1 FROM warehouse_movements m
      WHERE m.lot_id = l.id AND m.movement_type = 'receipt'
        AND m.reason = 'Seed sintético de demonstração (TCC)'
   );
