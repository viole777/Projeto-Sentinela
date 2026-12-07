-- Backfill de escopo da demo — TCC Sentinela.
--
-- Causa raiz (verificação ao vivo 2026-12-07): os 2 pacientes demo
-- (Paciente Casa Teste, id 1; guilherme, id 57) foram criados antes do
-- escopo por unidade (PR #95) e têm patients.unit_id NULL. O espelho
-- legado (backend/src/db.js) mapeia unidade: p.unit_id || null, e
-- patientInScope / filterByPatientScope (backend/src/services/legacyScope.js)
-- excluem pacientes sem unidade (falha fechada, coberta por
-- tests/bola-idor-scope.test.js). Por isso GET /pacientes, GET /triagem e
-- GET /fila retornavam 0 registros para usuários vinculados à UTI,
-- enquanto o dashboard — que conta cards.pacientes / cards.espera sem
-- filtro de unidade — mostrava 2 pacientes e 1 triagem aberta, e a fila
-- do dashboard listava a triagem do guilherme. A tabela triage não tem
-- coluna de unidade: a âncora de escopo é o paciente (via CPF), então
-- atribuir a unidade ao paciente resolve pacientes, triagem e fila juntas.
--
-- O modelo de escopo NÃO muda: nenhum filtro é afrouxado e nenhum papel
-- ganha permissão. Os registros legados sem unidade passam a pertencer à
-- única unidade ativa da demo (UTI). Em ambiente multi-unidade, este
-- backfill NÃO deve ser aplicado sem atribuir cada paciente à sua unidade
-- real.
--
-- Também vincula o usuário demo 'atendimento' à UTI (vínculo em
-- user_unit_memberships + users.unit), exatamente o que /app/acesso-unidade
-- faz (backend/src/routes/units.js). Sem ele, o atendimento via as telas
-- com o aviso UNIT_CONTEXT_REQUIRED e o dashboard dele contava 0 triagens.
--
-- Idempotente; pode rodar de novo sem efeito. Roda por último no runner
-- (scripts/apply-clinical-platform-migration.js), depois da criação de
-- institutional_units, users e user_unit_memberships.

UPDATE patients
   SET unit_id = 'UTI'
 WHERE unit_id IS NULL
   AND EXISTS (SELECT 1 FROM institutional_units WHERE unit_id = 'UTI' AND active = TRUE);

INSERT INTO user_unit_memberships (user_id, unit_id, is_default, active, created_by)
SELECT id, 'UTI', TRUE, TRUE, 'system'
  FROM users
 WHERE username = 'atendimento'
   AND EXISTS (SELECT 1 FROM institutional_units WHERE unit_id = 'UTI' AND active = TRUE)
ON CONFLICT (user_id, unit_id) DO UPDATE SET is_default = TRUE, active = TRUE;

UPDATE users
   SET unit = 'UTI'
 WHERE username = 'atendimento'
   AND unit IS NULL
   AND EXISTS (SELECT 1 FROM institutional_units WHERE unit_id = 'UTI' AND active = TRUE);
