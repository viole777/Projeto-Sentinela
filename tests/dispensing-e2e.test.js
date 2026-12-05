'use strict';

// Testes E2E da dispensação versionada (P0-6, nível demo/TCC).
//
// Executado por `npm test` no CI, contra o servidor em execução com
// PostgreSQL 16 e dados sintéticos (mesma fase do smoke test). Cobre:
// FEFO por lote, baixa transacional de estoque, respeito à quantidade
// prescrita, rollback nos cenários de erro e bloqueio da rota legada.
//
// Dados 100% sintéticos: paciente sintético de CI (CPF 99999999999),
// códigos RENAME de teste (CI-DISP-0001/0002) e lotes com sufixo único
// por execução. A decisão profissional "approved" aqui é exercida pelo
// usuário sintético ci.medico (vínculo CNS/CBO de CI); NÃO equivale a
// aceite por farmacêutico habilitado nem a validação clínica.
// Ver docs/CLINICAL_PLATFORM_SCOPE.md.

const assert = require('node:assert/strict');

const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';
const CI_PATIENT_CPF = '99999999999';
const MED_A = 'CI-DISP-0001';
const MED_B = 'CI-DISP-0002';

async function request(path, options = {}) {
  const response = await fetch(new URL(path, BASE_URL), {
    ...options,
    headers: {
      ...(options.headers || {}),
    },
  });

  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }

  return { response, body };
}

function getCookieHeader(setCookieHeader) {
  if (!setCookieHeader) {
    return '';
  }

  return setCookieHeader
    .split(';')[0]
    .trim();
}

function assertCondition(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function addDays(days) {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
}

async function login(usuario, senha, role) {
  const result = await request('/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ usuario, senha }),
  });
  assertCondition(result.response.ok, `Login de ${usuario} falhou: ${JSON.stringify(result.body)}`);
  assertCondition(result.body?.role === role, `Role inesperada no login de ${usuario}: ${JSON.stringify(result.body)}`);
  const cookie = getCookieHeader(result.response.headers.get('set-cookie'));
  assertCondition(cookie, `Cookie de sessão não retornado no login de ${usuario}`);
  return cookie;
}

async function createPrescription(cookie, medicationCode, quantity) {
  const result = await request('/api/v1/prescriptions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      patientCpf: CI_PATIENT_CPF,
      medicationCode,
      medicationName: 'Medicamento sintético CI',
      dose: '500 mg',
      route: 'oral',
      frequency: 'a cada 8 horas',
      quantity,
    }),
  });
  assertCondition(result.response.status === 201, `Criação de prescrição falhou: HTTP ${result.response.status} ${JSON.stringify(result.body)}`);
  assertCondition(result.body?.item?.status === 'pending_professional_validation', `Prescrição deveria nascer pendente de validação profissional: ${JSON.stringify(result.body)}`);
  return result.body.item.id;
}

async function validatePrescription(cookie, prescriptionId, decision, reason) {
  const result = await request(`/api/v1/prescriptions/${prescriptionId}/validation`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ decision, reason }),
  });
  assertCondition(result.response.status === 201, `Validação ${decision} da prescrição ${prescriptionId} falhou: HTTP ${result.response.status} ${JSON.stringify(result.body)}`);
  assertCondition(result.body?.validation?.status === decision, `Validação deveria registrar ${decision}: ${JSON.stringify(result.body)}`);
}

async function createLot(cookie, { batch, medicationCode, expiresOn, quantity }) {
  const result = await request('/api/v1/medication-lots', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      medicationCode,
      medicationName: 'Medicamento sintético CI',
      batchNumber: batch,
      expiresOn,
      quantity,
    }),
  });
  assertCondition(result.response.status === 201, `Criação do lote ${batch} falhou: HTTP ${result.response.status} ${JSON.stringify(result.body)}`);
  assertCondition(result.body?.lot?.batch_number === batch, `Lote criado deveria retornar o lote ${batch}: ${JSON.stringify(result.body)}`);
}

async function lotQuantities(cookie) {
  const result = await request('/api/v1/medication-lots', { headers: { Cookie: cookie } });
  assertCondition(result.response.ok && Array.isArray(result.body?.items), `Consulta de lotes falhou: HTTP ${result.response.status}`);
  const map = {};
  for (const lot of result.body.items) {
    map[lot.batch_number] = Number(lot.quantity_available);
  }
  return map;
}

async function assertLots(cookie, expected, label) {
  const quantities = await lotQuantities(cookie);
  for (const [batch, quantity] of Object.entries(expected)) {
    assertCondition(
      quantities[batch] === quantity,
      `Saldo do lote ${batch} deveria ser ${quantity} (${label}), mas é ${quantities[batch]}`
    );
  }
}

async function dispense(cookie, prescriptionId, quantity) {
  return request(`/api/v1/prescriptions/${prescriptionId}/dispense`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ quantity }),
  });
}

function allocationsOf(body) {
  return (body?.allocations || []).map(a => ({ batch: a.batch, quantity: a.quantity }));
}

async function main() {
  if (!process.env.TEST_ADMIN_PASSWORD) {
    throw new Error('TEST_ADMIN_PASSWORD é obrigatório para o teste E2E de dispensação.');
  }
  const adminPassword = process.env.TEST_ADMIN_PASSWORD;
  const doctorPassword = process.env.TEST_DOCTOR_PASSWORD || adminPassword;
  const pharmacyPassword = process.env.TEST_PHARMACY_PASSWORD || adminPassword;
  const runId = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const earlyBatch = `CI-EARLY-${runId}`;
  const lateBatch = `CI-LATE-${runId}`;
  const expiredBatch = `CI-EXPIRED-${runId}`;
  const expiredOnlyBatch = `CI-EXPIRED-ONLY-${runId}`;
  const initialLots = { [earlyBatch]: 6, [lateBatch]: 6, [expiredBatch]: 100, [expiredOnlyBatch]: 50 };

  console.log('Iniciando testes E2E de dispensação versionada...');

  const adminCookie = await login('admin', adminPassword, 'admin');
  const doctorCookie = await login('ci.medico', doctorPassword, 'medico');
  const pharmacistCookie = await login('ci.farmacia', pharmacyPassword, 'farmacia');

  // 1. Catálogo RENAME sintético: pré-requisito da prescrição e do lote.
  const catalogImport = await request('/api/v1/catalogs/RENAME/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      sourceVersion: 'CI-E2E-1',
      entries: [
        { code: MED_A, label: 'Paracetamol 500 mg (sintético CI)' },
        { code: MED_B, label: 'Dipirona 500 mg (sintético CI)' },
      ],
    }),
  });
  assertCondition(catalogImport.response.status === 201, `Importação RENAME sintética falhou: HTTP ${catalogImport.response.status} ${JSON.stringify(catalogImport.body)}`);
  assertCondition(catalogImport.body?.imported === 2, `Importação RENAME deveria importar 2 códigos: ${JSON.stringify(catalogImport.body)}`);

  // 2. Lotes: o de validade mais distante é criado primeiro, para provar que
  // a ordem de consumo é por validade (FEFO), não por inserção.
  await createLot(pharmacistCookie, { batch: lateBatch, medicationCode: MED_A, expiresOn: addDays(180), quantity: 6 });
  await createLot(pharmacistCookie, { batch: earlyBatch, medicationCode: MED_A, expiresOn: addDays(30), quantity: 6 });
  await createLot(pharmacistCookie, { batch: expiredBatch, medicationCode: MED_A, expiresOn: addDays(-30), quantity: 100 });
  await createLot(pharmacistCookie, { batch: expiredOnlyBatch, medicationCode: MED_B, expiresOn: addDays(-30), quantity: 50 });
  await assertLots(pharmacistCookie, initialLots, 'lotes iniciais');

  // 3. Prescrição sem validação profissional não dispensa (rollback).
  const prescriptionA = await createPrescription(doctorCookie, MED_A, 10);
  const notValidated = await dispense(pharmacistCookie, prescriptionA, 1);
  assertCondition(notValidated.response.status === 409, `Dispensação sem validação deveria ser 409: HTTP ${notValidated.response.status} ${JSON.stringify(notValidated.body)}`);
  assertCondition(notValidated.body?.codigo === 'PRESCRIPTION_NOT_VALIDATED', `Dispensação sem validação deveria retornar PRESCRIPTION_NOT_VALIDATED: ${JSON.stringify(notValidated.body)}`);
  await assertLots(pharmacistCookie, initialLots, 'rollback: prescrição sem validação');

  // 4. Validação aprovada + dispensação FEFO em duas parciais.
  await validatePrescription(doctorCookie, prescriptionA, 'approved');
  const first = await dispense(pharmacistCookie, prescriptionA, 4);
  assertCondition(first.response.status === 201, `Primeira dispensação parcial falhou: HTTP ${first.response.status} ${JSON.stringify(first.body)}`);
  assertCondition(first.body?.fefo === true, `Dispensação deveria sinalizar fefo=true: ${JSON.stringify(first.body)}`);
  assert.deepEqual(
    allocationsOf(first.body),
    [{ batch: earlyBatch, quantity: 4 }],
    'primeira parcial deve sair do lote de validade mais próxima'
  );
  await assertLots(pharmacistCookie, { ...initialLots, [earlyBatch]: 2 }, 'baixa da primeira parcial');

  const second = await dispense(pharmacistCookie, prescriptionA, 6);
  assertCondition(second.response.status === 201, `Segunda dispensação parcial falhou: HTTP ${second.response.status} ${JSON.stringify(second.body)}`);
  assert.deepEqual(
    allocationsOf(second.body),
    [{ batch: earlyBatch, quantity: 2 }, { batch: lateBatch, quantity: 4 }],
    'segunda parcial deve esgotar o lote mais próximo e completar no seguinte (FEFO)'
  );
  const afterDispensed = { ...initialLots, [earlyBatch]: 0, [lateBatch]: 2 };
  await assertLots(pharmacistCookie, afterDispensed, 'baixa da segunda parcial');

  // Histórico registra as duas baixas e soma exatamente o prescrito.
  const history = await request('/api/v1/dispensations', { headers: { Cookie: pharmacistCookie } });
  assertCondition(history.response.ok && Array.isArray(history.body?.items), `Histórico de dispensações falhou: HTTP ${history.response.status}`);
  // IDs BIGINT chegam como string no JSON, mas prescriptionRecordId dentro do
  // jsonb é número: comparar numericamente.
  const eventsA = history.body.items.filter(item => Number(item?.data?.prescriptionRecordId) === Number(prescriptionA));
  assertCondition(eventsA.length === 2, `Histórico deveria ter 2 dispensações da prescrição ${prescriptionA}, mas tem ${eventsA.length}`);
  assertCondition(
    eventsA.reduce((sum, item) => sum + Number(item.data.quantity || 0), 0) === 10,
    'histórico deveria somar 10 unidades dispensadas da prescrição'
  );

  // 5. Quantidade prescrita respeitada: 10/10 já dispensados.
  const exceeded = await dispense(pharmacistCookie, prescriptionA, 1);
  assertCondition(exceeded.response.status === 409, `Dispensação acima do prescrito deveria ser 409: HTTP ${exceeded.response.status} ${JSON.stringify(exceeded.body)}`);
  assertCondition(exceeded.body?.codigo === 'PRESCRIPTION_QUANTITY_EXCEEDED', `Dispensação acima do prescrito deveria retornar PRESCRIPTION_QUANTITY_EXCEEDED: ${JSON.stringify(exceeded.body)}`);
  await assertLots(pharmacistCookie, afterDispensed, 'rollback: quantidade prescrita excedida');

  // 6. Estoque válido insuficiente (restam só 2 unidades válidas de MED_A).
  const prescriptionB = await createPrescription(doctorCookie, MED_A, 50);
  await validatePrescription(doctorCookie, prescriptionB, 'approved');
  const noStock = await dispense(pharmacistCookie, prescriptionB, 50);
  assertCondition(noStock.response.status === 409, `Dispensação sem estoque deveria ser 409: HTTP ${noStock.response.status} ${JSON.stringify(noStock.body)}`);
  assertCondition(noStock.body?.codigo === 'INSUFFICIENT_VALID_STOCK', `Dispensação sem estoque deveria retornar INSUFFICIENT_VALID_STOCK: ${JSON.stringify(noStock.body)}`);
  await assertLots(pharmacistCookie, afterDispensed, 'rollback: estoque insuficiente');

  // 7. Validação rejeitada não autoriza dispensação.
  const prescriptionC = await createPrescription(doctorCookie, MED_A, 5);
  await validatePrescription(doctorCookie, prescriptionC, 'rejected', 'Rejeição sintética para teste E2E.');
  const rejected = await dispense(pharmacistCookie, prescriptionC, 5);
  assertCondition(rejected.response.status === 409, `Dispensação de prescrição rejeitada deveria ser 409: HTTP ${rejected.response.status} ${JSON.stringify(rejected.body)}`);
  assertCondition(rejected.body?.codigo === 'PRESCRIPTION_NOT_VALIDATED', `Dispensação de prescrição rejeitada deveria retornar PRESCRIPTION_NOT_VALIDATED: ${JSON.stringify(rejected.body)}`);
  await assertLots(pharmacistCookie, afterDispensed, 'rollback: validação rejeitada');

  // 8. Somente lote vencido: validade vencida não conta como estoque válido.
  const prescriptionD = await createPrescription(doctorCookie, MED_B, 5);
  await validatePrescription(doctorCookie, prescriptionD, 'approved');
  const expiredOnly = await dispense(pharmacistCookie, prescriptionD, 5);
  assertCondition(expiredOnly.response.status === 409, `Dispensação com só lote vencido deveria ser 409: HTTP ${expiredOnly.response.status} ${JSON.stringify(expiredOnly.body)}`);
  assertCondition(expiredOnly.body?.codigo === 'INSUFFICIENT_VALID_STOCK', `Dispensação com só lote vencido deveria retornar INSUFFICIENT_VALID_STOCK: ${JSON.stringify(expiredOnly.body)}`);
  await assertLots(pharmacistCookie, afterDispensed, 'rollback: lote vencido ignorado');

  // 9. Prescrição corrigida (versionada): a versão original não dispensa mais.
  const prescriptionE = await createPrescription(doctorCookie, MED_A, 8);
  const correction = await request(`/api/v1/prescriptions/${prescriptionE}/corrections`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: doctorCookie },
    body: JSON.stringify({
      patientCpf: CI_PATIENT_CPF,
      medicationCode: MED_A,
      medicationName: 'Paracetamol 500 mg (sintético CI)',
      dose: '500 mg',
      route: 'oral',
      frequency: 'a cada 8 horas',
      quantity: 5,
    }),
  });
  assertCondition(correction.response.status === 201, `Correção da prescrição falhou: HTTP ${correction.response.status} ${JSON.stringify(correction.body)}`);
  assertCondition(Number(correction.body?.item?.supersedes_id) === Number(prescriptionE), `Correção deveria referenciar a prescrição original: ${JSON.stringify(correction.body)}`);
  const superseded = await dispense(pharmacistCookie, prescriptionE, 1);
  assertCondition(superseded.response.status === 409, `Dispensação de prescrição corrigida deveria ser 409: HTTP ${superseded.response.status} ${JSON.stringify(superseded.body)}`);
  assertCondition(superseded.body?.codigo === 'PRESCRIPTION_SUPERSEDED', `Dispensação de prescrição corrigida deveria retornar PRESCRIPTION_SUPERSEDED: ${JSON.stringify(superseded.body)}`);
  await assertLots(pharmacistCookie, afterDispensed, 'rollback: prescrição corrigida');

  // 10. Validações de entrada: quantidade inválida e prescrição inexistente.
  const badQuantity = await dispense(pharmacistCookie, prescriptionB, 0);
  assertCondition(badQuantity.response.status === 400, `Dispensação com quantidade 0 deveria ser 400: HTTP ${badQuantity.response.status}`);
  const missing = await dispense(pharmacistCookie, 999999999, 1);
  assertCondition(missing.response.status === 404, `Dispensação de prescrição inexistente deveria ser 404: HTTP ${missing.response.status}`);

  // 11. Rota legada continua bloqueada: farmácia recebe 400 com o código de
  // migração para a API versionada; médico nem tem permissão de dispensar.
  const legacyPharmacist = await request('/farmacia/dispensar', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: pharmacistCookie },
    body: JSON.stringify({ consultaId: 999999 }),
  });
  assertCondition(legacyPharmacist.response.status === 400, `Rota legada deveria ser 400 para farmácia: HTTP ${legacyPharmacist.response.status}`);
  assertCondition(legacyPharmacist.body?.codigo === 'USE_VERSIONED_PRESCRIPTION_DISPENSING', `Rota legada deveria retornar USE_VERSIONED_PRESCRIPTION_DISPENSING: ${JSON.stringify(legacyPharmacist.body)}`);
  const legacyDoctor = await request('/farmacia/dispensar', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: doctorCookie },
    body: JSON.stringify({ consultaId: 999999 }),
  });
  assertCondition(legacyDoctor.response.status === 403, `Rota legada deveria ser 403 para médico: HTTP ${legacyDoctor.response.status}`);

  // 12. Saldo final dos lotes confirma que só as dispensações válidas baixaram.
  await assertLots(pharmacistCookie, afterDispensed, 'saldo final dos lotes');

  console.log('Testes E2E de dispensação versionada concluídos com sucesso.');
}

main().catch((error) => {
  console.error('Teste E2E de dispensação falhou:', error.message || error);
  process.exit(1);
});
