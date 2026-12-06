-- Permitir a ação 'delete' em clinical_audit_events — TCC Sentinela.
--
-- Causa raiz (CI da PR #101, run 47652807345): o DELETE de vínculo
-- medicamento ↔ almoxarifado (backend/src/routes/warehouse.js) registra a
-- remoção em clinical_audit_events com action='delete', mas o CHECK
-- criado pela migration 20261112_clinical_platform.sql só permite
-- create/read/update/export/sign_request/access_denied. O INSERT de auditoria
-- violava o CHECK (23514) e o handler devolvia 500 WAREHOUSE_UNAVAILABLE.
-- A criação do vínculo funcionava porque audita com action='create',
-- que é permitida — por isso só a remoção falhava.
--
-- A remoção de um vínculo é um evento que deve ficar na trilha de auditoria
-- (a tabela é append-only); esconder a remoção como 'update' falsificaria
-- o registro. O conserto correto é ampliar o CHECK, não trocar a ação.
--
-- Aplicação: psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f database/migrations/20261206_warehouse_audit_delete_action.sql
-- (ou via scripts/apply-clinical-platform-migration.js, que inclui este arquivo).
-- Idempotente (DROP CONSTRAINT IF EXISTS / ADD CONSTRAINT), no padrão das
-- migrations existentes. Deve rodar depois de 20261112_clinical_platform.sql.

ALTER TABLE clinical_audit_events DROP CONSTRAINT IF EXISTS clinical_audit_events_action_check;
ALTER TABLE clinical_audit_events ADD CONSTRAINT clinical_audit_events_action_check CHECK (action IN ('create','read','update','delete','export','sign_request','access_denied'));
