# Prisma Postgres — Setup do banco (P0-4)

> **Status: procedimento a ser executado — nada aqui foi executado ou testado ainda.**
>
> Nenhum banco de dados foi criado até agora. Este documento é o passo a passo
> para o Luiz executar num Codespace. Não afirma que o banco existe, que as
> migrations foram aplicadas, nem conformidade com a LGPD.
>
> Decisão registrada: o provedor escolhido é o **Prisma Postgres**. As cotas
> gratuitas de **Neon e Supabase já estão esgotadas** e não são opção.
> O backend usa o driver `pg` diretamente (sem Prisma ORM): o "Prisma" aqui é
> apenas o Postgres hospedado. O backend lê `DATABASE_URL` e `PGSSL`
> (`backend/src/config/database.js`); sem `DATABASE_URL` ele cai no fallback
> JSON local — em produção isso **não** pode acontecer silenciosamente
> (ver `docs/DEPLOYMENT_SECURITY.md`).

Base: `main` em `2d139d8b` (repo `viole777/Projeto-Sentinela`).
Deploy atual: Render — https://projeto-sentinela-rwir.onrender.com/
(service `srv-da46k5740ujc73cvcgbg`, plano free, `autoDeploy` na `main`).

## Pré-requisitos

- [ ] Conta gratuita na Prisma (a mesma conta usada para reivindicar o banco).
- [ ] Codespace aberto a partir da branch `main` atualizada.
- [ ] Acesso ao painel do Render do serviço do Sentinela.
- [ ] `.env` local criado a partir de `.env.example` (nunca commitar o `.env`).

Variáveis relevantes (chaves de `.env.example`, sem valores):

| Variável | Uso |
| --- | --- |
| `DATABASE_URL` | URL de conexão do Postgres (segredo) |
| `PGSSL` | `require` para Postgres hospedado com TLS |
| `DATA_KEY_PROVIDER`, `DATA_ENCRYPTION_KEY`, `BLIND_INDEX_PEPPER` | Criptografia de dados sensíveis |
| `CORS_ALLOWED_ORIGINS` | Origens permitidas |
| `GEMINI_API_KEY`, `AI_API_URL`, `AI_MODEL` | Integração de IA |
| `PORT`, `NODE_ENV` | `3000` / `development` local; `production` no Render |

## Opção A — `npx create-db@latest` (recomendada)

1. No Codespace, na raiz do repo, execute:
   ```bash
   npx create-db@latest
   ```
2. O comando cria um banco Prisma Postgres e exibe duas informações:
   - `DATABASE_URL` — a URL de conexão do banco;
   - `CLAIM_URL` — o link para reivindicar o banco na sua conta Prisma.
3. **Reivindique o banco em até 72 horas** abrindo o `CLAIM_URL` e entrando com
   a sua conta Prisma gratuita. Anote a data/hora limite: **o prazo começa a
   contar na criação do banco**.
4. Se o banco não for reivindicado em 72h, **ele é apagado pelo provedor e
   não há como recuperar** — veja "Se o prazo de 72h expirar" abaixo.
5. Guarde a `DATABASE_URL` apenas em local seguro (gerenciador de segredos /
   `.env` local / painel do Render). **Nunca** cole a `DATABASE_URL` em chat,
   issue, PR, log ou commit — nem parcial.

## Opção B — Prisma Console (manual)

1. Acesse o Prisma Console com a sua conta gratuita e crie um banco
   **Prisma Postgres** novo.
2. Copie a connection string exibida pelo Console — essa é a `DATABASE_URL`.
3. Nesta opção não há prazo de reivindicação, porque o banco já nasce
   associado à sua conta.
4. As mesmas regras de segredo da Opção A valem aqui.

## Aplicar as migrations (na ordem)

As migrations vivem em `database/migrations/` e **devem ser aplicadas em
ordem alfabética** (os nomes começam com a data). Na branch do almoxarifado
são exatamente 14 arquivos — confira a lista antes de rodar; se a lista no repo
divergir desta, pare e revise:

1. `20261112_clinical_platform.sql`
2. `20261119_audit_append_only.sql`
3. `20261119_identity.sql`
4. `20261119_optimistic_version.sql`
5. `20261119_resource_scope.sql`
6. `20261119_sensitive_data.sql`
7. `20261123_billing_batch_validation.sql`
8. `20261123_billing_denials_reports.sql`
9. `20261123_purchasing_professional_shifts.sql`
10. `20261203_institutional_units.sql`
11. `20261205_warehouse.sql` — almoxarifado (materiais gerais)
12. `20261206_warehouse_dispensing_link.sql` — vínculo medicamento ↔ item do almoxarifado
13. `20261206_warehouse_purchases.sql` — pedidos de compra do almoxarifado
14. `20261206_warehouse_audit_delete_action.sql` — permite a ação `delete` em `clinical_audit_events` (a remoção de vínculo audita como `delete`)

No Codespace, com a `DATABASE_URL` exportada **apenas na sessão do terminal**
(não gravada em arquivo versionado), aplique uma a uma:

```bash
for f in database/migrations/*.sql; do
  echo "== $f"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$f"
done
```

- `ON_ERROR_STOP=1` faz o processo parar no primeiro erro — não continue
  aplicando o restante se uma migration falhar.
- Se alguma migration falhar, registre o erro exato, **não** edite o arquivo
  da migration no improviso e **não** apague o banco sem antes anotar o que
  já foi aplicado. O conserto é um novo passo, não um atalho.
- Não existe ainda um runner automático de **todas** as migrations no repo
  (`npm run db:migrate` executa `database/migrate-json-to-postgres.js`, que é
  a migração legada de JSON para Postgres — **não** é o aplicador destes
  arquivos `.sql`). O subconjunto da plataforma clínica tem runner:
  `npm run db:migrate:clinical` (`scripts/apply-clinical-platform-migration.js`)
  aplica 9 arquivos, incluindo `20261205_warehouse.sql` e as três migrations
  `20261206_warehouse_*.sql`.

## Aplicar os seeds (somente dados sintéticos)

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f database/seeds.sql
```

- `database/seeds.sql` cria papéis, permissões, alas, leitos e itens de
  estoque **fictícios** — é o único seed permitido.
- **Nunca** importe `database/fixtures/` nem nenhum dado real/pessoal para
  este banco. O Sentinela é um protótipo com dados sintéticos até decisão
  formal em contrário (ver `docs/DEPLOYMENT_SECURITY.md`).

## Configurar a `DATABASE_URL` no Render

1. No painel do Render, abra o serviço do Sentinela
   (`srv-da46k5740ujc73cvcgbg`).
2. Em **Environment**, adicione/edite a variável `DATABASE_URL` com a URL do
   banco criado, e confirme `PGSSL=require` (a `DATABASE_URL` do Prisma
   Postgres exige TLS; `backend/src/config/database.js` só desativa o TLS com
   `PGSSL=disable` e só aceita certificado não verificado com
   `PGSSL=insecure` — nenhum dos dois deve ser usado em ambiente publicado).
3. Confirme `NODE_ENV=production`.
4. Salve: o Render reinicia o serviço com as novas variáveis. Como o
   `autoDeploy` está ligado na `main`, um novo deploy só ocorre com push;
   a troca de variável por si só reinicia o serviço com o código já publicado.
5. **Nunca** coloque a `DATABASE_URL` no repositório, em arquivo `.env`
   commitado, em screenshot ou em log.

## Verificação final

Execute nesta ordem e anote o resultado de cada item (data/hora e OK/falha):

- [ ] `GET https://projeto-sentinela-rwir.onrender.com/health` responde
      indicando banco acessível (o backend tem probe `SELECT 1` usado pelo
      health check — servidor vivo não basta, o banco precisa responder).
- [ ] Logs do Render sem erro de conexão com o Postgres na inicialização.
- [ ] Login com uma conta de demonstração criada para este ambiente.
- [ ] Fluxo básico: abrir o dashboard, listar pacientes (vazio ou só
      sintético), criar um registro sintético e confirmar que ele persiste
      após recarregar (prova de que não há fallback silencioso para JSON).
- [ ] Confirmar que nenhuma credencial de demonstração é a mesma usada em
      ambiente local e que nenhuma conta de demonstração permanece ativa sem
      necessidade (ver `docs/DEPLOYMENT_SECURITY.md`).

Se qualquer item falhar, o banco **não** está pronto: registre o erro e
não trate o ambiente como funcional.

## Se o prazo de 72h expirar (Opção A)

1. O banco não reivindicado é **apagado pelo provedor**. Não há restore
   possível desse banco — ele nunca chegou a ser reivindicado.
2. Recomece do zero: crie um novo banco (Opção A novamente ou Opção B).
3. Reaplique as 11 migrations na ordem e o `seeds.sql`.
4. Atualize a `DATABASE_URL` no Render com a nova URL e reinicie o serviço.
5. Refaça toda a verificação final.
6. Para não repetir o problema: reivindique o banco **no mesmo dia** da
   criação e anote a data/hora da reivindicação neste documento ou numa
   issue de acompanhamento.

## Pendências (só o Luiz pode fazer)

- [ ] Criar o banco (Opção A ou B) e reivindicá-lo na conta Prisma.
- [ ] Aplicar migrations + seeds no Codespace.
- [ ] Configurar a `DATABASE_URL` como segredo no Render.
- [ ] Executar a verificação final e registrar os resultados.
- [ ] Informar a data/hora da reivindicação do banco (para o controle do
      prazo de 72h, se usar a Opção A).
