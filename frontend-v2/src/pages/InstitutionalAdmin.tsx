import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Building2, Save, Plus, RefreshCw, Users, ShieldCheck } from 'lucide-react';
import { Button, Card, Input, PageHeader } from '../components/ui';

type Unit = { unit_id: string; name: string; cnes?: string | null; municipality?: string | null; active?: boolean; is_default?: boolean };
type User = { id: number; name?: string; username: string; role?: string; unit?: string; active?: boolean };

async function readJson(url: string, init?: RequestInit) {
  const headers = new Headers(init?.headers);
  headers.set('Accept', 'application/json');
  const response = await fetch(url, { ...init, credentials: 'include', headers });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(String(payload.erro || payload.error || 'Não foi possível concluir a operação.'));
  return payload;
}

export function InstitutionalAdminPage({ mode }: { mode: 'units' | 'access' }) {
  const [units, setUnits] = useState<Unit[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [selectedUser, setSelectedUser] = useState('');
  const [memberships, setMemberships] = useState<string[]>([]);
  const [defaultUnit, setDefaultUnit] = useState('');
  const [unitId, setUnitId] = useState('');
  const [name, setName] = useState('');
  const [cnes, setCnes] = useState('');
  const [municipality, setMunicipality] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function load() {
    setLoading(true); setError('');
    try {
      const unitPayload = await readJson('/api/v1/admin/units');
      setUnits(Array.isArray(unitPayload.items) ? unitPayload.items : []);
      if (mode === 'access') {
        const userPayload = await readJson('/api/v1/admin/users');
        setUsers(Array.isArray(userPayload.items) ? userPayload.items : []);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao carregar os dados.');
    } finally { setLoading(false); }
  }

  useEffect(() => { void load(); }, [mode]);

  useEffect(() => {
    if (mode !== 'access' || !selectedUser) { setMemberships([]); setDefaultUnit(''); return; }
    let active = true;
    setMemberships([]); setDefaultUnit('');
    readJson(`/api/v1/admin/users/${selectedUser}/units`)
      .then(payload => {
        if (!active) return;
        const items: Unit[] = Array.isArray(payload.items) ? payload.items : [];
        const ids = items.map(item => item.unit_id);
        setMemberships(ids);
        setDefaultUnit(items.find(item => item.is_default)?.unit_id || ids[0] || '');
      })
      .catch(e => { if (active) setError(e instanceof Error ? e.message : 'Falha ao carregar vínculos.'); });
    return () => { active = false; };
  }, [mode, selectedUser]);

  const selectedUserData = useMemo(() => users.find(user => String(user.id) === selectedUser), [users, selectedUser]);

  async function createUnit(event: FormEvent) {
    event.preventDefault(); setSaving(true); setError(''); setNotice('');
    try {
      await readJson('/api/v1/admin/units', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ unitId, name, cnes, municipality })
      });
      setUnitId(''); setName(''); setCnes(''); setMunicipality('');
      setNotice('Unidade cadastrada e disponível para vínculo.');
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : 'Falha ao cadastrar unidade.'); }
    finally { setSaving(false); }
  }

  function toggleMembership(id: string) {
    setMemberships(current => {
      const next = current.includes(id) ? current.filter(item => item !== id) : [...current, id];
      if (!next.includes(defaultUnit)) setDefaultUnit(next[0] || '');
      return next;
    });
  }

  async function saveMemberships() {
    if (!selectedUser) return;
    setSaving(true); setError(''); setNotice('');
    try {
      await readJson(`/api/v1/admin/users/${selectedUser}/units`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ memberships: memberships.map(id => ({ unitId: id, isDefault: id === defaultUnit })) })
      });
      setNotice('Vínculos institucionais atualizados.');
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : 'Falha ao atualizar os vínculos.'); }
    finally { setSaving(false); }
  }

  return <div className="space-y-5">
    <PageHeader
      title={mode === 'units' ? 'Unidades institucionais' : 'Acesso por unidade'}
      description={mode === 'units'
        ? 'Cadastro centralizado das unidades que delimitam o contexto operacional e clínico.'
        : 'Vincule cada conta às unidades autorizadas e defina seu contexto padrão.'}
    />
    {error && <div role="alert" className="rounded-lg border p-3 text-sm" style={{ borderColor: 'var(--border)' }}>{error}</div>}
    {notice && <div role="status" className="rounded-lg border p-3 text-sm" style={{ borderColor: 'var(--border)' }}>{notice}</div>}

    {mode === 'units' ? <>
      <Card className="p-4">
        <form onSubmit={createUnit} className="grid gap-3 md:grid-cols-2">
          <Input value={unitId} onChange={event => setUnitId(event.target.value)} placeholder="Identificador único (ex.: CNES ou código interno)" required />
          <Input value={name} onChange={event => setName(event.target.value)} placeholder="Nome da unidade" required />
          <Input value={cnes} onChange={event => setCnes(event.target.value)} placeholder="CNES (opcional, 7 dígitos)" maxLength={7} />
          <Input value={municipality} onChange={event => setMunicipality(event.target.value)} placeholder="Município" />
          <div className="md:col-span-2"><Button type="submit" disabled={saving}><Plus size={16}/> Cadastrar unidade</Button></div>
        </form>
      </Card>
      <Card className="overflow-hidden">
        <div className="flex items-center justify-between border-b p-4" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center gap-2 font-semibold"><Building2 size={17}/> Unidades cadastradas</div>
          <Button variant="secondary" onClick={() => void load()} disabled={loading}><RefreshCw size={15}/> Atualizar</Button>
        </div>
        {loading ? <p className="p-5 text-sm muted">Carregando unidades…</p> : units.length === 0 ? <p className="p-5 text-sm muted">Nenhuma unidade cadastrada.</p> :
          <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr>{['Identificador','Unidade','CNES','Município','Situação'].map(label => <th key={label} className="p-3 text-left">{label}</th>)}</tr></thead><tbody>{units.map(unit => <tr key={unit.unit_id} className="border-t" style={{ borderColor: 'var(--border)' }}><td className="p-3">{unit.unit_id}</td><td className="p-3">{unit.name}</td><td className="p-3">{unit.cnes || '—'}</td><td className="p-3">{unit.municipality || '—'}</td><td className="p-3">{unit.active ? 'Ativa' : 'Inativa'}</td></tr>)}</tbody></table></div>}
      </Card>
    </> : <>
      <Card className="p-4 space-y-4">
        <label className="block space-y-1 text-sm"><span className="font-medium">Conta de usuário</span>
          <select className="field w-full" value={selectedUser} onChange={event => setSelectedUser(event.target.value)}>
            <option value="">Selecione uma conta</option>
            {users.map(user => <option key={user.id} value={user.id}>{user.name || user.username} · {user.role || 'sem perfil'}</option>)}
          </select>
        </label>
        {selectedUserData && <div className="text-xs muted">Conta: {selectedUserData.username} · Unidade padrão atual: {selectedUserData.unit || 'não definida'}</div>}
        {selectedUser && <div className="space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold"><ShieldCheck size={16}/> Unidades autorizadas</div>
          {units.map(unit => <label key={unit.unit_id} className="flex items-center gap-3 rounded-lg border p-3 text-sm" style={{ borderColor: 'var(--border)' }}>
            <input type="checkbox" checked={memberships.includes(unit.unit_id)} onChange={() => toggleMembership(unit.unit_id)} />
            <span className="min-w-0 flex-1"><strong>{unit.name}</strong><small className="block muted">{unit.unit_id}{unit.cnes ? ` · CNES ${unit.cnes}` : ''}</small></span>
            {memberships.includes(unit.unit_id) && <input aria-label={`Definir ${unit.name} como padrão`} type="radio" name="default-unit" checked={defaultUnit === unit.unit_id} onChange={() => setDefaultUnit(unit.unit_id)} />}
          </label>)}
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs muted">A unidade padrão será selecionada automaticamente no próximo acesso.</span>
            <Button onClick={() => void saveMemberships()} disabled={saving || !memberships.length || !defaultUnit}><Save size={16}/> Salvar vínculos</Button>
          </div>
        </div>}
      </Card>
      <Card className="p-4 text-sm muted"><Users size={16} className="inline mr-2"/>Cada conta só acessa registros das unidades explicitamente vinculadas. A troca de unidade ativa não amplia as permissões do perfil.</Card>
    </>}
  </div>;
}
