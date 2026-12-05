# Staging, backup e restore (P0-7)

> **Status: proposta e procedimentos a serem executados — nada aqui foi
> executado ou testado ainda.**
>
> Não existe ambiente de staging, não existe rotina de backup em operação e
> nenhum restore foi testado. Os valores de RPO/RTO abaixo são **alvos
> propostos** que precisam de aceite do Luiz (e, no piloto, do hospital) —
> não são compromissos existentes nem garantias. Este documento **não**
> afirma conformidade com a LGPD nem validação clínica.
>
> Regra permanente: **somente dados sintéticos** em staging, demonstração e
> backups de teste. Nenhum dado real de paciente sem base legal formal,
> contrato e decisão registrada.

Base: `main` em `2d139d8b` (repo `viole777/Projeto-Sentinela`).
Produção (demo) atual: Render — https://projeto-sentinela-rwir.onrender.com/
(service `srv-da46k5740ujc73cvcgbg`, plano free, `autoDeploy` na `main`).
Banco de produção: Prisma Postgres, a ser criado conforme
`docs/PRISMA_POSTGRES_SETUP.md`.

## 1. Ambiente de staging (proposta)

### Opção 1 — segundo serviço no Render (recomendada)

1. No painel do Render, crie um **segundo Web Service** a partir do mesmo
   repositório (`viole777/Projeto-Sentinela`), com nome distinto, por
   exemplo `projeto-sentinela-staging`.
2. Aponte o serviço de staging para a branch `main` (ou para uma branch de
   release, quando existir um fluxo de release — hoje não existe).
3. Crie um **segundo banco Prisma Postgres** exclusivo do staging
   (procedimento em `docs/PRISMA_POSTGRES_SETUP.md`, Opção A ou B).
   **Nunca** aponte o staging para o banco de produção.
4. Configure no staging as mesmas variáveis de ambiente da produção, **com
   valores próprios e isolados**: `DATABASE_URL` do banco de staging,
   `PGSSL=require`, `NODE_ENV=production`,
   `DATA_ENCRYPTION_KEY` / `BLIND_INDEX_PEPPER` diferentes dos de produção,
   `CORS_ALLOWED_ORIGINS` com a origem do staging.
5. Aplique no banco de staging as 10 migrations de
   `database/migrations/` (ordem em `docs/PRISMA_POSTGRES_SETUP.md`) e o
   `database/seeds.sql` sintético.
6. Desative o `autoDeploy` no staging ou mantenha-o ligado apenas se a
   intenção for espelhar a `main` — decida e registre a decisão; o padrão
   proposto é **autoDeploy desligado** no staging, com deploy manual por
   commit escolhido, para que o staging represente uma versão conhecida.

### Opção 2 — segundo banco, mesmo serviço (não recomendada)

Usar o mesmo serviço Render com a `DATABASE_URL` trocada não é staging de
verdade: não isola código, variáveis nem deploys. Só considere se a
Opção 1 for inviável, e registre o motivo e as limitações.

### Regras do staging

- Somente dados sintéticos. **Nunca** copie o banco de produção para o
  staging; se um dia houver dados reais em produção, a cópia para staging
  exige base legal, anonimização e decisão registrada — hoje, proibido.
- Credenciais de demonstração do staging são diferentes das de produção.
- O staging é o lugar onde se testa **antes** de promover qualquer mudança
  para produção: migrations novas, restore de backup e rollback de deploy.

## 2. Backup

### Procedimento (a partir do Codespace)

Pré-requisito: `postgresql-client` instalado no Codespace (fornece `pg_dump`
e `pg_restore`) e `DATABASE_URL` do banco a ser copiado exportada apenas na
sessão do terminal.

```bash
# Formato custom (-Fc): permite restore seletivo e é o recomendado.
pg_dump -Fc -d "$DATABASE_URL" -f "sentinela-backup-AAAAMMDD-HHMM.dump"
```

- O nome do arquivo leva a data/hora (UTC ou local, anote qual) para
  identificar a versão do backup.
- **Nunca** commite o arquivo de backup no repositório nem o envie por
  chat/e-mail. Guarde-o em local com acesso controlado (ex.: armazenamento
  do hospital/operador, com controle de acesso) e anote onde está.
- O backup contém tudo o que está no banco. Se um dia houver dados reais,
  o arquivo de backup é dado sensível e segue as mesmas regras de proteção
  dos dados de produção (acesso restrito, sem cópias soltas).
- Frequência proposta para o piloto controlado: **1 backup por dia**
  (ver RPO abaixo). A frequência é proposta, não uma rotina em operação.

### O que o backup cobre — e o que não cobre

- Cobre: o conteúdo do banco Postgres (esquema + dados).
- Não cobre: código (está no GitHub), variáveis de ambiente/segredos do
  Render (anote separadamente **quais** variáveis existem, nunca os
  valores), arquivos enviados (uploads) fora do banco, nem a configuração
  do serviço no Render.

## 3. Restore e teste de restore

### Restore num banco vazio

```bash
# 1. Crie um banco Postgres vazio de destino (ex.: novo banco Prisma
#    Postgres, ou banco local de teste no Codespace).
# 2. Restaure o dump nele:
pg_restore -d "$DATABASE_URL_DESTINO" "sentinela-backup-AAAAMMDD-HHMM.dump"

# Alternativa, se o dump estiver em texto puro:
# psql "$DATABASE_URL_DESTINO" -v ON_ERROR_STOP=1 -f "sentinela-backup-AAAAMMDD-HHMM.sql"
```

- Restaure **sempre** num banco vazio ou descartável primeiro. Restaurar
  por cima do banco de produção sem teste prévio é proibido neste
  procedimento.
- Se o restore for para o banco de produção (emergência real), ele só
  acontece após a decisão registrada de quem autorizou, com o backup
  identificado por nome/data e com o serviço em manutenção (fora do ar
  para os usuários durante a operação).

### Teste de restore (obrigatório documentar)

O backup só vale depois de um restore testado. Procedimento mínimo, a ser
executado no staging ou num banco descartável — **ainda não executado**:

1. Crie um banco Postgres vazio de teste.
2. Restaure o backup mais recente nele (`pg_restore` acima).
3. Verifique: tabelas presentes (confira a lista de migrations aplicadas),
   contagem de registros por tabela principal coerente com a origem,
   login no staging apontado para esse banco, e abertura do dashboard.
4. Registre por escrito, com data/hora: nome do arquivo de backup,
   banco de destino, resultado de cada verificação e quem executou.
5. Se qualquer verificação falhar, o backup é considerado **não confiável**
   até a causa ser encontrada — não é um backup válido só porque o arquivo
   existe e tem tamanho maior que zero.

## 4. RPO e RTO — alvos propostos (precisam de aceite)

> **ALVOS PROPOSTOS — não são compromissos existentes, não foram acordados
> com nenhum hospital e não há rotina em operação que os garanta hoje.**

| Alvo | Valor proposto | O que significa |
| --- | --- | --- |
| RPO | **24 horas** | No pior caso aceitável, perdem-se até 24h de dados (backup diário). |
| RTO | **4 horas** | No pior caso aceitável, o sistema volta ao ar em até 4h após a decisão de restaurar. |

- Estes valores são um ponto de partida para piloto controlado, não uma
  promessa: com plano free no Render e banco Prisma gratuito, o RTO real
  depende de disponibilidade manual de quem opera, e o RPO real depende
  de o backup diário ter sido de fato executado e testado.
- Aceite necessário: Luiz aprova os valores; no piloto, o hospital aprova
  por escrito (ou registra a discordância e os valores que prefere).
- Reavalie RPO/RTO quando houver dados reais, SLA contratual ou exigência
  regulatória — aí eles deixam de ser proposta e passam a ser obrigação
  com rotina e responsável definidos.

## 5. Plano de rollback do deploy

Cenário: um deploy na `main` quebrou a produção (demo). Ordem de ação:

1. **Congele**: não faça novos pushes nem novas mudanças de variável até
   o rollback terminar.
2. **Identifique o último commit bom**: o commit da `main` anterior ao
   deploy problemático. O deploy atual é registrado pelo Render (serviço
   `srv-da46k5740ujc73cvcgbg`, aba de deploys) com o SHA do commit.
3. **Reverta o código** — uma das duas formas (escolha e registre qual):
   - **a) Revert no GitHub**: crie um PR revertendo o commit problemático
     (`git revert <sha>` num Codespace, ou botão Revert do PR original) e
     faça merge — o `autoDeploy` publica o revert; ou
   - **b) Deploy manual no Render**: no painel do serviço, faça deploy
     manual do commit anterior conhecido como bom, sem tocar na `main`.
   A forma (a) é preferível porque deixa o histórico correto; a (b) é o
   atalho quando a (a) não pode esperar o CI.
4. **Banco de dados — só se necessário**: se o deploy problemático aplicou
   migration que quebrou o esquema, avalie restore do backup (seção 3).
   Migrations não têm "desfazer" automático: um rollback de código com
   esquema novo pode ser incompatível. Se houver dúvida, **não** restaure
   por cima da produção sem antes testar o restore no staging.
5. **Verifique**: `/health`, login e fluxo básico (mesmo checklist de
   `docs/PRISMA_POSTGRES_SETUP.md`).
6. **Registre**: o que quebrou, qual commit foi revertido/restaurado, qual
   backup foi usado (se houve restore), hora de início e fim da
   indisponibilidade, e quem autorizou.

## 6. Checklist de aceite (P0-7)

- [ ] Serviço de staging criado (Opção 1) com banco próprio e segredos isolados.
- [ ] Backup `pg_dump -Fc` executado pelo menos uma vez a partir do Codespace.
- [ ] Teste de restore executado e documentado (banco de teste, verificações, resultado).
- [ ] RPO 24h / RTO 4h aceitos (ou substituídos) pelo Luiz e, no piloto, pelo hospital.
- [ ] Rollback de deploy ensaiado ou ao menos revisado no painel do Render.
- [ ] Nenhum dado real em staging ou em backup de teste.
- [ ] Local de guarda dos backups definido e com acesso controlado.

## Pendências (só o Luiz pode fazer)

- [ ] Criar o serviço de staging no Render e o segundo banco Prisma Postgres.
- [ ] Executar o primeiro backup e o primeiro teste de restore, e registrar os resultados.
- [ ] Aprovar (ou alterar) os alvos propostos de RPO 24h / RTO 4h.
- [ ] Definir onde os arquivos de backup ficam guardados e quem tem acesso.
- [ ] No piloto: obter o aceite do hospital sobre RPO/RTO e sobre o uso de
      dados (sintéticos apenas até decisão formal em contrário).
