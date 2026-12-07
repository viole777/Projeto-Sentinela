'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  activeUnitOf,
  requireActiveUnit,
  denyOutOfScope,
  patientInScope,
  patientByCpf,
  filterByPatientScope,
  maskCpf,
  minimizeLegacyPatient,
  maskRecordCpf,
  assertPatientScope
} = require('../backend/src/services/legacyScope');

// Dados 100% sintéticos (CPFs sequenciais fictícios, sem vínculo com pessoas reais).
const db = {
  pacientes: [
    { id: 1, nome: 'Paciente Unidade A', cpf: '11111111111', unidade: 'UNI-A', status: 'triagem', perfil: { hipertensao: true } },
    { id: 2, nome: 'Paciente Unidade B', cpf: '22222222222', unidade: 'UNI-B', status: 'triagem', perfil: {} },
    { id: 3, nome: 'Paciente sem unidade', cpf: '33333333333', status: 'triagem', perfil: {} }
  ],
  triagens: [
    { id: 10, pacienteCpf: '11111111111', risco: 'verde' },
    { id: 11, pacienteCpf: '22222222222', risco: 'amarelo' },
    { id: 12, pacienteCpf: '99999999999', risco: 'vermelho' }
  ],
  alertas: [
    { id: 20, pacienteCpf: '11111111111', nivel: 'ALTO', mensagem: 'alerta A' },
    { id: 21, pacienteCpf: '22222222222', nivel: 'ALTO', mensagem: 'alerta B' },
    { id: 22, nivel: 'CRITICO', mensagem: 'alerta sem paciente' }
  ]
};

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

function routeBlock(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `rota não encontrada no server.js: ${signature}`);
  const next = source.indexOf('\napp.', start + signature.length);
  return source.slice(start, next < 0 ? undefined : next);
}

(async () => {
  // ── Unidade ativa da sessão ──────────────────────────────────────────
  assert.equal(activeUnitOf({ user: { unit: 'UNI-A' } }), 'UNI-A');
  assert.equal(activeUnitOf({ user: { unidade: 'UNI-B' } }), 'UNI-B');
  assert.equal(activeUnitOf({ user: {} }), '');
  assert.equal(activeUnitOf({}), '');
  assert.equal(activeUnitOf(null), '');

  {
    const res = mockRes();
    assert.equal(requireActiveUnit({ user: { unit: 'UNI-A' } }, res), 'UNI-A');
    assert.equal(res.statusCode, 200, 'unidade ativa não deve negar a requisição');
  }
  {
    const res = mockRes();
    assert.equal(requireActiveUnit({ user: {} }, res), null);
    assert.equal(res.statusCode, 409, 'sem unidade ativa a requisição deve falhar fechada');
    assert.equal(res.body.codigo, 'UNIT_CONTEXT_REQUIRED');
  }
  {
    const res = mockRes();
    assert.equal(requireActiveUnit({ user: null }, res), null);
    assert.equal(res.statusCode, 409, 'sessão sem unidade deve falhar fechada');
  }

  // ── Negação de acesso entre unidades (BOLA/IDOR) ─────────────────────
  {
    const res = mockRes();
    assert.equal(denyOutOfScope(res), false);
    assert.equal(res.statusCode, 403, 'recurso fora do escopo deve ser negado');
    assert.equal(res.body.codigo, 'SCOPE_DENIED');
  }

  assert.equal(patientInScope(db.pacientes[0], 'UNI-A'), true, 'paciente da unidade ativa está no escopo');
  assert.equal(patientInScope(db.pacientes[1], 'UNI-A'), false, 'paciente de outra unidade está fora do escopo');
  assert.equal(patientInScope(db.pacientes[2], 'UNI-A'), false, 'paciente sem unidade atribuída está fora do escopo (falha fechada)');
  assert.equal(patientInScope(null, 'UNI-A'), false, 'paciente inexistente está fora do escopo');
  assert.equal(patientInScope(db.pacientes[0], ''), false, 'sem unidade ativa nada está no escopo');

  {
    const res = mockRes();
    assert.equal(assertPatientScope({}, res, db.pacientes[0], 'UNI-A'), true);
    assert.equal(res.statusCode, 200);
  }
  {
    const res = mockRes();
    assert.equal(assertPatientScope({}, res, db.pacientes[1], 'UNI-A'), false);
    assert.equal(res.statusCode, 403, 'paciente fora do escopo deve ser negado');
    assert.equal(res.body.codigo, 'SCOPE_DENIED');
  }
  {
    const res = mockRes();
    assert.equal(assertPatientScope({}, res, db.pacientes[2], 'UNI-A'), false);
    assert.equal(res.statusCode, 403, 'paciente sem unidade deve ser negado (falha fechada)');
  }

  assert.equal(patientByCpf(db, '111.111.111-11').id, 1, 'busca por CPF ignora formatação');
  assert.equal(patientByCpf(db, '00000000000'), null, 'CPF inexistente não resolve paciente');

  // ── Filtro de listas por unidade ─────────────────────────────────────
  {
    const visible = filterByPatientScope(db.triagens, db, 'UNI-A');
    assert.deepEqual(visible.map(t => t.id), [10], 'lista deve expor só triagens da unidade ativa');
  }
  {
    const visible = filterByPatientScope(db.triagens, db, 'UNI-B');
    assert.deepEqual(visible.map(t => t.id), [11], 'outra unidade vê só os próprios registros');
  }
  {
    const visible = filterByPatientScope(db.triagens, db, 'UNI-C');
    assert.deepEqual(visible, [], 'unidade sem pacientes não vê registros de ninguém');
  }
  {
    const visible = filterByPatientScope(db.alertas, db, 'UNI-A');
    assert.deepEqual(visible.map(a => a.id), [20], 'alertas de outra unidade são excluídos por padrão');
  }
  {
    const visible = filterByPatientScope(db.alertas, db, 'UNI-A', { keepUnattributed: true });
    assert.deepEqual(visible.map(a => a.id), [20, 22], 'alertas sem paciente permanecem visíveis (não carregam dado de paciente)');
  }
  {
    const unattributed = [{ id: 30, risco: 'verde' }];
    assert.deepEqual(filterByPatientScope(unattributed, db, 'UNI-A'), [], 'registro órfão sem paciente é excluído (falha fechada)');
    assert.deepEqual(filterByPatientScope(unattributed, db, 'UNI-A', { keepUnattributed: true }), unattributed);
  }

  // ── Minimização de CPF por papel ─────────────────────────────────────
  assert.equal(maskCpf('12345678901'), '123***.***-01', 'CPF deve ser mascarado no formato da plataforma clínica');
  assert.equal(maskCpf('123'), null, 'valor sem 11 dígitos não é mascarado como CPF');
  assert.equal(maskCpf(''), null);

  {
    const view = minimizeLegacyPatient(db.pacientes[0], ['patients.read', 'patients.identity.read']);
    assert.equal(view.cpf, '11111111111', 'papel com patients.identity.read mantém o CPF operacional');
    assert.equal(view.nome, 'Paciente Unidade A');
    assert.equal(view.perfil.hipertensao, true);
    assert.ok(!('unidade' in view), 'a atribuição de unidade não pode vazar na resposta');
    assert.ok(!('unit' in view) && !('unit_id' in view));
  }
  {
    const view = minimizeLegacyPatient(db.pacientes[0], ['patients.read']);
    assert.equal(view.cpf, '111***.***-11', 'papel sem patients.identity.read recebe CPF mascarado');
    assert.ok(!('unidade' in view));
  }
  assert.equal(minimizeLegacyPatient(null, []), null);

  {
    const record = { id: 10, pacienteCpf: '11111111111', risco: 'verde' };
    assert.equal(maskRecordCpf(record, ['patients.identity.read']), record, 'com patients.identity.read o registro não muda');
    assert.equal(maskRecordCpf(record, ['patients.read']).pacienteCpf, '111***.***-11');
    assert.equal(maskRecordCpf(record, ['patients.read']).risco, 'verde', 'mascaramento não remove outros campos');
    const noCpf = { id: 99, risco: 'verde' };
    assert.equal(maskRecordCpf(noCpf, []), noCpf, 'registro sem pacienteCpf não muda');
  }

  // ── Fiação nas rotas legadas (server.js) ─────────────────────────────
  const serverSource = fs.readFileSync(path.join(__dirname, '../backend/server.js'), 'utf8');
  assert.match(serverSource, /require\("\.\/src\/services\/legacyScope"\)/, 'server.js deve importar o módulo de escopo legado');

  const scopedRoutes = [
    'app.get("/pacientes",',
    'app.get("/triagem",',
    'app.get("/triagens",',
    'app.get("/prontuario/:cpf",',
    'app.get("/consultas/fila",',
    'app.get("/atendimentos",',
    'app.get("/ia/resumo/:cpf",',
    'app.get("/alertas",',
    'app.get("/medicacoes",',
    'app.get("/exames",',
    'app.get("/internacoes",',
    'app.get("/atendimentos-casa",',
    'app.get("/farmacia/prescricoes",',
    'app.post("/atendimento",',
    'app.post("/triagem",',
    'app.post("/triagem/:id/encerrar",',
    'app.post("/consulta",',
    'app.post("/safety/preview",',
    'app.post("/finalizar",',
    'app.post("/exames",',
    'app.post("/exames/:id/resultado",',
    'app.post("/internacoes",',
    'app.post("/atendimento-casa",',
    'app.post("/atendimento-casa/:id/concluir",',
    'app.post("/alertas/:id/resolver",',
    'app.post("/tv/chamar",'
  ];
  for (const signature of scopedRoutes) {
    const block = routeBlock(serverSource, signature);
    assert.match(block, /requireActiveUnit\(req, res\)/, `rota sem exigência de unidade ativa: ${signature}`);
  }

  assert.match(serverSource, /filterByPatientScope\(db\.triagens \|\| \[\], db, unit\)/, 'GET /triagem deve filtrar por unidade');
  assert.match(serverSource, /\(db\.pacientes \|\| \[\]\)\.filter\(p => patientInScope\(p, unit\)\)/, 'GET /pacientes deve filtrar por unidade');
  assert.match(serverSource, /minimizeLegacyPatient\(paciente, permissions\)/, 'prontuário deve minimizar o paciente por permissão');
  assert.match(serverSource, /minimizeLegacyPatient\(p, permissions\)/, 'lista de pacientes deve minimizar por permissão');
  assert.match(serverSource, /unidade: unit,/, 'POST /atendimento deve carimbar a unidade no paciente novo');
  assert.match(serverSource, /paciente\.unidade && String\(paciente\.unidade\) !== unit/, 'POST /atendimento deve negar paciente de outra unidade');

  // ── Persistência da unidade (db.js) ──────────────────────────────────
  const dbSource = fs.readFileSync(path.join(__dirname, '../backend/src/db.js'), 'utf8');
  assert.match(dbSource, /unidade: p\.unit_id \|\| null/, 'espelho Postgres deve preservar a unidade do paciente');
  assert.match(dbSource, /unit_id = COALESCE\(EXCLUDED\.unit_id, patients\.unit_id\)/, 'sync de pacientes deve persistir a unidade sem apagar a existente');

  // ── Backfill de escopo da demo (migration 20261207) ─────────────────
  // Pacientes demo criados antes do escopo por unidade tinham unit_id NULL
  // e eram excluídos das listas (falha fechada); o backfill os atribui à
  // UTI e vincula o atendimento. Nenhum filtro é afrouxado.
  const backfill = fs.readFileSync(path.join(__dirname, '../database/migrations/20261207_demo_scope_backfill.sql'), 'utf8');
  assert.match(backfill, /UPDATE patients\s+SET unit_id = 'UTI'\s+WHERE unit_id IS NULL/, 'backfill deve atribuir a UTI aos pacientes demo sem unidade');
  assert.match(backfill, /user_unit_memberships/, 'backfill deve vincular o atendimento à UTI');
  assert.match(backfill, /username = 'atendimento'/, 'backfill deve vincular o usuário atendimento');
  const applyRunner = fs.readFileSync(path.join(__dirname, '../scripts/apply-clinical-platform-migration.js'), 'utf8');
  assert.match(applyRunner, /20261207_demo_scope_backfill\.sql/, 'runner deve incluir o backfill de escopo');

  // ── Matriz de autorização documenta escopo e limitações ─────────────
  const matrix = fs.readFileSync(path.join(__dirname, '../docs/AUTHORIZATION_MATRIX.md'), 'utf8');
  assert.match(matrix, /Escopo por unidade nas rotas legadas/, 'matriz deve registrar o escopo implementado');
  assert.match(matrix, /UNIT_CONTEXT_REQUIRED/, 'matriz deve documentar a falha fechada sem unidade ativa');
  assert.match(matrix, /SCOPE_DENIED/, 'matriz deve documentar a negação fora do escopo');
  assert.match(matrix, /Limitações declaradas/, 'matriz deve listar as limitações para avaliação');
  assert.match(matrix, /revisão independente BOLA\/IDOR/i, 'matriz deve manter a revisão independente como pendente');
  assert.match(matrix, /tests\/bola-idor-scope\.test\.js/, 'matriz deve citar os testes negativos de escopo');

  console.log('bola/idor scope tests passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
