'use strict';

/**
 * Escopo por unidade para as rotas legadas (backend/server.js).
 *
 * A unidade ativa do usuário vem da sessão (req.user.unit), definida no
 * login a partir de users.unit e alterável somente via
 * POST /api/v1/units/active, que valida o vínculo em
 * user_unit_memberships. A plataforma clínica versionada já filtra por
 * unidade no PostgreSQL; aqui o mesmo princípio é aplicado ao espelho
 * legado (readDB), onde o paciente é a âncora de escopo: um registro
 * clínico pertence à unidade do paciente que referencia.
 *
 * Regras (falha fechada):
 * - sem unidade ativa na sessão -> 409 UNIT_CONTEXT_REQUIRED;
 * - paciente sem unidade atribuída, ou de outra unidade -> fora de escopo;
 * - listas excluem registros fora de escopo; acessos diretos a um recurso
 *   fora de escopo -> 403 SCOPE_DENIED;
 * - registros sem paciente vinculado (órfãos) são excluídos das listas,
 *   exceto quando a rota opta explicitamente por keepUnattributed.
 *
 * Minimização de campos: o CPF é identificador operacional no frontend
 * legado (chave de fluxo entre lista -> triagem -> prontuário), por isso
 * ele só é devolvido completo a papéis com `patients.identity.read`. Sem
 * essa permissão, o CPF volta mascarado (`123***.***-01`, mesmo formato
 * de backend/src/services/resourceScope.js) e a atribuição de unidade do
 * registro nunca é exposta na resposta.
 *
 * Escopo deste módulo (TCC/demo): cobre as rotas legadas listadas em
 * docs/AUTHORIZATION_MATRIX.md. Não substitui revisão independente
 * BOLA/IDOR nem vínculo assistencial explícito (care team).
 */

const IDENTITY_READ_PERMISSION = 'patients.identity.read';

function normalizeRoleValue(role) {
  return String(role || '').trim().toLowerCase();
}

function normalizeCpf(value) {
  return String(value || '').replace(/\D/g, '');
}

/** Unidade ativa da sessão (string vazia quando não há). */
function activeUnitOf(req) {
  return String(req?.user?.unit || req?.user?.unidade || '').trim();
}

/** Unidade atribuída a um registro/paciente (string vazia quando não há). */
function recordUnit(record) {
  if (!record) return '';
  return String(record.unidade || record.unit || record.unit_id || '').trim();
}

/**
 * Exige unidade ativa. Retorna a unidade, ou responde 409
 * UNIT_CONTEXT_REQUIRED (mesmo código da plataforma clínica) e retorna null.
 */
function requireActiveUnit(req, res) {
  const unit = activeUnitOf(req);
  if (!unit) {
    res.status(409).json({
      erro: 'Selecione uma unidade ativa para acessar registros clínicos.',
      codigo: 'UNIT_CONTEXT_REQUIRED'
    });
    return null;
  }
  return unit;
}

/** Responde 403 SCOPE_DENIED para acesso a recurso fora da unidade ativa. */
function denyOutOfScope(res) {
  res.status(403).json({
    erro: 'Recurso fora da unidade ativa.',
    codigo: 'SCOPE_DENIED'
  });
  return false;
}

/** Paciente pertence à unidade ativa? Sem unidade atribuída -> fora de escopo. */
function patientInScope(patient, unit) {
  if (!patient || !unit) return false;
  return recordUnit(patient) === unit;
}

function patientByCpf(db, cpf) {
  const target = normalizeCpf(cpf);
  if (!target) return null;
  return (db?.pacientes || []).find(p => normalizeCpf(p.cpf) === target) || null;
}

function inScopePatientCpfs(db, unit) {
  const cpfs = new Set();
  for (const patient of db?.pacientes || []) {
    if (patientInScope(patient, unit)) cpfs.add(normalizeCpf(patient.cpf));
  }
  return cpfs;
}

/**
 * Filtra registros clínicos pela unidade do paciente-âncora (campo
 * pacienteCpf/cpf). Registros órfãos (paciente inexistente ou sem unidade)
 * são excluídos, a menos que `keepUnattributed` seja true — usado por
 * /alertas, cujos alertas sem paciente não carregam dado de paciente.
 */
function filterByPatientScope(records, db, unit, { keepUnattributed = false } = {}) {
  const allowed = inScopePatientCpfs(db, unit);
  return (records || []).filter(item => {
    const cpf = normalizeCpf(item?.pacienteCpf ?? item?.cpf ?? '');
    if (!cpf) return keepUnattributed;
    return allowed.has(cpf);
  });
}

/** Mascara CPF no formato 123***.***-01; retorna null se não tiver 11 dígitos. */
function maskCpf(cpf) {
  const digits = normalizeCpf(cpf);
  if (!/^\d{11}$/.test(digits)) return null;
  return digits.replace(/^(\d{3})(\d+)(\d{2})$/, '$1***.***-$3');
}

function canReadIdentity(permissions) {
  return (permissions || []).includes(IDENTITY_READ_PERMISSION);
}

/** CPF conforme a permissão: completo com patients.identity.read, mascarado sem ela. */
function cpfForPermissions(cpf, permissions) {
  if (canReadIdentity(permissions)) return cpf === undefined ? null : cpf;
  return maskCpf(cpf);
}

/**
 * Visão minimizada do paciente legado para listas/prontuário: mantém os
 * campos que as telas legadas usam (id, nome, tipo, perfil, status,
 * createdAt, updatedAt) e aplica a regra de CPF por permissão. A unidade
 * atribuída (unidade/unit_id) nunca é exposta.
 */
function minimizeLegacyPatient(patient, permissions = []) {
  if (!patient) return null;
  return {
    id: patient.id,
    nome: patient.nome,
    cpf: cpfForPermissions(patient.cpf, permissions),
    tipo: patient.tipo || null,
    perfil: patient.perfil || {},
    status: patient.status || null,
    createdAt: patient.createdAt || null,
    updatedAt: patient.updatedAt || null
  };
}

/** Mascara o pacienteCpf de um registro clínico quando o papel não lê identidade. */
function maskRecordCpf(record, permissions = []) {
  if (!record || record.pacienteCpf === undefined) return record;
  if (canReadIdentity(permissions)) return record;
  return { ...record, pacienteCpf: maskCpf(record.pacienteCpf) };
}

/**
 * Verifica o escopo de um paciente já resolvido pela rota. Retorna true
 * quando está na unidade ativa; caso contrário responde 403 SCOPE_DENIED
 * e retorna false. Paciente ausente (null) também é negado — a rota deve
 * tratar 404/400 antes, quando o recurso inexistente é um caso esperado.
 */
function assertPatientScope(req, res, patient, unit) {
  void req;
  if (!patientInScope(patient, unit)) return denyOutOfScope(res);
  return true;
}

module.exports = {
  IDENTITY_READ_PERMISSION,
  normalizeRoleValue,
  normalizeCpf,
  activeUnitOf,
  recordUnit,
  requireActiveUnit,
  denyOutOfScope,
  patientInScope,
  patientByCpf,
  inScopePatientCpfs,
  filterByPatientScope,
  maskCpf,
  canReadIdentity,
  cpfForPermissions,
  minimizeLegacyPatient,
  maskRecordCpf,
  assertPatientScope
};
