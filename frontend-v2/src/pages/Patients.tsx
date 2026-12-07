import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, CheckCircle2, Pencil, Plus, RefreshCw, Search, Users, X } from 'lucide-react';
import { Badge, Button, Card, Input, PageHeader } from '../components/ui';
import { canAccessPermission } from '../access';
import { formatCpf, onlyDigits, validatePatientInput } from '../patientsValidation';
import type { FormError } from '../patientsValidation';

// Página de Pacientes (P0-5): migração React de frontend/pacientes.html
// (lista + busca) e frontend/paciente.html (detalhe + linha do tempo).
//
// Endpoints usados (mesmo padrão das outras workspaces: fetch relativo,
// mesma origem, sessão por cookie — sem token em JS):
// - GET /pacientes (patients.read): lista; o servidor filtra por ?q=
//   apenas nome/CPF, então a busca por CNS é feita no cliente sobre os
//   até 100 registros mais recentes retornados.
// - GET /prontuario/:cpf (records.read): detalhe com triagens, consultas,
//   atendimentos e alertas. Só é chamado para quem tem records.read.
// - POST /api/v1/patients (patients.write): cadastro. Exige unidade ativa
//   e PostgreSQL com a migração da plataforma clínica; sem isso o servidor
//   responde 503 e a mensagem dele é exibida sem fallback silencioso.
// - POST /api/v1/patient-identities (patients.identity.write): edição dos
//   dados cadastrais. A troca de CNS exige patients.identity.sensitive.write
//   e a troca de CPF é bloqueada pelo servidor (409), por isso o CPF é
//   exibido como somente leitura na edição.
// Não existe endpoint de atualização em /pacientes no backend legado.

type PatientProfile = {
  dataNascimento?: string;
  sexo?: string;
  telefone?: string;
  contatoEmergencia?: string;
  alergias?: string;
  medicamentosAtuais?: string;
  nomeMae?: string;
};

type RawPatient = {
  id?: number | string;
  nome?: string;
  name?: string;
  cpf?: string;
  cns?: string;
  status?: string;
  tipo?: string;
  birth_date?: string;
  birthDate?: string;
  mother_name?: string;
  motherName?: string;
  createdAt?: string;
  created_at?: string;
  perfil?: PatientProfile;
};

type Patient = {
  id: string;
  nome: string;
  cpf: string;
  cns: string;
  birthDate: string;
  motherName: string;
  status: string;
  tipo: string;
  telefone: string;
  contatoEmergencia: string;
  alergias: string;
  medicamentos: string;
  createdAt: string;
};

type Prontuario = {
  triagens?: Array<{ createdAt?: string; risco?: string; pas?: number | string; pad?: number | string; fc?: number | string }>;
  consultas?: Array<{ createdAt?: string; diagnostico?: string; medicacao?: string }>;
  atendimentos?: Array<{ createdAt?: string; tipo?: string }>;
  alertas?: Array<{ nivel?: string; mensagem?: string; resolvido?: boolean }>;
};

type PatientListResponse = RawPatient[] | { items?: RawPatient[] };

function normalizePatient(raw: RawPatient): Patient {
  const perfil = raw.perfil || {};
  return {
    id: String(raw.id ?? raw.cpf ?? ''),
    nome: String(raw.nome ?? raw.name ?? 'Paciente'),
    cpf: onlyDigits(raw.cpf ?? ''),
    cns: onlyDigits(raw.cns ?? ''),
    birthDate: String(raw.birth_date ?? raw.birthDate ?? perfil.dataNascimento ?? ''),
    motherName: String(raw.mother_name ?? raw.motherName ?? perfil.nomeMae ?? ''),
    status: String(raw.status ?? ''),
    tipo: String(raw.tipo ?? ''),
    telefone: String(perfil.telefone ?? ''),
    contatoEmergencia: String(perfil.contatoEmergencia ?? ''),
    alergias: String(perfil.alergias ?? ''),
    medicamentos: String(perfil.medicamentosAtuais ?? ''),
    createdAt: String(raw.createdAt ?? raw.created_at ?? ''),
  };
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set('Accept', 'application/json');
  if (init?.body) headers.set('Content-Type', 'application/json');
  const response = await fetch(url, { credentials: 'include', ...init, headers });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = String(body.erro || body.error || `Falha na operação (HTTP ${response.status}).`);
    if (body.codigo === 'UNIT_CONTEXT_REQUIRED') {
      throw new Error(`${message} Sua conta ainda não está vinculada a uma unidade ativa — peça ao administrador para vincular sua conta em Acesso por unidade; sem isso, as listas clínicas ficam vazias.`);
    }
    throw new Error(message);
  }
  return body as T;
}

function ErrorNotice({ message }: { message: string }) {
  return message ? <div role="alert" className="mb-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200"><AlertCircle size={17} /><span>{message}</span></div> : null;
}

function SuccessNotice({ message }: { message: string }) {
  return message ? <div role="status" className="mb-4 flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-100"><CheckCircle2 size={17} />{message}</div> : null;
}

const labelClass = 'grid gap-1 text-xs font-semibold muted';
const fieldErrorClass = 'text-xs font-normal text-red-700 dark:text-red-300';

function statusTone(status: string): 'neutral' | 'success' | 'warning' | 'danger' {
  if (status === 'alta') return 'success';
  if (status === 'internado') return 'danger';
  if (['triagem', 'aguardando_medico', 'em_consulta'].includes(status)) return 'warning';
  return 'neutral';
}

const EM_ATENDIMENTO = new Set(['triagem', 'aguardando_medico', 'em_consulta']);

type StatusFilter = 'all' | 'em-atendimento' | 'internado' | 'alta';

const STATUS_FILTERS: Array<{ key: StatusFilter; label: string }> = [
  { key: 'all', label: 'Todos' },
  { key: 'em-atendimento', label: 'Em atendimento' },
  { key: 'internado', label: 'Internados' },
  { key: 'alta', label: 'Alta' },
];

type FormState = { nome: string; cpf: string; cns: string; birthDate: string; motherName: string };
const EMPTY_FORM: FormState = { nome: '', cpf: '', cns: '', birthDate: '', motherName: '' };

function errorFor(errors: FormError[], field: string): string {
  return errors.find((error) => error.field === field)?.message || '';
}

export function PatientsPage() {
  const canWrite = canAccessPermission('patients.write');
  const canEdit = canAccessPermission('patients.identity.write');
  const canChangeCns = canAccessPermission('patients.identity.sensitive.write');
  const canSeeRecord = canAccessPermission('records.read');

  const [rows, setRows] = useState<Patient[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [selectedCpf, setSelectedCpf] = useState('');
  const [detail, setDetail] = useState<Prontuario | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');

  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState<FormState>(EMPTY_FORM);
  const [createErrors, setCreateErrors] = useState<FormError[]>([]);
  const [saving, setSaving] = useState(false);

  const [editing, setEditing] = useState(false);
  const [editForm, setEditForm] = useState<FormState>(EMPTY_FORM);
  const [editErrors, setEditErrors] = useState<FormError[]>([]);

  const load = useCallback(async (preserveCpf?: string) => {
    setLoading(true);
    setError('');
    try {
      const body = await api<PatientListResponse>('/pacientes');
      const list = Array.isArray(body) ? body : body.items || [];
      setRows(list.map(normalizePatient));
      if (preserveCpf && !list.some((raw) => onlyDigits(raw.cpf ?? '') === preserveCpf)) setSelectedCpf('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível carregar os pacientes.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const selected = useMemo(() => rows.find((row) => row.cpf === selectedCpf) || null, [rows, selectedCpf]);

  useEffect(() => {
    setDetail(null);
    setDetailError('');
    setEditing(false);
    if (!selected || !canSeeRecord) return;
    let active = true;
    setDetailLoading(true);
    api<Prontuario>(`/prontuario/${encodeURIComponent(selected.cpf)}`)
      .then((data) => { if (active) setDetail(data); })
      .catch((e: unknown) => { if (active) setDetailError(e instanceof Error ? e.message : 'Não foi possível carregar o prontuário.'); })
      .finally(() => { if (active) setDetailLoading(false); });
    return () => { active = false; };
  }, [selected, canSeeRecord]);

  const filtered = useMemo(() => {
    const text = query.trim().toLowerCase();
    const digits = onlyDigits(query);
    return rows.filter((row) => {
      if (statusFilter === 'em-atendimento' && !EM_ATENDIMENTO.has(row.status)) return false;
      if (statusFilter === 'internado' && row.status !== 'internado') return false;
      if (statusFilter === 'alta' && row.status !== 'alta') return false;
      if (!text) return true;
      if (row.nome.toLowerCase().includes(text)) return true;
      if (digits && (row.cpf.includes(digits) || (row.cns && row.cns.includes(digits)))) return true;
      return false;
    });
  }, [rows, query, statusFilter]);

  function openDetail(patient: Patient) {
    setSelectedCpf(patient.cpf);
    setEditing(false);
    setError('');
    setNotice('');
  }

  function startEdit() {
    if (!selected) return;
    setEditForm({ nome: selected.nome, cpf: selected.cpf, cns: selected.cns, birthDate: selected.birthDate, motherName: selected.motherName });
    setEditErrors([]);
    setEditing(true);
  }

  async function submitCreate(e: FormEvent) {
    e.preventDefault();
    const errors = validatePatientInput(createForm);
    setCreateErrors(errors);
    if (errors.length) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const cpf = onlyDigits(createForm.cpf);
      const cns = onlyDigits(createForm.cns);
      await api<{ patient?: RawPatient }>('/api/v1/patients', {
        method: 'POST',
        body: JSON.stringify({
          name: createForm.nome.trim(),
          cpf,
          ...(cns ? { cns } : {}),
          ...(createForm.birthDate ? { birthDate: createForm.birthDate } : {}),
          ...(createForm.motherName.trim() ? { motherName: createForm.motherName.trim() } : {}),
        }),
      });
      setCreateForm(EMPTY_FORM);
      setCreateErrors([]);
      setShowCreate(false);
      setNotice('Paciente cadastrado.');
      await load(cpf);
      setSelectedCpf(cpf);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível cadastrar o paciente.');
    } finally {
      setSaving(false);
    }
  }

  async function submitEdit(e: FormEvent) {
    e.preventDefault();
    if (!selected) return;
    const errors = validatePatientInput(editForm);
    setEditErrors(errors);
    if (errors.length) return;
    const payload: Record<string, string> = { cpf: selected.cpf };
    if (editForm.nome.trim() !== selected.nome) payload.name = editForm.nome.trim();
    if (editForm.birthDate !== selected.birthDate) payload.birthDate = editForm.birthDate;
    if (editForm.motherName.trim() !== selected.motherName) payload.motherName = editForm.motherName.trim();
    const nextCns = onlyDigits(editForm.cns);
    if (canChangeCns && nextCns !== selected.cns) payload.cns = nextCns;
    if (Object.keys(payload).length === 1) {
      setError('Nenhuma alteração informada para salvar.');
      return;
    }
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await api<{ patient?: RawPatient }>('/api/v1/patient-identities', { method: 'POST', body: JSON.stringify(payload) });
      setEditing(false);
      setNotice('Cadastro atualizado.');
      await load(selected.cpf);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível atualizar o cadastro.');
    } finally {
      setSaving(false);
    }
  }

  const timeline = useMemo(() => {
    if (!detail) return [];
    const events: Array<{ date: string; text: string }> = [];
    for (const item of detail.triagens || []) {
      events.push({ date: String(item.createdAt || '').slice(0, 10), text: `Triagem (${item.risco || '—'}) PA ${item.pas ?? '—'}/${item.pad ?? '—'} FC ${item.fc ?? '—'}` });
    }
    for (const item of detail.consultas || []) {
      events.push({ date: String(item.createdAt || '').slice(0, 10), text: `Consulta: ${item.diagnostico || '—'} | ${item.medicacao || '—'}` });
    }
    for (const item of detail.atendimentos || []) {
      events.push({ date: String(item.createdAt || '').slice(0, 10), text: `Atendimento (${item.tipo || '—'})` });
    }
    return events.sort((a, b) => (a.date < b.date ? 1 : -1));
  }, [detail]);

  const openAlert = detail?.alertas?.find((alert) => !alert.resolvido && (alert.nivel === 'CRITICO' || alert.nivel === 'ALTO'));

  return <>
    <PageHeader
      title="Pacientes"
      description="Cadastro e acompanhamento — busque por nome, CPF ou CNS, abra o detalhe e mantenha o cadastro atualizado."
      actions={<>
        {canWrite && <Button onClick={() => { setShowCreate((value) => !value); setError(''); setNotice(''); }}><Plus size={15} /> Novo paciente</Button>}
        <Button variant="secondary" onClick={() => void load(selectedCpf)} loading={loading}><RefreshCw size={15} /> Atualizar lista</Button>
      </>}
    />
    <ErrorNotice message={error} />
    <SuccessNotice message={notice} />

    {showCreate && canWrite && <Card className="mb-4 p-4">
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2"><Users size={18} /><h2 className="text-sm font-bold">Novo paciente</h2></div>
        <button type="button" aria-label="Fechar cadastro" onClick={() => setShowCreate(false)}><X size={17} /></button>
      </div>
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={submitCreate}>
        <label className={labelClass}>Nome completo *
          <Input required maxLength={120} value={createForm.nome} onChange={(e) => setCreateForm((v) => ({ ...v, nome: e.target.value }))} placeholder="Nome do paciente" />
          {errorFor(createErrors, 'nome') && <span className={fieldErrorClass}>{errorFor(createErrors, 'nome')}</span>}
        </label>
        <label className={labelClass}>CPF *
          <Input required inputMode="numeric" maxLength={14} value={createForm.cpf} onChange={(e) => setCreateForm((v) => ({ ...v, cpf: formatCpf(e.target.value) }))} placeholder="000.000.000-00" />
          {errorFor(createErrors, 'cpf') && <span className={fieldErrorClass}>{errorFor(createErrors, 'cpf')}</span>}
        </label>
        <label className={labelClass}>CNS (opcional)
          <Input inputMode="numeric" maxLength={15} value={createForm.cns} onChange={(e) => setCreateForm((v) => ({ ...v, cns: onlyDigits(e.target.value) }))} placeholder="15 dígitos" />
          {errorFor(createErrors, 'cns') && <span className={fieldErrorClass}>{errorFor(createErrors, 'cns')}</span>}
        </label>
        <label className={labelClass}>Data de nascimento (opcional)
          <Input type="date" value={createForm.birthDate} onChange={(e) => setCreateForm((v) => ({ ...v, birthDate: e.target.value }))} />
          {errorFor(createErrors, 'birthDate') && <span className={fieldErrorClass}>{errorFor(createErrors, 'birthDate')}</span>}
        </label>
        <label className={`${labelClass} sm:col-span-2`}>Nome da mãe (opcional)
          <Input maxLength={120} value={createForm.motherName} onChange={(e) => setCreateForm((v) => ({ ...v, motherName: e.target.value }))} placeholder="Nome completo da mãe" />
          {errorFor(createErrors, 'motherName') && <span className={fieldErrorClass}>{errorFor(createErrors, 'motherName')}</span>}
        </label>
        <div className="sm:col-span-2"><Button type="submit" loading={saving}>Cadastrar paciente</Button></div>
      </form>
      <p className="mt-3 text-xs muted">O servidor valida CPF (dígitos verificadores) e CNS (15 dígitos) e recusa identificadores já cadastrados. Use somente dados sintéticos neste ambiente demonstrativo.</p>
    </Card>}

    <Card className="mb-4 p-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className={`${labelClass} min-w-52 flex-1`}>Buscar paciente
          <span className="relative block">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 muted" />
            <Input className="pl-9" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Nome, CPF ou CNS" aria-label="Buscar paciente por nome, CPF ou CNS" />
          </span>
        </label>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filtrar por status">
          {STATUS_FILTERS.map((filter) => (
            <Button key={filter.key} variant={statusFilter === filter.key ? 'primary' : 'secondary'} onClick={() => setStatusFilter(filter.key)}>{filter.label}</Button>
          ))}
        </div>
      </div>
      <p className="mt-3 text-xs muted">A busca filtra os até 100 pacientes mais recentes retornados pelo servidor.</p>
    </Card>

    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
      <Card>
        <div className="border-b p-4" style={{ borderColor: 'var(--border)' }}>
          <h2 className="text-sm font-bold">Lista de pacientes</h2>
          <p className="mt-1 text-xs muted">{loading ? 'Carregando pacientes…' : `${filtered.length} de ${rows.length} pacientes`}</p>
        </div>
        <div className="table-wrap"><table className="clinical-table"><thead><tr><th>Nome</th><th>CPF</th><th>CNS</th><th>Status</th><th>Ações</th></tr></thead><tbody>
          {filtered.map((row) => (
            <tr key={row.id || row.cpf}>
              <td>{row.nome}</td>
              <td>{row.cpf ? formatCpf(row.cpf) : '—'}</td>
              <td>{row.cns || '—'}</td>
              <td>{row.status ? <Badge tone={statusTone(row.status)}>{row.status}</Badge> : '—'}</td>
              <td><Button variant="secondary" onClick={() => openDetail(row)}>Abrir</Button></td>
            </tr>
          ))}
          {!loading && filtered.length === 0 && <tr><td colSpan={5} className="p-6 text-center muted">{rows.length === 0 ? 'Nenhum paciente encontrado.' : 'Nenhum paciente corresponde à busca.'}</td></tr>}
          {loading && <tr><td colSpan={5} className="p-6 text-center muted">Carregando pacientes…</td></tr>}
        </tbody></table></div>
      </Card>

      <Card className="p-4">
        {!selected && <>
          <div className="mb-4 flex items-center gap-2"><Users size={18} /><h2 className="text-sm font-bold">Detalhe do paciente</h2></div>
          <p className="text-sm muted">Selecione um paciente na lista para ver o cadastro e o histórico.</p>
        </>}
        {selected && !editing && <>
          <div className="mb-4 flex items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold">{selected.nome}</h2>
              <p className="mt-1 text-xs muted">CPF {selected.cpf ? formatCpf(selected.cpf) : '—'}{selected.cns ? ` · CNS ${selected.cns}` : ''}</p>
            </div>
            {canEdit && <Button variant="secondary" onClick={startEdit}><Pencil size={14} /> Editar cadastro</Button>}
          </div>
          {openAlert && <div role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">ALERTA — {openAlert.mensagem || 'Paciente com alerta aberto.'}</div>}
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div><dt className="text-xs font-semibold muted">Status</dt><dd>{selected.status || '—'}</dd></div>
            <div><dt className="text-xs font-semibold muted">Tipo</dt><dd>{selected.tipo || '—'}</dd></div>
            <div><dt className="text-xs font-semibold muted">Nascimento</dt><dd>{selected.birthDate || '—'}</dd></div>
            <div><dt className="text-xs font-semibold muted">Telefone</dt><dd>{selected.telefone || '—'}</dd></div>
            <div><dt className="text-xs font-semibold muted">Nome da mãe</dt><dd>{selected.motherName || '—'}</dd></div>
            <div><dt className="text-xs font-semibold muted">Contato de emergência</dt><dd>{selected.contatoEmergencia || '—'}</dd></div>
            <div className="sm:col-span-2"><dt className="text-xs font-semibold muted">Alergias</dt><dd>{selected.alergias || '—'}</dd></div>
            <div className="sm:col-span-2"><dt className="text-xs font-semibold muted">Medicamentos em uso</dt><dd>{selected.medicamentos || '—'}</dd></div>
          </dl>
          <h3 className="mb-2 mt-5 text-sm font-bold">Linha do tempo</h3>
          {detailLoading && <p className="text-sm muted">Carregando prontuário…</p>}
          {detailError && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{detailError}</p>}
          {!canSeeRecord && <p className="text-sm muted">O histórico completo (triagens, consultas e alertas) exige a permissão records.read.</p>}
          {canSeeRecord && !detailLoading && !detailError && detail && (
            timeline.length
              ? <div className="space-y-1">{timeline.map((event, i) => <div key={`${event.date}-${i}`} className="border-b py-2 text-sm" style={{ borderColor: 'var(--border)' }}>{event.date} — {event.text}</div>)}</div>
              : <p className="text-sm muted">Sem registros.</p>
          )}
        </>}
        {selected && editing && <>
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-sm font-bold">Editar cadastro — {selected.nome}</h2>
            <button type="button" aria-label="Fechar edição" onClick={() => setEditing(false)}><X size={17} /></button>
          </div>
          <form className="grid gap-3" onSubmit={submitEdit}>
            <label className={labelClass}>Nome completo *
              <Input required maxLength={120} value={editForm.nome} onChange={(e) => setEditForm((v) => ({ ...v, nome: e.target.value }))} />
              {errorFor(editErrors, 'nome') && <span className={fieldErrorClass}>{errorFor(editErrors, 'nome')}</span>}
            </label>
            <label className={labelClass}>CPF (não pode ser alterado por esta tela)
              <Input disabled value={formatCpf(editForm.cpf)} />
            </label>
            <label className={labelClass}>CNS {canChangeCns ? '(opcional)' : '(alteração exige permissão especial)'}
              <Input inputMode="numeric" maxLength={15} disabled={!canChangeCns} value={editForm.cns} onChange={(e) => setEditForm((v) => ({ ...v, cns: onlyDigits(e.target.value) }))} placeholder="15 dígitos" />
              {errorFor(editErrors, 'cns') && <span className={fieldErrorClass}>{errorFor(editErrors, 'cns')}</span>}
            </label>
            <label className={labelClass}>Data de nascimento
              <Input type="date" value={editForm.birthDate} onChange={(e) => setEditForm((v) => ({ ...v, birthDate: e.target.value }))} />
              {errorFor(editErrors, 'birthDate') && <span className={fieldErrorClass}>{errorFor(editErrors, 'birthDate')}</span>}
            </label>
            <label className={labelClass}>Nome da mãe
              <Input maxLength={120} value={editForm.motherName} onChange={(e) => setEditForm((v) => ({ ...v, motherName: e.target.value }))} />
              {errorFor(editErrors, 'motherName') && <span className={fieldErrorClass}>{errorFor(editErrors, 'motherName')}</span>}
            </label>
            <div className="flex gap-2">
              <Button type="submit" loading={saving}>Salvar alterações</Button>
              <Button variant="secondary" type="button" onClick={() => setEditing(false)}>Cancelar</Button>
            </div>
          </form>
          <p className="mt-3 text-xs muted">A troca de CPF é bloqueada pelo servidor até existir reconciliação transacional de todas as referências clínicas; a troca de CNS exige a permissão patients.identity.sensitive.write.</p>
        </>}
      </Card>
    </div>
    <p className="mt-4 text-xs muted">Esta tela registra dados informados e não substitui prontuário validado nem revisão por profissional habilitado. Use somente dados sintéticos neste ambiente demonstrativo.</p>
  </>;
}
