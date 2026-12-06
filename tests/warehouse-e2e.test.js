'use strict';

// Testes E2E do Almoxarifado (materiais gerais) contra um servidor real.
// Segue o padrão de tests/dispensing-e2e.test.js: login por cookie, dados
// sintéticos com sufixo único por execução e checagem de rollback após
// cada falha (o saldo não pode mudar quando a operação é recusada).
//
// Pré-requisitos: servidor rodando (BASE_URL ou http://localhost:3000)
// com a migration 20261205_warehouse.sql aplicada e os usuários de CI
// provisionados (scripts/provision-ci-admin.js): admin, ci.medico,
// ci.farmacia e ci.triagem, todos na unidade ci-unit.

const assert = require('node:assert/strict');

const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';
const adminPassword = process.env.TEST_ADMIN_PASSWORD;
const doctorPassword = process.env.TEST_DOCTOR_PASSWORD || adminPassword;
const pharmacyPassword = process.env.TEST_PHARMACY_PASSWORD || adminPassword;
const triagePassword = process.env.TEST_TRIAGE_PASSWORD || adminPassword;

assert.ok(adminPassword, 'TEST_ADMIN_PASSWORD é obrigatório para o teste E2E do Almoxarifado');

const RUN_ID = `${Date.now().toString(36)}${process.pid.toString(36)}`;
const ITEM_NAME = `CI-ITEM-${RUN_ID}`;
const BATCH_A = `CI-A-${RUN_ID}`;
const BATCH_B = `CI-B-${RUN_ID}`;
const BATCH_C = `CI-C-${RUN_ID}`;
const BATCH_NEW = `CI-N-${RUN_ID}`;

function daysFromNow(days) {
  const date = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return date.toISOString().slice(0, 10);
}

function assertCondition(condition, message) {
  assert.ok(condition, message);
}

async function request(path, options = {}) {
  const response = await fetch(`${BASE_URL}${path}`, options);
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text };
  }
  return { response, body };
}

function getCookieHeader(response) {
  const setCookie = response.headers.getSetCookie?.() || [];
  const cookie = setCookie.map((entry) => entry.split(';')[0]).join('; ');
  assertCondition(cookie.length > 0, 'login deveria devolver um cookie de sessão');
  return cookie;
}

async function login(usuario, senha, role) {
  const { response, body } = await request('/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ usuario, senha }),
  });
  assertCondition(response.ok, `login de ${usuario} falhou: HTTP ${response.status} ${JSON.stringify(body)}`);
  assertCondition(body?.usuario?.tipo === role, `login de ${usuario} deveria ter role ${role}, mas retornou ${body?.usuario?.tipo}`);
  return getCookieHeader(response);
}

async function createItem(cookie, payload) {
  return request('/api/v1/warehouse-items', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(payload),
  });
}

async function createLot(cookie, payload) {
  return request('/api/v1/warehouse-lots', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(payload),
  });
}

async function move(cookie, payload) {
  return request('/api/v1/warehouse-movements', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(payload),
  });
}

async function getLots(cookie, itemId) {
  const { response, body } = await request(`/api/v1/warehouse-lots?itemId=${itemId}`, {
    headers: { Cookie: cookie },
  });
  assertCondition(response.ok && Array.isArray(body?.items), `listagem de lotes falhou: HTTP ${response.status}`);
  return body.items;
}

async function assertLots(cookie, expected, label) {
  const lots = await getLots(cookie, expected.itemId);
  for (const [batch, quantity] of Object.entries(expected.balances)) {
    const lot = lots.find((entry) => entry.batchNumber === batch);
    assertCondition(lot, `${label}: lote ${batch} deveria existir`);
    assertCondition(
      Number(lot.quantityAvailable) === quantity,
      `${label}: lote ${batch} deveria ter ${quantity}, mas tem ${lot.quantityAvailable}`
    );
  }
}

async function getSummary(cookie) {
  const { response, body } = await request('/api/v1/warehouse-summary', {
    headers: { Cookie: cookie },
  });
  assertCondition(response.ok, `resumo do almoxarifado falhou: HTTP ${response.status}`);
  return body;
}

async function main() {
  const adminCookie = await login('admin', adminPassword, 'admin');
  const doctorCookie = await login('ci.medico', doctorPassword, 'medico');
  const pharmacistCookie = await login('ci.farmacia', pharmacyPassword, 'farmacia');
  const triageCookie = await login('ci.triagem', triagePassword, 'triagem');

  // 1. RBAC: médico consulta, mas não movimenta; triagem nem consulta.
  const doctorList = await request('/api/v1/warehouse-items', { headers: { Cookie: doctorCookie } });
  assertCondition(doctorList.response.ok, `médico deveria listar itens: HTTP ${doctorList.response.status}`);
  const doctorCreate = await createItem(doctorCookie, {
    name: ITEM_NAME, category: 'material_medico', unitOfMeasure: 'caixa', minimumQuantity: 15,
  });
  assertCondition(doctorCreate.response.status === 403, `médico não deveria criar item: HTTP ${doctorCreate.response.status}`);
  const triageList = await request('/api/v1/warehouse-items', { headers: { Cookie: triageCookie } });
  assertCondition(triageList.response.status === 403, `triagem não deveria listar itens: HTTP ${triageList.response.status}`);
  const adminList = await request('/api/v1/warehouse-items', { headers: { Cookie: adminCookie } });
  assertCondition(adminList.response.ok, `admin deveria listar itens: HTTP ${adminList.response.status}`);

  // 2. Cadastro do item (farmácia) + duplicado + inválido.
  const created = await createItem(pharmacistCookie, {
    name: ITEM_NAME, category: 'material_medico', unitOfMeasure: 'caixa', minimumQuantity: 15,
  });
  assertCondition(created.response.status === 201, `criação do item falhou: HTTP ${created.response.status} ${JSON.stringify(created.body)}`);
  const itemId = Number(created.body?.item?.id);
  assertCondition(Number.isInteger(itemId) && itemId > 0, `item criado deveria ter id válido: ${JSON.stringify(created.body)}`);
  assert.equal(created.body.item.name, ITEM_NAME);
  assert.equal(created.body.item.minimumQuantity, 15);

  const duplicate = await createItem(pharmacistCookie, {
    name: ITEM_NAME, category: 'material_medico', unitOfMeasure: 'caixa', minimumQuantity: 15,
  });
  assertCondition(duplicate.response.status === 409, `item duplicado deveria ser 409: HTTP ${duplicate.response.status}`);
  assertCondition(duplicate.body?.codigo === 'WAREHOUSE_ITEM_EXISTS', `item duplicado deveria retornar WAREHOUSE_ITEM_EXISTS: ${JSON.stringify(duplicate.body)}`);

  const invalid = await createItem(pharmacistCookie, {
    name: `CI-BAD-${RUN_ID}`, category: 'remedio', unitOfMeasure: 'caixa', minimumQuantity: 1,
  });
  assertCondition(invalid.response.status === 400, `item com categoria inválida deveria ser 400: HTTP ${invalid.response.status}`);

  // 3. Lotes: A vence em 30 dias (10), B em 180 dias (10), C em 10 dias (5).
  const lotA = await createLot(pharmacistCookie, {
    itemId, batchNumber: BATCH_A, manufacturer: 'Fornecedor Sintético', expiresOn: daysFromNow(30), quantity: 10,
  });
  assertCondition(lotA.response.status === 201, `criação do lote A falhou: HTTP ${lotA.response.status} ${JSON.stringify(lotA.body)}`);
  const lotB = await createLot(pharmacistCookie, {
    itemId, batchNumber: BATCH_B, manufacturer: 'Fornecedor Sintético', expiresOn: daysFromNow(180), quantity: 10,
  });
  assertCondition(lotB.response.status === 201, `criação do lote B falhou: HTTP ${lotB.response.status} ${JSON.stringify(lotB.body)}`);
  const lotC = await createLot(pharmacistCookie, {
    itemId, batchNumber: BATCH_C, manufacturer: 'Fornecedor Sintético', expiresOn: daysFromNow(10), quantity: 5,
  });
  assertCondition(lotC.response.status === 201, `criação do lote C falhou: HTTP ${lotC.response.status} ${JSON.stringify(lotC.body)}`);
  const lotAId = Number(lotA.body.lot.id);
  const lotBId = Number(lotB.body.lot.id);
  const lotCId = Number(lotC.body.lot.id);

  const expiredLot = await createLot(pharmacistCookie, {
    itemId, batchNumber: `CI-EXP-${RUN_ID}`, expiresOn: daysFromNow(-1), quantity: 5,
  });
  assertCondition(expiredLot.response.status === 409, `lote vencido deveria ser 409: HTTP ${expiredLot.response.status}`);
  assertCondition(expiredLot.body?.codigo === 'EXPIRED_LOT_RECEIPT', `lote vencido deveria retornar EXPIRED_LOT_RECEIPT: ${JSON.stringify(expiredLot.body)}`);

  const missingItemLot = await createLot(pharmacistCookie, {
    itemId: 999999999, batchNumber: `CI-NO-${RUN_ID}`, expiresOn: daysFromNow(30), quantity: 1,
  });
  assertCondition(missingItemLot.response.status === 404, `lote de item inexistente deveria ser 404: HTTP ${missingItemLot.response.status}`);

  await assertLots(pharmacistCookie, { itemId, balances: { [BATCH_A]: 10, [BATCH_B]: 10, [BATCH_C]: 5 } }, 'saldo inicial dos lotes');

  // 4. Resumo: saldo 25, nada crítico, lote C vence em 10 dias.
  const summaryBefore = await getSummary(pharmacistCookie);
  const itemBefore = summaryBefore.criticalItems.find((entry) => Number(entry.id) === itemId);
  assertCondition(!itemBefore, 'item não deveria estar crítico com saldo 25 e mínimo 15');
  assertCondition(
    summaryBefore.expiringSoon.some((entry) => entry.batchNumber === BATCH_C),
    'resumo deveria listar o lote C como vencendo em breve'
  );

  // 5. Saída FEFO de 12: consome o lote C (5, vence em 10 dias) e depois o A (7).
  const issue = await move(pharmacistCookie, {
    itemId, movementType: 'issue', quantity: 12, reason: 'Uso no atendimento (sintético CI).',
  });
  assertCondition(issue.response.status === 201, `saída FEFO falhou: HTTP ${issue.response.status} ${JSON.stringify(issue.body)}`);
  assertCondition(issue.body?.fefo === true, `saída deveria sinalizar fefo=true: ${JSON.stringify(issue.body)}`);
  assert.deepEqual(
    issue.body.allocations.map((entry) => ({ batchNumber: entry.batchNumber, quantity: Number(entry.quantity) })),
    [{ batchNumber: BATCH_C, quantity: 5 }, { batchNumber: BATCH_A, quantity: 7 }],
    'saída FEFO deveria consumir primeiro o lote de validade mais próxima'
  );
  assertCondition(Number(issue.body.balance) === 13, `saldo após a saída deveria ser 13, mas é ${issue.body.balance}`);
  await assertLots(pharmacistCookie, { itemId, balances: { [BATCH_A]: 3, [BATCH_B]: 10, [BATCH_C]: 0 } }, 'baixa FEFO');

  const summaryCritical = await getSummary(pharmacistCookie);
  assertCondition(
    summaryCritical.criticalItems.some((entry) => Number(entry.id) === itemId),
    'item deveria estar crítico com saldo 13 e mínimo 15'
  );

  // 6. Saída sem estoque suficiente: 409 e rollback (nada muda).
  const noStock = await move(pharmacistCookie, {
    itemId, movementType: 'issue', quantity: 100, reason: 'Saída impossível (sintético CI).',
  });
  assertCondition(noStock.response.status === 409, `saída sem estoque deveria ser 409: HTTP ${noStock.response.status}`);
  assertCondition(noStock.body?.codigo === 'INSUFFICIENT_STOCK', `saída sem estoque deveria retornar INSUFFICIENT_STOCK: ${JSON.stringify(noStock.body)}`);
  await assertLots(pharmacistCookie, { itemId, balances: { [BATCH_A]: 3, [BATCH_B]: 10, [BATCH_C]: 0 } }, 'rollback: estoque insuficiente');

  // 7. Entrada de 5 no lote B: saldo do item vai a 18.
  const receipt = await move(pharmacistCookie, {
    itemId, movementType: 'receipt', quantity: 5, reason: 'Reposição de compra (sintético CI).', lotId: lotBId,
  });
  assertCondition(receipt.response.status === 201, `entrada no lote B falhou: HTTP ${receipt.response.status} ${JSON.stringify(receipt.body)}`);
  assertCondition(Number(receipt.body.balance) === 18, `saldo após a entrada deveria ser 18, mas é ${receipt.body.balance}`);
  await assertLots(pharmacistCookie, { itemId, balances: { [BATCH_A]: 3, [BATCH_B]: 15, [BATCH_C]: 0 } }, 'entrada no lote B');

  // 8. Perda de 3 no lote B e ajustes: -2 e depois +2.
  const loss = await move(pharmacistCookie, {
    itemId, movementType: 'loss', quantity: 3, reason: 'Lote danificado (sintético CI).', lotId: lotBId,
  });
  assertCondition(loss.response.status === 201, `perda no lote B falhou: HTTP ${loss.response.status} ${JSON.stringify(loss.body)}`);
  assertCondition(Number(loss.body.balance) === 15, `saldo após a perda deveria ser 15, mas é ${loss.body.balance}`);

  const adjustDown = await move(pharmacistCookie, {
    itemId, movementType: 'adjustment', quantity: 2, reason: 'Correção de contagem (sintético CI).', lotId: lotBId, direction: 'decrease',
  });
  assertCondition(adjustDown.response.status === 201, `ajuste para baixo falhou: HTTP ${adjustDown.response.status} ${JSON.stringify(adjustDown.body)}`);
  assertCondition(Number(adjustDown.body.balance) === 13, `saldo após o ajuste deveria ser 13, mas é ${adjustDown.body.balance}`);

  const adjustUp = await move(pharmacistCookie, {
    itemId, movementType: 'adjustment', quantity: 2, reason: 'Correção de contagem (sintético CI).', lotId: lotBId, direction: 'increase',
  });
  assertCondition(adjustUp.response.status === 201, `ajuste para cima falhou: HTTP ${adjustUp.response.status} ${JSON.stringify(adjustUp.body)}`);
  assertCondition(Number(adjustUp.body.balance) === 15, `saldo após o ajuste deveria ser 15, mas é ${adjustUp.body.balance}`);

  // 9. Entrada criando lote novo via movimentação.
  const receiptNew = await move(pharmacistCookie, {
    itemId, movementType: 'receipt', quantity: 4, reason: 'Compra de reposição (sintético CI).', batchNumber: BATCH_NEW, expiresOn: daysFromNow(90),
  });
  assertCondition(receiptNew.response.status === 201, `entrada com lote novo falhou: HTTP ${receiptNew.response.status} ${JSON.stringify(receiptNew.body)}`);
  assertCondition(Number(receiptNew.body.balance) === 19, `saldo após a entrada deveria ser 19, mas é ${receiptNew.body.balance}`);

  // 10. Validações: quantidade 0, receipt sem lote, item inexistente, perda acima do lote.
  const badQuantity = await move(pharmacistCookie, {
    itemId, movementType: 'issue', quantity: 0, reason: 'Saída inválida (sintético CI).',
  });
  assertCondition(badQuantity.response.status === 400, `saída com quantidade 0 deveria ser 400: HTTP ${badQuantity.response.status}`);

  const receiptNoLot = await move(pharmacistCookie, {
    itemId, movementType: 'receipt', quantity: 1, reason: 'Entrada sem lote (sintético CI).',
  });
  assertCondition(receiptNoLot.response.status === 400, `entrada sem lote deveria ser 400: HTTP ${receiptNoLot.response.status}`);

  const missingItem = await move(pharmacistCookie, {
    itemId: 999999999, movementType: 'issue', quantity: 1, reason: 'Saída de item inexistente (sintético CI).',
  });
  assertCondition(missingItem.response.status === 404, `movimentação de item inexistente deveria ser 404: HTTP ${missingItem.response.status}`);

  const lossTooMuch = await move(pharmacistCookie, {
    itemId, movementType: 'loss', quantity: 100, reason: 'Perda impossível (sintético CI).', lotId: lotBId,
  });
  assertCondition(lossTooMuch.response.status === 409, `perda acima do lote deveria ser 409: HTTP ${lossTooMuch.response.status}`);
  assertCondition(lossTooMuch.body?.codigo === 'INSUFFICIENT_STOCK', `perda acima do lote deveria retornar INSUFFICIENT_STOCK: ${JSON.stringify(lossTooMuch.body)}`);
  await assertLots(pharmacistCookie, { itemId, balances: { [BATCH_A]: 3, [BATCH_B]: 12, [BATCH_C]: 0, [BATCH_NEW]: 4 } }, 'rollback: perda acima do lote');

  // 11. Histórico registra todos os tipos de movimentação do item.
  const history = await request(`/api/v1/warehouse-movements?itemId=${itemId}`, {
    headers: { Cookie: pharmacistCookie },
  });
  assertCondition(history.response.ok && Array.isArray(history.body?.items), `histórico de movimentações falhou: HTTP ${history.response.status}`);
  const types = new Set(history.body.items.map((entry) => entry.movementType));
  for (const type of ['receipt', 'issue', 'loss', 'adjustment']) {
    assertCondition(types.has(type), `histórico deveria conter movimentação do tipo ${type}`);
  }

  // 12. Detalhe do item: lotes e movimentações, saldo final 19.
  const detail = await request(`/api/v1/warehouse-items/${itemId}`, {
    headers: { Cookie: pharmacistCookie },
  });
  assertCondition(detail.response.ok, `detalhe do item falhou: HTTP ${detail.response.status}`);
  assertCondition(Number(detail.body.item.balance) === 19, `saldo final do item deveria ser 19, mas é ${detail.body.item.balance}`);
  assertCondition(detail.body.lots.length === 4, `detalhe deveria listar 4 lotes, mas lista ${detail.body.lots.length}`);
  assertCondition(detail.body.movements.length >= 10, `detalhe deveria listar ao menos 10 movimentações, mas lista ${detail.body.movements.length}`);
  assertCondition(
    detail.body.movements.every((entry) => entry.createdBy && entry.createdByRole),
    'toda movimentação deveria registrar responsável e perfil'
  );

  // 13. Saldo final dos lotes confirma que só as operações válidas baixaram.
  await assertLots(pharmacistCookie, { itemId, balances: { [BATCH_A]: 3, [BATCH_B]: 12, [BATCH_C]: 0, [BATCH_NEW]: 4 } }, 'saldo final dos lotes');

  console.log('Testes E2E do Almoxarifado concluídos com sucesso.');
}

main().catch((error) => {
  console.error('Teste E2E do Almoxarifado falhou:', error.message || error);
  process.exit(1);
});
