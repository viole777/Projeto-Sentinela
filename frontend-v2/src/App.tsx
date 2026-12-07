import { Navigate, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import { AppShell } from './components/AppShell';
import { Login } from './pages/Login';
import { Dashboard } from './pages/Dashboard';
import { AdvancedModulePage } from './pages/AdvancedModules';
import { SentinelaAiPage } from './pages/SentinelaAi';
import { ClinicalPlatformPage } from './pages/ClinicalPlatform';
import { InstitutionalAdminPage } from './pages/InstitutionalAdmin';
import { ReceptionWorkspace, TriageWorkspace, ConsultationWorkspace } from './pages/OperationalWorkspaces';
import { PatientsPage } from './pages/Patients';
import { WarehousePage } from './pages/Warehouse';
import { PERMISSION_BY_PATH, canAccessPermission } from './access';

function AccessDenied({ path }: { path: string }) {
  return <div className="mx-auto max-w-xl p-6">
    <h1 className="text-lg font-bold">Acesso restrito a este módulo</h1>
    <p className="mt-2 text-sm muted">Seu perfil não possui permissão para abrir {path}. O administrador técnico, por exemplo, não recebe acesso clínico implícito: ele gerencia usuários, unidades e módulos, mas não abre pacientes, triagem ou farmácia. Use o menu lateral para abrir os módulos do seu perfil.</p>
    <p className="mt-4 text-sm"><a className="font-semibold text-copper-700 dark:text-amber-300" href="/app/dashboard">Voltar ao painel operacional</a></p>
  </div>;
}
function Protected({ path, children }: { path: string; children: ReactNode }) {
  const permission = PERMISSION_BY_PATH[path];
  if (canAccessPermission(permission)) return children;
  if (!canAccessPermission('dashboard.read')) return <Navigate to="/login" replace />;
  return <AccessDenied path={path} />;
}
function AdminAdvanced({ page }: { page: string }) {
  return <AdvancedModulePage page={page} />;
}
const advancedRoutes = [
  'agenda-medica','disponibilidade','fila-chamada','transferencias','mapa-leitos','internacoes','alta-hospitalar',
  'evolucao-medica','evolucao-enfermagem','plano-cuidados','sinais-vitais','prescricao-eletronica-avancada','administracao-medicamentos',
  'incidentes','protocolos-clinicos','alergias','exames-laboratoriais','resultados-laboratoriais','exames-imagem','cardiologia',
  'farmacia-clinica','controlados','movimentacao-estoque','validade-perdas','solicitacao-compras','faturamento-sus','producao-sus',
  'faturamento-dashboard','glosas','relatorios-producao','profissionais','escalas','troca-plantao','frequencia','notificacao-incidente',
  'indicadores-qualidade','dashboard-gerencial','ccih-infeccao','lgpd-consentimentos','trilha-auditoria','notificacoes','comunicados',
  'encaminhamentos','portal-paciente','configuracao-protocolos','parametros-unidade','modulos','gestao-usuarios',
  'gestao-perfis','unidades-setores','acesso-unidade'
];
const adminPages = new Set(['gestao-usuarios','gestao-perfis','unidades-setores','acesso-unidade','parametros-unidade','modulos','configuracao-protocolos','lgpd-consentimentos']);
export default function App() {
  return <Routes>
    <Route path="/login" element={<Login />} />
    <Route path="/primeiro-acesso" element={<Login mode="first" />} />
    <Route path="/recuperar-senha" element={<Login mode="recover" />} />
    <Route path="/relatorios/gerencial" element={<Navigate to="/app/dashboard-gerencial" replace />} />
    <Route path="/faturamento/dashboard" element={<Navigate to="/app/faturamento-dashboard" replace />} />
    <Route path="/app" element={<AppShell />}>
      <Route index element={<Navigate to="dashboard" replace />} />
      <Route path="dashboard" element={<Protected path="/app/dashboard"><Dashboard /></Protected>} />
      <Route path="plataforma-clinica" element={<Protected path="/app/plataforma-clinica"><ClinicalPlatformPage /></Protected>} />
      <Route path="sentinela-ai" element={<Protected path="/app/sentinela-ai"><SentinelaAiPage /></Protected>} />
      <Route path="triagem" element={<Protected path="/app/triagem"><TriageWorkspace /></Protected>} />
      <Route path="consultas" element={<Protected path="/app/consultas"><ConsultationWorkspace /></Protected>} />
      <Route path="recepcao" element={<Protected path="/app/recepcao"><ReceptionWorkspace /></Protected>} />
      <Route path="pacientes" element={<Protected path="/app/pacientes"><PatientsPage /></Protected>} />
      <Route path="almoxarifado" element={<Protected path="/app/almoxarifado"><WarehousePage /></Protected>} />
      {advancedRoutes.map(path => {
        const routePath = `/app/${path}`;
        const page = path === 'unidades-setores'
          ? <InstitutionalAdminPage mode="units" />
          : path === 'acesso-unidade'
            ? <InstitutionalAdminPage mode="access" />
            : adminPages.has(path) ? <AdminAdvanced page={path} /> : <AdvancedModulePage page={path} />;
        return <Route key={path} path={path} element={<Protected path={routePath}>{page}</Protected>} />;
      })}
      <Route path="*" element={<Navigate to="/app/dashboard" replace />} />
    </Route>
    <Route path="*" element={<Navigate to="/login" replace />} />
  </Routes>;
}
