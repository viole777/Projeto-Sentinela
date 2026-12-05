# Validação clínica da engine (Safety Engine) — evidência

**Status: NÃO COMPROVADA para venda (2026-12-05).**

> **Escopo atual (2026-12-05):** o objetivo do projeto é apresentação
> como TCC e avaliação por clientes interessados, com demo funcional e
> dados sintéticos — não venda como produção clínica. Neste escopo, a
> validação formal é uma **limitação declarada**, não um bloqueador:
> basta não afirmar validação nas apresentações. A formalização abaixo
> só volta a ser obrigatória se o projeto for oferecido como produção
> clínica.

## O que foi relatado

- Luiz relatou em 2026-12-05 que, no lançamento da engine, seu professor
  de back-end junto com um médico aprovaram a engine.
- Correção do Luiz em 2026-12-05: **não há nada documentado — foi tudo
  só na fala, sem nome, data ou documento arquivado.**

Nenhum nome, data ou resultado foi incluído neste documento porque nenhum
foi fornecido.

## Busca no repositório (2026-12-05, base `main` @ `2d139d8b`)

Termos buscados no código e na documentação: `professor`,
`homologação`, `parecer`, `aprovado`, `validação`, `Safety Engine`.

- `professor`, `homologação`, `parecer`: **0 ocorrências**.
- `aprovado`: aparece apenas para afirmar que o projeto **não** está
  aprovado para uso assistencial real ou venda como sistema clínico de
  produção (`README.md`, `docs/COMMERCIAL_READINESS_AUDIT.md`).
- `validação`: aparece apenas em avisos de que a validação formal ainda
  é pendente e em itens de roadmap não concluídos.
- `docs/PR_ROADMAP_1_8_ACCEPTANCE.md`: o item "Regras clínicas
  versionadas, com fonte, vigência, responsável e aprovação" está
  **desmarcado**.

**Conclusão da busca: não existe nenhum registro da aprovação no
repositório.**

## Consequência

- A validação profissional da engine é tratada como **não comprovada
  para venda**. Nenhuma proposta comercial, demonstração ou conversa com
  hospital pode afirmar que a engine foi validada ou aprovada por
  profissionais habilitados.
- O status do repositório segue: **não aprovado para uso assistencial
  real ou venda como sistema clínico de produção**.

## O que falta para comprovar (item pendente — P1-2)

Formalizar essa validação **por escrito** ou **refazê-la de forma
documentada**:

1. Nome completo e vínculo do professor de back-end; nome completo e
   CRM do médico avaliador.
2. Data da aprovação e versão da engine/regras avaliadas
   (commit/versão do código).
3. Escopo: quais fluxos e regras foram avaliados (alergia, interação
   medicamentosa, dose, duplicidade, alto risco, dados incompletos).
4. Casos testados: conjunto de casos utilizado e resultados
   (sensibilidade/especificidade, falsos positivos e falsos negativos,
   quando aplicável).
5. Documento assinado pelos dois avaliadores (parecer ou relato),
   arquivado no repositório (em `docs/` ou referenciado a partir daqui),
   sem dados reais de pacientes.
6. Vigência e limitações da aprovação.

## Checklist de aceite

- [ ] Avaliadores identificados (nomes e credenciais)
- [ ] Data e versão da engine avaliada
- [ ] Escopo e casos testados registrados
- [ ] Resultados registrados
- [ ] Documento assinado arquivado no repositório
- [ ] `README.md` e `docs/COMMERCIAL_READINESS_AUDIT.md` atualizados
      com o novo status, somente após o item anterior

> Este documento registra a ausência de evidência. Ele não cria, por si
> só, nenhuma validação: só o cumprimento do checklist acima muda o
> status.
