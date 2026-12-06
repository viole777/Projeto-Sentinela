'use strict';

const express = require('express');

const { createWarehouseRouter } = require('./warehouse');

function createUnitRouter({ requireAuth, requirePermission, getPool, usingPostgres, sessions }) {
  const router = express.Router();

  function parseSessionToken(req) {
    const cookies = String(req.headers.cookie || '').split(';');
    for (const part of cookies) {
      const index = part.indexOf('=');
      if (index < 0) continue;
      if (part.slice(0, index).trim() === 'sentinela_session') {
        try { return decodeURIComponent(part.slice(index + 1).trim()); } catch { return null; }
      }
    }
    return null;
  }

  function databaseUnavailable(res) {
    return res.status(503).json({
      erro: 'O diretório institucional está temporariamente indisponível.',
      codigo: 'UNIT_DIRECTORY_UNAVAILABLE'
    });
  }

  router.get('/api/v1/units/available', requireAuth(), async (req, res) => {
    if (!usingPostgres()) return databaseUnavailable(res);
    try {
      const result = await getPool().query(
        `SELECT i.unit_id, i.name, i.cnes, i.municipality, m.is_default
           FROM user_unit_memberships m
           JOIN institutional_units i ON i.unit_id = m.unit_id
          WHERE m.user_id = (SELECT id FROM users WHERE LOWER(username)=LOWER($1) OR LOWER(email)=LOWER($1) LIMIT 1)
            AND m.active = TRUE AND i.active = TRUE
          ORDER BY m.is_default DESC, i.name ASC`,
        [String(req.user?.usuario || req.user?.username || req.user?.email || '')]
      );
      return res.json({ items: result.rows, activeUnit: String(req.user?.unit || '') || null });
    } catch (error) {
      console.error('[unit-directory] list failed', { code: error?.code || 'UNKNOWN' });
      return databaseUnavailable(res);
    }
  });

  router.post('/api/v1/units/active', requireAuth(), async (req, res) => {
    if (!usingPostgres()) return databaseUnavailable(res);
    const unitId = String(req.body?.unitId || '').trim();
    if (!unitId) return res.status(400).json({ erro: 'Selecione uma unidade válida.', codigo: 'UNIT_ID_REQUIRED' });
    try {
      const membership = await getPool().query(
        `SELECT i.unit_id, i.name
           FROM user_unit_memberships m
           JOIN institutional_units i ON i.unit_id = m.unit_id
          WHERE m.user_id = (SELECT id FROM users WHERE LOWER(username)=LOWER($1) OR LOWER(email)=LOWER($1) LIMIT 1)
            AND m.unit_id = $2 AND m.active = TRUE AND i.active = TRUE`,
        [String(req.user?.usuario || req.user?.username || req.user?.email || ''), unitId]
      );
      if (!membership.rowCount) {
        return res.status(403).json({ erro: 'A conta não possui vínculo ativo com essa unidade.', codigo: 'UNIT_MEMBERSHIP_REQUIRED' });
      }
      const token = parseSessionToken(req);
      if (!token) return res.status(401).json({ erro: 'Autenticação necessária.' });
      const previousUnit = String(req.user?.unit || '');
      await getPool().query(
        `UPDATE users SET unit=$2
          WHERE LOWER(username)=LOWER($1) OR (email IS NOT NULL AND LOWER(email)=LOWER($1))`,
        [String(req.user?.usuario || req.user?.username || req.user?.email || ''), membership.rows[0].unit_id]
      );
      req.user.unit = membership.rows[0].unit_id;
      await getPool().query(
        `INSERT INTO clinical_audit_events(actor_username,actor_role,unit_id,action,resource_type,metadata)
         VALUES($1,$2,$3,'update','active_unit_context',$4::jsonb)`,
        [String(req.user?.usuario || req.user?.username || 'unknown'),
         String(req.user?.role || req.user?.tipo || 'unknown'), membership.rows[0].unit_id,
         JSON.stringify({ previousUnit: previousUnit || null, activeUnit: membership.rows[0].unit_id })]
      );
      await sessions.touch(token, req.user);
      return res.json({ activeUnit: membership.rows[0] });
    } catch (error) {
      console.error('[unit-directory] active unit update failed', { code: error?.code || 'UNKNOWN' });
      return databaseUnavailable(res);
    }
  });

  router.get('/api/v1/admin/units', requirePermission('units.read'), async (_req, res) => {
    if (!usingPostgres()) return databaseUnavailable(res);
    try {
      const result = await getPool().query(
        'SELECT unit_id, name, cnes, municipality, active, created_at FROM institutional_units ORDER BY name'
      );
      return res.json({ items: result.rows });
    } catch (error) {
      console.error('[unit-directory] admin list failed', { code: error?.code || 'UNKNOWN' });
      return databaseUnavailable(res);
    }
  });

  router.post('/api/v1/admin/units', requirePermission('units.write'), async (req, res) => {
    if (!usingPostgres()) return databaseUnavailable(res);
    const unitId = String(req.body?.unitId || '').trim();
    const name = String(req.body?.name || '').trim();
    const cnes = String(req.body?.cnes || '').replace(/\D/g, '');
    const municipality = String(req.body?.municipality || '').trim();
    if (!unitId || !name || unitId.length > 120 || name.length > 160 || (cnes && cnes.length !== 7)) {
      return res.status(400).json({ erro: 'Informe identificador, nome e CNES válido (quando aplicável).' });
    }
    try {
      const result = await getPool().query(
        `INSERT INTO institutional_units(unit_id,name,cnes,municipality)
         VALUES($1,$2,$3,$4)
         ON CONFLICT(unit_id) DO UPDATE SET name=EXCLUDED.name,cnes=EXCLUDED.cnes,
           municipality=EXCLUDED.municipality,active=TRUE,updated_at=NOW()
         RETURNING unit_id,name,cnes,municipality,active`,
        [unitId, name, cnes || null, municipality || null]
      );
      return res.status(201).json({ unit: result.rows[0] });
    } catch (error) {
      console.error('[unit-directory] unit save failed', { code: error?.code || 'UNKNOWN' });
      return databaseUnavailable(res);
    }
  });

  router.get('/api/v1/admin/users/:userId/units', requirePermission('units.read'), async (req, res) => {
    if (!usingPostgres()) return databaseUnavailable(res);
    const userId = Number(req.params.userId);
    if (!Number.isSafeInteger(userId) || userId < 1) return res.status(400).json({ erro: 'Usuário inválido.' });
    try {
      const result = await getPool().query(
        `SELECT m.unit_id, i.name, m.is_default, m.active
           FROM user_unit_memberships m
           JOIN institutional_units i ON i.unit_id=m.unit_id
          WHERE m.user_id=$1 AND m.active=TRUE AND i.active=TRUE
          ORDER BY m.is_default DESC, i.name`,
        [userId]
      );
      return res.json({ items: result.rows });
    } catch (error) {
      console.error('[unit-directory] user memberships failed', { code: error?.code || 'UNKNOWN' });
      return databaseUnavailable(res);
    }
  });

  router.put('/api/v1/admin/users/:userId/units', requirePermission('units.write'), async (req, res) => {
    if (!usingPostgres()) return databaseUnavailable(res);
    const userId = Number(req.params.userId);
    const memberships = Array.isArray(req.body?.memberships) ? req.body.memberships : [];
    if (!Number.isSafeInteger(userId) || userId < 1 || memberships.length > 50) {
      return res.status(400).json({ erro: 'Usuário ou lista de vínculos inválida.' });
    }
    const hasExplicitDefault = memberships.some(item => item?.isDefault === true);
    const normalized = memberships.map((item, index) => ({
      unitId: String(item?.unitId || '').trim(),
      isDefault: item?.isDefault === true || (!hasExplicitDefault && index === 0)
    }));
    if (normalized.some(item => !item.unitId)
      || normalized.filter(item => item.isDefault).length > 1
      || new Set(normalized.map(item => item.unitId)).size !== normalized.length) {
      return res.status(400).json({ erro: 'Informe vínculos válidos e no máximo uma unidade padrão.' });
    }
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const user = await client.query('SELECT id,username FROM users WHERE id=$1 FOR UPDATE', [userId]);
      if (!user.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ erro: 'Usuário não encontrado.' });
      }
      if (normalized.length) {
        const ids = normalized.map(item => item.unitId);
        const found = await client.query('SELECT unit_id FROM institutional_units WHERE unit_id=ANY($1::text[]) AND active=TRUE', [ids]);
        if (found.rowCount !== new Set(ids).size) {
          await client.query('ROLLBACK');
          return res.status(400).json({ erro: 'Um ou mais vínculos apontam para unidades inexistentes ou inativas.' });
        }
      }
      await client.query('UPDATE user_unit_memberships SET active=FALSE,is_default=FALSE WHERE user_id=$1', [userId]);
      for (const item of normalized) {
        await client.query(
          `INSERT INTO user_unit_memberships(user_id,unit_id,is_default,active,created_by)
           VALUES($1,$2,$3,TRUE,$4)
           ON CONFLICT(user_id,unit_id) DO UPDATE SET is_default=EXCLUDED.is_default,active=TRUE,created_by=EXCLUDED.created_by`,
          [userId, item.unitId, item.isDefault, String(req.user?.usuario || req.user?.username || 'admin')]
        );
      }
      const defaultUnit = normalized.find(item => item.isDefault)?.unitId || normalized[0]?.unitId || null;
      await client.query('UPDATE users SET unit=$2 WHERE id=$1', [userId, defaultUnit]);
      if (defaultUnit) {
        await client.query(
          `INSERT INTO clinical_audit_events(actor_username,actor_role,unit_id,action,resource_type,resource_id,metadata)
           VALUES($1,$2,$3,'update','user_unit_membership',$4,$5::jsonb)`,
          [String(req.user?.usuario || req.user?.username || 'admin'), String(req.user?.role || req.user?.tipo || 'admin'),
           defaultUnit, userId, JSON.stringify({ membershipCount: normalized.length, defaultUnit })]
        );
      }
      await client.query('COMMIT');
      return res.json({ userId, memberships: normalized, defaultUnit });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('[unit-directory] membership update failed', { code: error?.code || 'UNKNOWN' });
      return databaseUnavailable(res);
    } finally {
      client.release();
    }
  });

  // Almoxarifado (materiais gerais): montado aqui porque server.js já
  // monta o router de unidades; as rotas usam caminhos absolutos /api/v1/warehouse-*.
  router.use(createWarehouseRouter({ requirePermission, getPool, usingPostgres }));

  return router;
}

module.exports = { createUnitRouter };
