'use strict';

// Testes E2E da integração almoxarifado ↔ dispensação e do sistema de
// compras do almoxarifado (TCC Sentinela).
//
// Executado por `npm test` no CI, depois de tests/warehouse-e2e.test.js,
// contra o servidor em execução com PostgreSQL 16 e dados sintéticos
// (mesma fase do smoke test). Cobre:
// - dispensação de prescrição aprovada baixa o estoque do almoxarifado
//   (FEFO) na mesma transação, com movimento em warehouse_movements
//   vinculado à prescrição/dispensação;
// - rollback total quando o almoxarifado não tem estoque válido, quando o
//   medicamento só tem lote vencido e quando a prescrição foi rejeitada:
//   nem medication_lots nem warehouse_lots mudam;
// - medicamento sem vínculo dispensa só de medication_lots, e remover o
//   vínculo volta a dispensar só de medication_lots;
// - pedidos de compra: criação, ordenação, recebimento (cria lotes e
//   entradas), transições inválidas e recebimento de lote vencido.
//
// Dados 100% sintéticos: paciente sintético de CI (CPF 99999999999),
// códigos RENAME de teste (CI-INT-0001/0002/0003), itens e lotes com
// sufixo único por execução. A decisão profissional "approved" aqui é
// exercida pelo usuário sintético ci.medico (vínculo CNS/CBO de CI); NÃO
// equivale a aceite por farmacêutico habilitado nem a validação clínica.
// Ver docs/CLINICAL_PLATFORM_SCOPE.md e docs/WAREHOUSE.md.

const assert = require('node:assert/strict');

const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';
const CI_PATIENT_CPF = '99999999999';
const MED_LINKED = 'CI-INT-0001';
const MED_UNLINKED = 'CI-INT-0002';
const MED_EXPIRED = 'CI-INT-0003';

async function request(path, options = {}) {
  const response = await fetch(new URL(path, BASE_URL), {
    ...options,
    headers: { ...(options.headers || {}) },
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

async function createWarehouseItem(cookie, payload) {
  const result = await request('/api/v1/warehouse-items', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(payload),
  });
  assertCondition(result.response.status === 201, `Criação do item do almoxarifado falhou: HTTP ${result.response.status} ${JSON.stringify(result.body)}`);
  return Number(result.body?.item?.id);
}

async function createWarehouseLot(cookie, payload) {
  const result = await request('/api/v1/warehouse-lots', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(payload),
  });
  assertCondition(result.response.status === 201, `Criação do lote do almoxarifado falhou: HTTP ${result.response.status} ${JSON.stringify(result.body)}`);
}

async function warehouseLotQuantities(cookie, itemId) {
  const result = await request(`/api/v1/warehouse-lots?itemId=${itemId}`, { headers: { Cookie: cookie } });
  assertCondition(result.response.ok && Array.isArray(result.body?.items), `Consulta de lotes do almoxarifado falhou: HTTP ${result.response.status}`);
  const map = {};
  for (const lot of result.body.items) {
    map[lot.batchNumber] = Number(lot.quantityAvailable);
  }
  return map;
}

async function assertWarehouseLots(cookie, itemId, expected, label) {
  const quantities = await warehouseLotQuantities(cookie, itemId);
  for (const [batch, quantity] of Object.entries(expected)) {
    assertCondition(
      quantities[batch] === quantity,
      `Saldo do lote ${batch} do almoxarifado deveria ser ${quantity} (${label}), mas é ${quantities[batch]}`
    );
  }
}

async function createMedicationLot(cookie, { batch, medicationCode, expiresOn, quantity }) {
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
  assertCondition(result.response.status === 201, `Criação do lote de medicamento ${batch} falhou: HTTP ${result.response.status} ${JSON.stringify(result.body)}`);
}

async function medicationLotQuantities(cookie) {
  const result = await request('/api/v1/medication-lots', { headers: { Cookie: cookie } });
  assertCondition(result.response.ok && Array.isArray(result.body?.items), `Consulta de lotes de medicamentos falhou: HTTP ${result.response.status}`);
  const map = {};
  for (const lot of result.body.items) {
    map[lot.batch_number] = Number(lot.quantity_available);
  }
  return map;
}

async function assertMedicationLots(cookie, expected, label) {
  const quantities = await medicationLotQuantities(cookie);
  for (const [batch, quantity] of Object.entries(expected)) {
    assertCondition(
      quantities[batch] === quantity,
      `Saldo do lote de medicamento ${batch} deveria ser ${quantity} (${label}), mas é ${quantities[batch]}`
    );
  }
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
  return result.body.item.id;
}

async function validatePrescription(cookie, prescriptionId, decision, reason) {
  const result = await request(`/api/v1/prescriptions/${prescriptionId}/validation`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ decision, reason }),
  });
  assertCondition(result.response.status === 201, `Validação ${decision} da prescrição ${prescriptionId} falhou: HTTP ${result.response.status} ${JSON.stringify(result.body)}`);
}

async function dispense(cookie, prescriptionId, quantity) {
  return request(`/api/v1/prescriptions/${prescriptionId}/dispense`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ quantity }),
  });
}

function allocationsOf(body) {
  return (body?.allocations || []).map((a) => ({ batch: a.batch, quantity: a.quantity }));
}

function warehouseAllocationsOf(body) {
  return (body?.warehouse?.allocations || []).map((a) => ({ batch: a.batchNumber, quantity: a.quantity }));
}

async function createPurchaseOrder(cookie, payload) {
  return request('/api/v1/warehouse-purchase-orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(payload),
  });
}

async function getPurchaseOrder(cookie, orderId) {
  return request(`/api/v1/warehouse-purchase-orders/${orderId}`, { headers: { Cookie: cookie } });
}

async function transitionPurchaseOrder(cookie, orderId, action, payload) {
  return request(`/api/v1/warehouse-purchase-orders/${orderId}/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(payload || {}),
  });
}

async function main() {
  if (!process.env.TEST_ADMIN_PASSWORD) {
    throw new Error('TEST_ADMIN_PASSWORD é obrigatório para o teste E2E de integração do almoxarifado.');
  }
  const adminPassword = process.env.TEST_ADMIN_PASSWORD;
  const doctorPassword = process.env.TEST_DOCTOR_PASSWORD || adminPassword;
  const pharmacyPassword = process.env.TEST_PHARMACY_PASSWORD || adminPassword;
  const runId = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const itemName = `CI-WH-MED-${runId}`;
  const item2Name = `CI-WH-MED2-${runId}`;
  const whEarly = `CI-WH-EARLY-${runId}`;
  const whLate = `CI-WH-LATE-${runId}`;
  const medEarly = `CI-MED-EARLY-${runId}`;
  const medLate = `CI-MED-LATE-${runId}`;
  const medTop = `CI-MED-TOP-${runId}`;
  const medUnlinked = `CI-MED-NL-${runId}`;
  const medExpired = `CI-MED-EXP-${runId}`;
  const poBatch1 = `CI-PO-B1-${runId}`;
  const poBatch2 = `CI-PO-B2-${runId}`;
  const poExpiredBatch = `CI-PO-EXP-${runId}`;

  console.log('Iniciando testes E2E de integração almoxarifado ↔ dispensação e compras...');

  const adminCookie = await login('admin', adminPassword, 'admin');
  const doctorCookie = await login('ci.medico', doctorPassword, 'medico');
  const pharmacistCookie = await login('ci.farmacia', pharmacyPassword, 'farmacia');

  // 1. Catálogo RENAME sintético: pré-requisito da prescrição e do lote.
  const catalogImport = await request('/api/v1/catalogs/RENAME/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      sourceVersion: 'CI-INT-1',
      entries: [
        { code: MED_LINKED, label: 'Paracetamol 500 mg (sintético CI)' },
        { code: MED_UNLINKED, label: 'Dipirona 500 mg (sintético CI)' },
        { code: MED_EXPIRED, label: 'Amoxicilina 500 mg (sintético CI)' },
      ],
    }),
  });
  assertCondition(catalogImport.response.status === 201, `Importação RENAME sintética falhou: HTTP ${catalogImport.response.status} ${JSON.stringify(catalogImport.body)}`);
  assertCondition(catalogImport.body?.imported === 3, `Importação RENAME deveria importar 3 códigos: ${JSON.stringify(catalogImport.body)}`);

  // 2. Item do almoxarifado vinculado ao medicamento + vínculo duplicado recusado.
  const itemId = await createWarehouseItem(pharmacistCookie, {
    name: itemName, category: 'material_medico', unitOfMeasure: 'caixa', minimumQuantity: 0,
  });
  const item2Id = await createWarehouseItem(pharmacistCookie, {
    name: item2Name, category: 'material_medico', unitOfMeasure: 'caixa', minimumQuantity: 0,
  });

  const link = await request('/api/v1/warehouse-medication-links', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: pharmacistCookie },
    body: JSON.stringify({ itemId, medicationCode: MED_LINKED }),
  });
  assertCondition(link.response.status === 201, `Criação do vínculo medicamento ↔ almoxarifado falhou: HTTP ${link.response.status} ${JSON.stringify(link.body)}`);
  const linkId = Number(link.body?.link?.id);
  assertCondition(Number.isInteger(linkId) && linkId > 0, `Vínculo criado deveria ter id válido: ${JSON.stringify(link.body)}`);
  assertCondition(link.body?.link?.medicationCode === MED_LINKED, `Vínculo deveria referenciar ${MED_LINKED}: ${JSON.stringify(link.body)}`);

  const doctorLink = await request('/api/v1/warehouse-medication-links', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: doctorCookie },
    body: JSON.stringify({ itemId: item2Id, medicationCode: MED_UNLINKED }),
  });
  assertCondition(doctorLink.response.status === 403, `médico não deveria criar vínculo: HTTP ${doctorLink.response.status}`);

  const duplicateLink = await request('/api/v1/warehouse-medication-links', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: pharmacistCookie },
    body: JSON.stringify({ itemId: item2Id, medicationCode: MED_LINKED }),
  });
  assertCondition(duplicateLink.response.status === 409, `vínculo duplicado deveria ser 409: HTTP ${duplicateLink.response.status}`);
  assertCondition(duplicateLink.body?.codigo === 'WAREHOUSE_MEDICATION_LINK_EXISTS', `vínculo duplicado deveria retornar WAREHOUSE_MEDICATION_LINK_EXISTS: ${JSON.stringify(duplicateLink.body)}`);

  const missingItemLink = await request('/api/v1/warehouse-medication-links', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: pharmacistCookie },
    body: JSON.stringify({ itemId: 999999999, medicationCode: MED_UNLINKED }),
  });
  assertCondition(missingItemLink.response.status === 404, `vínculo de item inexistente deveria ser 404: HTTP ${missingItemLink.response.status}`);

  // 3. Estoque dos dois lados: almoxarifado (FEFO: 30d antes de 180d) e
  // medication_lots (mesma ordem, para provar que as duas baixas são FEFO).
  await createWarehouseLot(pharmacistCookie, { itemId, batchNumber: whLate, manufacturer: 'Fornecedor Sintético', expiresOn: addDays(180), quantity: 6 });
  await createWarehouseLot(pharmacistCookie, { itemId, batchNumber: whEarly, manufacturer: 'Fornecedor Sintético', expiresOn: addDays(30), quantity: 6 });
  await createMedicationLot(pharmacistCookie, { batch: medLate, medicationCode: MED_LINKED, expiresOn: addDays(180), quantity: 6 });
  await createMedicationLot(pharmacistCookie, { batch: medEarly, medicationCode: MED_LINKED, expiresOn: addDays(30), quantity: 6 });
  await createMedicationLot(pharmacistCookie, { batch: medUnlinked, medicationCode: MED_UNLINKED, expiresOn: addDays(90), quantity: 10 });
  await createMedicationLot(pharmacistCookie, { batch: medExpired, medicationCode: MED_EXPIRED, expiresOn: addDays(-30), quantity: 50 });
  await assertWarehouseLots(pharmacistCookie, itemId, { [whEarly]: 6, [whLate]: 6 }, 'estoque inicial do almoxarifado');
  await assertMedicationLots(pharmacistCookie, { [medEarly]: 6, [medLate]: 6, [medUnlinked]: 10, [medExpired]: 50 }, 'estoque inicial de medicamentos');

  // 4. Prescrição aprovada dispensa nos dois estoques, FEFO nos dois.
  const prescriptionA = await createPrescription(doctorCookie, MED_LINKED, 10);
  await validatePrescription(doctorCookie, prescriptionA, 'approved');
  const first = await dispense(pharmacistCookie, prescriptionA, 4);
  assertCondition(first.response.status === 201, `Primeira dispensação vinculada falhou: HTTP ${first.response.status} ${JSON.stringify(first.body)}`);
  assertCondition(first.body?.fefo === true, `Dispensação deveria sinalizar fefo=true: ${JSON.stringify(first.body)}`);
  assert.deepEqual(
    allocationsOf(first.body),
    [{ batch: medEarly, quantity: 4 }],
    'primeira parcial deve sair do lote de medicamento de validade mais próxima'
  );
  assert.deepEqual(
    warehouseAllocationsOf(first.body),
    [{ batch: whEarly, quantity: 4 }],
    'primeira parcial deve baixar o lote do almoxarifado de validade mais próxima'
  );
  await assertMedicationLots(pharmacistCookie, { [medEarly]: 2, [medLate]: 6 }, 'baixa da primeira parcial (medicamentos)');
  await assertWarehouseLots(pharmacistCookie, itemId, { [whEarly]: 2, [whLate]: 6 }, 'baixa da primeira parcial (almoxarifado)');

  const second = await dispense(pharmacistCookie, prescriptionA, 6);
  assertCondition(second.response.status === 201, `Segunda dispensação vinculada falhou: HTTP ${second.response.status} ${JSON.stringify(second.body)}`);
  assert.deepEqual(
    allocationsOf(second.body),
    [{ batch: medEarly, quantity: 2 }, { batch: medLate, quantity: 4 }],
    'segunda parcial deve esgotar o lote de medicamento mais próximo e completar no seguinte (FEFO)'
  );
  assert.deepEqual(
    warehouseAllocationsOf(second.body),
    [{ batch: whEarly, quantity: 2 }, { batch: whLate, quantity: 4 }],
    'segunda parcial deve esgotar o lote do almoxarifado mais próximo e completar no seguinte (FEFO)'
  );
  await assertMedicationLots(pharmacistCookie, { [medEarly]: 0, [medLate]: 2 }, 'baixa da segunda parcial (medicamentos)');
  await assertWarehouseLots(pharmacistCookie, itemId, { [whEarly]: 0, [whLate]: 2 }, 'baixa da segunda parcial (almoxarifado)');

  // Movimentações do almoxarifado registram as baixas vinculadas, uma por
  // lote consumido (issueFefo): a 1ª dispensação saiu de 1 lote (4 un.) e
  // a 2ª cruzou 2 lotes (2 + 4 un.), totalizando 3 movimentos de saída.
  const movements = await request(`/api/v1/warehouse-movements?itemId=${itemId}&type=issue`, { headers: { Cookie: pharmacistCookie } });
  assertCondition(movements.response.ok && Array.isArray(movements.body?.items), `Histórico de movimentações falhou: HTTP ${movements.response.status}`);
  assertCondition(movements.body.items.length === 3, `Histórico deveria ter 3 saídas do item vinculado (1 por lote consumido), mas tem ${movements.body.items.length}`);
  for (const entry of movements.body.items) {
    assertCondition(Number(entry.prescriptionRecordId) === Number(prescriptionA), `Saída do almoxarifado deveria referenciar a prescrição ${prescriptionA}: ${JSON.stringify(entry)}`);
    assertCondition(Number(entry.dispensationRecordId) > 0, `Saída do almoxarifado deveria referenciar a dispensação: ${JSON.stringify(entry)}`);
  }
  assert.deepEqual(
    movements.body.items.map((entry) => Number(entry.quantity)).sort((a, b) => a - b),
    [2, 4, 4],
    'histórico de saídas deveria somar 10 unidades em 3 movimentos (um por lote)'
  );

  // 5. Estoque do almoxarifado insuficiente: nada é baixado em nenhum dos lados.
  await createMedicationLot(pharmacistCookie, { batch: medTop, medicationCode: MED_LINKED, expiresOn: addDays(365), quantity: 100 });
  const prescriptionB = await createPrescription(doctorCookie, MED_LINKED, 50);
  await validatePrescription(doctorCookie, prescriptionB, 'approved');
  const noWarehouseStock = await dispense(pharmacistCookie, prescriptionB, 50);
  assertCondition(noWarehouseStock.response.status === 409, `Dispensação sem estoque no almoxarifado deveria ser 409: HTTP ${noWarehouseStock.response.status} ${JSON.stringify(noWarehouseStock.body)}`);
  assertCondition(noWarehouseStock.body?.codigo === 'INSUFFICIENT_WAREHOUSE_STOCK', `Dispensação sem estoque no almoxarifado deveria retornar INSUFFICIENT_WAREHOUSE_STOCK: ${JSON.stringify(noWarehouseStock.body)}`);
  await assertMedicationLots(pharmacistCookie, { [medEarly]: 0, [medLate]: 2, [medTop]: 100 }, 'rollback: almoxarifado insuficiente (medicamentos)');
  await assertWarehouseLots(pharmacistCookie, itemId, { [whEarly]: 0, [whLate]: 2 }, 'rollback: almoxarifado insuficiente (almoxarifado)');

  // 6. Somente lote vencido de medicamento: o almoxarifado não é tocado.
  const prescriptionC = await createPrescription(doctorCookie, MED_EXPIRED, 5);
  await validatePrescription(doctorCookie, prescriptionC, 'approved');
  const expiredOnly = await dispense(pharmacistCookie, prescriptionC, 5);
  assertCondition(expiredOnly.response.status === 409, `Dispensação com só lote vencido deveria ser 409: HTTP ${expiredOnly.response.status} ${JSON.stringify(expiredOnly.body)}`);
  assertCondition(expiredOnly.body?.codigo === 'INSUFFICIENT_VALID_STOCK', `Dispensação com só lote vencido deveria retornar INSUFFICIENT_VALID_STOCK: ${JSON.stringify(expiredOnly.body)}`);
  await assertWarehouseLots(pharmacistCookie, itemId, { [whEarly]: 0, [whLate]: 2 }, 'rollback: lote vencido (almoxarifado)');
  await assertMedicationLots(pharmacistCookie, { [medExpired]: 50 }, 'rollback: lote vencido (medicamentos)');

  // 7. Validação rejeitada não dispensa nem baixa nada.
  const prescriptionD = await createPrescription(doctorCookie, MED_LINKED, 5);
  await validatePrescription(doctorCookie, prescriptionD, 'rejected', 'Rejeição sintética para teste E2E.');
  const rejected = await dispense(pharmacistCookie, prescriptionD, 5);
  assertCondition(rejected.response.status === 409, `Dispensação de prescrição rejeitada deveria ser 409: HTTP ${rejected.response.status} ${JSON.stringify(rejected.body)}`);
  assertCondition(rejected.body?.codigo === 'PRESCRIPTION_NOT_VALIDATED', `Dispensação de prescrição rejeitada deveria retornar PRESCRIPTION_NOT_VALIDATED: ${JSON.stringify(rejected.body)}`);
  await assertMedicationLots(pharmacistCookie, { [medEarly]: 0, [medLate]: 2, [medTop]: 100 }, 'rollback: validação rejeitada (medicamentos)');
  await assertWarehouseLots(pharmacistCookie, itemId, { [whEarly]: 0, [whLate]: 2 }, 'rollback: validação rejeitada (almoxarifado)');

  // 8. Medicamento sem vínculo dispensa só de medication_lots.
  const prescriptionE = await createPrescription(doctorCookie, MED_UNLINKED, 3);
  await validatePrescription(doctorCookie, prescriptionE, 'approved');
  const unlinked = await dispense(pharmacistCookie, prescriptionE, 3);
  assertCondition(unlinked.response.status === 201, `Dispensação sem vínculo falhou: HTTP ${unlinked.response.status} ${JSON.stringify(unlinked.body)}`);
  assert.deepEqual(allocationsOf(unlinked.body), [{ batch: medUnlinked, quantity: 3 }], 'dispensação sem vínculo deve sair do lote do medicamento');
  assertCondition(unlinked.body?.warehouse === undefined, `Dispensação sem vínculo não deveria baixar o almoxarifado: ${JSON.stringify(unlinked.body)}`);
  await assertMedicationLots(pharmacistCookie, { [medUnlinked]: 7 }, 'baixa sem vínculo (medicamentos)');
  await assertWarehouseLots(pharmacistCookie, itemId, { [whEarly]: 0, [whLate]: 2 }, 'sem vínculo: almoxarifado intacto');

  // 9. Remover o vínculo volta a dispensar só de medication_lots.
  const removed = await request(`/api/v1/warehouse-medication-links/${linkId}`, {
    method: 'DELETE',
    headers: { Cookie: pharmacistCookie },
  });
  assertCondition(removed.response.status === 200, `Remoção do vínculo falhou: HTTP ${removed.response.status} ${JSON.stringify(removed.body)}`);
  assertCondition(removed.body?.deleted === true, `Remoção do vínculo deveria confirmar deleted=true: ${JSON.stringify(removed.body)}`);
  const removedAgain = await request(`/api/v1/warehouse-medication-links/${linkId}`, {
    method: 'DELETE',
    headers: { Cookie: pharmacistCookie },
  });
  assertCondition(removedAgain.response.status === 404, `Remoção de vínculo inexistente deveria ser 404: HTTP ${removedAgain.response.status}`);
  const prescriptionF = await createPrescription(doctorCookie, MED_LINKED, 1);
  await validatePrescription(doctorCookie, prescriptionF, 'approved');
  const afterUnlink = await dispense(pharmacistCookie, prescriptionF, 1);
  assertCondition(afterUnlink.response.status === 201, `Dispensação após remover o vínculo falhou: HTTP ${afterUnlink.response.status} ${JSON.stringify(afterUnlink.body)}`);
  assertCondition(afterUnlink.body?.warehouse === undefined, `Dispensação após remover o vínculo não deveria baixar o almoxarifado: ${JSON.stringify(afterUnlink.body)}`);
  await assertMedicationLots(pharmacistCookie, { [medLate]: 1, [medTop]: 100 }, 'baixa após remover vínculo (medicamentos)');
  await assertWarehouseLots(pharmacistCookie, itemId, { [whEarly]: 0, [whLate]: 2 }, 'após remover vínculo: almoxarifado intacto');

  // 10. Pedidos de compra: RBAC, validação e item inexistente.
  const doctorOrder = await createPurchaseOrder(doctorCookie, {
    supplier: 'Distribuidora Sintética CI',
    items: [{ itemId, quantity: 1, batchNumber: poBatch1 }],
  });
  assertCondition(doctorOrder.response.status === 403, `médico não deveria criar pedido de compra: HTTP ${doctorOrder.response.status}`);

  const emptyOrder = await createPurchaseOrder(pharmacistCookie, { supplier: 'Distribuidora Sintética CI', items: [] });
  assertCondition(emptyOrder.response.status === 400, `pedido sem linhas deveria ser 400: HTTP ${emptyOrder.response.status}`);

  const missingItemOrder = await createPurchaseOrder(pharmacistCookie, {
    supplier: 'Distribuidora Sintética CI',
    items: [{ itemId: 999999999, quantity: 1, batchNumber: poBatch1 }],
  });
  assertCondition(missingItemOrder.response.status === 404, `pedido com item inexistente deveria ser 404: HTTP ${missingItemOrder.response.status}`);

  // 11. Pedido: cria (draft) → ordena → recebe (cria lotes e entradas).
  const created = await createPurchaseOrder(pharmacistCookie, {
    supplier: 'Distribuidora Sintética CI',
    expectedDate: addDays(30),
    notes: 'Compra sintética para teste E2E.',
    items: [
      { itemId, quantity: 10, batchNumber: poBatch1, manufacturer: 'Fornecedor Sintético', expiresOn: addDays(180) },
      { itemId: item2Id, quantity: 5, batchNumber: poBatch2, expiresOn: addDays(90) },
    ],
  });
  assertCondition(created.response.status === 201, `Criação do pedido de compra falhou: HTTP ${created.response.status} ${JSON.stringify(created.body)}`);
  assertCondition(created.body?.order?.status === 'draft', `Pedido deveria nascer como draft: ${JSON.stringify(created.body)}`);
  assertCondition(created.body?.items?.length === 2, `Pedido deveria ter 2 linhas: ${JSON.stringify(created.body)}`);
  const orderId = Number(created.body?.order?.id);
  assertCondition(Number.isInteger(orderId) && orderId > 0, `Pedido criado deveria ter id válido: ${JSON.stringify(created.body)}`);
  assertCondition(Number(created.body?.items?.[0]?.receivedQuantity) === 0, 'Linha do pedido deveria nascer com receivedQuantity 0');

  const fetched = await getPurchaseOrder(pharmacistCookie, orderId);
  assertCondition(fetched.response.ok, `Consulta do pedido falhou: HTTP ${fetched.response.status}`);
  assertCondition(fetched.body?.order?.supplier === 'Distribuidora Sintética CI', `Pedido consultado deveria ter o fornecedor: ${JSON.stringify(fetched.body)}`);

  const ordered = await transitionPurchaseOrder(pharmacistCookie, orderId, 'order');
  assertCondition(ordered.response.status === 200, `Ordenação do pedido falhou: HTTP ${ordered.response.status} ${JSON.stringify(ordered.body)}`);
  assertCondition(ordered.body?.order?.status === 'ordered', `Pedido deveria estar ordered: ${JSON.stringify(ordered.body)}`);

  const received = await transitionPurchaseOrder(pharmacistCookie, orderId, 'receive');
  assertCondition(received.response.status === 200, `Recebimento do pedido falhou: HTTP ${received.response.status} ${JSON.stringify(received.body)}`);
  assertCondition(received.body?.order?.status === 'received', `Pedido deveria estar received: ${JSON.stringify(received.body)}`);
  assertCondition(received.body?.order?.receivedBy === 'ci.farmacia', `Pedido recebido deveria registrar quem recebeu: ${JSON.stringify(received.body)}`);
  assertCondition(Array.isArray(received.body?.lots) && received.body.lots.length === 2, `Recebimento deveria criar 2 lotes: ${JSON.stringify(received.body)}`);
  await assertWarehouseLots(pharmacistCookie, itemId, { [whEarly]: 0, [whLate]: 2, [poBatch1]: 10 }, 'recebimento do pedido (item 1)');
  await assertWarehouseLots(pharmacistCookie, item2Id, { [poBatch2]: 5 }, 'recebimento do pedido (item 2)');

  const receipts = await request(`/api/v1/warehouse-movements?itemId=${itemId}&type=receipt`, { headers: { Cookie: pharmacistCookie } });
  assertCondition(receipts.response.ok && Array.isArray(receipts.body?.items), `Histórico de entradas falhou: HTTP ${receipts.response.status}`);
  assertCondition(
    receipts.body.items.some((entry) => entry.batchNumber === poBatch1 && Number(entry.quantity) === 10),
    `Histórico deveria ter a entrada do lote ${poBatch1}: ${JSON.stringify(receipts.body.items)}`
  );

  // 12. Transições inválidas: pedido recebido não volta atrás.
  const receiveAgain = await transitionPurchaseOrder(pharmacistCookie, orderId, 'receive');
  assertCondition(receiveAgain.response.status === 409, `Receber pedido recebido deveria ser 409: HTTP ${receiveAgain.response.status}`);
  assertCondition(receiveAgain.body?.codigo === 'INVALID_PURCHASE_ORDER_TRANSITION', `Receber pedido recebido deveria retornar INVALID_PURCHASE_ORDER_TRANSITION: ${JSON.stringify(receiveAgain.body)}`);
  const cancelReceived = await transitionPurchaseOrder(pharmacistCookie, orderId, 'cancel');
  assertCondition(cancelReceived.response.status === 409, `Cancelar pedido recebido deveria ser 409: HTTP ${cancelReceived.response.status}`);
  const orderReceived = await transitionPurchaseOrder(pharmacistCookie, orderId, 'order');
  assertCondition(orderReceived.response.status === 409, `Ordenar pedido recebido deveria ser 409: HTTP ${orderReceived.response.status}`);

  // Linha desconhecida no recebimento: 404 e nada é criado.
  const order4 = await createPurchaseOrder(pharmacistCookie, {
    supplier: 'Distribuidora Sintética CI',
    items: [{ itemId, quantity: 1, batchNumber: `CI-PO-B4-${runId}`, expiresOn: addDays(90) }],
  });
  assertCondition(order4.response.status === 201, `Criação do pedido 4 falhou: HTTP ${order4.response.status} ${JSON.stringify(order4.body)}`);
  const order4Id = Number(order4.body?.order?.id);
  const unknownLine = await transitionPurchaseOrder(pharmacistCookie, order4Id, 'receive', { lines: [{ lineId: 999999999, batchNumber: 'CI-NOPE' }] });
  assertCondition(unknownLine.response.status === 404, `Recebimento com linha desconhecida deveria ser 404: HTTP ${unknownLine.response.status}`);
  const order4After = await getPurchaseOrder(pharmacistCookie, order4Id);
  assertCondition(order4After.body?.order?.status === 'draft', `Pedido 4 deveria continuar draft após recebimento recusado: ${JSON.stringify(order4After.body)}`);

  // 13. Cancelar um pedido em draft funciona; depois não recebe nem ordena.
  const cancelled = await transitionPurchaseOrder(pharmacistCookie, order4Id, 'cancel');
  assertCondition(cancelled.response.status === 200, `Cancelamento do pedido falhou: HTTP ${cancelled.response.status} ${JSON.stringify(cancelled.body)}`);
  assertCondition(cancelled.body?.order?.status === 'cancelled', `Pedido deveria estar cancelled: ${JSON.stringify(cancelled.body)}`);
  const receiveCancelled = await transitionPurchaseOrder(pharmacistCookie, order4Id, 'receive');
  assertCondition(receiveCancelled.response.status === 409, `Receber pedido cancelado deveria ser 409: HTTP ${receiveCancelled.response.status}`);
  const orderCancelled = await transitionPurchaseOrder(pharmacistCookie, order4Id, 'order');
  assertCondition(orderCancelled.response.status === 409, `Ordenar pedido cancelado deveria ser 409: HTTP ${orderCancelled.response.status}`);

  // 14. Recebimento de lote vencido: 409 e nada é criado; o pedido continua ordered.
  const expiredOrder = await createPurchaseOrder(pharmacistCookie, {
    supplier: 'Distribuidora Sintética CI',
    items: [{ itemId, quantity: 3, batchNumber: poExpiredBatch, expiresOn: addDays(-1) }],
  });
  assertCondition(expiredOrder.response.status === 201, `Criação do pedido com lote vencido falhou: HTTP ${expiredOrder.response.status} ${JSON.stringify(expiredOrder.body)}`);
  const expiredOrderId = Number(expiredOrder.body?.order?.id);
  const expiredOrdered = await transitionPurchaseOrder(pharmacistCookie, expiredOrderId, 'order');
  assertCondition(expiredOrdered.response.status === 200, `Ordenação do pedido vencido falhou: HTTP ${expiredOrdered.response.status}`);
  const expiredReceive = await transitionPurchaseOrder(pharmacistCookie, expiredOrderId, 'receive');
  assertCondition(expiredReceive.response.status === 409, `Recebimento de lote vencido deveria ser 409: HTTP ${expiredReceive.response.status} ${JSON.stringify(expiredReceive.body)}`);
  assertCondition(expiredReceive.body?.codigo === 'EXPIRED_LOT_RECEIPT', `Recebimento de lote vencido deveria retornar EXPIRED_LOT_RECEIPT: ${JSON.stringify(expiredReceive.body)}`);
  await assertWarehouseLots(pharmacistCookie, itemId, { [whEarly]: 0, [whLate]: 2, [poBatch1]: 10 }, 'rollback: recebimento vencido');
  const expiredAfter = await getPurchaseOrder(pharmacistCookie, expiredOrderId);
  assertCondition(expiredAfter.body?.order?.status === 'ordered', `Pedido vencido deveria continuar ordered após recebimento recusado: ${JSON.stringify(expiredAfter.body)}`);
  assertCondition(Number(expiredAfter.body?.items?.[0]?.receivedQuantity) === 0, 'Linha vencida deveria continuar com receivedQuantity 0');

  // 15. Saldo final confirma que só as operações válidas mudaram o estoque.
  await assertWarehouseLots(pharmacistCookie, itemId, { [whEarly]: 0, [whLate]: 2, [poBatch1]: 10 }, 'saldo final do almoxarifado (item 1)');
  await assertWarehouseLots(pharmacistCookie, item2Id, { [poBatch2]: 5 }, 'saldo final do almoxarifado (item 2)');
  await assertMedicationLots(pharmacistCookie, { [medEarly]: 0, [medLate]: 1, [medTop]: 100, [medUnlinked]: 7, [medExpired]: 50 }, 'saldo final de medicamentos');

  console.log('Testes E2E de integração almoxarifado ↔ dispensação e compras concluídos com sucesso.');
}

main().catch((error) => {
  console.error('Teste E2E de integração do almoxarifado falhou:', error.message || error);
  process.exit(1);
});
