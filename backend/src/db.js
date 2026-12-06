const fs = require('fs');
const path = require('path');

const DB_FILE = path.join(__dirname, '..', 'db.json');

// ── Camada de persistência unificada ──
// Local/dev: JSON (db.json). Produção: PostgreSQL via DATABASE_URL.
// readDB()/writeDB() abstraem a origem: com DATABASE_URL setado, as rotas
// leem e escrevem no Postgres SEM precisar mudar nenhuma chamada (o JSON
// vira apenas fallback de arranque). Isso elimina o "Frankenstein" de rotas
// gravando em arquivo enquanto o banco real fica vazio.
const { getPool, usingPostgres } = require('./config/database');

// ── RBAC: papéis → permissões (fallback quando banco indisponível; no
// Postgres a tabela role_permissions é a fonte usada em requireAuth) ──
const ROLE_PERMISSIONS = {
  // Administrador técnico: gestão da plataforma, sem acesso clínico implícito.
  admin: [
    "dashboard.read", "users.read", "users.write",
    "professionals.read", "professionals.write",
    "roles.read", "roles.write", "permissions.read",
    "units.read", "units.write", "settings.manage", "modules.manage",
    "safety.configure", "audit.read", "reports.read", "integration.manage", "clinical.catalogs.read", "professionals.registry.write", "warehouse.read", "warehouse.write"
  ],
  cardiologist: [
    "dashboard.read", "patients.read", "patients.write", "patients.identity.read", "records.read", "records.write", "records.sign",
    "appointments.read", "appointments.manage", "consultations.queue.read",
    "consultations.read", "consultations.write", "consultations.finalize",
    "exams.read", "exams.write", "exams.results.write",
    "prescriptions.read", "prescriptions.write", "prescriptions.validate",
    "alerts.read", "alerts.resolve", "ai.read", "audit.read", "clinical.audit.read", "reports.read", "maternal.read", "maternal.write", "chronic.read", "chronic.write", "immunizations.read", "immunizations.write", "referrals.read", "referrals.write", "notifications.write", "clinical.catalogs.read", "careplans.write",
    "medications.read", "inventory.read", "warehouse.read", "beds.read", "hospitalizations.read", "hospitalizations.write",
    "homecare.read", "homecare.write", "homecare.complete", "files.read", "queue.call"
  ],
  medico: [
    "dashboard.read", "patients.read", "patients.write", "patients.identity.read", "records.read", "records.write", "records.sign",
    "appointments.read", "appointments.manage", "consultations.queue.read",
    "consultations.read", "consultations.write", "consultations.finalize",
    "exams.read", "exams.write", "exams.results.write",
    "prescriptions.read", "prescriptions.write", "prescriptions.validate",
    "alerts.read", "alerts.resolve", "ai.read", "audit.read", "clinical.audit.read", "reports.read",
    "maternal.read", "maternal.write", "chronic.read", "chronic.write",
    "immunizations.read", "immunizations.write", "referrals.read", "referrals.write",
    "notifications.write", "clinical.catalogs.read",
    "medications.read", "inventory.read", "warehouse.read", "beds.read", "hospitalizations.read", "hospitalizations.write",
    "homecare.read", "homecare.write", "homecare.complete", "files.read", "queue.call"
  ],
  enfermagem: [
    "dashboard.read", "patients.read", "patients.identity.read", "appointments.read", "records.read", "records.write", "nursing.write", "careplans.write", "clinical.catalogs.read", "maternal.read", "maternal.write", "chronic.read", "chronic.write", "immunizations.read", "immunizations.write",
    "triage.read", "triage.write", "triage.close", "internacoes.read", "internacoes.write",
    "hospitalizations.read", "hospitalizations.write", "beds.manage",
    "exams.read", "alerts.read", "beds.read", "files.read", "queue.call", "warehouse.read"
  ],
  triagem: [
    "dashboard.read", "patients.read", "patients.identity.read", "patients.identity.write", "appointments.read",
    "triage.read", "triage.write", "triage.close", "alerts.read", "files.read", "queue.call"
  ],
  farmacia: [
    "dashboard.read", "patients.read", "prescriptions.read",
    "prescriptions.dispense", "inventory.read", "inventory.write", "warehouse.read", "warehouse.write",
    "alerts.read", "medications.read", "purchasing.read", "purchasing.write", "reports.read", "files.read", "clinical.catalogs.read"
  ],
  atendimento: [
    "dashboard.read", "patients.read", "patients.write", "patients.identity.read", "patients.identity.write",
    "appointments.read", "appointments.write", "appointments.manage", "homecare.read",
    "homecare.write", "homecare.complete", "files.read", "queue.call"
  ],
  recepcao: [
    "dashboard.read", "patients.read", "patients.write", "patients.identity.read", "patients.identity.write",
    "appointments.read", "appointments.write", "appointments.manage", "homecare.read",
    "homecare.write", "homecare.complete", "files.read", "queue.call"
  ],
  // Papel dedicado: só deve ser atribuído após autorização formal para correção de identificadores.
  supervisor_cadastro: [
    "dashboard.read", "patients.read", "patients.identity.read", "patients.identity.write",
    "patients.identity.sensitive.write"
  ],
  direcao: [
    "dashboard.read", "reports.read", "audit.read", "clinical.audit.read", "billing.read",
    "alerts.read", "alerts.resolve", "inventory.read", "warehouse.read",
    "users.read", "professionals.read", "professionals.schedule.write", "purchasing.approve", "roles.read", "units.read", "beds.manage", "billing.write", "billing.validate"
  ],
  // Almoxarife: gestão do almoxarifado (materiais gerais), sem acesso clínico.
  almoxarife: [
    "dashboard.read", "warehouse.read", "warehouse.write", "inventory.read",
    "alerts.read", "files.read", "reports.read"
  ]
};

// IDs gerados por Date.now() estouram o SERIAL (INT) do Postgres; ao sincronizar
// registros novos deixamos o banco gerar o id (RETURNING id) e reatribuímos.
const INT_MAX = 2147483647;
const isNaturalId = (id) => {
  const n = Number(id);
  return Number.isFinite(n) && n > 0 && n <= INT_MAX;
};

function ensureDBShape(db) {
  if (!db.usuarios) db.usuarios = [];
  if (!db.pacientes) db.pacientes = [];
  if (!db.leitos) db.leitos = [];
  if (!db.agendamentos) db.agendamentos = [];
  if (!db.prescricoes) db.prescricoes = [];
  if (!db.internacoes) db.internacoes = [];
  if (!db.triagens) db.triagens = [];
  if (!db.consultas) db.consultas = [];
  if (!db.atendimentos) db.atendimentos = [];
  if (!db.atendimentosCasa) db.atendimentosCasa = [];
  if (!db.auditoria) db.auditoria = [];
  // ── Novos módulos (hospital de cardiologia) ──
  if (!db.exames) db.exames = [];
  if (!db.farmacia) db.farmacia = [];
  if (!db.estoque) db.estoque = [];
  if (!db.movimentacoes) db.movimentacoes = [];
  if (!db.compras) db.compras = [];
  if (!db.alertas) db.alertas = [];
  if (!db.safetyRules) db.safetyRules = null; // null = usa regras padrão do código
  if (!db.tvChamada) db.tvChamada = null;
  if (!db.tvHistorico) db.tvHistorico = [];
  // perfil cardiovascular estendido do paciente vive dentro de db.pacientes[*].perfil
  return db;
}

function seedIfEmpty(db) {
  // Leitos da ala cardiologia (mapa inicial)
  if (!db.leitos.length) {
    db.leitos = [
      { id: "101", ala: "CARDIOLOGIA", status: "livre", pacienteCpf: null },
      { id: "102", ala: "CARDIOLOGIA", status: "livre", pacienteCpf: null },
      { id: "103", ala: "CARDIOLOGIA", status: "livre", pacienteCpf: null },
      { id: "104", ala: "CARDIOLOGIA", status: "livre", pacienteCpf: null },
      { id: "105", ala: "CARDIOLOGIA", status: "livre", pacienteCpf: null },
      { id: "UTI-201", ala: "UTI CARDIOVASCULAR", status: "livre", pacienteCpf: null }
    ];
  }
  // Estoque inicial (seed sintético do hospital de cardiologia)
  if (!db.estoque.length) {
    db.estoque = [
      { id: 1, medicamento: "Aspirina 100mg", categoria: "Antiagregantes plaquetários", quantidade: 90, minimo: 30 },
      { id: 2, medicamento: "Clopidogrel 75mg", categoria: "Antiagregantes plaquetários", quantidade: 56, minimo: 20 },
      { id: 3, medicamento: "Atorvastatina 20mg", categoria: "Estatinas", quantidade: 80, minimo: 25 },
      { id: 4, medicamento: "Losartana 50mg", categoria: "Hipertensão / RAAS", quantidade: 84, minimo: 25 },
      { id: 5, medicamento: "Metoprolol 50mg", categoria: "Betabloqueadores", quantidade: 70, minimo: 25 },
      { id: 6, medicamento: "Carvedilol 25mg", categoria: "Betabloqueadores", quantidade: 48, minimo: 18 },
      { id: 7, medicamento: "Enalapril 10mg", categoria: "Hipertensão / RAAS", quantidade: 62, minimo: 20 },
      { id: 8, medicamento: "Amlodipina 5mg", categoria: "Bloqueadores de canais de cálcio", quantidade: 58, minimo: 20 },
      { id: 9, medicamento: "Furosemida 40mg", categoria: "Diuréticos", quantidade: 40, minimo: 20 },
      { id: 10, medicamento: "Spironolactona 25mg", categoria: "Diuréticos", quantidade: 38, minimo: 18 },
      { id: 11, medicamento: "Digoxina 0,25mg", categoria: "Antiarrítmicos", quantidade: 26, minimo: 10, altoRisco: true },
      { id: 12, medicamento: "Amiodarona 200mg", categoria: "Antiarrítmicos", quantidade: 34, minimo: 12, altoRisco: true },
      { id: 13, medicamento: "Propafenona 150mg", categoria: "Antiarrítmicos", quantidade: 24, minimo: 10, altoRisco: true },
      { id: 14, medicamento: "Nitroglicerina 0,4mg", categoria: "Nitratos", quantidade: 80, minimo: 30 },
      { id: 15, medicamento: "Isosorbida 5mg", categoria: "Nitratos", quantidade: 42, minimo: 15 },
      { id: 16, medicamento: "Heparina 5000UI", categoria: "Anticoagulantes", quantidade: 30, minimo: 12, altoRisco: true },
      { id: 17, medicamento: "Enoxaparina 40mg", categoria: "Anticoagulantes", quantidade: 26, minimo: 12, altoRisco: true },
      { id: 18, medicamento: "Varfarina 5mg", categoria: "Anticoagulantes", quantidade: 24, minimo: 12, altoRisco: true },
      { id: 19, medicamento: "Dobutamina 250mg", categoria: "Inotrópicos", quantidade: 10, minimo: 6, altoRisco: true },
      { id: 20, medicamento: "Verapamil 40mg", categoria: "Bloqueadores de canais de cálcio", quantidade: 30, minimo: 12 },
      { id: 21, medicamento: "Diltiazem 60mg", categoria: "Bloqueadores de canais de cálcio", quantidade: 24, minimo: 10 }
    ];
  }
  return db;
}
// ── JSON (dev) ──
function readJSON() {
  if (!fs.existsSync(DB_FILE)) {
    return seedIfEmpty(ensureDBShape({
      usuarios: [],
      pacientes: [],
      leitos: [],
      agendamentos: [],
      prescricoes: [],
      internacoes: [],
      triagens: [],
      consultas: [],
      atendimentos: [],
      atendimentosCasa: [],
      auditoria: [],
    }));
  }
  return seedIfEmpty(ensureDBShape(JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))));
}

function writeJSON(data) {
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
}

// ── Estado em memória (espelho do Postgres em produção) ──
let current = null;
let hydrated = false;
let syncChain = Promise.resolve();
let lastSyncError = null; // sinaliza falha de persistência em produção

// Coleções de dados "reais" do usuário. Leitos/estoque não contam porque o
// database.sql já popula alguns; só estas listas indicam banco já em uso.
const DATA_COLLECTIONS = [
  'usuarios', 'pacientes', 'triagens', 'consultas', 'exames',
  'atendimentos', 'internacoes', 'alertas', 'auditoria', 'atendimentosCasa'
];

function hasAnyData(db) {
  return DATA_COLLECTIONS.some((k) => ((db && db[k]) || []).length > 0);
}

// Primeira instalação com PostgreSQL: o PostgreSQL está vazio mas o db.json tem
// dados → importa o JSON uma única vez. Depois disso o Postgres é a fonte da
// verdade e o db.json vira apenas fallback de desenvolvimento.
async function importJsonIfPostgresEmpty(pgDb) {
  if (hasAnyData(pgDb)) return false;
  if (!fs.existsSync(DB_FILE)) return false;
  let local;
  try {
    local = readJSON();
  } catch (_) {
    return false;
  }
  if (!hasAnyData(local)) return false;
  console.log('[storage] PostgreSQL vazio e db.json com dados → importando o JSON para o banco (uma única vez)...');
  try {
    await syncToPostgres(local);
    console.log('[storage] Importação concluída: o PostgreSQL é agora a fonte da verdade.');
    return true;
  } catch (error) {
    console.error('[storage] Importação do JSON para o PostgreSQL falhou:', error.message);
    throw error;
  }
}

// Carrega o estado inicial: Postgres (produção) ou JSON (dev). Chamado antes
// do app.listen() — as rotas que usam readDB() sincrono recebem dados reais.
async function syncBuiltInRolePermissions(pool) {
  const roleNames = Object.keys(ROLE_PERMISSIONS);
  const permissionNames = [...new Set(Object.values(ROLE_PERMISSIONS).flat())];
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(73429012)");
    await client.query(
      "INSERT INTO roles (name) SELECT UNNEST($1::text[]) ON CONFLICT (name) DO NOTHING",
      [roleNames]
    );
    await client.query(
      "INSERT INTO permissions (name) SELECT UNNEST($1::text[]) ON CONFLICT (name) DO NOTHING",
      [permissionNames]
    );

    // Reconcile grants for built-in roles on every startup. This revokes
    // stale privileges from previous matrices while leaving custom roles intact.
    await client.query(
      `DELETE FROM role_permissions rp
       USING roles r
       WHERE rp.role_id = r.id AND r.name = ANY($1::text[])`,
      [roleNames]
    );

    for (const [roleName, permissions] of Object.entries(ROLE_PERMISSIONS)) {
      await client.query(
        `INSERT INTO role_permissions (role_id, permission_id)
         SELECT r.id, p.id
         FROM roles r CROSS JOIN permissions p
         WHERE r.name = $1 AND p.name = ANY($2::text[])
         ON CONFLICT DO NOTHING`,
        [roleName, permissions]
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function hydrate() {
  if (!usingPostgres() || !getPool()) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('DATABASE_URL é obrigatório em produção. Inicialização com armazenamento JSON foi bloqueada.');
    }
    current = readJSON();
    hydrated = true;
    return current;
  }
  try {
    // Migração leve e idempotente: contas recém-criadas precisam persistir
    // o hash e a validade da senha temporária também no PostgreSQL.
    const pool = getPool();
    await syncBuiltInRolePermissions(pool);
    await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS temporary_password_hash TEXT");
    await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS temporary_password_expires_at TIMESTAMPTZ");
    await pool.query("ALTER TABLE sessions ADD COLUMN IF NOT EXISTS token_hash TEXT");
    await pool.query("ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()");
    current = await readAllFromPostgres();
    hydrated = true;
    // Em produção o PostgreSQL é autônomo: dados locais JSON nunca são
    // importados automaticamente para o banco de execução.
  } catch (error) {
    hydrated = false;
    console.error('[storage] PostgreSQL indisponível; inicialização interrompida para evitar fallback local em produção:', error.message);
    throw new Error('PostgreSQL indisponível. O Sentinela não iniciará com banco local como substituto de produção.');
  }
  return current;
}

// Mesma assinatura de sempre — as rotas não mudam, mas a origem sim.
function readDB() {
  if (process.env.NODE_ENV === 'production') {
    if (!usingPostgres()) {
      throw new Error('DATABASE_URL é obrigatório em produção; armazenamento JSON foi bloqueado.');
    }
    if (!hydrated) {
      throw new Error('PostgreSQL ainda não foi hidratado; leitura bloqueada para evitar fallback JSON em produção.');
    }
    return current;
  }
  if (usingPostgres() && hydrated) return current;
  current = readJSON();
  return current;
}

// Mesma assinatura de sempre — grava no Postgres quando DATABASE_URL estiver
// definido. A sincronização é serializada para evitar duplicar registros novos.
// Se o PostgreSQL falhar, a gravação não é confirmada; o health check expõe a falha.
function writeDB(data) {
  if (process.env.NODE_ENV === 'production' && (!usingPostgres() || !hydrated)) {
    throw new Error('PostgreSQL obrigatório e hidratado antes de qualquer gravação em produção; armazenamento JSON bloqueado.');
  }
  if (!usingPostgres()) {
    writeJSON(data);
    current = data;
    return;
  }
  current = data;
  syncChain = syncChain
    .then(() => syncToPostgres(data))
    .then(() => { lastSyncError = null; })
    .catch((err) => {
      lastSyncError = err;
      // Não gravar no JSON local quando o PostgreSQL de produção falhar:
      // isso cria uma falsa confirmação e perde os dados após reinício.
      console.error('[storage] Sincronização com PostgreSQL falhou; verifique o health check:', err.message);
    });
}

function readAllSync() { return readDB(); }
// ── Leitura completa do PostgreSQL (formato igual ao db.json das rotas) ──
async function readAllFromPostgres() {
  const pool = getPool();
  const safe = async (query, empty, label = "consulta") => {
    try {
      return (
        await pool.query(query)
      ).rows;
    } catch (error) {
      console.error(
        `[storage] Erro ao consultar ${label}:`,
        error.message
      );
      throw error;
    }
  };

  const users = await safe(
    `SELECT u.*, r.name AS role_name
     FROM users u
     LEFT JOIN roles r
     ON r.id = u.role_id`,
    [],
    "users"
  );

  const patients = await safe(
    `SELECT *
     FROM patients
     ORDER BY id DESC
     LIMIT 500`,
    [],
    "patients"
  );

  const beds = await safe(
    `SELECT b.*, w.name AS ala
     FROM beds b
     LEFT JOIN wards w
     ON w.id = b.ward_id`,
    [],
    "beds"
  );

  const appointments = await safe(
    `SELECT *
     FROM appointments
     ORDER BY id DESC
     LIMIT 200`,
    [],
    "appointments"
  );

  const triage = await safe(
    `SELECT *
     FROM triage
     ORDER BY id DESC
     LIMIT 200`,
    [],
    "triage"
  );

  const consultations = await safe(
    `SELECT *
     FROM consultations
     ORDER BY id DESC
     LIMIT 200`,
    [],
    "consultations"
  );

  const exams = await safe(
    `SELECT e.*, er.resultado AS resultado
     FROM exams e
     LEFT JOIN exam_results er
     ON er.exam_id = e.id
     ORDER BY e.id DESC
     LIMIT 200`,
    [],
    "exams"
  );

  const inventory = await safe(
    `SELECT *
     FROM inventory
     ORDER BY id`,
    [],
    "inventory"
  );

  const inventoryMovements = await safe(
    `SELECT m.*, i.name AS medicamento
     FROM inventory_movements m
     LEFT JOIN inventory i ON i.id = m.inventory_id
     ORDER BY m.id DESC
     LIMIT 500`,
    [],
    "inventory_movements"
  );

  const hospitalizations = await safe(
    `SELECT *
     FROM hospitalizations
     ORDER BY id DESC
     LIMIT 200`,
    [],
    "hospitalizations"
  );

  const alerts = await safe(
    `SELECT *
     FROM alerts
     ORDER BY id DESC
     LIMIT 100`,
    [],
    "alerts"
  );

  const safetyRules = await safe(
    `SELECT rules
     FROM safety_rules
     ORDER BY id DESC
     LIMIT 1`,
    [],
    "safety_rules"
  );

  const audit = await safe(
    `SELECT *
     FROM audit_logs
     ORDER BY id DESC
     LIMIT 200`,
    [],
    "audit_logs"
  );

  // Tabelas novas (schema recente). Se ainda não existirem no banco, o erro
  // é logado com o nome da tabela para facilitar o diagnóstico.
  const atendimentosCasa = await safe(
    `SELECT *
     FROM atendimentos_casa
     ORDER BY id DESC
     LIMIT 200`,
    [],
    "atendimentos_casa"
  );

  const tvCalls = await safe(
    `SELECT *
     FROM tv_calls
     ORDER BY called_at DESC
     LIMIT 12`,
    [],
    "tv_calls"
  );

  const db = ensureDBShape({
    usuarios: users.map(u => ({ id: u.id, usuario: u.username, nome: u.name, email: u.email, role: u.role_name || u.role, tipo: u.role_name || u.role, senha: u.password_hash, senhaTemporariaHash: u.temporary_password_hash || null, senhaTemporariaExpiraEm: u.temporary_password_expires_at ? new Date(u.temporary_password_expires_at).getTime() : null, setor: u.unit, theme: u.theme || 'light', mustChangePassword: u.must_change_password, resetToken: u.reset_token, resetExpires: u.reset_expires, ativo: u.active })),
    pacientes: patients.map(p => ({ id: p.id, nome: p.name, cpf: p.cpf, tipo: p.patient_type, perfil: p.perfil || {}, status: p.status, createdAt: p.created_at, updatedAt: p.updated_at, unidade: p.unit_id || null })),
    leitos: beds.map(b => ({ id: b.code, ala: b.ala || 'CARDIOLOGIA', status: b.status === 'free' ? 'livre' : 'ocupado', pacienteCpf: b.patient_cpf, pacienteNome: b.patient_name, desde: b.occupied_since })),
    internacoes: hospitalizations.map(h => ({ id: h.id, pacienteCpf: h.patient_cpf, pacienteNome: h.patient_name, leito: h.bed_code, motivo: h.reason, medicoResponsavel: h.doctor, entradaEm: h.admitted_at, altaEm: h.discharged_at })),
    triagens: triage.map(t => ({ id: t.id, pacienteCpf: t.patient_cpf, pacienteNome: t.patient_name, ...(t.vital_signs || {}), alergia: t.allergy, risco: t.risk, status: t.status, createdAt: t.created_at, createdBy: t.created_by })),
    consultas: consultations.map(c => ({ id: c.id, pacienteCpf: c.patient_cpf, pacienteNome: c.patient_name, diagnostico: c.diagnosis, medicacao: c.medication, obs: c.notes, safety: c.safety || [], dispensado: c.dispensed, dispensadoPor: c.dispensed_by, dispensadoEm: c.dispensed_at, createdBy: c.created_by, createdAt: c.created_at })),
    atendimentos: appointments.map(a => ({ id: a.id, pacienteCpf: a.patient_cpf, pacienteNome: a.patient_name, tipo: a.appointment_type, imagem: a.image_path, createdAt: a.created_at })),
    atendimentosCasa: atendimentosCasa.map(c => ({ id: c.id, pacienteCpf: c.patient_cpf, pacienteNome: c.patient_name, endereco: c.endereco, motivo: c.motivo, observacoes: c.observacoes, dataAtendimento: c.data_atendimento, status: c.status, criadoPor: c.criado_por, concluidoPor: c.concluido_por, concluidoEm: c.concluido_em, createdAt: c.created_at })),
    auditoria: audit.map(a => ({ id: a.id, quando: a.happened_at, usuario: a.username, perfil: a.role, acao: a.action, detalhes: a.details })),
    exames: exams.map(e => ({ id: e.id, pacienteCpf: e.patient_cpf, pacienteNome: e.patient_name, tipo: e.exam_type, observacao: e.observation, status: e.status === 'done' ? 'concluido' : 'pendente', resultado: e.resultado, solicitadoPor: e.requested_by, solicitadoEm: e.requested_at })),
    estoque: inventory.map(e => ({ id: e.id, medicamento: e.name, categoria: e.category || 'Outros', quantidade: e.quantity, minimo: e.min_stock, altoRisco: !!e.high_risk })),
    movimentacoes: inventoryMovements.map(m => ({ id: m.id, medicamento: m.medicamento, tipo: m.kind, qtd: m.qty, reason: m.reason, por: m.created_by, em: m.created_at })), farmacia: [], compras: [], agendamentos: [], prescricoes: [],
    alertas: alerts.map(a => ({ id: a.id, quando: a.happened_at, nivel: a.level, regra: a.rule, mensagem: a.mensagem || a.message, pacienteCpf: a.patient_cpf, pacienteNome: a.patient_name, contexto: a.details || {}, geradoPor: a.created_by, resolvido: a.resolved, resolvidoPor: a.resolved_by, resolvidoEm: a.resolved_at })),
    safetyRules: (safetyRules[0] || {}).rules || null,
    tvChamada: tvCalls.find(t => t.is_current) || null,
    tvHistorico: tvCalls.map(t => ({ id: t.id, pacienteCpf: t.patient_cpf, paciente: t.patient_name, guiche: t.guiche, localType: t.local_type, localNumber: t.local_number, quando: t.called_at, chamadoPor: t.called_by }))
  });
  return db;
}

// ── STORE: API pública (mantida para /dashboard e demais leituras diretas) ──
const store = {
  // Em produção, DATABASE_URL significa PostgreSQL obrigatório, sem fallback silencioso.
  backend() { return usingPostgres() ? 'postgres' : 'json'; },
  async readAll() { return usingPostgres() ? readAllFromPostgres() : readDB(); },
  async flush() {
    await syncChain;
    return !lastSyncError;
  },
  async deleteUser(username) {
    const target = String(username || "");
    if (!target) return false;
    if (usingPostgres()) {
      await syncChain;
      const result = await getPool().query(
        `DELETE FROM users u
         WHERE LOWER(u.username) = LOWER($1)
           AND LOWER(COALESCE(u.role, '')) <> 'admin'
           AND NOT EXISTS (
             SELECT 1 FROM roles r WHERE r.id = u.role_id AND LOWER(r.name) = 'admin'
           )
         RETURNING u.username`,
        [target]
      );
      if (!result.rowCount) return false;
      if (current && Array.isArray(current.usuarios)) {
        current.usuarios = current.usuarios.filter(u =>
          String(u.usuario || "").toLowerCase() !== String(result.rows[0].username).toLowerCase()
        );
      }
      return true;
    }
    const db = readDB();
    const user = (db.usuarios || []).find(u =>
      String(u.usuario || "").toLowerCase() === target.toLowerCase()
    );
    if (!user || String(user.role || user.tipo || "").toLowerCase() === "admin") return false;
    db.usuarios = db.usuarios.filter(u =>
      String(u.usuario || "").toLowerCase() !== target.toLowerCase()
    );
    writeJSON(db);
    current = db;
    return true;
  },
  syncError() { return lastSyncError ? lastSyncError.message : null; },
  hydrate
};
// ═══════════════════════════════════════════════════════════════════════
// Sync: objeto em memória → PostgreSQL (APENAS upserts). Ordem respeita FKs
// (patients antes de tudo). Nunca apaga registros simplesmente porque não
// estão no array em memória: a leitura é limitada (LIMIT 200/500), então um
// DELETE guiado pela memória apagaria histórico real do banco.
// ═══════════════════════════════════════════════════════════════════════
async function syncToPostgres(db, poolOverride = getPool()) {
  const pool = poolOverride;
  if (!pool) throw new Error('PostgreSQL indisponível para persistência.');
  const client = typeof pool.connect === 'function' ? await pool.connect() : pool;
  const ownsClient = client !== pool;
  try {
    await client.query('BEGIN');
    await syncUsers(client, db.usuarios || []);
    await syncPatients(client, db.pacientes || []);
    await syncBeds(client, db.leitos || []);
    await syncAppointments(client, db.atendimentos || []);
    await syncTriage(client, db.triagens || []);
    await syncConsultas(client, db.consultas || []);
    await syncExams(client, db.exames || []);
    await syncInventory(client, db.estoque || [], db.movimentacoes || []);
    await syncAlerts(client, db.alertas || []);
    await syncHospitalizations(client, db.internacoes || []);
    await syncAudit(client, db.auditoria || []);
    await syncAtendimentosCasa(client, db.atendimentosCasa || []);
    await syncTVCalls(client, db.tvChamada || null, db.tvHistorico || []);
    await syncSafetyRules(client, db.safetyRules || null);
    await client.query('COMMIT');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (rollbackError) {
      error.rollbackError = rollbackError;
    }
    throw error;
  } finally {
    if (ownsClient && typeof client.release === 'function') client.release();
  }
}

async function syncUsers(pool, list) {
  for (const u of list) {
    if (!u.usuario) continue;
    const role = String(u.role || u.tipo || 'atendimento').trim().toLowerCase();
    let roleId = (await pool.query(`SELECT id FROM roles WHERE name = $1`, [role])).rows[0];
    if (!roleId) {
      roleId = (await pool.query(`INSERT INTO roles (name) VALUES ($1) ON CONFLICT (name) DO NOTHING RETURNING id`, [role])).rows[0];
    }
    const resetExpires = u.resetExpires ? new Date(u.resetExpires).toISOString() : null;
    const params = [
      String(u.usuario), u.email || null, u.nome || String(u.usuario),
      String(u.senha || ''), role, u.setor || null, u.theme || 'light',
      !!u.mustChangePassword, roleId ? roleId.id : null, u.resetToken || null,
      resetExpires, u.ativo === undefined ? true : !!u.ativo,
      u.senhaTemporariaHash || null,
      u.senhaTemporariaExpiraEm ? new Date(u.senhaTemporariaExpiraEm).toISOString() : null
    ];
    await pool.query(
      `INSERT INTO users (username, email, name, password_hash, role, unit, theme, must_change_password, role_id, reset_token, reset_expires, active, temporary_password_hash, temporary_password_expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       ON CONFLICT (username) DO UPDATE SET
         email = EXCLUDED.email, name = EXCLUDED.name, password_hash = EXCLUDED.password_hash,
         role = EXCLUDED.role, unit = EXCLUDED.unit, theme = EXCLUDED.theme,
         must_change_password = EXCLUDED.must_change_password, role_id = EXCLUDED.role_id,
         reset_token = EXCLUDED.reset_token, reset_expires = EXCLUDED.reset_expires,
         active = EXCLUDED.active, temporary_password_hash = EXCLUDED.temporary_password_hash,
         temporary_password_expires_at = EXCLUDED.temporary_password_expires_at`,
      params
    );
    const got = await pool.query(`SELECT id FROM users WHERE username = $1`, [String(u.usuario)]);
    if (got.rows[0]) u.id = got.rows[0].id;
  }
}

async function syncPatients(pool, list) {
  for (const p of list) {
    if (!p.cpf) continue;
    const r = await pool.query(
      `INSERT INTO patients (cpf, name, patient_type, perfil, status, unit_id)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (cpf) DO UPDATE SET
         name = EXCLUDED.name, patient_type = EXCLUDED.patient_type,
         perfil = EXCLUDED.perfil, status = EXCLUDED.status, updated_at = NOW(),
         unit_id = COALESCE(EXCLUDED.unit_id, patients.unit_id)
       RETURNING id`,
      [String(p.cpf), p.nome || 'Sem nome', p.tipo || null, JSON.stringify(p.perfil || {}), p.status || 'triagem', p.unidade || null]
    );
    p.id = r.rows[0].id;
  }
}

async function syncBeds(pool, list) {
  for (const b of list) {
    const ala = b.ala || 'CARDIOLOGIA';
    let ward = (await pool.query(`SELECT id FROM wards WHERE name = $1`, [ala])).rows[0];
    if (!ward) {
      ward = (await pool.query(`INSERT INTO wards (name) VALUES ($1) ON CONFLICT (name) DO NOTHING RETURNING id`, [ala])).rows[0];
    }
    const status = b.status === 'livre' ? 'free' : 'occupied';
    const since = b.desde ? new Date(b.desde).toISOString() : (status === 'occupied' ? new Date().toISOString() : null);
    await pool.query(
      `INSERT INTO beds (code, ward_id, status, patient_cpf, patient_name, occupied_since)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (code) DO UPDATE SET
         ward_id = EXCLUDED.ward_id, status = EXCLUDED.status,
         patient_cpf = EXCLUDED.patient_cpf, patient_name = EXCLUDED.patient_name,
         occupied_since = EXCLUDED.occupied_since`,
      [String(b.id), ward ? ward.id : null, status, b.pacienteCpf || null, b.pacienteNome || null, since]
    );
  }
}
async function syncAppointments(pool, list) {
  for (const a of list) {
    const id = Number(a.id);
    const createdAt = a.createdAt ? new Date(a.createdAt).toISOString() : new Date().toISOString();
    if (isNaturalId(id)) {
      await pool.query(
        `INSERT INTO appointments (id, patient_cpf, patient_name, appointment_type, image_path, created_at)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (id) DO UPDATE SET
           patient_cpf = EXCLUDED.patient_cpf, patient_name = EXCLUDED.patient_name,
           appointment_type = EXCLUDED.appointment_type, image_path = EXCLUDED.image_path`,
        [id, String(a.pacienteCpf), a.pacienteNome || null, a.tipo || null, a.imagem || null, createdAt]
      );
    } else {
      const r = await pool.query(
        `INSERT INTO appointments (patient_cpf, patient_name, appointment_type, image_path, created_at)
         VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [String(a.pacienteCpf), a.pacienteNome || null, a.tipo || null, a.imagem || null, createdAt]
      );
      a.id = r.rows[0].id;
    }
  }
}

async function syncTriage(pool, list) {
  for (const t of list) {
    const vitals = JSON.stringify({
      temperatura: t.temperatura ?? null, pas: t.pas ?? null, pad: t.pad ?? null,
      fc: t.fc ?? null, spo2: t.spo2 ?? null, fr: t.fr ?? null,
      dorToracica: t.dorToracica ?? null, faltaAr: t.faltaAr ?? null, tontura: t.tontura ?? null,
      palpitacoes: t.palpitacoes ?? null, desmaio: t.desmaio ?? null, sintomas: t.sintomas ?? null
    });
    const createdAt = t.createdAt ? new Date(t.createdAt).toISOString() : new Date().toISOString();
    const base = [
      String(t.pacienteCpf), t.pacienteNome || null, vitals, t.alergia || null,
      t.risco || 'verde', t.status || 'aguardando_medico', t.createdBy || null, createdAt
    ];
    const id = Number(t.id);
    if (isNaturalId(id)) {
      await pool.query(
        `INSERT INTO triage (id, patient_cpf, patient_name, vital_signs, allergy, risk, status, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (id) DO UPDATE SET
           patient_cpf = EXCLUDED.patient_cpf, patient_name = EXCLUDED.patient_name,
           vital_signs = EXCLUDED.vital_signs, allergy = EXCLUDED.allergy,
           risk = EXCLUDED.risk, status = EXCLUDED.status, created_by = EXCLUDED.created_by`,
        [id, ...base]
      );
    } else {
      const r = await pool.query(
        `INSERT INTO triage (patient_cpf, patient_name, vital_signs, allergy, risk, status, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        base
      );
      t.id = r.rows[0].id;
    }
  }
}
async function syncConsultas(pool, list) {
  for (const c of list) {
    const createdAt = c.createdAt ? new Date(c.createdAt).toISOString() : new Date().toISOString();
    const dispensedAt = c.dispensadoEm ? new Date(c.dispensadoEm).toISOString() : null;
    const base = [
      String(c.pacienteCpf), c.pacienteNome || null, c.diagnostico || null,
      c.medicacao || null, c.obs || null, JSON.stringify(c.safety || []),
      !!c.dispensado, c.dispensadoPor || null, dispensedAt, c.createdBy || null, createdAt
    ];
    const id = Number(c.id);
    if (isNaturalId(id)) {
      await pool.query(
        `INSERT INTO consultations (id, patient_cpf, patient_name, diagnosis, medication, notes, safety, dispensed, dispensed_by, dispensed_at, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (id) DO UPDATE SET
           patient_cpf = EXCLUDED.patient_cpf, patient_name = EXCLUDED.patient_name,
           diagnosis = EXCLUDED.diagnosis, medication = EXCLUDED.medication,
           notes = EXCLUDED.notes, safety = EXCLUDED.safety, dispensed = EXCLUDED.dispensed,
           dispensed_by = EXCLUDED.dispensed_by, dispensed_at = EXCLUDED.dispensed_at,
           created_by = EXCLUDED.created_by`,
        [id, ...base]
      );
    } else {
      const r = await pool.query(
        `INSERT INTO consultations (patient_cpf, patient_name, diagnosis, medication, notes, safety, dispensed, dispensed_by, dispensed_at, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        base
      );
      c.id = r.rows[0].id;
    }
  }
}

async function syncExams(pool, list) {
  for (const e of list) {
    const requestedAt = e.solicitadoEm ? new Date(e.solicitadoEm).toISOString() : new Date().toISOString();
    const base = [
      String(e.pacienteCpf), e.pacienteNome || null, e.tipo, e.observacao || null,
      e.status === 'concluido' ? 'done' : 'pending', e.solicitadoPor || null, requestedAt
    ];
    const id = Number(e.id);
    if (isNaturalId(id)) {
      await pool.query(
        `INSERT INTO exams (id, patient_cpf, patient_name, exam_type, observation, status, requested_by, requested_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (id) DO UPDATE SET
           patient_cpf = EXCLUDED.patient_cpf, patient_name = EXCLUDED.patient_name,
           exam_type = EXCLUDED.exam_type, observation = EXCLUDED.observation,
           status = EXCLUDED.status, requested_by = EXCLUDED.requested_by`,
        [id, ...base]
      );
    } else {
      const r = await pool.query(
        `INSERT INTO exams (patient_cpf, patient_name, exam_type, observation, status, requested_by, requested_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        base
      );
      e.id = r.rows[0].id;
    }
    if (e.resultado) {
      await pool.query(
        `INSERT INTO exam_results (exam_id, resultado, created_by)
         VALUES ($1,$2,$3)
         ON CONFLICT (exam_id) DO UPDATE SET resultado = EXCLUDED.resultado, created_by = EXCLUDED.created_by`,
        [e.id, JSON.stringify(e.resultado), (e.resultado || {}).laudoPor || null]
      );
    }
  }
}
async function syncInventory(pool, list, movements) {
  for (const item of list) {
    await pool.query(
      `INSERT INTO inventory (name, category, quantity, min_stock, high_risk)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (name) DO UPDATE SET
         category = EXCLUDED.category, quantity = EXCLUDED.quantity,
         min_stock = EXCLUDED.min_stock, high_risk = EXCLUDED.high_risk`,
      [item.medicamento, item.categoria || 'Outros', Number(item.quantidade) || 0, Number(item.minimo) || 10, !!item.altoRisco]
    );
  }
  for (const m of movements || []) {
    const inv = (await pool.query(`SELECT id FROM inventory WHERE name = $1`, [m.medicamento])).rows[0];
    if (!inv) continue;
    if (isNaturalId(Number(m.id))) {
      await pool.query(
        `INSERT INTO inventory_movements (id, inventory_id, kind, qty, reason, created_by)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING`,
        [Number(m.id), inv.id, m.tipo || 'entrada', Number(m.qtd) || 0, m.reason || null, m.por || null]
      );
    } else {
      const r = await pool.query(
        `INSERT INTO inventory_movements (inventory_id, kind, qty, reason, created_by)
         VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [inv.id, m.tipo || 'entrada', Number(m.qtd) || 0, m.reason || null, m.por || null]
      );
      m.id = r.rows[0].id;
    }
  }
}

async function syncAlerts(pool, list) {
  for (const a of list) {
    const happenedAt = a.quando ? new Date(a.quando).toISOString() : new Date().toISOString();
    const resolvedAt = a.resolvidoEm ? new Date(a.resolvidoEm).toISOString() : null;
    const base = [
      a.nivel || 'ATENCAO', a.regra || 'geral', a.mensagem || '',
      a.pacienteCpf || null, a.pacienteNome || null,
      JSON.stringify(a.contexto || a.detalhes || {}), a.geradoPor || a.createdBy || null,
      !!a.resolvido, a.resolvidoPor || null, resolvedAt, happenedAt
    ];
    const id = Number(a.id);
    if (isNaturalId(id)) {
      await pool.query(
        `INSERT INTO alerts (id, level, rule, message, patient_cpf, patient_name, details, created_by, resolved, resolved_by, resolved_at, happened_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (id) DO UPDATE SET
           level = EXCLUDED.level, rule = EXCLUDED.rule, message = EXCLUDED.message,
           patient_cpf = EXCLUDED.patient_cpf, patient_name = EXCLUDED.patient_name,
           details = EXCLUDED.details, created_by = EXCLUDED.created_by,
           resolved = EXCLUDED.resolved, resolved_by = EXCLUDED.resolved_by, resolved_at = EXCLUDED.resolved_at`,
        [id, ...base]
      );
    } else {
      const r = await pool.query(
        `INSERT INTO alerts (level, rule, message, patient_cpf, patient_name, details, created_by, resolved, resolved_by, resolved_at, happened_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        base
      );
      a.id = r.rows[0].id;
    }
  }
}

async function syncHospitalizations(pool, list) {
  for (const h of list) {
    const admittedAt = h.entradaEm ? new Date(h.entradaEm).toISOString() : new Date().toISOString();
    const dischargedAt = h.altaEm ? new Date(h.altaEm).toISOString() : null;
    const base = [
      String(h.pacienteCpf), h.pacienteNome || null, h.leito || null,
      h.motivo || null, h.medicoResponsavel || h.doc || null, admittedAt, dischargedAt
    ];
    const id = Number(h.id);
    if (isNaturalId(id)) {
      await pool.query(
        `INSERT INTO hospitalizations (id, patient_cpf, patient_name, bed_code, reason, doctor, admitted_at, discharged_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (id) DO UPDATE SET
           patient_cpf = EXCLUDED.patient_cpf, patient_name = EXCLUDED.patient_name,
           bed_code = EXCLUDED.bed_code, reason = EXCLUDED.reason, doctor = EXCLUDED.doctor,
           discharged_at = EXCLUDED.discharged_at`,
        [id, ...base]
      );
    } else {
      const r = await pool.query(
        `INSERT INTO hospitalizations (patient_cpf, patient_name, bed_code, reason, doctor, admitted_at, discharged_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        base
      );
      h.id = r.rows[0].id;
    }
  }
}

async function syncAudit(pool, list) {
  for (const a of list) {
    const happenedAt = a.quando ? new Date(a.quando).toISOString() : new Date().toISOString();
    const base = [
      a.usuario || 'sistema', a.perfil || a.role || null,
      a.acao || '', JSON.stringify(a.detalhes || {}), happenedAt
    ];
    const id = Number(a.id);
    if (isNaturalId(id)) {
      await pool.query(
        `INSERT INTO audit_logs (id, username, role, action, details, happened_at)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (id) DO NOTHING`,
        [id, ...base]
      );
    } else {
      const r = await pool.query(
        `INSERT INTO audit_logs (username, role, action, details, happened_at)
         VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        base
      );
      a.id = r.rows[0].id;
    }
  }
}
async function syncAtendimentosCasa(pool, list) {
  for (const c of list) {
    const createdAt = c.createdAt ? new Date(c.createdAt).toISOString() : new Date().toISOString();
    const concludedAt = c.concluidoEm ? new Date(c.concluidoEm).toISOString() : null;
    const base = [
      String(c.pacienteCpf), c.pacienteNome || null, c.endereco || null,
      c.motivo || null, c.observacoes || null, c.dataAtendimento || null,
      c.status || 'agendado', c.criadoPor || null,
      c.concluidoPor || null, concludedAt, createdAt
    ];
    const id = Number(c.id);
    if (isNaturalId(id)) {
      await pool.query(
        `INSERT INTO atendimentos_casa (id, patient_cpf, patient_name, endereco, motivo, observacoes, data_atendimento, status, criado_por, concluido_por, concluido_em, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (id) DO UPDATE SET
           patient_cpf = EXCLUDED.patient_cpf, patient_name = EXCLUDED.patient_name,
           endereco = EXCLUDED.endereco, motivo = EXCLUDED.motivo, observacoes = EXCLUDED.observacoes,
           data_atendimento = EXCLUDED.data_atendimento, status = EXCLUDED.status,
           concluido_por = EXCLUDED.concluido_por, concluido_em = EXCLUDED.concluido_em`,
        [id, ...base]
      );
    } else {
      const r = await pool.query(
        `INSERT INTO atendimentos_casa (patient_cpf, patient_name, endereco, motivo, observacoes, data_atendimento, status, criado_por, concluido_por, concluido_em, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        base
      );
      c.id = r.rows[0].id;
    }
  }
}

async function syncTVCalls(pool, currentCall, history) {
  const rows = history || [];
  const ids = [];
  for (const call of rows) {
    const id = Number(call.id);
    if (!Number.isFinite(id)) continue;
    ids.push(id);
    const calledAt = call.quando ? new Date(call.quando).toISOString() : new Date().toISOString();
    await pool.query(
      `INSERT INTO tv_calls (id, patient_cpf, patient_name, guiche, local_type, local_number, called_at, called_by, is_current)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (id) DO UPDATE SET
         patient_cpf = EXCLUDED.patient_cpf, patient_name = EXCLUDED.patient_name,
         guiche = EXCLUDED.guiche, local_type = EXCLUDED.local_type, local_number = EXCLUDED.local_number,
         is_current = EXCLUDED.is_current`,
      [id, call.pacienteCpf || null, call.paciente || call.pacienteNome || null,
        call.guiche || null, call.localType || null, call.localNumber || null,
        calledAt, call.chamadoPor || null,
        !!(currentCall && Number(currentCall.id) === id)]
    );
  }
  if (ids.length) {
    await pool.query(`DELETE FROM tv_calls WHERE NOT (id = ANY($1::bigint[]))`, [ids]);
  } else {
    await pool.query(`DELETE FROM tv_calls`);
  }
}

async function syncSafetyRules(pool, rules) {
  if (!rules || !Object.keys(rules).length) return;
  const result = await pool.query(
    `UPDATE safety_rules
     SET rules = $1, updated_at = NOW()
     WHERE id = (SELECT id FROM safety_rules ORDER BY id DESC LIMIT 1)
     RETURNING id`,
    [JSON.stringify(rules)]
  );
  if (!result.rowCount) {
    await pool.query(`INSERT INTO safety_rules (rules) VALUES ($1)`, [JSON.stringify(rules)]);
  }
}

// Probe curto usado pelo health check para distinguir servidor vivo de banco acessível.
async function checkDatabaseConnection() {
  const pool = getPool();
  if (!pool) throw new Error('PostgreSQL não configurado.');
  await pool.query('SELECT 1');
  return true;
}

module.exports = {
  checkDatabaseConnection,
  readDB,
  writeDB,
  readAllSync,
  ROLE_PERMISSIONS,
  store,
  usingPostgres,
  getPool,
  hydrate,
  syncToPostgres,
  syncBuiltInRolePermissions
};