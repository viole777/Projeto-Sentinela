# Staging, backup e restore — procedimento mínimo para a demo (P0-7)

> **Status: procedimento a ser executado — nada aqui foi executado ou testado ainda.**
>
> **Escopo: TCC apresentável + demo funcional aberta a avaliação.**
> Não é um plano de produção clínica e não tenta fechar staging de
> produção. Não existe rotina de backup em operação, nenhum restore foi
> testado e **não há RPO/RTO definidos para a demo** — isso é uma limitação
> declarada, não um esquecimento (ver seção 3).
>
> Este documento **não** afirma conformidade com a LGPD nem validação
> clínica. Regra permanente: **somente dados sintéticos** na demo, no
> staging e nos backups de teste. Nenhum dado real de paciente.

Base: `main` em `2d139d8b` (repo `viole777/Projeto-Sentinela`).
Demo atual: Render — https://projeto-sentinela-rwir.onrender.com/
(service `srv-da46k5740ujc73cvcgbg`, plano free, `autoDeploy` na `main`).
Banco da demo: Prisma Postgres, a ser criado conforme
`docs/PRISMA_POSTGRES_SETUP.md`.

## 1. O que existe e o que não existe

| Item | Estado |
| --- | --- |
| Banco da demo (Prisma Postgres) | A criar — ver `docs/PRISMA_POSTGRES_SETUP.md` |
| Backup documentado | Procedimento abaixo — **ainda não executado** |
| Teste de restore documentado | Procedimento abaixo — **ainda não executado** |
| Ambiente de staging separado | **Não existe e não é requisito da demo** |
| RPO / RTO | **Não definidos** (limitação declarada, seção 3) |
| Plano de rollback de produção | **Não existe — fora do escopo da demo** |

### Staging (opcional, não obrigatório para a demo)

Se o Luiz quiser um ambiente separado para testar antes da demo, a opção é
um segundo serviço no Render com um segundo banco Prisma Postgres próprio
(procedimento de criação em `docs/PRISMA_POSTGRES_SETUP.md`), com segredos
isolados e somente dados sintéticos. **Não é requisito**: a demo pode ser
apresentada com um único ambiente, desde que o banco esteja com as
migrations e os seeds sintéticos aplicados. Não tente montar um staging de
produção — não há produção aqui.

## 2. Backup (procedimento mínimo)

Pré-requisito: `postgresql-client` instalado no Codespace (fornece `pg_dump`
e `pg_restore`) e a `DATABASE_URL` do banco da demo exportada apenas na
sessão do terminal.

```bash
# Formato custom (-Fc): permite restore seletivo e é o recomendado.
pg_dump -Fc -d "$DATABASE_URL" -f "sentinela-backup-AAAAMMDD-HHMM.dump"
```

- O nome do arquivo leva a data/hora (anote se é UTC ou local) para
  identificar a versão do backup.
- **Nunca** commite o arquivo de backup no repositório nem o envie por
  chat/e-mail. Guarde-o em local com acesso controlado e anote onde está.
- Frequência mínima sugerida para a demo: **um backup antes de cada
  apresentação/avaliação** e sempre antes de aplicar uma migration nova.
  Não há rotina automática — o backup é manual e precisa ser lembrado.
- O backup cobre o conteúdo do banco Postgres (esquema + dados). Não cobre
  código (está no GitHub), segredos do Render (anote **quais** variáveis
  existem, nunca os valores) nem uploads fora do banco.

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
  por cima do banco da demo sem teste prévio é proibido neste procedimento.
- Se for preciso restaurar o banco da demo (emergência), só com decisão
  registrada de quem autorizou, com o backup identificado por nome/data.

### Teste de restore (obrigatório documentar)

O backup só vale depois de um restore testado. Procedimento mínimo, a ser
executado num banco descartável — **ainda não executado**:

1. Crie um banco Postgres vazio de teste.
2. Restaure o backup mais recente nele (`pg_restore` acima).
3. Verifique: tabelas presentes, contagem de registros por tabela principal
   coerente com a origem, login na demo apontada para esse banco e abertura
   do dashboard.
4. Registre por escrito, com data/hora: nome do arquivo de backup, banco
   de destino, resultado de cada verificação e quem executou.
5. Se qualquer verificação falhar, o backup é considerado **não confiável**
   até a causa ser encontrada — não é um backup válido só porque o arquivo
   existe e tem tamanho maior que zero.

## 4. RPO e RTO — não definidos para a demo (limitação declarada)

> **Não há RPO nem RTO definidos para a demo.** Não existe meta de perda
> máxima de dados nem de tempo de recuperação, porque não há rotina de
> backup em operação, ninguém de plantão para restaurar e a infraestrutura
> é plano free (Render) + banco gratuito (Prisma Postgres).
>
> Consequência honesta: se o banco da demo for perdido, a recuperação é
> **recriar o banco, reaplicar as 10 migrations e o `seeds.sql`** (ver
> `docs/PRISMA_POSTGRES_SETUP.md`) — os dados de demonstração são
> sintéticos e recriáveis, e é por isso que essa perda é aceitável na demo.
> Qualquer dado criado durante uma avaliação e não copiado se perde.
>
> Se um dia a demo virar piloto com dados reais, RPO/RTO passam a ser
> obrigatórios e precisam ser definidos e aceitos por escrito antes —
> esse é um trabalho futuro, fora deste documento.

## 5. Se a demo quebrar durante uma apresentação (recuperação mínima)

Não há plano de rollback de produção. O mínimo para a demo é:

1. **Não faça novos pushes** até entender o que quebrou.
2. No painel do Render (serviço `srv-da46k5740ujc73cvcgbg`, aba de deploys),
   faça **deploy manual do commit anterior** conhecido como bom.
3. Verifique `/health`, login e fluxo básico (checklist de
   `docs/PRISMA_POSTGRES_SETUP.md`).
4. Se o problema for o banco (e não o código), recrie o banco e reaplique
   migrations + seeds conforme a seção 4 — os dados são sintéticos e
   recriáveis.
5. Registre o que quebrou e o que foi feito, para não repetir na próxima
   apresentação.

## 6. Checklist de aceite (P0-7, escopo demo)

- [ ] Backup `pg_dump -Fc` executado pelo menos uma vez a partir do Codespace.
- [ ] Teste de restore executado e documentado (banco de teste, verificações, resultado).
- [ ] Limitação "sem RPO/RTO definidos" comunicada a quem avalia a demo.
- [ ] Nenhum dado real na demo, no staging (se existir) ou em backup de teste.
- [ ] Local de guarda dos backups definido (mesmo que seja uma pasta local controlada).

## Pendências (só o Luiz pode fazer)

- [ ] Executar o primeiro backup e o primeiro teste de restore, e registrar os resultados.
- [ ] Decidir se quer um staging separado (opcional) ou só o ambiente da demo.
- [ ] Definir onde os arquivos de backup ficam guardados.
- [ ] Comunicar a quem avaliar a demo que RPO/RTO não estão definidos e que
      os dados de demonstração são sintéticos e recriáveis.
