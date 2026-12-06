'use strict';

const express = require('express');
const { issueFefo } = require('../services/warehouseStock');

// Almoxarifado — materiais gerais (não-medicamentosos) de uma unidade.
// Domínio separado dos lotes de medicamentos (medication_lots + FEFO de
// dispensação): aqui ficam materiais como luvas, seringas, gazes, álcool,
// EPIs e itens de limpeza/escritório. O padrão segue o router versionado
// de clinicalPlatform.js: permissão por endpoint, unidade ativa obrigatória
// (409 sem ela), transação com SELECT ... FOR UPDATE na baixa FEFO e
// auditoria em clinical_audit_events. Movimentações são append-only
// (migration 20261205_warehouse.sql): correção se faz com movimento novo.
// Montagem: createUnitRouter (backend/src/routes/units.js) monta este router
// — server.js já monta o router de unidades; as rotas usam caminhos
// absolutos /api/v1/warehouse-*.
//
// Integração com a dispensação (migration 20261206_warehouse_dispensing_link.sql):
// um medicamento pode ser vinculado a um item do almoxarifado
// (warehouse_item_medications, um código por unidade); quando uma prescrição
// aprovada desse medicamento é dispensada, a mesma transação baixa o item
// vinculado via FEFO (backend/src/services/warehouseStock.js) e registra
// warehouse_movements com prescription_record_id/dispensation_record_id.
// Sem vínculo, a dispensação baixa só medication_lots, como antes.
//
// Pedidos de compra (migration 20261206_warehouse_purchases.sql): pedido
// com fornecedor e linhas (item + quantidade + lote), status draft →
// ordered → received (ou cancelled); o recebimento cria os lotes e as
// entradas em uma única transação. Não confundir com purchase_requests
// (solicitação com aprovação, na plataforma clínica).

const WAREHOUSE_CATEGORIES = Object.freeze([
  'material_medico',
  'epi',
  'limpeza',
  'higiene',
  'escritorio',
  'manutencao',
  'outros',
]);

const WAREHOUSE_UNITS_OF_MEASURE = Object.freeze([
  'unidade',
  'caixa',
  'pacote',
  'litro',
  'kg',
  'metro',
  'rolo',
  'frasco',
]);

const MOVEMENT_TYPES = Object.freeze(['receipt', 'issue', 'loss', 'adjustment']);

const PURCHASE_ORDER_STATUSES = Object.freeze(['draft', 'ordered', 'received', 'cancelled']);

const EXPIRING_SOON_DAYS = 30;

function toQuantity(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function toId(value) {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function toDateString(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const parsed = new Date(`${trimmed}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 10);
}

function todayString() {
  return new Date().toISOString().slice(0, 10);
}

function validateWarehouseItemPayload(input) {
  const errors = [];
  const value = {};
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  if (name.length < 2 || name.length > 200) {
    errors.push('name deve ter entre 2 e 200 caracteres.');
  } else {
    value.name = name;
  }
  const category = typeof input?.category === 'string' ? input.category.trim() : '';
  if (!WAREHOUSE_CATEGORIES.includes(category)) {
    errors.push('category inválida.');
  } else {
    value.category = category;
  }
  const unitOfMeasure = typeof input?.unitOfMeasure === 'string'
    ? input.unitOfMeasure.trim()
    : typeof input?.unit_of_measure === 'string' ? input.unit_of_measure.trim() : '';
  if (!WAREHOUSE_UNITS_OF_MEASURE.includes(unitOfMeasure)) {
    errors.push('unitOfMeasure inválida.');
  } else {
    value.unitOfMeasure = unitOfMeasure;
  }
  const minimumQuantity = toQuantity(input?.minimumQuantity ?? input?.minimum_quantity ?? 0);
  if (minimumQuantity === null || minimumQuantity < 0) {
    errors.push('minimumQuantity deve ser um número maior ou igual a 0.');
  } else {
    value.minimumQuantity = minimumQuantity;
  }
  return { ok: errors.length === 0, errors, value };
}

function validateWarehouseMovementPayload(input) {
  const errors = [];
  const value = {};
  const itemId = toId(input?.itemId ?? input?.item_id);
  if (itemId === null) {
    errors.push('itemId inválido.');
  } else {
    value.itemId = itemId;
  }
  const movementType = typeof input?.movementType === 'string' ? input.movementType.trim() : '';
  if (!MOVEMENT_TYPES.includes(movementType)) {
    errors.push('movementType deve ser receipt, issue, loss ou adjustment.');
  } else {
    value.movementType = movementType;
  }
  const quantity = toQuantity(input?.quantity);
  if (quantity === null || quantity <= 0) {
    errors.push('quantity deve ser um número maior que 0.');
  } else {
    value.quantity = quantity;
  }
  const reason = typeof input?.reason === 'string' ? input.reason.trim() : '';
  if (reason.length < 3 || reason.length > 2000) {
    errors.push('reason deve ter entre 3 e 2000 caracteres.');
  } else {
    value.reason = reason;
  }
  const lotId = toId(input?.lotId ?? input?.lot_id);
  if (movementType === 'loss' || movementType === 'adjustment') {
    if (lotId === null) {
      errors.push('lotId é obrigatório para loss e adjustment.');
    } else {
      value.lotId = lotId;
    }
  } else if (lotId !== null) {
    value.lotId = lotId;
  }
  if (movementType === 'issue' && lotId !== null) {
    errors.push('issue usa baixa FEFO automática; não informe lotId.');
  }
  if (movementType === 'receipt' && lotId === null) {
    const batchNumber = typeof input?.batchNumber === 'string' ? input.batchNumber.trim() : '';
    if (batchNumber.length < 1 || batchNumber.length > 120) {
      errors.push('receipt sem lotId exige batchNumber (lote novo).');
    } else {
      value.batchNumber = batchNumber;
    }
    const expiresOn = toDateString(input?.expiresOn ?? input?.expires_on);
    if (input?.expiresOn !== undefined && input?.expiresOn !== null && input?.expiresOn !== '' && expiresOn === null) {
      errors.push('expiresOn deve ser uma data no formato AAAA-MM-DD.');
    } else if (expiresOn !== null) {
      value.expiresOn = expiresOn;
    }
    const manufacturer = typeof input?.manufacturer === 'string' ? input.manufacturer.trim() : '';
    if (manufacturer.length > 200) {
      errors.push('manufacturer deve ter no máximo 200 caracteres.');
    } else if (manufacturer) {
      value.manufacturer = manufacturer;
    }
  }
  if (movementType === 'adjustment') {
    const direction = typeof input?.direction === 'string' ? input.direction.trim() : '';
    if (direction !== 'increase' && direction !== 'decrease') {
      errors.push('adjustment exige direction increase ou decrease.');
    } else {
      value.direction = direction;
    }
  }
  return { ok: errors.length === 0, errors, value };
}

function validateMedicationLinkPayload(input) {
  const errors = [];
  const value = {};
  const itemId = toId(input?.itemId ?? input?.item_id);
  if (itemId === null) {
    errors.push('itemId inválido.');
  } else {
    value.itemId = itemId;
  }
  const medicationCode = typeof input?.medicationCode === 'string'
    ? input.medicationCode.trim()
    : typeof input?.medication_code === 'string' ? input.medication_code.trim() : '';
  if (medicationCode.length < 1 || medicationCode.length > 120) {
    errors.push('medicationCode deve ter entre 1 e 120 caracteres.');
  } else {
    value.medicationCode = medicationCode;
  }
  return { ok: errors.length === 0, errors, value };
}

function validatePurchaseOrderPayload(input) {
  const errors = [];
  const value = {};
  const supplier = typeof input?.supplier === 'string' ? input.supplier.trim() : '';
  if (supplier.length < 2 || supplier.length > 200) {
    errors.push('supplier deve ter entre 2 e 200 caracteres.');
  } else {
    value.supplier = supplier;
  }
  const expectedDateInput = input?.expectedDate ?? input?.expected_date;
  if (expectedDateInput !== undefined && expectedDateInput !== null && expectedDateInput !== '') {
    const expectedDate = toDateString(expectedDateInput);
    if (expectedDate === null) {
      errors.push('expectedDate deve ser uma data no formato AAAA-MM-DD.');
    } else {
      value.expectedDate = expectedDate;
    }
  }
  const notes = typeof input?.notes === 'string' ? input.notes.trim() : '';
  if (notes.length > 2000) {
    errors.push('notes deve ter no máximo 2000 caracteres.');
  } else if (notes) {
    value.notes = notes;
  }
  const rawItems = input?.items;
  if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > 100) {
    errors.push('items deve ser uma lista com 1 a 100 linhas.');
  } else {
    const items = [];
    rawItems.forEach((raw, index) => {
      const itemId = toId(raw?.itemId ?? raw?.item_id);
      if (itemId === null) {
        errors.push(`items[${index}].itemId inválido.`);
        return;
      }
      const quantity = toQuantity(raw?.quantity);
      if (quantity === null || quantity <= 0) {
        errors.push(`items[${index}].quantity deve ser um número maior que 0.`);
        return;
      }
      const batchNumber = typeof raw?.batchNumber === 'string'
        ? raw.batchNumber.trim()
        : typeof raw?.batch_number === 'string' ? raw.batch_number.trim() : '';
      if (batchNumber.length > 120) {
        errors.push(`items[${index}].batchNumber deve ter no máximo 120 caracteres.`);
        return;
      }
      const manufacturer = typeof raw?.manufacturer === 'string' ? raw.manufacturer.trim() : '';
      if (manufacturer.length > 200) {
        errors.push(`items[${index}].manufacturer deve ter no máximo 200 caracteres.`);
        return;
      }
      const expiresOnInput = raw?.expiresOn ?? raw?.expires_on;
      let expiresOn = null;
      if (expiresOnInput !== undefined && expiresOnInput !== null && expiresOnInput !== '') {
        expiresOn = toDateString(expiresOnInput);
        if (expiresOn === null) {
          errors.push(`items[${index}].expiresOn deve ser uma data no formato AAAA-MM-DD.`);
          return;
        }
      }
      items.push({
        itemId,
        quantity,
        batchNumber: batchNumber || null,
        manufacturer: manufacturer || null,
        expiresOn,
      });
    });
    value.items = items;
  }
  return { ok: errors.length === 0, errors, value };
}

function validatePurchaseOrderReceivePayload(input) {
  const errors = [];
  const value = { lines: [] };
  const rawLines = input?.lines;
  if (rawLines === undefined || rawLines === null) {
    return { ok: true, errors, value };
  }
  if (!Array.isArray(rawLines) || rawLines.length > 100) {
    errors.push('lines deve ser uma lista com no máximo 100 linhas.');
    return { ok: false, errors, value };
  }
  rawLines.forEach((raw, index) => {
    const lineId = toId(raw?.lineId ?? raw?.line_id);
    if (lineId === null) {
      errors.push(`lines[${index}].lineId inválido.`);
      return;
    }
    const batchNumber = typeof raw?.batchNumber === 'string'
      ? raw.batchNumber.trim()
      : typeof raw?.batch_number === 'string' ? raw.batch_number.trim() : '';
    if (batchNumber.length > 120) {
      errors.push(`lines[${index}].batchNumber deve ter no máximo 120 caracteres.`);
      return;
    }
    const manufacturer = typeof raw?.manufacturer === 'string' ? raw.manufacturer.trim() : '';
    if (manufacturer.length > 200) {
      errors.push(`lines[${index}].manufacturer deve ter no máximo 200 caracteres.`);
      return;
    }
    const expiresOnInput = raw?.expiresOn ?? raw?.expires_on;
    let expiresOn = null;
    if (expiresOnInput !== undefined && expiresOnInput !== null && expiresOnInput !== '') {
      expiresOn = toDateString(expiresOnInput);
      if (expiresOn === null) {
        errors.push(`lines[${index}].expiresOn deve ser uma data no formato AAAA-MM-DD.`);
        return;
      }
    }
    value.lines.push({
      lineId,
      batchNumber: batchNumber || null,
      manufacturer: manufacturer || null,
      expiresOn,
    });
  });
  return { ok: errors.length === 0, errors, value };
}

function itemRow(row) {
  const item = {
    id: Number(row.id),
    name: row.name,
    category: row.category,
    unitOfMeasure: row.unit_of_measure,
    minimumQuantity: Number(row.minimum_quantity),
    active: row.active,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
  };
  if (row.balance !== undefined && row.balance !== null) item.balance = Number(row.balance);
  if (row.lots_count !== undefined && row.lots_count !== null) item.lotsCount = Number(row.lots_count);
  if (row.expired_quantity !== undefined && row.expired_quantity !== null) {
    item.expiredQuantity = Number(row.expired_quantity);
  }
  if (row.nearest_expiry !== undefined) {
    item.nearestExpiry = row.nearest_expiry
      ? new Date(row.nearest_expiry).toISOString().slice(0, 10)
      : null;
  }
  return item;
}

function lotRow(row) {
  return {
    id: Number(row.id),
    itemId: Number(row.item_id),
    itemName: row.item_name ?? null,
    batchNumber: row.batch_number,
    manufacturer: row.manufacturer,
    expiresOn: row.expires_on ? new Date(row.expires_on).toISOString().slice(0, 10) : null,
    quantityAvailable: Number(row.quantity_available),
    expired: row.expires_on
      ? new Date(row.expires_on).toISOString().slice(0, 10) < todayString()
      : false,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
  };
}

function movementRow(row) {
  const movement = {
    id: Number(row.id),
    lotId: Number(row.lot_id),
    itemId: Number(row.item_id),
    itemName: row.item_name ?? null,
    batchNumber: row.batch_number ?? null,
    movementType: row.movement_type,
    quantity: Number(row.quantity),
    delta: Number(row.delta),
    reason: row.reason,
    createdBy: row.created_by,
    createdByRole: row.created_by_role,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
  };
  if (row.prescription_record_id !== undefined && row.prescription_record_id !== null) {
    movement.prescriptionRecordId = Number(row.prescription_record_id);
  }
  if (row.dispensation_record_id !== undefined && row.dispensation_record_id !== null) {
    movement.dispensationRecordId = Number(row.dispensation_record_id);
  }
  return movement;
}

function medicationLinkRow(row) {
  return {
    id: Number(row.id),
    warehouseItemId: Number(row.warehouse_item_id),
    itemName: row.item_name ?? null,
    medicationCode: row.medication_code,
    createdBy: row.created_by,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
  };
}

function purchaseOrderRow(row) {
  return {
    id: Number(row.id),
    supplier: row.supplier,
    status: row.status,
    expectedDate: row.expected_date ? new Date(row.expected_date).toISOString().slice(0, 10) : null,
    notes: row.notes ?? null,
    createdBy: row.created_by,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    receivedAt: row.received_at ? new Date(row.received_at).toISOString() : null,
    receivedBy: row.received_by ?? null,
  };
}

function purchaseOrderItemRow(row) {
  return {
    id: Number(row.id),
    orderId: Number(row.order_id),
    itemId: Number(row.item_id),
    itemName: row.item_name ?? null,
    quantity: Number(row.quantity),
    receivedQuantity: Number(row.received_quantity),
    batchNumber: row.batch_number ?? null,
    manufacturer: row.manufacturer ?? null,
    expiresOn: row.expires_on ? new Date(row.expires_on).toISOString().slice(0, 10) : null,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
  };
}

function createWarehouseRouter({ requirePermission, getPool, usingPostgres }) {
  const router = express.Router();

  const unitOf = (req) => String(req.user?.unit || '');
  const actorOf = (req) => ({
    username: req.user?.usuario || req.user?.username || 'unknown',
    role: req.user?.role || req.user?.tipo || 'unknown',
  });

  function ensureUnit(req, res) {
    if (!unitOf(req)) {
      res.status(409).json({
        erro: 'Selecione uma unidade ativa para acessar o almoxarifado.',
        codigo: 'UNIT_CONTEXT_REQUIRED',
      });
      return false;
    }
    return true;
  }

  function unavailable(res) {
    res.status(503).json({
      erro: 'O almoxarifado está temporariamente indisponível (banco de dados não configurado).',
      codigo: 'CLINICAL_PLATFORM_SCHEMA_UNAVAILABLE',
    });
  }

  async function audit(client, req, action, resourceType, resourceId, metadata) {
    const actor = actorOf(req);
    await client.query(
      `INSERT INTO clinical_audit_events
         (actor_username, actor_role, unit_id, action, resource_type, resource_id, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [actor.username, actor.role, unitOf(req), action, resourceType, String(resourceId), JSON.stringify(metadata || {})]
    );
  }

  async function itemBalance(client, itemId, unitId) {
    const result = await client.query(
      'SELECT COALESCE(SUM(quantity_available), 0) AS balance FROM warehouse_lots WHERE item_id = $1 AND unit_id = $2',
      [itemId, unitId]
    );
    return Number(result.rows[0].balance);
  }

  async function loadPurchaseOrder(queryable, orderId, unitId) {
    const orderResult = await queryable.query(
      `SELECT id, supplier, status, expected_date, notes, created_by, created_at, updated_at, received_at, received_by
         FROM warehouse_purchase_orders WHERE id = $1 AND unit_id = $2`,
      [orderId, unitId]
    );
    if (orderResult.rows.length === 0) {
      return null;
    }
    const itemsResult = await queryable.query(
      `SELECT oi.id, oi.order_id, oi.item_id, i.name AS item_name, oi.quantity, oi.received_quantity,
              oi.batch_number, oi.manufacturer, oi.expires_on, oi.created_at
         FROM warehouse_purchase_order_items oi
         JOIN warehouse_items i ON i.id = oi.item_id
        WHERE oi.order_id = $1
        ORDER BY oi.id ASC`,
      [orderId]
    );
    return {
      order: purchaseOrderRow(orderResult.rows[0]),
      items: itemsResult.rows.map(purchaseOrderItemRow),
    };
  }

  async function changePurchaseOrderStatus(req, res, fromStatuses, toStatus) {
    if (!usingPostgres()) return unavailable(res);
    if (!ensureUnit(req, res)) return;
    const orderId = toId(req.params.id);
    if (orderId === null) {
      return res.status(400).json({ erro: 'purchaseOrderId inválido.', codigo: 'WAREHOUSE_VALIDATION_ERROR' });
    }
    const unitId = unitOf(req);
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const current = await client.query(
        'SELECT id, supplier, status FROM warehouse_purchase_orders WHERE id = $1 AND unit_id = $2 FOR UPDATE',
        [orderId, unitId]
      );
      if (current.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ erro: 'Pedido de compra não encontrado nesta unidade.', codigo: 'WAREHOUSE_PURCHASE_ORDER_NOT_FOUND' });
      }
      if (!fromStatuses.includes(current.rows[0].status)) {
        await client.query('ROLLBACK');
        return res.status(409).json({ erro: `Pedido de compra com status ${current.rows[0].status} não pode mudar para ${toStatus}.`, codigo: 'INVALID_PURCHASE_ORDER_TRANSITION' });
      }
      await client.query(
        'UPDATE warehouse_purchase_orders SET status = $1, updated_at = NOW() WHERE id = $2',
        [toStatus, orderId]
      );
      await audit(client, req, 'update', 'warehouse_purchase_order', orderId, {
        from: current.rows[0].status,
        status: toStatus,
        supplier: current.rows[0].supplier,
      });
      await client.query('COMMIT');
      const loaded = await loadPurchaseOrder(getPool(), orderId, unitId);
      return res.json({ order: loaded.order, items: loaded.items });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      return res.status(500).json({ erro: 'Falha ao atualizar o pedido de compra.', codigo: 'WAREHOUSE_UNAVAILABLE' });
    } finally {
      client.release();
    }
  }

  const ITEM_BALANCE_SELECT = `
    SELECT i.id, i.name, i.category, i.unit_of_measure, i.minimum_quantity, i.active, i.created_at,
           COALESCE(SUM(l.quantity_available), 0) AS balance,
           COUNT(l.id) FILTER (WHERE l.quantity_available > 0) AS lots_count,
           COALESCE(SUM(l.quantity_available) FILTER (WHERE l.expires_on IS NOT NULL AND l.expires_on < CURRENT_DATE), 0) AS expired_quantity,
           MIN(l.expires_on) FILTER (WHERE l.quantity_available > 0 AND l.expires_on IS NOT NULL AND l.expires_on >= CURRENT_DATE) AS nearest_expiry
      FROM warehouse_items i
      LEFT JOIN warehouse_lots l ON l.item_id = i.id AND l.unit_id = i.unit_id`;

  // GET /api/v1/warehouse-items — lista com saldo, lotes e validade.
  router.get('/api/v1/warehouse-items', requirePermission('warehouse.read'), async (req, res) => {
    if (!usingPostgres()) return unavailable(res);
    if (!ensureUnit(req, res)) return;
    const params = [unitOf(req)];
    let where = 'WHERE i.unit_id = $1 AND i.active = TRUE';
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    if (category) {
      params.push(category);
      where += ` AND i.category = $${params.length}`;
    }
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q) {
      params.push(`%${q}%`);
      where += ` AND i.name ILIKE $${params.length}`;
    }
    try {
      const result = await getPool().query(
        `${ITEM_BALANCE_SELECT}
          ${where}
          GROUP BY i.id
          ORDER BY i.name ASC
          LIMIT 200`,
        params
      );
      let items = result.rows.map(itemRow);
      if (req.query.critical === 'true') {
        items = items.filter((item) => item.balance < item.minimumQuantity);
      }
      if (req.query.expired === 'true') {
        items = items.filter((item) => item.expiredQuantity > 0);
      }
      res.json({ items });
    } catch (error) {
      res.status(500).json({ erro: 'Falha ao listar itens do almoxarifado.', codigo: 'WAREHOUSE_UNAVAILABLE' });
    }
  });

  // POST /api/v1/warehouse-items — cadastra um item.
  router.post('/api/v1/warehouse-items', requirePermission('warehouse.write'), async (req, res) => {
    if (!usingPostgres()) return unavailable(res);
    if (!ensureUnit(req, res)) return;
    const validation = validateWarehouseItemPayload(req.body);
    if (!validation.ok) {
      return res.status(400).json({ erro: validation.errors.join(' '), codigo: 'WAREHOUSE_VALIDATION_ERROR' });
    }
    const unitId = unitOf(req);
    const actor = actorOf(req);
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const result = await client.query(
        `INSERT INTO warehouse_items (unit_id, name, category, unit_of_measure, minimum_quantity, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, name, category, unit_of_measure, minimum_quantity, active, created_at`,
        [unitId, validation.value.name, validation.value.category, validation.value.unitOfMeasure, validation.value.minimumQuantity, actor.username]
      );
      const item = itemRow(result.rows[0]);
      await audit(client, req, 'create', 'warehouse_item', item.id, { name: item.name, category: item.category });
      await client.query('COMMIT');
      res.status(201).json({ item });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (error?.code === '23505') {
        return res.status(409).json({ erro: 'Já existe um item com esse nome nesta unidade.', codigo: 'WAREHOUSE_ITEM_EXISTS' });
      }
      res.status(500).json({ erro: 'Falha ao criar o item do almoxarifado.', codigo: 'WAREHOUSE_UNAVAILABLE' });
    } finally {
      client.release();
    }
  });

  // GET /api/v1/warehouse-items/:id — item com lotes e últimas movimentações.
  router.get('/api/v1/warehouse-items/:id', requirePermission('warehouse.read'), async (req, res) => {
    if (!usingPostgres()) return unavailable(res);
    if (!ensureUnit(req, res)) return;
    const itemId = toId(req.params.id);
    if (itemId === null) {
      return res.status(400).json({ erro: 'itemId inválido.', codigo: 'WAREHOUSE_VALIDATION_ERROR' });
    }
    try {
      const itemResult = await getPool().query(
        `${ITEM_BALANCE_SELECT}
          WHERE i.id = $1 AND i.unit_id = $2 AND i.active = TRUE
          GROUP BY i.id`,
        [itemId, unitOf(req)]
      );
      if (itemResult.rows.length === 0) {
        return res.status(404).json({ erro: 'Item do almoxarifado não encontrado nesta unidade.', codigo: 'WAREHOUSE_ITEM_NOT_FOUND' });
      }
      const lots = await getPool().query(
        `SELECT id, item_id, batch_number, manufacturer, expires_on, quantity_available, created_at
           FROM warehouse_lots WHERE item_id = $1 AND unit_id = $2
          ORDER BY expires_on ASC NULLS LAST, id ASC`,
        [itemId, unitOf(req)]
      );
      const movements = await getPool().query(
        `SELECT m.id, m.lot_id, m.item_id, m.movement_type, m.quantity, m.delta, m.reason,
                m.created_by, m.created_by_role, m.created_at, l.batch_number,
                m.prescription_record_id, m.dispensation_record_id
           FROM warehouse_movements m
           LEFT JOIN warehouse_lots l ON l.id = m.lot_id
          WHERE m.item_id = $1 AND m.unit_id = $2
          ORDER BY m.created_at DESC, m.id DESC
          LIMIT 50`,
        [itemId, unitOf(req)]
      );
      res.json({
        item: itemRow(itemResult.rows[0]),
        lots: lots.rows.map(lotRow),
        movements: movements.rows.map((row) => movementRow({ ...row, item_name: itemResult.rows[0].name })),
      });
    } catch (error) {
      res.status(500).json({ erro: 'Falha ao buscar o item do almoxarifado.', codigo: 'WAREHOUSE_UNAVAILABLE' });
    }
  });

  // POST /api/v1/warehouse-lots — cria um lote com estoque inicial (receipt).
  router.post('/api/v1/warehouse-lots', requirePermission('warehouse.write'), async (req, res) => {
    if (!usingPostgres()) return unavailable(res);
    if (!ensureUnit(req, res)) return;
    const unitId = unitOf(req);
    const actor = actorOf(req);
    const itemId = toId(req.body?.itemId ?? req.body?.item_id);
    const batchNumber = typeof req.body?.batchNumber === 'string' ? req.body.batchNumber.trim() : '';
    const manufacturer = typeof req.body?.manufacturer === 'string' ? req.body.manufacturer.trim() : '';
    const expiresOn = toDateString(req.body?.expiresOn ?? req.body?.expires_on);
    const quantity = toQuantity(req.body?.quantity);
    const reason = typeof req.body?.reason === 'string' && req.body.reason.trim()
      ? req.body.reason.trim()
      : 'Entrada inicial do lote';
    if (itemId === null) {
      return res.status(400).json({ erro: 'itemId inválido.', codigo: 'WAREHOUSE_VALIDATION_ERROR' });
    }
    if (batchNumber.length < 1 || batchNumber.length > 120) {
      return res.status(400).json({ erro: 'batchNumber deve ter entre 1 e 120 caracteres.', codigo: 'WAREHOUSE_VALIDATION_ERROR' });
    }
    if (quantity === null || quantity <= 0) {
      return res.status(400).json({ erro: 'quantity deve ser um número maior que 0.', codigo: 'WAREHOUSE_VALIDATION_ERROR' });
    }
    if (req.body?.expiresOn !== undefined && req.body?.expiresOn !== null && req.body?.expiresOn !== '' && expiresOn === null) {
      return res.status(400).json({ erro: 'expiresOn deve ser uma data no formato AAAA-MM-DD.', codigo: 'WAREHOUSE_VALIDATION_ERROR' });
    }
    if (expiresOn !== null && expiresOn < todayString()) {
      return res.status(409).json({ erro: 'Não é possível criar lote com validade vencida.', codigo: 'EXPIRED_LOT_RECEIPT' });
    }
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const itemResult = await client.query(
        'SELECT id, name FROM warehouse_items WHERE id = $1 AND unit_id = $2 AND active = TRUE',
        [itemId, unitId]
      );
      if (itemResult.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ erro: 'Item do almoxarifado não encontrado nesta unidade.', codigo: 'WAREHOUSE_ITEM_NOT_FOUND' });
      }
      const lotResult = await client.query(
        `INSERT INTO warehouse_lots (item_id, batch_number, manufacturer, expires_on, quantity_available, unit_id)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, item_id, batch_number, manufacturer, expires_on, quantity_available, created_at`,
        [itemId, batchNumber, manufacturer || null, expiresOn, quantity, unitId]
      );
      const lot = lotRow({ ...lotResult.rows[0], item_name: itemResult.rows[0].name });
      await client.query(
        `INSERT INTO warehouse_movements (lot_id, item_id, unit_id, movement_type, quantity, delta, reason, created_by, created_by_role)
         VALUES ($1, $2, $3, 'receipt', $4, $4, $5, $6, $7)`,
        [lot.id, itemId, unitId, quantity, reason, actor.username, actor.role]
      );
      await audit(client, req, 'create', 'warehouse_lot', lot.id, { itemId, batchNumber, quantity });
      await client.query('COMMIT');
      res.status(201).json({ lot, balance: await itemBalance(getPool(), itemId, unitId) });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (error?.code === '23505') {
        return res.status(409).json({ erro: 'Já existe um lote com esse número para este item nesta unidade.', codigo: 'WAREHOUSE_LOT_EXISTS' });
      }
      res.status(500).json({ erro: 'Falha ao criar o lote do almoxarifado.', codigo: 'WAREHOUSE_UNAVAILABLE' });
    } finally {
      client.release();
    }
  });

  // GET /api/v1/warehouse-lots — lotes da unidade (filtros: itemId, expired, expiringDays).
  router.get('/api/v1/warehouse-lots', requirePermission('warehouse.read'), async (req, res) => {
    if (!usingPostgres()) return unavailable(res);
    if (!ensureUnit(req, res)) return;
    const params = [unitOf(req)];
    let where = 'WHERE l.unit_id = $1';
    const itemId = toId(req.query.itemId ?? req.query.item_id);
    if (itemId !== null) {
      params.push(itemId);
      where += ` AND l.item_id = $${params.length}`;
    }
    if (req.query.expired === 'true') {
      where += ' AND l.expires_on IS NOT NULL AND l.expires_on < CURRENT_DATE AND l.quantity_available > 0';
    }
    const expiringDays = toQuantity(req.query.expiringDays ?? req.query.expiring_days);
    if (expiringDays !== null && expiringDays > 0) {
      params.push(Math.floor(expiringDays));
      where += ` AND l.expires_on IS NOT NULL AND l.expires_on >= CURRENT_DATE AND l.expires_on <= CURRENT_DATE + ($${params.length} || ' days')::interval AND l.quantity_available > 0`;
    }
    try {
      const result = await getPool().query(
        `SELECT l.id, l.item_id, i.name AS item_name, l.batch_number, l.manufacturer, l.expires_on, l.quantity_available, l.created_at
           FROM warehouse_lots l
           JOIN warehouse_items i ON i.id = l.item_id
          ${where}
          ORDER BY l.expires_on ASC NULLS LAST, l.id ASC
          LIMIT 200`,
        params
      );
      res.json({ items: result.rows.map(lotRow) });
    } catch (error) {
      res.status(500).json({ erro: 'Falha ao listar lotes do almoxarifado.', codigo: 'WAREHOUSE_UNAVAILABLE' });
    }
  });

  // GET /api/v1/warehouse-movements — histórico append-only (filtros: itemId, lotId, type).
  router.get('/api/v1/warehouse-movements', requirePermission('warehouse.read'), async (req, res) => {
    if (!usingPostgres()) return unavailable(res);
    if (!ensureUnit(req, res)) return;
    const params = [unitOf(req)];
    let where = 'WHERE m.unit_id = $1';
    const itemId = toId(req.query.itemId ?? req.query.item_id);
    if (itemId !== null) {
      params.push(itemId);
      where += ` AND m.item_id = $${params.length}`;
    }
    const lotId = toId(req.query.lotId ?? req.query.lot_id);
    if (lotId !== null) {
      params.push(lotId);
      where += ` AND m.lot_id = $${params.length}`;
    }
    const type = typeof req.query.type === 'string' ? req.query.type.trim() : '';
    if (MOVEMENT_TYPES.includes(type)) {
      params.push(type);
      where += ` AND m.movement_type = $${params.length}`;
    }
    const prescriptionId = toId(req.query.prescriptionId ?? req.query.prescription_id);
    if (prescriptionId !== null) {
      params.push(prescriptionId);
      where += ` AND m.prescription_record_id = $${params.length}`;
    }
    const dispensationId = toId(req.query.dispensationId ?? req.query.dispensation_id);
    if (dispensationId !== null) {
      params.push(dispensationId);
      where += ` AND m.dispensation_record_id = $${params.length}`;
    }
    try {
      const result = await getPool().query(
        `SELECT m.id, m.lot_id, m.item_id, i.name AS item_name, l.batch_number, m.movement_type,
                m.quantity, m.delta, m.reason, m.created_by, m.created_by_role, m.created_at,
                m.prescription_record_id, m.dispensation_record_id
           FROM warehouse_movements m
           JOIN warehouse_items i ON i.id = m.item_id
           LEFT JOIN warehouse_lots l ON l.id = m.lot_id
          ${where}
          ORDER BY m.created_at DESC, m.id DESC
          LIMIT 100`,
        params
      );
      res.json({ items: result.rows.map(movementRow) });
    } catch (error) {
      res.status(500).json({ erro: 'Falha ao listar movimentações do almoxarifado.', codigo: 'WAREHOUSE_UNAVAILABLE' });
    }
  });

  // POST /api/v1/warehouse-movements — entrada/saída/perda/ajuste.
  // Saída (issue) usa baixa FEFO: consome primeiro os lotes de validade
  // mais próxima (não vencidos), em uma transação; sem estoque válido
  // suficiente, nada é baixado (409 INSUFFICIENT_STOCK).
  router.post('/api/v1/warehouse-movements', requirePermission('warehouse.write'), async (req, res) => {
    if (!usingPostgres()) return unavailable(res);
    if (!ensureUnit(req, res)) return;
    const validation = validateWarehouseMovementPayload(req.body);
    if (!validation.ok) {
      return res.status(400).json({ erro: validation.errors.join(' '), codigo: 'WAREHOUSE_VALIDATION_ERROR' });
    }
    const unitId = unitOf(req);
    const actor = actorOf(req);
    const { itemId, movementType, quantity, reason } = validation.value;
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const itemResult = await client.query(
        'SELECT id, name FROM warehouse_items WHERE id = $1 AND unit_id = $2 AND active = TRUE',
        [itemId, unitId]
      );
      if (itemResult.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ erro: 'Item do almoxarifado não encontrado nesta unidade.', codigo: 'WAREHOUSE_ITEM_NOT_FOUND' });
      }
      const itemName = itemResult.rows[0].name;
      const allocations = [];
      let movement = null;

      const insertMovement = async (lotId, type, qty, delta) => {
        const inserted = await client.query(
          `INSERT INTO warehouse_movements (lot_id, item_id, unit_id, movement_type, quantity, delta, reason, created_by, created_by_role)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           RETURNING id, lot_id, item_id, movement_type, quantity, delta, reason, created_by, created_by_role, created_at`,
          [lotId, itemId, unitId, type, qty, delta, reason, actor.username, actor.role]
        );
        return movementRow({ ...inserted.rows[0], item_name: itemName, batch_number: null });
      };

      if (movementType === 'receipt') {
        let lotId = validation.value.lotId ?? null;
        let batchNumber = null;
        if (lotId === null) {
          if (validation.value.expiresOn && validation.value.expiresOn < todayString()) {
            await client.query('ROLLBACK');
            return res.status(409).json({ erro: 'Não é possível dar entrada em lote vencido.', codigo: 'EXPIRED_LOT_RECEIPT' });
          }
          const created = await client.query(
            `INSERT INTO warehouse_lots (item_id, batch_number, manufacturer, expires_on, quantity_available, unit_id)
             VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING id, batch_number`,
            [itemId, validation.value.batchNumber, validation.value.manufacturer || null, validation.value.expiresOn || null, 0, unitId]
          );
          lotId = Number(created.rows[0].id);
          batchNumber = created.rows[0].batch_number;
        } else {
          const lotResult = await client.query(
            'SELECT id, batch_number, expires_on FROM warehouse_lots WHERE id = $1 AND item_id = $2 AND unit_id = $3 FOR UPDATE',
            [lotId, itemId, unitId]
          );
          if (lotResult.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ erro: 'Lote não encontrado para este item nesta unidade.', codigo: 'WAREHOUSE_LOT_NOT_FOUND' });
          }
          batchNumber = lotResult.rows[0].batch_number;
          if (lotResult.rows[0].expires_on && new Date(lotResult.rows[0].expires_on).toISOString().slice(0, 10) < todayString()) {
            await client.query('ROLLBACK');
            return res.status(409).json({ erro: 'Não é possível dar entrada em lote vencido.', codigo: 'EXPIRED_LOT_RECEIPT' });
          }
        }
        await client.query(
          'UPDATE warehouse_lots SET quantity_available = quantity_available + $1 WHERE id = $2',
          [quantity, lotId]
        );
        movement = await insertMovement(lotId, 'receipt', quantity, quantity);
        movement.batchNumber = batchNumber;
      } else if (movementType === 'issue') {
        // Baixa FEFO compartilhada com a dispensação (services/warehouseStock.js).
        try {
          const result = await issueFefo(client, {
            unitId,
            itemId,
            quantity,
            reason,
            actor,
          });
          allocations.push(...result.allocations);
        } catch (error) {
          if (error?.code === 'INSUFFICIENT_STOCK') {
            await client.query('ROLLBACK');
            return res.status(409).json({ erro: 'Estoque válido insuficiente para a saída (FEFO).', codigo: 'INSUFFICIENT_STOCK' });
          }
          throw error;
        }
      } else if (movementType === 'loss' || movementType === 'adjustment') {
        const lotId = validation.value.lotId;
        const lotResult = await client.query(
          'SELECT id, batch_number, quantity_available FROM warehouse_lots WHERE id = $1 AND item_id = $2 AND unit_id = $3 FOR UPDATE',
          [lotId, itemId, unitId]
        );
        if (lotResult.rows.length === 0) {
          await client.query('ROLLBACK');
          return res.status(404).json({ erro: 'Lote não encontrado para este item nesta unidade.', codigo: 'WAREHOUSE_LOT_NOT_FOUND' });
        }
        const available = Number(lotResult.rows[0].quantity_available);
        const delta = movementType === 'loss'
          ? -quantity
          : (validation.value.direction === 'increase' ? quantity : -quantity);
        if (delta < 0 && available < quantity) {
          await client.query('ROLLBACK');
          return res.status(409).json({ erro: 'Estoque do lote insuficiente para a movimentação.', codigo: 'INSUFFICIENT_STOCK' });
        }
        await client.query(
          'UPDATE warehouse_lots SET quantity_available = quantity_available + $1 WHERE id = $2',
          [delta, lotId]
        );
        movement = await insertMovement(lotId, movementType, quantity, delta);
        movement.batchNumber = lotResult.rows[0].batch_number;
      }

      await audit(client, req, 'create', 'warehouse_movement', movement ? movement.id : itemId, {
        itemId,
        movementType,
        quantity,
        reason,
        allocations: allocations.length > 0 ? allocations : undefined,
      });
      await client.query('COMMIT');
      const balance = await itemBalance(getPool(), itemId, unitId);
      if (movementType === 'issue') {
        return res.status(201).json({ allocations, fefo: true, balance });
      }
      return res.status(201).json({ movement, balance });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (error?.code === '23505') {
        return res.status(409).json({ erro: 'Já existe um lote com esse número para este item nesta unidade.', codigo: 'WAREHOUSE_LOT_EXISTS' });
      }
      res.status(500).json({ erro: 'Falha ao registrar a movimentação do almoxarifado.', codigo: 'WAREHOUSE_UNAVAILABLE' });
    } finally {
      client.release();
    }
  });

  // GET /api/v1/warehouse-summary — totais, itens críticos, lotes vencidos e a vencer.
  router.get('/api/v1/warehouse-summary', requirePermission('warehouse.read'), async (req, res) => {
    if (!usingPostgres()) return unavailable(res);
    if (!ensureUnit(req, res)) return;
    const unitId = unitOf(req);
    try {
      const itemsResult = await getPool().query(
        `${ITEM_BALANCE_SELECT}
          WHERE i.unit_id = $1 AND i.active = TRUE
          GROUP BY i.id
          ORDER BY i.name ASC`,
        [unitId]
      );
      const items = itemsResult.rows.map(itemRow);
      const lotsSelect = `
        SELECT l.id, l.item_id, i.name AS item_name, l.batch_number, l.manufacturer, l.expires_on, l.quantity_available, l.created_at
           FROM warehouse_lots l
           JOIN warehouse_items i ON i.id = l.item_id
          WHERE l.unit_id = $1 AND l.quantity_available > 0 AND l.expires_on IS NOT NULL`;
      const expiredResult = await getPool().query(
        `${lotsSelect} AND l.expires_on < CURRENT_DATE ORDER BY l.expires_on ASC`,
        [unitId]
      );
      const soonResult = await getPool().query(
        `${lotsSelect} AND l.expires_on >= CURRENT_DATE AND l.expires_on <= CURRENT_DATE + ($2 || ' days')::interval ORDER BY l.expires_on ASC`,
        [unitId, String(EXPIRING_SOON_DAYS)]
      );
      res.json({
        totals: {
          items: items.length,
          lots: items.reduce((sum, item) => sum + (item.lotsCount || 0), 0),
          balance: items.reduce((sum, item) => sum + item.balance, 0),
          criticalItems: items.filter((item) => item.balance < item.minimumQuantity).length,
          expiredLots: expiredResult.rows.length,
        },
        criticalItems: items.filter((item) => item.balance < item.minimumQuantity),
        expiredLots: expiredResult.rows.map(lotRow),
        expiringSoon: soonResult.rows.map(lotRow),
      });
    } catch (error) {
      res.status(500).json({ erro: 'Falha ao carregar o resumo do almoxarifado.', codigo: 'WAREHOUSE_UNAVAILABLE' });
    }
  });

  // GET /api/v1/warehouse-medication-links — vínculos medicamento ↔ item.
  router.get('/api/v1/warehouse-medication-links', requirePermission('warehouse.read'), async (req, res) => {
    if (!usingPostgres()) return unavailable(res);
    if (!ensureUnit(req, res)) return;
    try {
      const result = await getPool().query(
        `SELECT l.id, l.warehouse_item_id, i.name AS item_name, l.medication_code, l.created_by, l.created_at
           FROM warehouse_item_medications l
           JOIN warehouse_items i ON i.id = l.warehouse_item_id
          WHERE l.unit_id = $1
          ORDER BY l.medication_code ASC`,
        [unitOf(req)]
      );
      res.json({ items: result.rows.map(medicationLinkRow) });
    } catch (error) {
      res.status(500).json({ erro: 'Falha ao listar vínculos de medicamentos.', codigo: 'WAREHOUSE_UNAVAILABLE' });
    }
  });

  // POST /api/v1/warehouse-medication-links — vincula um medicamento a um item.
  router.post('/api/v1/warehouse-medication-links', requirePermission('warehouse.write'), async (req, res) => {
    if (!usingPostgres()) return unavailable(res);
    if (!ensureUnit(req, res)) return;
    const validation = validateMedicationLinkPayload(req.body);
    if (!validation.ok) {
      return res.status(400).json({ erro: validation.errors.join(' '), codigo: 'WAREHOUSE_VALIDATION_ERROR' });
    }
    const unitId = unitOf(req);
    const actor = actorOf(req);
    const { itemId, medicationCode } = validation.value;
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const itemResult = await client.query(
        'SELECT id, name FROM warehouse_items WHERE id = $1 AND unit_id = $2 AND active = TRUE',
        [itemId, unitId]
      );
      if (itemResult.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ erro: 'Item do almoxarifado não encontrado nesta unidade.', codigo: 'WAREHOUSE_ITEM_NOT_FOUND' });
      }
      const inserted = await client.query(
        `INSERT INTO warehouse_item_medications (unit_id, warehouse_item_id, medication_code, created_by)
         VALUES ($1, $2, $3, $4)
         RETURNING id, warehouse_item_id, medication_code, created_by, created_at`,
        [unitId, itemId, medicationCode, actor.username]
      );
      await audit(client, req, 'create', 'warehouse_medication_link', inserted.rows[0].id, { itemId, medicationCode });
      await client.query('COMMIT');
      res.status(201).json({ link: medicationLinkRow({ ...inserted.rows[0], item_name: itemResult.rows[0].name }) });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (error?.code === '23505') {
        return res.status(409).json({ erro: 'Já existe um vínculo para este medicamento ou item nesta unidade.', codigo: 'WAREHOUSE_MEDICATION_LINK_EXISTS' });
      }
      res.status(500).json({ erro: 'Falha ao criar o vínculo do medicamento.', codigo: 'WAREHOUSE_UNAVAILABLE' });
    } finally {
      client.release();
    }
  });

  // DELETE /api/v1/warehouse-medication-links/:id — remove o vínculo.
  router.delete('/api/v1/warehouse-medication-links/:id', requirePermission('warehouse.write'), async (req, res) => {
    if (!usingPostgres()) return unavailable(res);
    if (!ensureUnit(req, res)) return;
    const linkId = toId(req.params.id);
    if (linkId === null) {
      return res.status(400).json({ erro: 'linkId inválido.', codigo: 'WAREHOUSE_VALIDATION_ERROR' });
    }
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const deleted = await client.query(
        'DELETE FROM warehouse_item_medications WHERE id = $1 AND unit_id = $2 RETURNING id, medication_code',
        [linkId, unitOf(req)]
      );
      if (deleted.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ erro: 'Vínculo não encontrado nesta unidade.', codigo: 'WAREHOUSE_MEDICATION_LINK_NOT_FOUND' });
      }
      await audit(client, req, 'delete', 'warehouse_medication_link', linkId, { medicationCode: deleted.rows[0].medication_code });
      await client.query('COMMIT');
      res.json({ deleted: true, id: linkId });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      res.status(500).json({ erro: 'Falha ao remover o vínculo do medicamento.', codigo: 'WAREHOUSE_UNAVAILABLE' });
    } finally {
      client.release();
    }
  });

  // POST /api/v1/warehouse-purchase-orders — cria um pedido de compra (draft).
  router.post('/api/v1/warehouse-purchase-orders', requirePermission('warehouse.write'), async (req, res) => {
    if (!usingPostgres()) return unavailable(res);
    if (!ensureUnit(req, res)) return;
    const validation = validatePurchaseOrderPayload(req.body);
    if (!validation.ok) {
      return res.status(400).json({ erro: validation.errors.join(' '), codigo: 'WAREHOUSE_VALIDATION_ERROR' });
    }
    const unitId = unitOf(req);
    const actor = actorOf(req);
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const inserted = await client.query(
        `INSERT INTO warehouse_purchase_orders (unit_id, supplier, status, expected_date, notes, created_by)
         VALUES ($1, $2, 'draft', $3, $4, $5)
         RETURNING id, supplier, status, expected_date, notes, created_by, created_at, updated_at, received_at, received_by`,
        [unitId, validation.value.supplier, validation.value.expectedDate || null, validation.value.notes || null, actor.username]
      );
      const orderId = Number(inserted.rows[0].id);
      for (const line of validation.value.items) {
        const itemResult = await client.query(
          'SELECT id FROM warehouse_items WHERE id = $1 AND unit_id = $2 AND active = TRUE',
          [line.itemId, unitId]
        );
        if (itemResult.rows.length === 0) {
          await client.query('ROLLBACK');
          return res.status(404).json({ erro: 'Item do almoxarifado não encontrado nesta unidade.', codigo: 'WAREHOUSE_ITEM_NOT_FOUND' });
        }
        await client.query(
          `INSERT INTO warehouse_purchase_order_items (order_id, item_id, quantity, batch_number, manufacturer, expires_on)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [orderId, line.itemId, line.quantity, line.batchNumber, line.manufacturer, line.expiresOn]
        );
      }
      await audit(client, req, 'create', 'warehouse_purchase_order', orderId, {
        supplier: validation.value.supplier,
        lines: validation.value.items.length,
      });
      await client.query('COMMIT');
      const loaded = await loadPurchaseOrder(getPool(), orderId, unitId);
      res.status(201).json({ order: loaded.order, items: loaded.items });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      res.status(500).json({ erro: 'Falha ao criar o pedido de compra.', codigo: 'WAREHOUSE_UNAVAILABLE' });
    } finally {
      client.release();
    }
  });

  // GET /api/v1/warehouse-purchase-orders — lista com filtro de status.
  router.get('/api/v1/warehouse-purchase-orders', requirePermission('warehouse.read'), async (req, res) => {
    if (!usingPostgres()) return unavailable(res);
    if (!ensureUnit(req, res)) return;
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    if (status && !PURCHASE_ORDER_STATUSES.includes(status)) {
      return res.status(400).json({ erro: 'status inválido.', codigo: 'WAREHOUSE_VALIDATION_ERROR' });
    }
    const params = [unitOf(req)];
    let where = 'WHERE o.unit_id = $1';
    if (status) {
      params.push(status);
      where += ` AND o.status = $${params.length}`;
    }
    try {
      const result = await getPool().query(
        `SELECT o.id, o.supplier, o.status, o.expected_date, o.notes, o.created_by, o.created_at, o.updated_at, o.received_at, o.received_by
           FROM warehouse_purchase_orders o
          ${where}
          ORDER BY o.created_at DESC, o.id DESC
          LIMIT 100`,
        params
      );
      const orders = result.rows.map((row) => ({ ...purchaseOrderRow(row), items: [] }));
      if (orders.length > 0) {
        const itemsResult = await getPool().query(
          `SELECT oi.id, oi.order_id, oi.item_id, i.name AS item_name, oi.quantity, oi.received_quantity,
                  oi.batch_number, oi.manufacturer, oi.expires_on, oi.created_at
             FROM warehouse_purchase_order_items oi
             JOIN warehouse_items i ON i.id = oi.item_id
            WHERE oi.order_id = ANY($1::bigint[])
            ORDER BY oi.order_id ASC, oi.id ASC`,
          [orders.map((order) => order.id)]
        );
        const byOrder = new Map();
        for (const row of itemsResult.rows) {
          const list = byOrder.get(Number(row.order_id)) || [];
          list.push(purchaseOrderItemRow(row));
          byOrder.set(Number(row.order_id), list);
        }
        for (const order of orders) {
          order.items = byOrder.get(order.id) || [];
        }
      }
      res.json({ items: orders });
    } catch (error) {
      res.status(500).json({ erro: 'Falha ao listar pedidos de compra.', codigo: 'WAREHOUSE_UNAVAILABLE' });
    }
  });

  // GET /api/v1/warehouse-purchase-orders/:id — pedido com as linhas.
  router.get('/api/v1/warehouse-purchase-orders/:id', requirePermission('warehouse.read'), async (req, res) => {
    if (!usingPostgres()) return unavailable(res);
    if (!ensureUnit(req, res)) return;
    const orderId = toId(req.params.id);
    if (orderId === null) {
      return res.status(400).json({ erro: 'purchaseOrderId inválido.', codigo: 'WAREHOUSE_VALIDATION_ERROR' });
    }
    try {
      const loaded = await loadPurchaseOrder(getPool(), orderId, unitOf(req));
      if (!loaded) {
        return res.status(404).json({ erro: 'Pedido de compra não encontrado nesta unidade.', codigo: 'WAREHOUSE_PURCHASE_ORDER_NOT_FOUND' });
      }
      res.json({ order: loaded.order, items: loaded.items });
    } catch (error) {
      res.status(500).json({ erro: 'Falha ao buscar o pedido de compra.', codigo: 'WAREHOUSE_UNAVAILABLE' });
    }
  });

  // POST /api/v1/warehouse-purchase-orders/:id/order — draft → ordered.
  router.post('/api/v1/warehouse-purchase-orders/:id/order', requirePermission('warehouse.write'), async (req, res) => {
    await changePurchaseOrderStatus(req, res, ['draft'], 'ordered');
  });

  // POST /api/v1/warehouse-purchase-orders/:id/cancel — draft|ordered → cancelled.
  router.post('/api/v1/warehouse-purchase-orders/:id/cancel', requirePermission('warehouse.write'), async (req, res) => {
    await changePurchaseOrderStatus(req, res, ['draft', 'ordered'], 'cancelled');
  });

  // POST /api/v1/warehouse-purchase-orders/:id/receive — draft|ordered → received.
  // Recebe todas as linhas nas quantidades pedidas: cria um lote por linha
  // (ou soma ao lote existente de mesmo número) e registra uma entrada
  // (receipt) por linha, em uma única transação. O lote pode vir do pedido
  // ou ser informado por linha no corpo ({ lines: [{ lineId, batchNumber,
  // manufacturer, expiresOn }] }); sem batchNumber, 400. Lote vencido na
  // data do recebimento: 409 EXPIRED_LOT_RECEIPT e nada é criado.
  router.post('/api/v1/warehouse-purchase-orders/:id/receive', requirePermission('warehouse.write'), async (req, res) => {
    if (!usingPostgres()) return unavailable(res);
    if (!ensureUnit(req, res)) return;
    const orderId = toId(req.params.id);
    if (orderId === null) {
      return res.status(400).json({ erro: 'purchaseOrderId inválido.', codigo: 'WAREHOUSE_VALIDATION_ERROR' });
    }
    const validation = validatePurchaseOrderReceivePayload(req.body);
    if (!validation.ok) {
      return res.status(400).json({ erro: validation.errors.join(' '), codigo: 'WAREHOUSE_VALIDATION_ERROR' });
    }
    const overrides = new Map(validation.value.lines.map((line) => [line.lineId, line]));
    const unitId = unitOf(req);
    const actor = actorOf(req);
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const loaded = await loadPurchaseOrder(client, orderId, unitId);
      if (!loaded) {
        await client.query('ROLLBACK');
        return res.status(404).json({ erro: 'Pedido de compra não encontrado nesta unidade.', codigo: 'WAREHOUSE_PURCHASE_ORDER_NOT_FOUND' });
      }
      const { order, items } = loaded;
      if (order.status !== 'draft' && order.status !== 'ordered') {
        await client.query('ROLLBACK');
        return res.status(409).json({ erro: `Pedido de compra com status ${order.status} não pode ser recebido.`, codigo: 'INVALID_PURCHASE_ORDER_TRANSITION' });
      }
      for (const lineId of overrides.keys()) {
        if (!items.some((line) => line.id === lineId)) {
          await client.query('ROLLBACK');
          return res.status(404).json({ erro: `Linha ${lineId} não pertence a este pedido.`, codigo: 'WAREHOUSE_PURCHASE_ORDER_LINE_NOT_FOUND' });
        }
      }
      const resolved = [];
      for (const line of items) {
        const override = overrides.get(line.id);
        const batchNumber = (override?.batchNumber ?? line.batchNumber ?? '').trim();
        if (!batchNumber) {
          await client.query('ROLLBACK');
          return res.status(400).json({ erro: `Linha ${line.id} do pedido não tem batchNumber para o recebimento.`, codigo: 'WAREHOUSE_VALIDATION_ERROR' });
        }
        const expiresOn = override?.expiresOn ?? line.expiresOn ?? null;
        if (expiresOn && expiresOn < todayString()) {
          await client.query('ROLLBACK');
          return res.status(409).json({ erro: 'Não é possível receber lote vencido.', codigo: 'EXPIRED_LOT_RECEIPT' });
        }
        resolved.push({
          ...line,
          batchNumber,
          expiresOn,
          manufacturer: override?.manufacturer ?? line.manufacturer ?? null,
        });
      }
      const receivedLots = [];
      for (const line of resolved) {
        const itemResult = await client.query(
          'SELECT id, name FROM warehouse_items WHERE id = $1 AND unit_id = $2 AND active = TRUE',
          [line.itemId, unitId]
        );
        if (itemResult.rows.length === 0) {
          await client.query('ROLLBACK');
          return res.status(404).json({ erro: 'Item do almoxarifado não encontrado nesta unidade.', codigo: 'WAREHOUSE_ITEM_NOT_FOUND' });
        }
        const lotResult = await client.query(
          'SELECT id, batch_number FROM warehouse_lots WHERE item_id = $1 AND batch_number = $2 AND unit_id = $3 FOR UPDATE',
          [line.itemId, line.batchNumber, unitId]
        );
        let lotId;
        if (lotResult.rows.length > 0) {
          lotId = Number(lotResult.rows[0].id);
          await client.query(
            'UPDATE warehouse_lots SET quantity_available = quantity_available + $1 WHERE id = $2',
            [line.quantity, lotId]
          );
        } else {
          const created = await client.query(
            `INSERT INTO warehouse_lots (item_id, batch_number, manufacturer, expires_on, quantity_available, unit_id)
             VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING id`,
            [line.itemId, line.batchNumber, line.manufacturer, line.expiresOn, line.quantity, unitId]
          );
          lotId = Number(created.rows[0].id);
        }
        await client.query(
          `INSERT INTO warehouse_movements (lot_id, item_id, unit_id, movement_type, quantity, delta, reason, created_by, created_by_role)
           VALUES ($1, $2, $3, 'receipt', $4, $4, $5, $6, $7)`,
          [lotId, line.itemId, unitId, line.quantity, `Recebimento do pedido de compra #${orderId} (fornecedor ${order.supplier}).`, actor.username, actor.role]
        );
        await client.query(
          'UPDATE warehouse_purchase_order_items SET received_quantity = quantity WHERE id = $1',
          [line.id]
        );
        receivedLots.push({ lineId: line.id, itemId: line.itemId, lotId, batchNumber: line.batchNumber, quantity: Number(line.quantity) });
      }
      await client.query(
        "UPDATE warehouse_purchase_orders SET status = 'received', received_at = NOW(), received_by = $1, updated_at = NOW() WHERE id = $2",
        [actor.username, orderId]
      );
      await audit(client, req, 'update', 'warehouse_purchase_order', orderId, {
        status: 'received',
        supplier: order.supplier,
        lots: receivedLots,
      });
      await client.query('COMMIT');
      const refreshed = await loadPurchaseOrder(getPool(), orderId, unitId);
      res.json({ order: refreshed.order, items: refreshed.items, lots: receivedLots });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (error?.code === '23505') {
        return res.status(409).json({ erro: 'Lote criado por outro recebimento simultâneo; tente novamente.', codigo: 'WAREHOUSE_LOT_EXISTS' });
      }
      res.status(500).json({ erro: 'Falha ao receber o pedido de compra.', codigo: 'WAREHOUSE_UNAVAILABLE' });
    } finally {
      client.release();
    }
  });

  return router;
}

module.exports = {
  createWarehouseRouter,
  validateWarehouseItemPayload,
  validateWarehouseMovementPayload,
  validateMedicationLinkPayload,
  validatePurchaseOrderPayload,
  validatePurchaseOrderReceivePayload,
  WAREHOUSE_CATEGORIES,
  WAREHOUSE_UNITS_OF_MEASURE,
  MOVEMENT_TYPES,
  PURCHASE_ORDER_STATUSES,
};
