# Guia de apresentação do Sentinela como TCC

**Data:** 2026-12-05
**Base:** `main` @ `795371e2` (merge da PR #94 — página de Pacientes em React)
**Escopo deste guia:** apresentação como TCC e avaliação por clientes interessados, com demo funcional e dados sintéticos. **Não** é apresentação de produto pronto para uso assistencial real ou venda como sistema clínico de produção.

> **Regra de ouro da apresentação:** tudo o que está na seção [4. Limitações a declarar](#4-limitações-a-declarar-na-apresentação) deve ser dito em voz alta. Omitir uma limitação conhecida é pior do que tê-la — a banca e os avaliadores vão perguntar, e a resposta honesta já está na seção 5.

---

## 1. O que é o Sentinela

O Sentinela é um sistema hospitalar web criado para reduzir erros no atendimento: ele organiza a jornada do paciente — recepção, triagem, consulta, prontuário, exames, prescrição e farmácia — num único fluxo, e acopla a essa jornada uma engine de segurança (Safety Engine) que verifica alergias, interações medicamentosas, doses, duplicidades e dados incompletos antes que uma decisão clínica se concretize, registrando tudo numa trilha de auditoria. O problema que ele ataca é concreto: em hospitais, erros de medicação e de registro acontecem na passagem de informação entre setores, e um sistema que centraliza o fluxo e checa as decisões no momento em que elas são tomadas reduz a chance de um erro chegar ao paciente. O projeto é um protótipo funcional com dados sintéticos, apresentado como TCC e aberto a avaliação — não um sistema certificado para uso assistencial real.

**Stack (o que está por baixo):** backend Node.js/Express, PostgreSQL e frontend oficial React + Vite + TypeScript em `frontend-v2/` (o diretório `frontend/` legado, em HTML/CSS/JS, está deprecated e não recebe páginas novas). Detalhes em `docs/ARCHITECTURE.md`.

---

## 2. Como acessar a demo

- **URL:** https://projeto-sentinela-rwir.onrender.com/
- **Hospedagem:** Render, plano gratuito, serviço `srv-da46k5740ujc73cvcgbg`, com deploy automático a cada push na `main`. O deploy correspondente a esta base (`795371e2`) está **live** desde 2026-12-05.
- **Acorde o serviço antes:** o plano gratuito **dorme após inatividade** e pode levar cerca de 1 minuto para responder ao primeiro acesso. **Abra a URL 5 a 10 minutos antes da apresentação** e deixe a aba aberta. Se a banca abrir o link do zero, a primeira tela pode demorar — avise isso antes de clicar.
- **Dados 100% sintéticos:** nenhum dado real de paciente existe na demo, nos seeds, nos logs ou nos screenshots. Não insira dados reais em hipótese alguma.
- **Contas de demonstração:** nenhuma credencial é publicada neste guia, em slides ou no repositório. As contas de demonstração são criadas pelo apresentador no provisionamento do ambiente (papéis e permissões vêm dos seeds sintéticos em `database/seeds.sql`; criação e rotação de contas, ver `docs/DEPLOYMENT_SECURITY.md`). O avaliador recebe as credenciais **diretamente do apresentador, no momento da avaliação**.

### 2.1 Antes da apresentação — checklist obrigatório

> **Atenção:** até a data deste guia, o banco da demo (Prisma Postgres) ainda **não** tinha sido criado e as migrations ainda **não** tinham sido aplicadas — os procedimentos existem em `docs/PRISMA_POSTGRES_SETUP.md` e `docs/STAGING_BACKUP_RESTORE.md`, mas ambos declaram explicitamente que nada foi executado ou testado. **Não apresente sem executar este checklist.** Se qualquer item falhar, a demo não está pronta.

1. [ ] Criar o banco Prisma Postgres e reivindicá-lo, conforme `docs/PRISMA_POSTGRES_SETUP.md` (atenção ao prazo de 72h da Opção A).
2. [ ] Aplicar as 10 migrations de `database/migrations/` **em ordem alfabética** e o seed sintético `database/seeds.sql`.
3. [ ] Configurar a `DATABASE_URL` como segredo no painel do Render (nunca em chat, issue, PR ou commit — nem parcial) e confirmar `NODE_ENV=production` e `PGSSL=require`.
4. [ ] Verificar `GET https://projeto-sentinela-rwir.onrender.com/health` respondendo com o banco acessível (servidor vivo não basta — o probe precisa confirmar o Postgres).
5. [ ] Fazer login com uma conta de demonstração, abrir o dashboard, listar pacientes, criar um registro sintético e confirmar que ele **persiste após recarregar a página** (isso prova que não há fallback silencioso para JSON).
6. [ ] Fazer um backup manual do banco antes da apresentação (`pg_dump`, ver `docs/STAGING_BACKUP_RESTORE.md`) e anotar onde o arquivo está guardado.
7. [ ] Acordar o serviço no Render 5 a 10 minutos antes de apresentar e testar o roteiro da seção 3 de ponta a ponta, na mesma rede que será usada na apresentação.

---

## 3. Roteiro de demonstração (passo a passo)

Tempo sugerido: 15 a 20 minutos. Todas as rotas abaixo foram conferidas em `frontend-v2/src/App.tsx` na base deste guia. Rotas fora desta lista — por exemplo `/app/farmacia` — **não existem** no React e redirecionam para o dashboard; use as rotas exatas abaixo. Módulos avançados (ex.: faturamento SUS, CCIH, indicadores) existem como navegação, mas vários ainda são páginas genéricas/equivalência parcial — mostre o mapa de módulos, mas **não** apresente um módulo avançado como fluxo funcional sem tê-lo testado antes (ver `docs/FRONTEND_PARITY.md` e `docs/COMMERCIAL_READINESS_AUDIT.md`, § 3.6).

### Passo 1 — Login com o olho (`/login`)

1. Abra https://projeto-sentinela-rwir.onrender.com/ (redireciona para `/login`).
2. Mostre a tela de login — o fundo com o olho é a identidade visual do Sentinela (PR #91).
3. Faça login com a conta de demonstração entregue pelo apresentador.
4. **Fale enquanto faz:** "O acesso é por sessão autenticada no servidor; permissões são resolvidas no backend por ação e módulo, e o que o navegador guarda não autoriza nada sozinho."

### Passo 2 — Dashboard (`/app/dashboard`)

1. Após o login, o sistema abre o dashboard.
2. Mostre a visão geral: o ponto de partida operacional do hospital (filas, atendimentos, alertas).
3. **Fale enquanto faz:** "O dashboard é o painel de partida; cada perfil vê o que a sua permissão permite — um técnico administrativo não tem acesso clínico implícito."

### Passo 3 — Pacientes (`/app/pacientes`)

1. No menu, abra **Pacientes** (`/app/pacientes`) — página nova em React, entregue na PR #94.
2. Liste os pacientes sintéticos, busque um deles e abra o cadastro.
3. **Fale enquanto faz:** "Cadastro e busca de pacientes com dados 100% sintéticos. A autorização por unidade e por paciente ainda está incompleta — é uma limitação declarada, não um recurso pronto (seção 4)."

### Passo 4 — Recepção (`/app/recepcao`)

1. Abra **Recepção** (`/app/recepcao`).
2. Mostre a entrada do paciente no fluxo: recepção é onde a jornada começa e de onde o paciente segue para a triagem.
3. **Fale enquanto faz:** "A recepção registra a chegada; o paciente entra na fila de triagem sem que ninguém precise re-digitar os dados em outro sistema."

### Passo 5 — Triagem (`/app/triagem`)

1. Abra **Triagem** (`/app/triagem`).
2. Mostre o registro de triagem de um paciente sintético e destaque: a exclusão física de registros de triagem é bloqueada e o encerramento preserva o histórico.
3. **Fale enquanto faz:** "Na triagem, o sistema agrega alergias do perfil do paciente e da triagem, para um valor vazio não mascarar uma alergia já registrada. A correspondência é textual — não substitui uma base clínica validada."

### Passo 6 — Consulta (`/app/consultas`)

1. Abra **Consultas** (`/app/consultas`).
2. Mostre o workspace de consulta: atendimento, evolução e prescrição no mesmo fluxo.
3. **Fale enquanto faz:** "Aqui o médico conduz a consulta e prescreve. Alertas críticos exigem justificativa registrada — mas uma justificativa em texto não substitui revisão clínica estruturada."

### Passo 7 — Plataforma clínica (`/app/plataforma-clinica`)

1. Abra **Plataforma Clínica** (`/app/plataforma-clinica`).
2. Mostre o prontuário e a visão clínica consolidada do paciente (escopo em `docs/CLINICAL_PLATFORM_SCOPE.md`).
3. Opcional: passe também por **Sentinela AI** (`/app/sentinela-ai`) e deixe claro que a IA é **apoio** — nenhuma saída de IA prescreve, diagnostica ou substitui decisão profissional.
4. **Fale enquanto faz:** "A plataforma clínica consolida prontuário, exames e prescrição. A engine de segurança roda aqui: alergia, interação, dose, duplicidade, alto risco e dados incompletos."

### Passo 8 — Farmácia e dispensação (`/app/farmacia-clinica`)

1. Abra **Farmácia Clínica** (`/app/farmacia-clinica`). Rotas relacionadas: `/app/movimentacao-estoque`, `/app/administracao-medicamentos`, `/app/controlados`.
2. Mostre a visão de farmácia/estoque — **e declare na hora:** a dispensação legada hoje **retorna 400 (`USE_VERSIONED_PRESCRIPTION_DISPENSING`)**: a rota legada está bloqueada por decisão de segurança, e a dispensação versionada (lote, validade, baixa transacional) existe na API `/api/v1`, mas ainda aguarda comprovação E2E e aceite por farmacêutico.
3. **Não** clique em "dispensar" fingindo que funciona. **Fale enquanto faz:** "A dispensação está deliberadamente bloqueada: sem lote, validade e baixa transacional, dispensar seria inseguro — o sistema prefere recusar do que dispensar errado. Isso é uma decisão de segurança, não um bug escondido."
4. Observação de precisão: a rota é `/app/farmacia-clinica`, não `/app/farmacia`. A tabela de paridade (`docs/FRONTEND_PARITY.md`) lista `/app/farmacia` como "Mapeada", mas essa rota **não existe** em `frontend-v2/src/App.tsx` — divergência conhecida entre documento e código; vale corrigir a tabela numa próxima PR de docs.

### Passo 9 — Trilha de auditoria (`/app/trilha-auditoria`)

1. Abra **Trilha de Auditoria** (`/app/trilha-auditoria`).
2. Mostre os eventos registrados durante a demonstração (login, acessos, ações).
3. **Fale enquanto faz, com honestidade:** "A trilha existe e registra as ações — mas ela ainda não é transacional nem append-only comprovada de ponta a ponta, e tem limite de retenção. Auditoria transacional é um dos bloqueadores para piloto (seção 4)."

### Encerramento (1 minuto)

- Recapitule: fluxo completo recepção → triagem → consulta → plataforma clínica → farmácia, com checagens de segurança e trilha de auditoria, tudo com dados sintéticos, numa demo pública.
- Diga a frase de fechamento: "O Sentinela hoje é um TCC apresentável e uma demo aberta a avaliação. O que falta para piloto controlado e para produção está listado e declarado — e é exatamente o trabalho dos próximos passos."

---

## 4. Limitações a declarar na apresentação

Declarar, não esconder. Fontes: `docs/COMMERCIAL_READINESS_AUDIT.md`, `docs/CLINICAL_VALIDATION_EVIDENCE.md`, `docs/PRISMA_POSTGRES_SETUP.md`, `docs/STAGING_BACKUP_RESTORE.md` e `README.md`.

1. **Não aprovado para uso assistencial real nem para venda como sistema clínico de produção.** A auditoria comercial registra essa decisão explicitamente. A demonstração só é permitida com dados sintéticos, aviso claro de protótipo e sem decisões clínicas reais.
2. **Validação clínica da engine não comprovada.** O que existe é um relato verbal de que, no lançamento da engine, um professor de back-end e um médico teriam aprovado a engine — **sem nome, data ou documento arquivado**. Busca no repositório não encontrou nenhum registro. Não afirmar validação ou aprovação por profissionais habilitados. Formalizar por escrito (ou refazer documentada) é o item pendente P1-2 em `docs/CLINICAL_VALIDATION_EVIDENCE.md`.
3. **Sem LGPD completa.** Faltam mapeamento completo de dados pessoais e sensíveis, bases legais, política de privacidade, registro de operações, processo de direitos dos titulares, resposta a incidentes e avaliação de Relatório de Impacto (RIPD) quando aplicável. Só dados sintéticos mitigam o risco na demo — não é conformidade.
4. **Sem pentest formal, sem SAST/DAST e sem afirmação de ausência de vulnerabilidades.** A auditoria foi predominantemente estática e documental. A CSP ainda permite `unsafe-inline` em scripts e estilos. Revisão independente de BOLA/IDOR continua obrigatória.
5. **Autorização por unidade e por paciente incompleta.** Existe autorização por ação/módulo no servidor, mas a segregação por unidade, setor, vínculo assistencial e paciente ainda não está concluída; endpoints de listas clínicas ainda precisam de filtros de escopo e minimização de campos.
6. **Trilha de auditoria não comprovada de ponta a ponta.** O serviço de auditoria ainda pode descartar falhas silenciosamente; a gravação ainda não é transacional/awaitable por operação; a retenção é limitada — não satisfaz uma trilha clínica durável.
7. **Dados sensíveis sem desenho criptográfico completo.** CPF legado ainda em texto plano (sem criptografia de campo demonstrada); token de sessão armazenado como valor direto no banco; sem gestão de chaves, rotação e backups criptografados definidos.
8. **Banco da demo e backup: procedimento existe, execução pendente.** O banco Prisma Postgres ainda não foi criado, as migrations ainda não foram aplicadas e nenhum backup foi executado nem restore testado. **Não há RPO/RTO definidos para a demo** — limitação declarada, não esquecimento (ver checklist da seção 2.1).
9. **Render plano gratuito.** O serviço dorme após inatividade e demora para acordar; não há ambiente de staging separado, health checks/métricas/alertas plenos, alta disponibilidade nem SLA. É hospedagem adequada para demonstração, não prova de disponibilidade hospitalar.
10. **Licença MIT no repositório com decisão pendente.** O arquivo `LICENSE` permanece como decisão jurídica pendente; a remoção foi deliberadamente adiada porque remover o arquivo não desfaz licenças já concedidas nem resolve titularidade.
11. **Dispensação não funcional e módulos avançados parciais.** Dispensação legada bloqueada com 400 (ver passo 8); a versionada aguarda comprovação E2E e aceite. Vários módulos avançados são páginas genéricas ou equivalência parcial — não apresentar como funcionais até implementação e testes.
12. **Sem enquadramento ANVISA/SBIS.** Finalidade pretendida e possível enquadramento como SaMD não foram avaliados; certificação SBIS não avaliada. Exige revisão jurídica e regulatória especializada.

---

## 5. Perguntas prováveis da banca / avaliadores — e respostas honestas

**"A engine foi validada por médicos?"**
Não de forma comprovada. Houve um relato verbal de aprovação no lançamento, sem nome, data ou documento — registrado como não comprovado em `docs/CLINICAL_VALIDATION_EVIDENCE.md`. Não afirmamos validação. Para comprovar, é preciso formalizar por escrito (avaliadores identificados, data, versão da engine, escopo, casos testados e documento assinado).

**"O sistema pode ser usado num hospital hoje?"**
Não. É um protótipo apresentável como TCC e uma demo aberta a avaliação, com dados sintéticos. Uso assistencial real ou venda como produção clínica exigem fechar os bloqueadores da seção 4 — começando por autorização por recurso, auditoria transacional, LGPD e validação clínica formal. O caminho está em `docs/COMMERCIAL_READINESS_AUDIT.md`, § 7 (demonstração → piloto controlado → produção comercial).

**"Os dados da demonstração são reais?"**
Não. 100% sintéticos — pacientes, CPFs, prescrições e estoque são fictícios, gerados pelos seeds do repositório. Nenhum dado real entra na demo.

**"E a LGPD? Vocês tratam dados de saúde."**
Na demo, não tratamos dados reais — só sintéticos. Isso não é conformidade com a LGPD: o mapeamento de dados, as bases legais, a política de privacidade e o processo de direitos dos titulares ainda precisam ser feitos antes de qualquer piloto com dados reais.

**"O sistema é seguro? Já fizeram pentest?"**
Não fizemos pentest formal nem SAST/DAST. A auditoria feita foi estática e documental. Não afirmamos ausência de vulnerabilidades — pelo contrário: há itens conhecidos, como a CSP com `unsafe-inline` e a revisão de BOLA/IDOR pendente. Segurança é trabalho em andamento, não um selo.

**"Por que a dispensação não funciona?"**
Por decisão de segurança. Dispensar sem itens estruturados, lote, validade e baixa transacional de estoque seria inseguro, então a rota legada retorna 400 (`USE_VERSIONED_PRESCRIPTION_DISPENSING`) em vez de dispensar errado. A dispensação versionada só será apresentada como funcional após comprovação E2E e aceite por farmacêutico.

**"E se o sistema cair no meio da apresentação?"**
O Render gratuito dorme e demora para acordar — por isso o checklist da seção 2.1 manda acordar o serviço antes e testar o roteiro. Se cair durante a apresentação, a resposta honesta é: é uma limitação conhecida do plano gratuito, sem SLA; para piloto, a hospedagem precisa ser revista. E há backup manual do banco feito antes da apresentação.

**"A IA do Sentinela prescreve ou diagnostica?"**
Não. A IA é apoio, com revisão humana; nenhuma saída de IA prescreve, diagnostica ou substitui decisão profissional sem enquadramento e validação próprios.

**"Qual é a licença do projeto? Posso usar o código?"**
O repositório hoje traz um arquivo `LICENSE` MIT, mas a decisão de licenciamento está pendente e registrada como tal. Não assuma que o MIT é a licença final — a decisão depende de revisão jurídica de autoria e dependências.

**"O que falta para um piloto controlado num hospital?"**
Em resumo: autorização por unidade/paciente com revisão independente de BOLA/IDOR; auditoria transacional append-only com integridade verificável; criptografia de dados sensíveis com gestão de chaves; validação clínica formal documentada; LGPD (mapeamento, política, RIPD se aplicável); pentest e CSP endurecida; ambiente isolado com backup/restore testado e RPO/RTO definidos; treinamento e plano de contingência; autorização institucional. Critérios completos em `docs/COMMERCIAL_READINESS_AUDIT.md`, § 7.

**"Por que apresentar algo com tantas limitações?"**
Porque o objetivo deste TCC é demonstrar um sistema funcional com arquitetura real e honestidade sobre o que falta — não vender um produto pronto. As limitações estão documentadas no próprio repositório e declaradas nesta apresentação; o valor do trabalho está no fluxo implementado, nas checagens de segurança existentes e no mapa claro do que falta para evoluir.

---

## Referências

- `README.md` — visão geral, status regulatório e como rodar
- `docs/COMMERCIAL_READINESS_AUDIT.md` — auditoria de prontidão comercial (decisão: não aprovado para produção)
- `docs/CLINICAL_VALIDATION_EVIDENCE.md` — validação clínica da engine: não comprovada (só verbal)
- `docs/FRONTEND_PARITY.md` — mapa de paridade frontend legado → React
- `docs/PRISMA_POSTGRES_SETUP.md` — setup do banco Prisma Postgres (procedimento a executar)
- `docs/STAGING_BACKUP_RESTORE.md` — backup/restore mínimo da demo (procedimento a executar; sem RPO/RTO)
- `docs/DEPLOYMENT_SECURITY.md` — segurança de implantação e contas de demonstração
- `docs/CLINICAL_PLATFORM_SCOPE.md` — escopo da plataforma clínica
- `docs/AUTHORIZATION_MATRIX.md` — matriz de autorização
- `frontend-v2/src/App.tsx` — rotas reais do frontend React (fonte das rotas da seção 3)
