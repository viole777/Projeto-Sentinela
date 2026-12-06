'use strict';

const express = require('express');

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
  return {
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
                m.created_by, m.created_by_role, m.created_at, l.batch_number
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
    try {
      const result = await getPool().query(
        `SELECT m.id, m.lot_id, m.item_id, i.name AS item_name, l.batch_number, m.movement_type,
                m.quantity, m.delta, m.reason, m.created_by, m.created_by_role, m.created_at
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
          await client.query('ROLLBACK');
          return res.status(409).json({ erro: 'Estoque válido insuficiente para a saída (FEFO).', codigo: 'INSUFFICIENT_STOCK' });
        }
        let remaining = quantity;
        for (const lot of lotsResult.rows) {
          if (remaining <= 0) break;
          const take = Math.min(Number(lot.quantity_available), remaining);
          await client.query(
            'UPDATE warehouse_lots SET quantity_available = quantity_available - $1 WHERE id = $2',
            [take, lot.id]
          );
          const entry = await insertMovement(Number(lot.id), 'issue', take, -take);
          entry.batchNumber = lot.batch_number;
          allocations.push({ lotId: Number(lot.id), batchNumber: lot.batch_number, quantity: take });
          remaining -= take;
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

  return router;
}

module.exports = {
  createWarehouseRouter,
  validateWarehouseItemPayload,
  validateWarehouseMovementPayload,
  WAREHOUSE_CATEGORIES,
  WAREHOUSE_UNITS_OF_MEASURE,
  MOVEMENT_TYPES,
};
