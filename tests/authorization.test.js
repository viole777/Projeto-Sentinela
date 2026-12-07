'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createAuthMiddleware } = require('../backend/src/middleware/auth');
const { ROLE_PERMISSIONS, syncBuiltInRolePermissions } = require('../backend/src/db');

function makeHarness({ role = 'medico', effective = [], loader = async () => effective, sessionPermissions = [], getSession, touchSession } = {}) {
  const session = { role, tipo: role, permissions: sessionPermissions, expiresAt: 0 };
  const sessions = {
    async get(token) { return getSession ? getSession(token, session) : (token === 'valid-token' ? session : undefined); },
    async touch(token, value) { if (touchSession) return touchSession(token, value); value.touched = true; }
  };
  const middleware = createAuthMiddleware({
    sessions,
    normalizeRole: value => String(value || '').trim().toLowerCase(),
    permissionsForRole: loader,
    sessionTtlMs: 60_000
  });
  return { middleware, session };
}

async function invoke(handler, cookie = 'sentinela_session=valid-token') {
  const req = { headers: { cookie }, user: null };
  const res = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  let nextCalled = false;
  let nextError = null;
  await handler(req, res, error => { nextCalled = true; nextError = error || null; });
  return { req, res, nextCalled, nextError };
}

(async () => {
  assert.ok(!ROLE_PERMISSIONS.admin.includes('*'), 'admin must not inherit a wildcard');
  assert.ok(!ROLE_PERMISSIONS.admin.includes('patients.read'), 'technical admin must not inherit clinical access');
  assert.ok(ROLE_PERMISSIONS.admin.includes('users.write'));
  assert.ok(ROLE_PERMISSIONS.medico.includes('consultations.write'));
  assert.ok(ROLE_PERMISSIONS.medico.includes('consultations.queue.read'), 'medical role must use the dedicated consultation queue');
  assert.ok(!ROLE_PERMISSIONS.medico.includes('triage.read'), 'medical role must not read the triage workspace');
  assert.ok(!ROLE_PERMISSIONS.medico.includes('triage.write'), 'medical role must not create triage assessments');
  assert.ok(!ROLE_PERMISSIONS.medico.includes('triage.close'), 'medical role must not close triage records');
  assert.ok(!ROLE_PERMISSIONS.cardiologist.includes('triage.read'), 'cardiology role must not read the triage workspace');
  assert.ok(ROLE_PERMISSIONS.triagem.includes('triage.close'), 'triage role must be able to close its own workflow');
  assert.ok(ROLE_PERMISSIONS.recepcao.includes('patients.identity.write'), 'reception must edit basic patient identity fields');
  assert.ok(!ROLE_PERMISSIONS.recepcao.includes('patients.identity.sensitive.write'), 'reception must not alter CPF/CNS');
  assert.ok(ROLE_PERMISSIONS.supervisor_cadastro.includes('patients.identity.sensitive.write'), 'sensitive identifier changes require the dedicated supervisor role');
  const serverSource = fs.readFileSync(path.join(__dirname, '../backend/server.js'), 'utf8');
  assert.match(serverSource, /app\.get\("\/consultas\/fila", requirePermission\("consultations\.queue\.read"\)/, 'medical queue must have its own backend permission');
  assert.match(serverSource, /app\.get\("\/triagem", requirePermission\("triage\.read"\)/, 'triage workspace must remain protected by triage.read');
  assert.match(serverSource, /requestedTriageId/, 'consultations must bind to the selected triage record');
  assert.match(serverSource, /permissionsFor\(role\)\.includes\("triage\.read"\)/, 'dashboard must not expose triage queue to roles without triage.read');
  assert.match(serverSource, /triagensAbertas: visibleTriages\.length/, 'dashboard triage counter must agree with the queue the profile can see');
  assert.match(serverSource, /app\.get\("\/fila", requirePermission\("queue\.call"\)/, 'call queue must have a real backend route gated by queue.call');
  const appSource = fs.readFileSync(path.join(__dirname, '../frontend-v2/src/App.tsx'), 'utf8');
  assert.match(appSource, /function AccessDenied\(/, 'denied modules must explain the restriction instead of silently redirecting');
  const advancedSource = fs.readFileSync(path.join(__dirname, '../frontend-v2/src/pages/AdvancedModules.tsx'), 'utf8');
  const blockedSet = advancedSource.match(/blockedModuleEndpoints\s*=\s*new Set\(\[([\s\S]*?)\]\)/);
  assert.ok(blockedSet && !blockedSet[1].includes("'/fila'"), 'call queue must not stay in the blocked-endpoint list');
  assert.ok(advancedSource.includes("'/fila':'queue.call'"), 'call queue reads must be permission-gated by queue.call');
  const workspacesSource = fs.readFileSync(path.join(__dirname, '../frontend-v2/src/pages/OperationalWorkspaces.tsx'), 'utf8');
  assert.ok(workspacesSource.includes('UNIT_CONTEXT_REQUIRED'), 'workspaces must explain a missing unit link instead of a bare empty list');


  assert.ok(ROLE_PERMISSIONS.triagem.includes('triage.write'));
  assert.ok(!ROLE_PERMISSIONS.triagem.includes('consultations.write'), 'triage role must not access medical consultation writes');
  assert.ok(ROLE_PERMISSIONS.recepcao.includes('appointments.write'));
  assert.ok(!ROLE_PERMISSIONS.recepcao.includes('triage.write'), 'reception role must not write triage assessments');
  assert.ok(ROLE_PERMISSIONS.farmacia.includes('inventory.write'));
  assert.ok(!ROLE_PERMISSIONS.farmacia.includes('consultations.write'), 'pharmacy role must not write medical consultations');

  {
    const knownPermissions = new Set(Object.values(ROLE_PERMISSIONS).flat());
    const legacyLayout = fs.readFileSync(path.join(__dirname, '../frontend/layout.js'), 'utf8');
    const menuPermissions = [...legacyLayout.matchAll(/item\([^)]*,\s*"([a-z][a-z.]+)"\)/g)].map(match => match[1]);
    assert.ok(menuPermissions.length > 0, 'legacy navigation must declare permission codes');
    for (const permission of menuPermissions) {
      assert.ok(knownPermissions.has(permission), `legacy menu permission is missing from RBAC matrix: ${permission}`);
    }
  }

  {
    const statements = [];
    let released = false;
    const client = {
      async query(sql) { statements.push(String(sql).trim().split(' ')[0].toUpperCase()); return { rows: [] }; },
      release() { released = true; }
    };
    await syncBuiltInRolePermissions({ async connect() { return client; } });
    assert.equal(statements[0], 'BEGIN');
    assert.equal(statements.at(-1), 'COMMIT');
    assert.ok(statements.includes('DELETE'), 'startup reconciliation must revoke stale grants');
    assert.equal(released, true, 'transaction client must always be released');
  }

  {
    const { middleware } = makeHarness({ role: 'admin', effective: ROLE_PERMISSIONS.admin });
    const result = await invoke(middleware.requirePermission('patients.read'));
    assert.equal(result.res.statusCode, 403, 'admin without a clinical permission must be denied');
  }

  {
    const { middleware } = makeHarness({ role: 'recepcao', effective: ROLE_PERMISSIONS.recepcao });
    const result = await invoke(middleware.requirePermission('patients.identity.sensitive.write'));
    assert.equal(result.res.statusCode, 403, 'reception must be denied sensitive identifier changes');
  }

  {
    const { middleware } = makeHarness({ role: 'supervisor_cadastro', effective: ROLE_PERMISSIONS.supervisor_cadastro });
    const result = await invoke(middleware.requirePermission('patients.identity.sensitive.write'));
    assert.equal(result.res.statusCode, 200, 'the dedicated supervisor role must pass the sensitive identifier permission check');
    assert.equal(result.nextCalled, true);
  }

  {
    const { middleware } = makeHarness({ role: 'admin', effective: ROLE_PERMISSIONS.admin, sessionPermissions: ['*'] });
    const result = await invoke(middleware.requireAuth(['medico']));
    assert.equal(result.res.statusCode, 403, 'wildcard permissions must not bypass an explicit role restriction');
  }

  {
    const { middleware } = makeHarness({ role: 'medico', effective: ['*'] });
    const result = await invoke(middleware.requirePermission('patients.read'));
    assert.equal(result.res.statusCode, 403, 'a wildcard stored in the database must never grant universal access');
  }

  {
    const { middleware } = makeHarness({ role: 'medico', effective: ['*', 'consultations.write'] });
    const allowed = await invoke(middleware.requirePermission('consultations.write'));
    const denied = await invoke(middleware.requirePermission('patients.identity.sensitive.write'));
    assert.equal(allowed.nextCalled, true, 'explicit grants remain valid alongside a stale wildcard');
    assert.equal(denied.res.statusCode, 403, 'a stale wildcard must not expand explicit grants');
  }

  {
    const { middleware } = makeHarness({ role: 'medico', effective: ROLE_PERMISSIONS.medico });
    const result = await invoke(middleware.requirePermission('triage.read'));
    assert.equal(result.res.statusCode, 403, 'medical role must be denied direct access to the triage API');
  }

  {
    const { middleware } = makeHarness({ role: 'medico', effective: ROLE_PERMISSIONS.medico });
    const result = await invoke(middleware.requirePermission('consultations.queue.read'));
    assert.equal(result.nextCalled, true, 'medical role must access its dedicated consultation queue');
  }

  {
    const { middleware, session } = makeHarness({ role: 'medico', effective: ['consultations.write'], sessionPermissions: [] });
    const result = await invoke(middleware.requirePermission('consultations.write'));
    assert.equal(result.nextCalled, true);
    assert.equal(result.req.user, session);
    assert.deepEqual(result.req.user.permissions, ['consultations.write']);
    assert.equal(session.touched, true);
  }

  {
    const { middleware } = makeHarness({ role: 'triagem', effective: ['triage.read'], sessionPermissions: ['*'] });
    const result = await invoke(middleware.requirePermission('patients.write'));
    assert.equal(result.res.statusCode, 403, 'stale session permissions must not grant access');
  }

  {
    const { middleware } = makeHarness({ role: 'medico', loader: async () => { throw new Error('database unavailable'); } });
    const result = await invoke(middleware.requirePermission('consultations.write'));
    assert.equal(result.res.statusCode, 503, 'authorization infrastructure failures must fail closed');
    assert.equal(result.res.body.codigo, 'AUTHORIZATION_UNAVAILABLE');
  }

  {
    const { middleware } = makeHarness({ role: 'medico', effective: ['consultations.write'] });
    const result = await invoke(middleware.requirePermission('consultations.write'), 'other=x; sentinela_session=valid-token');
    assert.equal(result.nextCalled, true, 'valid auth cookie must survive unrelated cookie values');
  }

  {
    const { middleware } = makeHarness();
    const result = await invoke(middleware.requirePermission('consultations.write'), 'sentinela_session=%ZZ');
    assert.equal(result.res.statusCode, 401, 'malformed session cookie must not authenticate');
  }

  {
    const { middleware } = makeHarness({
      getSession: async () => { throw new Error('database unavailable'); }
    });
    const result = await invoke(middleware.requirePermission('consultations.write'));
    assert.equal(result.res.statusCode, 503, 'session-store failures must not be misreported as invalid credentials');
    assert.equal(result.res.body.codigo, 'SESSION_STORE_UNAVAILABLE');
  }

  {
    const { middleware } = makeHarness({
      role: 'medico',
      effective: ['consultations.write'],
      touchSession: async () => { throw new Error('database unavailable'); }
    });
    const result = await invoke(middleware.requirePermission('consultations.write'));
    assert.equal(result.res.statusCode, 503, 'failed session renewal must stop the protected request');
    assert.equal(result.res.body.codigo, 'SESSION_REFRESH_UNAVAILABLE');
    assert.equal(result.nextCalled, false);
  }

  console.log('authorization tests passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
