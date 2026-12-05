import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Eye, EyeOff, LockKeyhole, ShieldCheck } from 'lucide-react';
import { Button, Field, Input } from '../components/ui';

type Mode = 'login' | 'first' | 'recover' | 'reset';
export function Login({ mode: initial = 'login' }: { mode?: Mode }) {
  const [mode, setMode] = useState<Mode>(initial);
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [username, setUsername] = useState(() => sessionStorage.getItem('primeiroAcessoId') || localStorage.getItem('sentinelaIdentifier') || '');
  const [password, setPassword] = useState('');
  const [temporaryPassword, setTemporaryPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [remember, setRemember] = useState(Boolean(localStorage.getItem('sentinelaIdentifier')));
  const navigate = useNavigate();

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setMessage(''); setLoading(true);
    try {
      let response: Response;
      let result: Record<string, unknown> = {};
      if (mode === 'recover') {
        response = await fetch('/recuperar-senha', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({ email: username }) });
        result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(String(result.erro || 'Não foi possível solicitar a recuperação.'));
        setMessage('Solicitação registrada. A entrega do token depende da configuração do canal institucional de recuperação da unidade; contate a administração para recebê-lo. Se você já possui um token, selecione “Inserir token”.');
        return;
      }
      if (mode === 'reset') {
        response = await fetch('/redefinir-senha', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({ token: resetToken, novaSenha: password, confirmar: confirmPassword }) });
        result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(String(result.erro || 'Não foi possível redefinir a senha.'));
        setMessage('Senha redefinida. Você já pode entrar com a nova senha.');
        setPassword(''); setConfirmPassword(''); setResetToken(''); setMode('login');
        return;
      }
      if (mode === 'first') {
        response = await fetch('/primeiro-acesso', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({ usuarioId: sessionStorage.getItem('primeiroAcessoId') || username, senhaTemporaria: temporaryPassword, novaSenha: password, confirmar: confirmPassword }) });
        result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(String(result.erro || 'Não foi possível ativar o acesso.'));
        sessionStorage.removeItem('primeiroAcessoId'); setPassword(''); setConfirmPassword(''); setTemporaryPassword('');
        setMessage('Acesso ativado. Entre usando suas novas credenciais.'); setMode('login');
        return;
      }
      response = await fetch('/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({ usuario: username, senha: password }) });
      result = await response.json().catch(() => ({}));
      if (response.status === 403 && result.erro === 'primeiro_acesso') {
        sessionStorage.setItem('primeiroAcessoId', String(result.usuarioId ?? username));
        setMode('first'); setMessage('Sua conta exige a configuração da senha no primeiro acesso.'); return;
      }
      if (!response.ok) throw new Error(String(result.erro || 'Não foi possível autenticar. Verifique suas credenciais ou contate a administração.'));
      if (remember) localStorage.setItem('sentinelaIdentifier', username); else localStorage.removeItem('sentinelaIdentifier');
      sessionStorage.setItem('sentinelaRole', String(result.role ?? result.tipo ?? ''));
      sessionStorage.setItem('sentinelaPermissions', JSON.stringify(Array.isArray(result.permissions) ? result.permissions : []));
      sessionStorage.setItem('sentinelaNome', String(result.nome ?? result.usuario ?? ''));
      navigate('/app/dashboard');
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Não foi possível conectar ao servidor. Nenhuma alteração foi confirmada.');
    } finally { setLoading(false); }
  }

  const title = mode === 'login' ? 'Acesso profissional' : mode === 'first' ? 'Ativar primeiro acesso' : mode === 'recover' ? 'Recuperar senha' : 'Redefinir senha';
  const description = mode === 'login' ? 'Entre com as credenciais fornecidas pela administração da sua unidade.' : mode === 'first' ? 'Informe sua senha temporária e configure uma nova senha.' : mode === 'recover' ? 'Informe o e-mail cadastrado para solicitar as instruções de recuperação.' : 'Informe o token de recuperação e defina uma nova senha.';
  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[#18232d] px-5 py-10">
      {/* Olho de fundo: a própria logo do Sentinela (sentinela-mark.svg).
          O retângulo do SVG usa o mesmo grafite #18232d do fundo da página,
          por isso a borda do quadrado não aparece; só o olho em cobre fica visível.
          Imagem puramente decorativa: alt vazio + aria-hidden, para leitores de tela. */}
      <img src="/brand/sentinela-mark.svg" alt="" aria-hidden="true" className="pointer-events-none absolute left-1/2 top-1/2 h-[115vmin] w-[115vmin] -translate-x-1/2 -translate-y-1/2 select-none" />
      <div aria-hidden="true" className="pointer-events-none absolute inset-0" style={{ background: 'radial-gradient(ellipse at center, rgba(24,35,45,0.45) 0%, rgba(24,35,45,0.82) 62%, rgba(24,35,45,0.94) 100%)' }} />
      <div className="relative z-10 w-full max-w-[460px]">
        <div className="mb-6 text-center text-white">
          <div className="mb-4 flex items-center justify-center gap-3"><img src="/brand/sentinela-mark.svg" alt="Sentinela" className="h-11 w-11 rounded-xl bg-white" /><div className="text-left"><div className="text-lg font-bold tracking-[.17em]">SENTINELA</div><div className="text-[10px] uppercase tracking-[.18em] text-amber-200">Informação clínica</div></div></div>
          <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-white/20 px-3 py-1.5 text-xs text-amber-100"><ShieldCheck size={15} /> Segurança e continuidade do cuidado</div>
          <h1 className="text-3xl font-semibold leading-tight tracking-tight xl:text-4xl">Informação confiável para decisões clínicas melhores.</h1>
          <p className="mx-auto mt-3 max-w-md text-sm leading-6 text-amber-100">Uma visão organizada do atendimento, dos registros clínicos e dos alertas relevantes para apoiar as equipes de saúde.</p>
          <div className="mt-5 grid grid-cols-3 gap-3 text-left">{[['01', 'Cuidado integrado'], ['02', 'Rastreabilidade'], ['03', 'Segurança clínica']].map(([n, t]) => <div key={n} className="rounded-lg border border-white/15 bg-white/5 p-3"><div className="text-xs text-amber-200">{n}</div><div className="mt-2 text-sm font-semibold">{t}</div></div>)}</div>
        </div>
        <div className="panel p-6 sm:p-8">
          <div className="mb-7"><div className="eyebrow mb-2">Portal do profissional</div><h2 className="text-2xl font-bold tracking-tight">{title}</h2><p className="mt-2 text-sm leading-6 muted">{description}</p></div>
          <form className="space-y-5" onSubmit={submit}>
            {(mode === 'login' || mode === 'recover') && <Field label={mode === 'recover' ? 'E-mail cadastrado' : 'Usuário ou e-mail'}><Input autoComplete="username" type={mode === 'recover' ? 'email' : 'text'} required value={username} onChange={e => setUsername(e.target.value)} placeholder={mode === 'recover' ? 'nome@unidade.gov.br' : 'Seu identificador profissional'} /></Field>}
            {mode === 'first' && <><Field label="Identificador da conta"><Input required value={username} onChange={e => setUsername(e.target.value)} placeholder="Identificador fornecido pela unidade" /></Field><Field label="Senha temporária"><Input required type="password" autoComplete="current-password" value={temporaryPassword} onChange={e => setTemporaryPassword(e.target.value)} /></Field></>}
            {mode === 'reset' && <Field label="Token de recuperação"><Input required value={resetToken} onChange={e => setResetToken(e.target.value)} placeholder="Cole o token recebido" /></Field>}
            {(mode === 'login' || mode === 'first' || mode === 'reset') && <Field label={mode === 'login' ? 'Senha' : 'Nova senha'}><div className="relative"><Input type={showPassword ? 'text' : 'password'} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required minLength={mode === 'login' ? undefined : 6} value={password} onChange={e => setPassword(e.target.value)} placeholder={mode === 'login' ? 'Digite sua senha' : 'Mínimo de 6 caracteres'} className="pr-11" /><button type="button" aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'} onClick={() => setShowPassword(!showPassword)} className="absolute right-3 top-1/2 -translate-y-1/2 muted">{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button></div></Field>}
            {(mode === 'first' || mode === 'reset') && <Field label="Confirmar nova senha"><Input required type="password" autoComplete="new-password" minLength={6} value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} /></Field>}
            {mode === 'login' && <div className="flex items-center justify-between gap-3"><label className="flex items-center gap-2 text-xs muted"><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} className="accent-copper-700" /> Lembrar identificador</label><button type="button" onClick={() => { setMode('recover'); setMessage(''); }} className="text-xs font-semibold text-copper-700 hover:underline dark:text-amber-300">Esqueci a senha</button></div>}
            {message && <div role="status" aria-live="polite" className={`rounded-md border p-3 text-sm ${/não foi possível|inválid|expirad|erro/i.test(message) ? 'border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200' : 'border-blue-200 bg-amber-50 text-blue-900 dark:border-blue-900 dark:bg-blue-950 dark:text-amber-100'}`}>{message}</div>}
            <Button type="submit" className="w-full" loading={loading}>{mode === 'login' ? 'Entrar no sistema' : mode === 'first' ? 'Ativar acesso' : mode === 'recover' ? 'Solicitar recuperação' : 'Redefinir senha'}<ArrowRight size={16} /></Button>
          </form>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-t border-[var(--border)] pt-5 text-center text-xs muted">
            {mode !== 'login' && <button className="font-semibold text-copper-700 hover:underline dark:text-amber-300" onClick={() => { setMode('login'); setMessage(''); }}>Voltar ao login</button>}
            {mode === 'login' && <>Primeiro acesso? <button className="font-semibold text-copper-700 hover:underline dark:text-amber-300" onClick={() => { setMode('first'); setMessage(''); }}>Ativar conta</button></>}
            {mode === 'recover' && <button className="font-semibold text-copper-700 hover:underline dark:text-amber-300" onClick={() => { setMode('reset'); setMessage(''); }}>Inserir token de recuperação</button>}
          </div>
        </div>
        <div className="mt-5 flex items-center justify-center gap-2 text-[11px] text-amber-100/80"><LockKeyhole size={13} /> Acesso restrito a profissionais autorizados</div>
        <p className="mt-2 text-center text-[10px] text-amber-100/70">Utilize apenas dados autorizados pela unidade. Não compartilhe credenciais.</p>
      </div>
    </div>
  );
}
