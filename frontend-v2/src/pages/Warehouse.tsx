import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, AlertTriangle, Box, Boxes, CheckCircle2, PackagePlus, Plus, RefreshCw, Search, X } from 'lucide-react';
import { Badge, Button, Card, Input, PageHeader } from '../components/ui';
import { canAccessPermission } from '../access';

// Página do Almoxarifado (TCC): materiais gerais não-medicamentosos de
// uma unidade (luvas, seringas, gazes, álcool 70%, EPIs, limpeza e
// escritório). Medicamentos continuam na farmácia clínica, com
// dispensação versionada — aqui não há dado clínico nem de paciente.
//
// Endpoints usados (mesmo padrão das outras páginas: fetch relativo,
// mesma origem, sessão por cookie — sem token em JS):
// - GET /api/v1/warehouse-items (warehouse.read): lista com saldo, lotes
//   e validade; filtros q, category, critical, expired.
// - POST /api/v1/warehouse-items (warehouse.write): cadastro de item.
// - GET /api/v1/warehouse-items/:id (warehouse.read): item com lotes e
//   últimas 50 movimentações.
// - POST /api/v1/warehouse-lots (warehouse.write): cria lote com estoque
//   inicial (registra uma entrada).
// - GET /api/v1/warehouse-lots (warehouse.read): lotes; filtros itemId,
//   expired, expiringDays.
// - GET /api/v1/warehouse-movements (warehouse.read): histórico
//   append-only; filtros itemId, lotId, type.
// - POST /api/v1/warehouse-movements (warehouse.write): entrada
//   (receipt), saída (issue, baixa FEFO automática — não informe lotId),
//   perda (loss) e ajuste (adjustment, com direction).
// - GET /api/v1/warehouse-summary (warehouse.read): totais, itens
//   críticos, lotes vencidos e a vencer em 30 dias.
// Sem unidade ativa o servidor responde 409 UNIT_CONTEXT_REQUIRED e sem
// banco 503 CLINICAL_PLATFORM_SCHEMA_UNAVAILABLE; a mensagem do servidor
// é exibida sem fallback silencioso. Somente dados da API — nenhum dado
// sintético é inventado nesta tela.

type WarehouseItem = {
  id: number;
  name: string;
  category: string;
  unitOfMeasure: string;
  minimumQuantity: number;
  active: boolean;
  balance: number;
  lotsCount: number;
  expiredQuantity: number;
  nearestExpiry: string | null;
};

type WarehouseLot = {
  id: number;
  itemId: number;
  itemName: string | null;
  batchNumber: string;
  manufacturer: string | null;
  expiresOn: string | null;
  quantityAvailable: number;
  expired: boolean;
};

type WarehouseMovement = {
  id: number;
  lotId: number;
  itemId: number;
  itemName: string | null;
  batchNumber: string | null;
  movementType: string;
  quantity: number;
  delta: number;
  reason: string;
  createdBy: string;
  createdByRole: string;
  createdAt: string | null;
};

type WarehouseSummary = {
  totals: { items: number; lots: number; balance: number; criticalItems: number; expiredLots: number };
  criticalItems: WarehouseItem[];
  expiredLots: WarehouseLot[];
  expiringSoon: WarehouseLot[];
};

type ItemListResponse = { items?: WarehouseItem[] };
type ItemDetailResponse = { item?: WarehouseItem; lots?: WarehouseLot[]; movements?: WarehouseMovement[] };

const CATEGORIES: Array<{ key: string; label: string }> = [
  { key: 'material_medico', label: 'Material médico' },
  { key: 'epi', label: 'EPI' },
  { key: 'limpeza', label: 'Limpeza' },
  { key: 'higiene', label: 'Higiene' },
  { key: 'escritorio', label: 'Escritório' },
  { key: 'manutencao', label: 'Manutenção' },
  { key: 'outros', label: 'Outros' },
];

const UNITS_OF_MEASURE: Array<{ key: string; label: string }> = [
  { key: 'unidade', label: 'Unidade' },
  { key: 'caixa', label: 'Caixa' },
  { key: 'pacote', label: 'Pacote' },
  { key: 'litro', label: 'Litro' },
  { key: 'kg', label: 'kg' },
  { key: 'metro', label: 'Metro' },
  { key: 'rolo', label: 'Rolo' },
  { key: 'frasco', label: 'Frasco' },
];

const MOVEMENT_TYPES: Array<{ key: string; label: string }> = [
  { key: 'receipt', label: 'Entrada' },
  { key: 'issue', label: 'Saída (FEFO)' },
  { key: 'loss', label: 'Perda' },
  { key: 'adjustment', label: 'Ajuste' },
];

function categoryLabel(category: string): string {
  return CATEGORIES.find((entry) => entry.key === category)?.label || category || '—';
}

function movementLabel(type: string): string {
  return MOVEMENT_TYPES.find((entry) => entry.key === type)?.label || type || '—';
}

function normalizeItem(raw: Partial<WarehouseItem> & Record<string, unknown>): WarehouseItem {
  return {
    id: Number(raw.id ?? 0),
    name: String(raw.name ?? 'Item'),
    category: String(raw.category ?? ''),
    unitOfMeasure: String(raw.unitOfMeasure ?? raw.unit_of_measure ?? ''),
    minimumQuantity: Number(raw.minimumQuantity ?? raw.minimum_quantity ?? 0),
    active: Boolean(raw.active ?? true),
    balance: Number(raw.balance ?? 0),
    lotsCount: Number(raw.lotsCount ?? raw.lots_count ?? 0),
    expiredQuantity: Number(raw.expiredQuantity ?? raw.expired_quantity ?? 0),
    nearestExpiry: raw.nearestExpiry === undefined
      ? (typeof raw.nearest_expiry === 'string' ? raw.nearest_expiry : null)
      : (typeof raw.nearestExpiry === 'string' ? raw.nearestExpiry : null),
  };
}

function normalizeLot(raw: Partial<WarehouseLot> & Record<string, unknown>): WarehouseLot {
  const expiresOn = typeof raw.expiresOn === 'string'
    ? raw.expiresOn
    : (typeof raw.expires_on === 'string' ? raw.expires_on : null);
  return {
    id: Number(raw.id ?? 0),
    itemId: Number(raw.itemId ?? raw.item_id ?? 0),
    itemName: typeof raw.itemName === 'string' ? raw.itemName : (typeof raw.item_name === 'string' ? raw.item_name : null),
    batchNumber: String(raw.batchNumber ?? raw.batch_number ?? '—'),
    manufacturer: typeof raw.manufacturer === 'string' ? raw.manufacturer : null,
    expiresOn,
    quantityAvailable: Number(raw.quantityAvailable ?? raw.quantity_available ?? 0),
    expired: Boolean(raw.expired ?? (expiresOn ? expiresOn < new Date().toISOString().slice(0, 10) : false)),
  };
}

function normalizeMovement(raw: Partial<WarehouseMovement> & Record<string, unknown>): WarehouseMovement {
  return {
    id: Number(raw.id ?? 0),
    lotId: Number(raw.lotId ?? raw.lot_id ?? 0),
    itemId: Number(raw.itemId ?? raw.item_id ?? 0),
    itemName: typeof raw.itemName === 'string' ? raw.itemName : (typeof raw.item_name === 'string' ? raw.item_name : null),
    batchNumber: typeof raw.batchNumber === 'string' ? raw.batchNumber : (typeof raw.batch_number === 'string' ? raw.batch_number : null),
    movementType: String(raw.movementType ?? raw.movement_type ?? ''),
    quantity: Number(raw.quantity ?? 0),
    delta: Number(raw.delta ?? 0),
    reason: String(raw.reason ?? ''),
    createdBy: String(raw.createdBy ?? raw.created_by ?? ''),
    createdByRole: String(raw.createdByRole ?? raw.created_by_role ?? ''),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : (typeof raw.created_at === 'string' ? raw.created_at : null),
  };
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set('Accept', 'application/json');
  if (init?.body) headers.set('Content-Type', 'application/json');
  const response = await fetch(url, { credentials: 'include', ...init, headers });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(String(body.erro || body.error || `Falha na operação (HTTP ${response.status}).`));
  return body as T;
}

function ErrorNotice({ message }: { message: string }) {
  return message ? <div role="alert" className="mb-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200"><AlertCircle size={17} /><span>{message}</span></div> : null;
}

function SuccessNotice({ message }: { message: string }) {
  return message ? <div role="status" className="mb-4 flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-100"><CheckCircle2 size={17} />{message}</div> : null;
}

const labelClass = 'grid gap-1 text-xs font-semibold muted';

type ItemFormState = { name: string; category: string; unitOfMeasure: string; minimumQuantity: string };
const EMPTY_ITEM_FORM: ItemFormState = { name: '', category: 'material_medico', unitOfMeasure: 'unidade', minimumQuantity: '0' };

type LotFormState = { batchNumber: string; manufacturer: string; expiresOn: string; quantity: string; reason: string };
const EMPTY_LOT_FORM: LotFormState = { batchNumber: '', manufacturer: '', expiresOn: '', quantity: '', reason: '' };

type MovementFormState = { movementType: string; quantity: string; reason: string; lotId: string; batchNumber: string; expiresOn: string; manufacturer: string; direction: string };
const EMPTY_MOVEMENT_FORM: MovementFormState = { movementType: 'receipt', quantity: '', reason: '', lotId: '', batchNumber: '', expiresOn: '', manufacturer: '', direction: 'increase' };

export function WarehousePage() {
  const canWrite = canAccessPermission('warehouse.write');

  const [items, setItems] = useState<WarehouseItem[]>([]);
  const [summary, setSummary] = useState<WarehouseSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [onlyCritical, setOnlyCritical] = useState(false);
  const [onlyExpired, setOnlyExpired] = useState(false);
  const [selectedId, setSelectedId] = useState(0);
  const [detail, setDetail] = useState<ItemDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');

  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState<ItemFormState>(EMPTY_ITEM_FORM);
  const [saving, setSaving] = useState(false);

  const [lotForm, setLotForm] = useState<LotFormState>(EMPTY_LOT_FORM);
  const [movementForm, setMovementForm] = useState<MovementFormState>(EMPTY_MOVEMENT_FORM);
  const [movementSaving, setMovementSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (query.trim()) params.set('q', query.trim());
      if (categoryFilter) params.set('category', categoryFilter);
      if (onlyCritical) params.set('critical', 'true');
      if (onlyExpired) params.set('expired', 'true');
      const suffix = params.toString() ? `?${params.toString()}` : '';
      const [itemsBody, summaryBody] = await Promise.all([
        api<ItemListResponse>(`/api/v1/warehouse-items${suffix}`),
        api<WarehouseSummary>('/api/v1/warehouse-summary'),
      ]);
      setItems((itemsBody.items || []).map(normalizeItem));
      setSummary({
        totals: summaryBody.totals,
        criticalItems: (summaryBody.criticalItems || []).map(normalizeItem),
        expiredLots: (summaryBody.expiredLots || []).map(normalizeLot),
        expiringSoon: (summaryBody.expiringSoon || []).map(normalizeLot),
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível carregar o almoxarifado.');
    } finally {
      setLoading(false);
    }
  }, [query, categoryFilter, onlyCritical, onlyExpired]);

  useEffect(() => { void load(); }, [load]);

  const selected = useMemo(() => items.find((item) => item.id === selectedId) || null, [items, selectedId]);

  const loadDetail = useCallback(async (itemId: number) => {
    setDetailLoading(true);
    setDetailError('');
    try {
      const body = await api<ItemDetailResponse>(`/api/v1/warehouse-items/${itemId}`);
      setDetail({
        item: body.item ? normalizeItem(body.item) : undefined,
        lots: (body.lots || []).map(normalizeLot),
        movements: (body.movements || []).map(normalizeMovement),
      });
    } catch (e) {
      setDetailError(e instanceof Error ? e.message : 'Não foi possível carregar o detalhe do item.');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    setDetail(null);
    setDetailError('');
    setLotForm(EMPTY_LOT_FORM);
    setMovementForm(EMPTY_MOVEMENT_FORM);
    if (!selectedId) return;
    void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  async function refreshAll() {
    await load();
    if (selectedId) await loadDetail(selectedId);
  }

  async function submitCreate(e: FormEvent) {
    e.preventDefault();
    const minimumQuantity = Number(createForm.minimumQuantity);
    if (createForm.name.trim().length < 2 || Number.isNaN(minimumQuantity) || minimumQuantity < 0) {
      setError('Informe um nome com ao menos 2 caracteres e uma quantidade mínima maior ou igual a 0.');
      return;
    }
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const body = await api<{ item?: WarehouseItem }>('/api/v1/warehouse-items', {
        method: 'POST',
        body: JSON.stringify({
          name: createForm.name.trim(),
          category: createForm.category,
          unitOfMeasure: createForm.unitOfMeasure,
          minimumQuantity,
        }),
      });
      setCreateForm(EMPTY_ITEM_FORM);
      setShowCreate(false);
      setNotice('Item cadastrado no almoxarifado.');
      await load();
      if (body.item) setSelectedId(Number(body.item.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível cadastrar o item.');
    } finally {
      setSaving(false);
    }
  }

  async function submitLot(e: FormEvent) {
    e.preventDefault();
    if (!selected) return;
    const quantity = Number(lotForm.quantity);
    if (!lotForm.batchNumber.trim() || Number.isNaN(quantity) || quantity <= 0 || lotForm.reason.trim().length < 3) {
      setError('Para criar um lote, informe o número do lote, uma quantidade maior que 0 e um motivo com ao menos 3 caracteres.');
      return;
    }
    setMovementSaving(true);
    setError('');
    setNotice('');
    try {
      await api('/api/v1/warehouse-lots', {
        method: 'POST',
        body: JSON.stringify({
          itemId: selected.id,
          batchNumber: lotForm.batchNumber.trim(),
          ...(lotForm.manufacturer.trim() ? { manufacturer: lotForm.manufacturer.trim() } : {}),
          ...(lotForm.expiresOn ? { expiresOn: lotForm.expiresOn } : {}),
          quantity,
          reason: lotForm.reason.trim(),
        }),
      });
      setLotForm(EMPTY_LOT_FORM);
      setNotice(`Lote ${lotForm.batchNumber.trim()} criado com entrada de ${quantity} ${selected.unitOfMeasure}(s).`);
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível criar o lote.');
    } finally {
      setMovementSaving(false);
    }
  }

  async function submitMovement(e: FormEvent) {
    e.preventDefault();
    if (!selected) return;
    const quantity = Number(movementForm.quantity);
    const type = movementForm.movementType;
    if (Number.isNaN(quantity) || quantity <= 0 || movementForm.reason.trim().length < 3) {
      setError('Informe uma quantidade maior que 0 e um motivo com ao menos 3 caracteres.');
      return;
    }
    if ((type === 'loss' || type === 'adjustment') && !movementForm.lotId) {
      setError('Perda e ajuste exigem a escolha de um lote.');
      return;
    }
    if (type === 'receipt' && !movementForm.lotId && !movementForm.batchNumber.trim()) {
      setError('Entrada sem lote existente exige o número do lote novo.');
      return;
    }
    setMovementSaving(true);
    setError('');
    setNotice('');
    try {
      const payload: Record<string, string | number> = {
        itemId: selected.id,
        movementType: type,
        quantity,
        reason: movementForm.reason.trim(),
      };
      if (movementForm.lotId) payload.lotId = Number(movementForm.lotId);
      if (type === 'receipt' && !movementForm.lotId) {
        payload.batchNumber = movementForm.batchNumber.trim();
        if (movementForm.expiresOn) payload.expiresOn = movementForm.expiresOn;
        if (movementForm.manufacturer.trim()) payload.manufacturer = movementForm.manufacturer.trim();
      }
      if (type === 'adjustment') payload.direction = movementForm.direction;
      const body = await api<{ allocations?: Array<{ lotId: number; batchNumber: string; quantity: number }>; balance?: number }>('/api/v1/warehouse-movements', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setMovementForm(EMPTY_MOVEMENT_FORM);
      const fefo = type === 'issue' && body.allocations?.length
        ? ` Baixa FEFO: ${body.allocations.map((entry) => `${entry.quantity} do lote ${entry.batchNumber}`).join(', ')}.`
        : '';
      setNotice(`${movementLabel(type)} registrada.${fefo} Saldo atual: ${body.balance ?? selected.balance}.`);
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível registrar a movimentação.');
    } finally {
      setMovementSaving(false);
    }
  }

  const totals = summary?.totals;
  const detailLots = detail?.lots || [];
  const detailMovements = detail?.movements || [];

  return <>
    <PageHeader
      title="Almoxarifado"
      description="Estoque de materiais gerais da unidade — cadastro de itens, lotes com validade, entradas e saídas com baixa FEFO, itens críticos e vencidos."
      actions={<>
        {canWrite && <Button onClick={() => { setShowCreate((value) => !value); setError(''); setNotice(''); }}><Plus size={15} /> Novo item</Button>}
        <Button variant="secondary" onClick={() => void refreshAll()} loading={loading}><RefreshCw size={15} /> Atualizar</Button>
      </>}
    />
    <ErrorNotice message={error} />
    <SuccessNotice message={notice} />

    {totals && <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
      <Card className="p-4"><p className="text-xs font-semibold muted">Itens cadastrados</p><p className="mt-1 text-2xl font-bold">{totals.items}</p></Card>
      <Card className="p-4"><p className="text-xs font-semibold muted">Saldo total</p><p className="mt-1 text-2xl font-bold">{totals.balance}</p></Card>
      <Card className="p-4"><p className="text-xs font-semibold muted">Itens críticos</p><p className="mt-1 text-2xl font-bold">{totals.criticalItems}</p>{totals.criticalItems > 0 && <Badge tone="warning">Abaixo do mínimo</Badge>}</Card>
      <Card className="p-4"><p className="text-xs font-semibold muted">Lotes vencidos</p><p className="mt-1 text-2xl font-bold">{totals.expiredLots}</p>{totals.expiredLots > 0 && <Badge tone="danger">Não utilizar</Badge>}</Card>
      <Card className="p-4"><p className="text-xs font-semibold muted">A vencer em 30 dias</p><p className="mt-1 text-2xl font-bold">{summary?.expiringSoon.length ?? 0}</p></Card>
    </div>}

    {showCreate && canWrite && <Card className="mb-4 p-4">
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2"><Box size={18} /><h2 className="text-sm font-bold">Novo item</h2></div>
        <button type="button" aria-label="Fechar cadastro" onClick={() => setShowCreate(false)}><X size={17} /></button>
      </div>
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={submitCreate}>
        <label className={labelClass}>Nome do item *
          <Input required maxLength={200} value={createForm.name} onChange={(e) => setCreateForm((v) => ({ ...v, name: e.target.value }))} placeholder="Ex.: Luva de procedimento" />
        </label>
        <label className={labelClass}>Categoria *
          <select className="field" value={createForm.category} onChange={(e) => setCreateForm((v) => ({ ...v, category: e.target.value }))}>
            {CATEGORIES.map((entry) => <option key={entry.key} value={entry.key}>{entry.label}</option>)}
          </select>
        </label>
        <label className={labelClass}>Unidade de medida *
          <select className="field" value={createForm.unitOfMeasure} onChange={(e) => setCreateForm((v) => ({ ...v, unitOfMeasure: e.target.value }))}>
            {UNITS_OF_MEASURE.map((entry) => <option key={entry.key} value={entry.key}>{entry.label}</option>)}
          </select>
        </label>
        <label className={labelClass}>Quantidade mínima *
          <Input required type="number" min={0} step="any" value={createForm.minimumQuantity} onChange={(e) => setCreateForm((v) => ({ ...v, minimumQuantity: e.target.value }))} />
        </label>
        <div className="sm:col-span-2"><Button type="submit" loading={saving}>Cadastrar item</Button></div>
      </form>
      <p className="mt-3 text-xs muted">O nome do item é único por unidade. Use somente dados sintéticos neste ambiente demonstrativo.</p>
    </Card>}

    <Card className="mb-4 p-4">
      <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); void load(); }}>
        <label className={`${labelClass} min-w-52 flex-1`}>Buscar item
          <span className="relative block">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 muted" />
            <Input className="pl-9" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Nome do item" aria-label="Buscar item por nome" />
          </span>
        </label>
        <label className={labelClass}>Categoria
          <select className="field" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
            <option value="">Todas</option>
            {CATEGORIES.map((entry) => <option key={entry.key} value={entry.key}>{entry.label}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2 text-xs font-semibold muted"><input type="checkbox" checked={onlyCritical} onChange={(e) => setOnlyCritical(e.target.checked)} /> Somente críticos</label>
        <label className="flex items-center gap-2 text-xs font-semibold muted"><input type="checkbox" checked={onlyExpired} onChange={(e) => setOnlyExpired(e.target.checked)} /> Com lote vencido</label>
        <Button type="submit" loading={loading}>Buscar</Button>
      </form>
    </Card>

    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
      <Card>
        <div className="border-b p-4" style={{ borderColor: 'var(--border)' }}>
          <h2 className="text-sm font-bold">Itens do almoxarifado</h2>
          <p className="mt-1 text-xs muted">{loading ? 'Carregando itens…' : `${items.length} itens`}</p>
        </div>
        <div className="table-wrap"><table className="clinical-table"><thead><tr><th>Item</th><th>Categoria</th><th>Saldo</th><th>Mínimo</th><th>Status</th><th>Ações</th></tr></thead><tbody>
          {items.map((item) => {
            const critical = item.balance < item.minimumQuantity;
            const expired = item.expiredQuantity > 0;
            return <tr key={item.id}>
              <td>{item.name}<div className="text-xs muted">{item.lotsCount} lote(s) · validade mais próxima {item.nearestExpiry || '—'}</div></td>
              <td>{categoryLabel(item.category)}</td>
              <td>{item.balance} {item.unitOfMeasure}</td>
              <td>{item.minimumQuantity}</td>
              <td>{expired ? <Badge tone="danger">Vencido</Badge> : critical ? <Badge tone="warning">Crítico</Badge> : <Badge tone="success">OK</Badge>}</td>
              <td><Button variant="secondary" onClick={() => { setSelectedId(item.id); setError(''); setNotice(''); }}>Abrir</Button></td>
            </tr>;
          })}
          {!loading && items.length === 0 && <tr><td colSpan={6} className="p-6 text-center muted">Nenhum item encontrado. Cadastre o primeiro item para começar o estoque.</td></tr>}
          {loading && <tr><td colSpan={6} className="p-6 text-center muted">Carregando itens…</td></tr>}
        </tbody></table></div>
      </Card>

      <Card className="p-4">
        {!selected && <>
          <div className="mb-4 flex items-center gap-2"><Boxes size={18} /><h2 className="text-sm font-bold">Detalhe do item</h2></div>
          <p className="text-sm muted">Selecione um item na lista para ver lotes, validade e movimentações, e registrar entradas e saídas.</p>
        </>}
        {selected && <>
          <div className="mb-4 flex items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold">{selected.name}</h2>
              <p className="mt-1 text-xs muted">{categoryLabel(selected.category)} · saldo {selected.balance} {selected.unitOfMeasure} · mínimo {selected.minimumQuantity}</p>
            </div>
            <button type="button" aria-label="Fechar detalhe" onClick={() => setSelectedId(0)}><X size={17} /></button>
          </div>
          {detailLoading && <p className="text-sm muted">Carregando detalhe…</p>}
          {detailError && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{detailError}</p>}
          {!detailLoading && !detailError && <>
            <h3 className="mb-2 text-sm font-bold">Lotes</h3>
            {detailLots.length === 0 && <p className="mb-4 text-sm muted">Sem lotes. Crie um lote para dar a primeira entrada.</p>}
            {detailLots.length > 0 && <div className="mb-4 space-y-1">{detailLots.map((lot) => (
              <div key={lot.id} className="flex flex-wrap items-center justify-between gap-2 border-b py-2 text-sm" style={{ borderColor: 'var(--border)' }}>
                <span>Lote {lot.batchNumber}{lot.manufacturer ? ` · ${lot.manufacturer}` : ''} · validade {lot.expiresOn || '—'}</span>
                <span>{lot.quantityAvailable} {selected.unitOfMeasure} {lot.expired ? <Badge tone="danger">Vencido</Badge> : <Badge tone="success">Válido</Badge>}</span>
              </div>
            ))}</div>}

            {canWrite && <>
              <h3 className="mb-2 flex items-center gap-2 text-sm font-bold"><PackagePlus size={15} /> Novo lote (entrada inicial)</h3>
              <form className="mb-5 grid gap-3 sm:grid-cols-2" onSubmit={submitLot}>
                <label className={labelClass}>Número do lote *
                  <Input required maxLength={120} value={lotForm.batchNumber} onChange={(e) => setLotForm((v) => ({ ...v, batchNumber: e.target.value }))} placeholder="Ex.: L2026-001" />
                </label>
                <label className={labelClass}>Fabricante
                  <Input maxLength={200} value={lotForm.manufacturer} onChange={(e) => setLotForm((v) => ({ ...v, manufacturer: e.target.value }))} placeholder="Opcional" />
                </label>
                <label className={labelClass}>Validade
                  <Input type="date" value={lotForm.expiresOn} onChange={(e) => setLotForm((v) => ({ ...v, expiresOn: e.target.value }))} />
                </label>
                <label className={labelClass}>Quantidade inicial *
                  <Input required type="number" min={0} step="any" value={lotForm.quantity} onChange={(e) => setLotForm((v) => ({ ...v, quantity: e.target.value }))} placeholder="Ex.: 100" />
                </label>
                <label className={`${labelClass} sm:col-span-2`}>Motivo *
                  <Input required maxLength={2000} value={lotForm.reason} onChange={(e) => setLotForm((v) => ({ ...v, reason: e.target.value }))} placeholder="Ex.: Entrada inicial do lote" />
                </label>
                <div className="sm:col-span-2"><Button type="submit" loading={movementSaving}>Criar lote</Button></div>
              </form>

              <h3 className="mb-2 text-sm font-bold">Movimentação</h3>
              <form className="grid gap-3 sm:grid-cols-2" onSubmit={submitMovement}>
                <label className={labelClass}>Tipo *
                  <select className="field" value={movementForm.movementType} onChange={(e) => setMovementForm((v) => ({ ...v, movementType: e.target.value, lotId: '' }))}>
                    {MOVEMENT_TYPES.map((entry) => <option key={entry.key} value={entry.key}>{entry.label}</option>)}
                  </select>
                </label>
                <label className={labelClass}>Quantidade *
                  <Input required type="number" min={0} step="any" value={movementForm.quantity} onChange={(e) => setMovementForm((v) => ({ ...v, quantity: e.target.value }))} placeholder="Ex.: 10" />
                </label>
                {(movementForm.movementType === 'loss' || movementForm.movementType === 'adjustment') && <label className={labelClass}>Lote *
                  <select className="field" value={movementForm.lotId} onChange={(e) => setMovementForm((v) => ({ ...v, lotId: e.target.value }))}>
                    <option value="">Selecione o lote</option>
                    {detailLots.map((lot) => <option key={lot.id} value={lot.id}>{lot.batchNumber} — {lot.quantityAvailable} {selected.unitOfMeasure}</option>)}
                  </select>
                </label>}
                {movementForm.movementType === 'adjustment' && <label className={labelClass}>Direção *
                  <select className="field" value={movementForm.direction} onChange={(e) => setMovementForm((v) => ({ ...v, direction: e.target.value }))}>
                    <option value="increase">Aumentar saldo</option>
                    <option value="decrease">Diminuir saldo</option>
                  </select>
                </label>}
                {movementForm.movementType === 'receipt' && <>
                  <label className={labelClass}>Lote existente (opcional)
                    <select className="field" value={movementForm.lotId} onChange={(e) => setMovementForm((v) => ({ ...v, lotId: e.target.value }))}>
                      <option value="">Novo lote</option>
                      {detailLots.map((lot) => <option key={lot.id} value={lot.id}>{lot.batchNumber} — {lot.quantityAvailable} {selected.unitOfMeasure}</option>)}
                    </select>
                  </label>
                  {!movementForm.lotId && <label className={labelClass}>Número do lote novo *
                    <Input required maxLength={120} value={movementForm.batchNumber} onChange={(e) => setMovementForm((v) => ({ ...v, batchNumber: e.target.value }))} placeholder="Ex.: L2026-002" />
                  </label>}
                  {!movementForm.lotId && <label className={labelClass}>Validade do lote novo
                    <Input type="date" value={movementForm.expiresOn} onChange={(e) => setMovementForm((v) => ({ ...v, expiresOn: e.target.value }))} />
                  </label>}
                  {!movementForm.lotId && <label className={labelClass}>Fabricante
                    <Input maxLength={200} value={movementForm.manufacturer} onChange={(e) => setMovementForm((v) => ({ ...v, manufacturer: e.target.value }))} placeholder="Opcional" />
                  </label>}
                </>}
                {movementForm.movementType === 'issue' && <p className="text-xs muted sm:col-span-2">A saída consome primeiro os lotes de validade mais próxima (FEFO), sem usar lotes vencidos. Sem estoque válido suficiente, nada é baixado.</p>}
                <label className={`${labelClass} sm:col-span-2`}>Motivo *
                  <Input required maxLength={2000} value={movementForm.reason} onChange={(e) => setMovementForm((v) => ({ ...v, reason: e.target.value }))} placeholder="Ex.: Consumo da unidade, contagem, avaria" />
                </label>
                <div className="sm:col-span-2"><Button type="submit" loading={movementSaving}>Registrar movimentação</Button></div>
              </form>
            </>}
            {!canWrite && <p className="mt-3 text-sm muted">Seu perfil só consulta o almoxarifado. Movimentações exigem a permissão warehouse.write (admin, almoxarife ou farmácia).</p>}

            <h3 className="mb-2 mt-5 text-sm font-bold">Últimas movimentações</h3>
            {detailMovements.length === 0 && <p className="text-sm muted">Sem movimentações registradas para este item.</p>}
            {detailMovements.length > 0 && <div className="space-y-1">{detailMovements.map((movement) => (
              <div key={movement.id} className="border-b py-2 text-sm" style={{ borderColor: 'var(--border)' }}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span><Badge tone={movement.movementType === 'issue' || movement.movementType === 'loss' ? 'warning' : 'info'}>{movementLabel(movement.movementType)}</Badge> {movement.delta > 0 ? '+' : ''}{movement.delta} {selected.unitOfMeasure}</span>
                  <span className="text-xs muted">{movement.createdAt ? movement.createdAt.slice(0, 10) : '—'} · {movement.createdBy}</span>
                </div>
                <p className="mt-1 text-xs muted">Lote {movement.batchNumber || '—'} — {movement.reason}</p>
              </div>
            ))}</div>}
          </>}
        </>}
      </Card>
    </div>

    {summary && (summary.criticalItems.length > 0 || summary.expiredLots.length > 0 || summary.expiringSoon.length > 0) && <div className="mt-4 grid gap-4 xl:grid-cols-3">
      {summary.criticalItems.length > 0 && <Card className="p-4">
        <h2 className="mb-2 flex items-center gap-2 text-sm font-bold"><AlertTriangle size={15} /> Itens críticos</h2>
        {summary.criticalItems.map((item) => <p key={item.id} className="border-b py-2 text-sm" style={{ borderColor: 'var(--border)' }}>{item.name} — saldo {item.balance} de mínimo {item.minimumQuantity}</p>)}
      </Card>}
      {summary.expiredLots.length > 0 && <Card className="p-4">
        <h2 className="mb-2 flex items-center gap-2 text-sm font-bold"><AlertTriangle size={15} /> Lotes vencidos</h2>
        {summary.expiredLots.map((lot) => <p key={lot.id} className="border-b py-2 text-sm" style={{ borderColor: 'var(--border)' }}>{lot.itemName || 'Item'} — lote {lot.batchNumber} · validade {lot.expiresOn} · {lot.quantityAvailable} em estoque</p>)}
      </Card>}
      {summary.expiringSoon.length > 0 && <Card className="p-4">
        <h2 className="mb-2 text-sm font-bold">A vencer em 30 dias</h2>
        {summary.expiringSoon.map((lot) => <p key={lot.id} className="border-b py-2 text-sm" style={{ borderColor: 'var(--border)' }}>{lot.itemName || 'Item'} — lote {lot.batchNumber} · validade {lot.expiresOn} · {lot.quantityAvailable} em estoque</p>)}
      </Card>}
    </div>}

    <p className="mt-4 text-xs muted">O almoxarifado guarda materiais operacionais, sem dados de pacientes. Movimentações são registradas com motivo e responsável e não podem ser apagadas — a correção é feita com uma movimentação nova. Use somente dados sintéticos neste ambiente demonstrativo.</p>
  </>;
}
