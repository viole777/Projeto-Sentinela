'use strict';

// Baixa FEFO compartilhada do almoxarifado (materiais gerais).
//
// Usada pela saída manual (POST /api/v1/warehouse-movements, tipo
// issue) e pela baixa automática na dispensação de uma prescrição cujo
// medicamento está vinculado a um item do almoxarifado (POST
// /api/v1/prescriptions/:id/dispense). Não cria um segundo sistema de
// estoque: as duas baixas escrevem nas mesmas tabelas (warehouse_lots +
// warehouse_movements) e na mesma transação de quem chama.
//
// Contrato: recebe um client pg com transação JÁ ABERTA (BEGIN). Não faz
// COMMIT/ROLLBACK nem auditoria — quem chama audita (a dispensação
// audita como dispensation com as alocações do almoxarifado no metadata;
// a saída manual audita como warehouse_movement).
//
// Sem estoque válido suficiente (só lotes não vencidos com saldo), nada
// é baixado: lança um erro com code INSUFFICIENT_STOCK e quem chama
// decide o código HTTP (409 INSUFFICIENT_STOCK na saída manual,
// 409 INSUFFICIENT_WAREHOUSE_STOCK na dispensação).

async function issueFefo(client, { unitId, itemId, quantity, reason, actor, prescriptionRecordId = null, dispensationRecordId = null }) {
  const lotsResult = await client.query(
    `SELECT id, batch_number, quantity_available FROM warehouse_lots
      WHERE item_id = $1 AND unit_id = $2 AND quantity_available > 0
        AND (expires_on IS NULL OR expires_on >= CURRENT_DATE)
      ORDER BY expires_on ASC NULLS LAST, id ASC
      FOR UPDATE`,
    [itemId, unitId]
  );
  const available = lotsResult.rows.reduce((sum, row) => sum + Number(row.quantity_available), 0);
  if (available < quantity) {
    const error = new Error('Estoque válido insuficiente para a saída (FEFO).');
    error.code = 'INSUFFICIENT_STOCK';
    throw error;
  }
  const allocations = [];
  let remaining = quantity;
  for (const lot of lotsResult.rows) {
    if (remaining <= 0) break;
    const take = Math.min(Number(lot.quantity_available), remaining);
    await client.query(
      'UPDATE warehouse_lots SET quantity_available = quantity_available - $1 WHERE id = $2',
      [take, lot.id]
    );
    await client.query(
      `INSERT INTO warehouse_movements (lot_id, item_id, unit_id, movement_type, quantity, delta, reason, created_by, created_by_role, prescription_record_id, dispensation_record_id)
       VALUES ($1, $2, $3, 'issue', $4, $5, $6, $7, $8, $9, $10)`,
      [lot.id, itemId, unitId, take, -take, reason, actor.username, actor.role, prescriptionRecordId, dispensationRecordId]
    );
    allocations.push({ lotId: Number(lot.id), batchNumber: lot.batch_number, quantity: take });
    remaining -= take;
  }
  return { allocations };
}

module.exports = { issueFefo };
