import { useEffect, useMemo, useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { PERMISSION_BY_PATH, canAccessPermission } from '../access';
import {
  Activity, Bell, Boxes, CalendarDays, ChevronDown, ChevronLeft,
  ChevronRight, ClipboardCheck, ClipboardList, FileBarChart, FileText, HeartPulse,
  LayoutDashboard, LogOut, Menu, Moon, Pill, Search, Settings, ShieldCheck,
  Stethoscope, Sun, Users, X, BedDouble, Building2, UserCog, BellRing,
  PackageSearch, BrainCircuit
} from 'lucide-react';

type NavItem = [label: string, path: string, icon: LucideIcon];
type NavGroup = { label: string; items: NavItem[] };
type UnitOption = { unit_id: string; name: string; is_default?: boolean };

const nav: NavGroup[] = [
  { label: 'Visão geral', items: [
    ['Dashboard','/app/dashboard',LayoutDashboard],
    ['Painel gerencial','/app/dashboard-gerencial',Activity],
    ['Recepção','/app/recepcao',Users],
    ['Agenda médica','/app/agenda-medica',CalendarDays],
    ['Disponibilidade','/app/disponibilidade',CalendarDays],
  ]},
  { label: 'Fluxo do paciente', items: [
    ['Pacientes','/app/pacientes',Users],
    ['Triagem','/app/triagem',Activity],
    ['Fila e chamada','/app/fila-chamada',BellRing],
    ['Atendimento médico','/app/consultas',Stethoscope],
    ['Transferências','/app/transferencias',Building2],
    ['Mapa de leitos','/app/mapa-leitos',BedDouble],
    ['Internações','/app/internacoes',Building2],
    ['Alta hospitalar','/app/alta-hospitalar',ClipboardCheck],
  ]},
  { label: 'Assistência clínica', items: [
    ['Evolução médica','/app/evolucao-medica',Stethoscope],
    ['Evolução enfermagem','/app/evolucao-enfermagem',HeartPulse],
    ['Plano de cuidados','/app/plano-cuidados',ClipboardList],
    ['Sinais vitais','/app/sinais-vitais',Activity],
    ['Prescrição eletrônica','/app/prescricao-eletronica-avancada',Pill],
    ['Administração de medicamentos','/app/administracao-medicamentos',Pill],
    ['Protocolos clínicos','/app/protocolos-clinicos',ClipboardList],
    ['Alergias','/app/alergias',HeartPulse],
    ['Exames laboratoriais','/app/exames-laboratoriais',Activity],
    ['Imagem e laudos','/app/exames-imagem',FileText],
    ['Cardiologia','/app/cardiologia',HeartPulse],
    ['Resumo clínico com IA','/app/sentinela-ai',BrainCircuit],
    ['Plataforma clínica','/app/plataforma-clinica',ClipboardList],
  ]},
  { label: 'Farmácia e suprimentos', items: [
    ['Farmácia clínica','/app/farmacia-clinica',Pill],
    ['Almoxarifado','/app/almoxarifado',Boxes],
    ['Medicamentos controlados','/app/controlados',Pill],
    ['Movimentações','/app/movimentacao-estoque',Boxes],
    ['Validade e perdas','/app/validade-perdas',PackageSearch],
    ['Solicitações de compra','/app/solicitacao-compras',ClipboardList],
  ]},
  { label: 'Faturamento SUS', items: [
    ['AIH / BPA / APAC','/app/faturamento-sus',FileText],
    ['Produção SUS','/app/producao-sus',FileText],
    ['Dashboard faturamento','/app/faturamento-dashboard',Activity],
    ['Glosas','/app/glosas',FileText],
    ['Relatórios de produção','/app/relatorios-producao',FileBarChart],
  ]},
  { label: 'Gestão de pessoas', items: [
    ['Profissionais','/app/profissionais',Users],
    ['Escalas e plantões','/app/escalas',CalendarDays],
    ['Troca de plantão','/app/troca-plantao',CalendarDays],
    ['Frequência','/app/frequencia',ClipboardList],
  ]},
  { label: 'Qualidade e segurança', items: [
    ['Incidentes','/app/incidentes',ShieldCheck],
    ['Indicadores de qualidade','/app/indicadores-qualidade',Activity],
    ['CCIH','/app/ccih-infeccao',ShieldCheck],
    ['LGPD e consentimentos','/app/lgpd-consentimentos',ShieldCheck],
    ['Trilha de auditoria','/app/trilha-auditoria',ShieldCheck],
  ]},
  { label: 'Comunicação', items: [
    ['Notificações','/app/notificacoes',Bell],
    ['Comunicados internos','/app/comunicados',BellRing],
    ['Encaminhamentos','/app/encaminhamentos',Stethoscope],
    ['Portal paciente/família','/app/portal-paciente',Users],
  ]},
  { label: 'Administração', items: [
    ['Usuários','/app/gestao-usuarios',UserCog],
    ['Perfis e permissões','/app/gestao-perfis',ShieldCheck],
    ['Unidades e setores','/app/unidades-setores',Building2],
    ['Acesso por unidade','/app/acesso-unidade',ShieldCheck],
    ['Configurar protocolos','/app/configuracao-protocolos',Settings],
    ['Parâmetros por unidade','/app/parametros-unidade',Settings],
    ['Gestão de módulos','/app/modulos',Settings],
  ]},
];

export function AppShell() {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [permissionRevision, setPermissionRevision] = useState(0);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState('');
  const [unitOptions, setUnitOptions] = useState<UnitOption[]>([]);
  const [activeUnit, setActiveUnit] = useState('');
  const [openGroups, setOpenGroups] = useState<string[]>(['Visão geral','Fluxo do paciente','Assistência clínica','Qualidade e segurança']);
  const [dark, setDark] = useState(() => {
    const savedTheme = localStorage.getItem('sentinela-theme');
    return savedTheme ? savedTheme === 'dark' : document.documentElement.classList.contains('dark');
  });
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  useEffect(() => {
    let active = true;
    fetch('/me', { credentials: 'include', headers: { Accept: 'application/json' } })
      .then(async response => {
        if (!response.ok) {
          const payload = await response.json().catch(() => ({}));
          const error = new Error(String(payload.erro || 'Não foi possível validar a sessão.'));
          (error as Error & { status?: number }).status = response.status;
          throw error;
        }
        return response.json();
      })
      .then(async me => {
        if (!active) return;
        sessionStorage.setItem('sentinelaRole', String(me.role || me.tipo || ''));
        sessionStorage.setItem('sentinelaPermissions', JSON.stringify(Array.isArray(me.permissions) ? me.permissions : []));
        sessionStorage.setItem('sentinelaNome', String(me.nome || me.usuario || ''));
        const unitResponse = await fetch('/api/v1/units/available', { credentials: 'include', headers: { Accept: 'application/json' } }).catch(() => null);
        const unitPayload = unitResponse?.ok ? await unitResponse.json().catch(() => ({ items: [] })) : { items: [] };
        const availableUnits: UnitOption[] = Array.isArray(unitPayload.items) ? unitPayload.items : [];
        setUnitOptions(availableUnits);
        const selected = availableUnits.find(unit => unit.unit_id === String(me.unit || ''))
          || availableUnits.find(unit => unit.is_default)
          || (availableUnits.length === 1 ? availableUnits[0] : null);
        if (selected) {
          if (selected.unit_id !== String(me.unit || '')) {
            await fetch('/api/v1/units/active', {
              method: 'POST', credentials: 'include',
              headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
              body: JSON.stringify({ unitId: selected.unit_id })
            }).catch(() => null);
          }
          setActiveUnit(selected.unit_id);
          sessionStorage.setItem('sentinelaUnit', selected.unit_id);
        } else {
          setActiveUnit('');
          sessionStorage.removeItem('sentinelaUnit');
        }
        setPermissionRevision(value => value + 1);
        setAuthReady(true);
      })
      .catch(error => {
        if (!active) return;
        sessionStorage.removeItem('sentinelaPermissions');
        sessionStorage.removeItem('sentinelaRole');
        sessionStorage.removeItem('sentinelaNome');
        sessionStorage.removeItem('sentinelaUnit');
        const status = (error as Error & { status?: number })?.status;
        setAuthError(status === 503
          ? 'O serviço de autenticação ou permissões está indisponível. Tente novamente em instantes.'
          : '');
        setPermissionRevision(value => value + 1);
        setAuthReady(true);
      });
    return () => { active = false; };
  }, []);

  const navigate = useNavigate();
  const location = useLocation();
  const visibleGroups = useMemo(() => nav.map(group => ({
    ...group,
    items: group.items.filter(([label, path]) =>
      canAccessPermission(PERMISSION_BY_PATH[path]) &&
      (!query || label.toLowerCase().includes(query.toLowerCase()) || group.label.toLowerCase().includes(query.toLowerCase()))
    )
  })).filter(group => group.items.length), [query, permissionRevision]);

  function toggleDark() {
    const next = !dark;
    setDark(next);
    localStorage.setItem('sentinela-theme', next ? 'dark' : 'light');
  }

  async function changeUnit(unitId: string) {
    if (!unitId || unitId === activeUnit) return;
    try {
      const response = await fetch('/api/v1/units/active', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ unitId })
      });
      if (!response.ok) return;
      setActiveUnit(unitId);
      sessionStorage.setItem('sentinelaUnit', unitId);
      window.location.reload();
    } catch {
      // Mantém o contexto atual; a API continua validando o vínculo no servidor.
    }
  }

  async function logout() {
    setAuthError('');
    try {
      const response = await fetch('/logout', {
        method: 'POST',
        credentials: 'include',
        headers: { Accept: 'application/json' }
      });
      if (!response.ok) throw new Error('O servidor não confirmou o encerramento da sessão.');
      sessionStorage.removeItem('sentinelaPermissions');
      sessionStorage.removeItem('sentinelaRole');
      sessionStorage.removeItem('sentinelaNome');
      sessionStorage.removeItem('sentinelaUnit');
      navigate('/login', { replace: true });
    } catch {
      setAuthError('Não foi possível encerrar a sessão com segurança. Verifique a conexão e tente novamente.');
    }
  }

  const activeLabel = nav.flatMap(group => group.items).find(([, path]) => path === location.pathname)?.[0] ?? 'Área clínica';

  return <div className="sent-shell">
    {mobileOpen && <button aria-label="Fechar menu" className="sent-mobile-backdrop" onClick={() => setMobileOpen(false)} />}
    <aside className={`sent-sidebar ${collapsed ? 'is-collapsed' : ''} ${mobileOpen ? 'is-mobile-open' : ''}`}>
      <div className="sent-brand">
        <img src="/brand/sentinela-mark.svg" alt="" className="sent-brand-mark" />
        {!collapsed && <div className="min-w-0"><div className="sent-brand-name">SENTINELA</div><div className="sent-brand-caption">Plataforma assistencial</div></div>}
        <button className="sent-icon-button sent-mobile-close" aria-label="Fechar menu" onClick={() => setMobileOpen(false)}><X size={19}/></button>
      </div>
      <div className="sent-workspace">
        <span className="sent-workspace-dot" />
        {!collapsed && <div><strong>Ambiente clínico</strong><small>Unidade operacional</small></div>}
      </div>
      {!collapsed && <label className="sent-nav-search"><Search size={15}/><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Buscar módulo..." aria-label="Buscar módulo" />{query && <button onClick={() => setQuery('')} aria-label="Limpar busca"><X size={14}/></button>}</label>}
      <nav className="sent-navigation" aria-label="Navegação principal">
        {visibleGroups.map(group => {
          const expanded = !!query || openGroups.includes(group.label);
          return <section className="sent-nav-group" key={group.label}>
            {!collapsed && <button className="sent-nav-heading" onClick={() => setOpenGroups(current => expanded ? current.filter(item => item !== group.label) : [...current, group.label])} aria-expanded={expanded}>
              <span>{group.label}</span><ChevronDown size={14} className={expanded ? '' : '-rotate-90'}/>
            </button>}
            {(expanded || collapsed || query) && <div className="sent-nav-items">{group.items.map(([label, to, Icon]) =>
              <NavLink key={to} to={to} title={collapsed ? label : undefined} onClick={() => setMobileOpen(false)}
                className={({isActive}) => `sent-nav-link ${isActive ? 'is-active' : ''}`}>
                <Icon size={17} strokeWidth={1.8}/>{!collapsed && <span>{label}</span>}
              </NavLink>
            )}</div>}
          </section>;
        })}
        {query && visibleGroups.length === 0 && <p className="sent-empty-search">Nenhum módulo encontrado.</p>}
      </nav>
      <div className="sent-sidebar-footer">
        <button className="sent-footer-action sent-collapse-button" onClick={() => setCollapsed(!collapsed)} title={collapsed ? 'Expandir menu' : 'Recolher menu'}>
          {collapsed ? <ChevronRight size={17}/> : <><ChevronLeft size={17}/> Recolher menu</>}
        </button>
        <button className="sent-footer-action" onClick={() => void logout()}><LogOut size={17}/>{!collapsed && 'Sair do sistema'}</button>
      </div>
    </aside>

    <div className={`sent-main ${collapsed ? 'is-collapsed' : ''}`}>
      <header className="sent-topbar">
        <button className="sent-icon-button sent-mobile-menu" aria-label="Abrir menu" onClick={() => setMobileOpen(true)}><Menu size={21}/></button>
        <div className="sent-topbar-context"><span className="sent-context-kicker">SENTINELA / OPERAÇÕES</span><strong>{activeLabel}</strong></div>
        <div className="sent-topbar-actions">
          {unitOptions.length > 0 && <label className="flex min-w-0 items-center gap-1 rounded-lg border px-2 py-1 text-xs" style={{ borderColor: 'var(--border)' }} aria-label="Unidade de trabalho">
            <Building2 size={15}/>
            <select className="max-w-28 bg-transparent outline-none sm:max-w-40" aria-label="Selecionar unidade de trabalho" value={activeUnit} onChange={event => void changeUnit(event.target.value)}>
              {!activeUnit && <option value="">Selecionar unidade</option>}
              {unitOptions.map(unit => <option key={unit.unit_id} value={unit.unit_id}>{unit.name}</option>)}
            </select>
          </label>}
          {canAccessPermission(PERMISSION_BY_PATH['/app/notificacoes']) && <button className="sent-icon-button sent-notification" aria-label="Notificações" onClick={() => navigate('/app/notificacoes')}><Bell size={19}/><i/></button>}
          <button className="sent-icon-button" onClick={toggleDark} aria-label={dark ? 'Ativar tema claro' : 'Ativar tema escuro'}>{dark ? <Sun size={19}/> : <Moon size={19}/>}</button>
          <div className="sent-user-chip"><span className="sent-user-avatar">{(sessionStorage.getItem('sentinelaNome') || 'P').trim().charAt(0).toUpperCase()}</span><div><strong>{sessionStorage.getItem('sentinelaNome') || 'Profissional'}</strong><small>{(sessionStorage.getItem('sentinelaRole') || '').toLowerCase() === 'admin' ? 'Administrador' : 'Acesso profissional'}</small></div></div>
        </div>
      </header>
      <main className="sent-content"><div className="sent-breadcrumb"><span>Sentinela</span><ChevronRight size={13}/><span>Área clínica</span><ChevronRight size={13}/><strong>{activeLabel}</strong></div>{authError
          ? <div role="alert" className="rounded-lg border p-8 text-center text-sm" style={{borderColor:'var(--border)'}}>{authError}</div>
          : authReady ? <Outlet/> : <div className="rounded-lg border p-8 text-center text-sm muted" style={{borderColor:'var(--border)'}}>Validando sessão e permissões…</div>}</main>
      <footer className="sent-footer"><span>Sentinela · Plataforma assistencial</span><span>Ambiente de trabalho</span></footer>
    </div>
  </div>;
}
