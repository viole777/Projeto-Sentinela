'use strict';

// Testes unitários (sem servidor e sem Postgres) dos validadores do Almoxarifado.
// Rodam em `npm run test:unit`, antes das migrations do CI.

const assert = require('node:assert/strict');
const {
  validateWarehouseItemPayload,
  validateWarehouseMovementPayload,
  validateMedicationLinkPayload,
  validatePurchaseOrderPayload,
  validatePurchaseOrderReceivePayload,
} = require('../backend/src/routes/warehouse');

function main() {
  // Item válido.
  const validItem = validateWarehouseItemPayload({
    name: 'Luvas de procedimento',
    category: 'material_medico',
    unitOfMeasure: 'caixa',
    minimumQuantity: 10,
  });
  assert.equal(validItem.ok, true, `item válido deveria passar: ${JSON.stringify(validItem.errors)}`);
  assert.equal(validItem.value.name, 'Luvas de procedimento');
  assert.equal(validItem.value.minimumQuantity, 10);

  // Item inválido: nome curto, categoria e unidade inexistentes, mínimo negativo.
  const badItem = validateWarehouseItemPayload({
    name: 'X',
    category: 'remedio',
    unitOfMeasure: 'saco',
    minimumQuantity: -1,
  });
  assert.equal(badItem.ok, false, 'item inválido deveria falhar');
  assert.equal(badItem.errors.length, 4, `deveria ter 4 erros, tem ${badItem.errors.length}: ${badItem.errors.join(' | ')}`);

  // Item sem minimumQuantity assume 0.
  const noMinimum = validateWarehouseItemPayload({
    name: 'Álcool 70% 1L',
    category: 'limpeza',
    unitOfMeasure: 'frasco',
  });
  assert.equal(noMinimum.ok, true, `item sem mínimo deveria passar: ${JSON.stringify(noMinimum.errors)}`);
  assert.equal(noMinimum.value.minimumQuantity, 0);

  // Entrada (receipt) com lote novo: batchNumber obrigatório.
  const receiptNew = validateWarehouseMovementPayload({
    itemId: 1,
    movementType: 'receipt',
    quantity: 5,
    reason: 'Compra de reposição.',
    batchNumber: 'LUV-2026-001',
    expiresOn: '2026-06-30',
  });
  assert.equal(receiptNew.ok, true, `receipt com lote novo deveria passar: ${JSON.stringify(receiptNew.errors)}`);

  const receiptNoBatch = validateWarehouseMovementPayload({
    itemId: 1,
    movementType: 'receipt',
    quantity: 5,
    reason: 'Compra de reposição.',
  });
  assert.equal(receiptNoBatch.ok, false, 'receipt sem lotId e sem batchNumber deveria falhar');

  // Saída (issue) é FEFO automática: lotId não é aceito.
  const issue = validateWarehouseMovementPayload({
    itemId: 1,
    movementType: 'issue',
    quantity: 3,
    reason: 'Uso no atendimento.',
  });
  assert.equal(issue.ok, true, `issue válido deveria passar: ${JSON.stringify(issue.errors)}`);

  const issueWithLot = validateWarehouseMovementPayload({
    itemId: 1,
    movementType: 'issue',
    quantity: 3,
    reason: 'Uso no atendimento.',
    lotId: 2,
  });
  assert.equal(issueWithLot.ok, false, 'issue com lotId deveria falhar (FEFO é automático)');

  // Perda exige lotId; ajuste exige lotId e direction.
  const lossNoLot = validateWarehouseMovementPayload({
    itemId: 1,
    movementType: 'loss',
    quantity: 1,
    reason: 'Lote danificado.',
  });
  assert.equal(lossNoLot.ok, false, 'loss sem lotId deveria falhar');

  const adjustmentNoDirection = validateWarehouseMovementPayload({
    itemId: 1,
    movementType: 'adjustment',
    quantity: 1,
    reason: 'Correção de contagem.',
    lotId: 2,
  });
  assert.equal(adjustmentNoDirection.ok, false, 'adjustment sem direction deveria falhar');

  const adjustment = validateWarehouseMovementPayload({
    itemId: 1,
    movementType: 'adjustment',
    quantity: 1,
    reason: 'Correção de contagem.',
    lotId: 2,
    direction: 'decrease',
  });
  assert.equal(adjustment.ok, true, `adjustment válido deveria passar: ${JSON.stringify(adjustment.errors)}`);

  // Quantidade 0 e motivo curto são inválidos.
  const zeroQuantity = validateWarehouseMovementPayload({
    itemId: 1,
    movementType: 'issue',
    quantity: 0,
    reason: 'Uso no atendimento.',
  });
  assert.equal(zeroQuantity.ok, false, 'quantidade 0 deveria falhar');

  const shortReason = validateWarehouseMovementPayload({
    itemId: 1,
    movementType: 'issue',
    quantity: 1,
    reason: 'ok',
  });
  assert.equal(shortReason.ok, false, 'motivo com menos de 3 caracteres deveria falhar');

  // Vínculo medicamento ↔ item: código obrigatório, item válido.
  const validLink = validateMedicationLinkPayload({ itemId: 1, medicationCode: 'CI-INT-0001' });
  assert.equal(validLink.ok, true, `vínculo válido deveria passar: ${JSON.stringify(validLink.errors)}`);
  assert.equal(validLink.value.medicationCode, 'CI-INT-0001');

  const badLink = validateMedicationLinkPayload({ itemId: 0, medicationCode: '' });
  assert.equal(badLink.ok, false, 'vínculo inválido deveria falhar');
  assert.equal(badLink.errors.length, 2, `vínculo inválido deveria ter 2 erros, tem ${badLink.errors.length}`);

  // Pedido de compra válido: fornecedor, linhas com lote opcional.
  const validOrder = validatePurchaseOrderPayload({
    supplier: 'Distribuidora Sintética',
    expectedDate: '2026-12-20',
    notes: 'Compra de reposição.',
    items: [
      { itemId: 1, quantity: 10, batchNumber: 'LUV-2026-001', expiresOn: '2027-06-30' },
      { itemId: 2, quantity: 5 },
    ],
  });
  assert.equal(validOrder.ok, true, `pedido válido deveria passar: ${JSON.stringify(validOrder.errors)}`);
  assert.equal(validOrder.value.items.length, 2, 'pedido válido deveria ter 2 linhas');
  assert.equal(validOrder.value.items[1].batchNumber, null, 'linha sem lote deveria ter batchNumber null');

  // Pedido inválido: fornecedor curto, quantidade 0 e data inválida.
  // (A validação para na primeira falha de cada linha, por isso a data
  // inválida precisa de uma segunda linha para ser contada.)
  const badOrder = validatePurchaseOrderPayload({
    supplier: 'X',
    items: [
      { itemId: 1, quantity: 0, expiresOn: '30/06/2027' },
      { itemId: 2, quantity: 1, expiresOn: '30/06/2027' },
    ],
  });
  assert.equal(badOrder.ok, false, 'pedido inválido deveria falhar');
  assert.ok(badOrder.errors.length >= 3, `pedido inválido deveria ter ao menos 3 erros, tem ${badOrder.errors.length}: ${badOrder.errors.join(' | ')}`);

  const emptyOrder = validatePurchaseOrderPayload({ supplier: 'Distribuidora Sintética', items: [] });
  assert.equal(emptyOrder.ok, false, 'pedido sem linhas deveria falhar');

  // Recebimento sem linhas recebe tudo com os dados do pedido.
  const receiveAll = validatePurchaseOrderReceivePayload({});
  assert.equal(receiveAll.ok, true, `recebimento sem linhas deveria passar: ${JSON.stringify(receiveAll.errors)}`);
  assert.deepEqual(receiveAll.value.lines, []);

  const receiveOverride = validatePurchaseOrderReceivePayload({
    lines: [{ lineId: 7, batchNumber: 'LUV-2026-002', expiresOn: '2027-01-31' }],
  });
  assert.equal(receiveOverride.ok, true, `recebimento com override deveria passar: ${JSON.stringify(receiveOverride.errors)}`);
  assert.equal(receiveOverride.value.lines[0].lineId, 7);

  const receiveBad = validatePurchaseOrderReceivePayload({ lines: [{ lineId: 0 }] });
  assert.equal(receiveBad.ok, false, 'recebimento com lineId inválido deveria falhar');

  console.log('Testes unitários dos validadores do Almoxarifado concluídos com sucesso.');
}

main();
