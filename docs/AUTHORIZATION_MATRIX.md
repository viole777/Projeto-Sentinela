# Matriz de autorização — Sentinela

**Status:** primeira camada RBAC implementada na PR #54. Não representa certificação nem autorização clínica.

## Princípios

1. A sessão autentica a identidade; o backend decide a autorização.
2. Cada rota protegida de negócio exige uma permissão explícita.
3. A interface pode ocultar opções, mas nunca é a fronteira de segurança.
4. O papel técnico `admin` não recebe acesso clínico por curinga.
5. Se a consulta de permissões no PostgreSQL falhar, a operação é negada.
6. Os papéis padrão são reconciliados com esta matriz na inicialização. Concessões antigas dos papéis padrão são revogadas.
7. O escopo por unidade está aplicado às rotas legadas listadas na seção "Escopo por unidade nas rotas legadas". Escopo por setor, vínculo assistencial com o paciente e revisão independente BOLA/IDOR continuam pendentes (ver "Limitações declaradas").

## Papéis e responsabilidades

| Papel | Escopo de responsabilidade |
|---|---|
| `admin` | Administração técnica, usuários, perfis, unidades, módulos e configuração de segurança |
| `medico` / `cardiologist` | Fluxos médicos, consulta, prontuário, prescrição, exames e revisão clínica |
| `enfermagem` | Triagem, internação, exames e rotinas de enfermagem |
| `triagem` | Cadastro e leitura operacional de triagem, alertas e fila |
| `farmacia` | Prescrições, dispensação, estoque e compras |
| `atendimento` / `recepcao` | Cadastro e edição de dados básicos, agendamentos e acompanhamento domiciliar; sem alteração de CPF/CNS |
| `supervisor_cadastro` | Papel excepcional para correção de identificadores, concedido somente após autorização institucional formal |
| `direcao` | Relatórios, auditoria e visões administrativas limitadas |

## Permissões por domínio

| Domínio | Permissões |
|---|---|
| Painel | `dashboard.read` |
| Pacientes | `patients.read`, `patients.write`, `patients.identity.read`, `patients.identity.write`, `patients.identity.sensitive.write`, `records.read` |
| Agendamento | `appointments.read`, `appointments.write` |
| Triagem | `triage.read`, `triage.write`, `triage.close` |
| Consultas | `consultations.read`, `consultations.write`, `consultations.finalize` |
| Exames | `exams.read`, `exams.write`, `exams.results.write` |
| Prescrições | `prescriptions.read`, `prescriptions.write`, `prescriptions.dispense`, `prescriptions.validate` |
| Farmácia/estoque | `inventory.read`, `inventory.write`, `medications.read`, `purchasing.read` |
| Internação | `beds.read`, `hospitalizations.read`, `hospitalizations.write`, `internacoes.read`, `internacoes.write` |
| Atendimento domiciliar | `homecare.read`, `homecare.write`, `homecare.complete` |
| Alertas e IA | `alerts.read`, `alerts.resolve`, `ai.read` |
| Auditoria e relatórios | `audit.read`, `reports.read` |
| Fila e arquivos | `queue.call`, `files.read` |
| Administração | `users.read`, `users.write`, `professionals.read`, `professionals.write`, `roles.read`, `roles.write`, `permissions.read`, `units.read`, `units.write`, `settings.manage`, `modules.manage`, `safety.configure` |

## Regra de identidade cadastral

- `patients.identity.write` autoriza somente os campos básicos: nome, data de nascimento, sexo ao nascer, identidade de gênero, raça/cor, nome da mãe, município e CNES de origem.
- `recepcao` e `atendimento` recebem leitura e edição básica de identidade, mas **não** recebem `patients.identity.sensitive.write`.
- Alterações de CNS exigem `patients.identity.sensitive.write`. Essa permissão é concedida apenas ao papel dedicado `supervisor_cadastro`, que não é atribuído automaticamente a usuários.
- Toda alteração bem-sucedida gera evento `update` em `clinical_audit_events`. Tentativas sem autorização geram `access_denied`. Os metadados registram nomes dos campos e motivo, nunca os valores novos/antigos de CPF ou CNS.
- CPF permanece imutável nesta rota porque é chave relacional em tabelas clínicas legadas. Mesmo o papel especial recebe HTTP 409 para tentativa de troca de CPF, com evento de auditoria; a alteração só poderá ser habilitada após reindexação transacional e testes de todas as referências.

## Enforcement no backend

O middleware `backend/src/middleware/auth.js` fornece:

- `requireAuth()`: valida a sessão e, quando solicitado, restringe papéis sem permitir que um curinga contorne a lista.
- `requirePermission("dominio.acao")`: consulta a matriz efetiva no servidor e nega acesso quando a permissão não existe ou a fonte de autorização está indisponível.

As rotas de negócio do `backend/server.js` usam permissões específicas. Rotas legadas sem implementação não são montadas; os módulos ativos devem apontar para APIs versionadas com validação e autorização próprias.

## Testes

`tests/authorization.test.js` cobre:

- negação de acesso clínico ao administrador técnico sem permissão clínica;
- impossibilidade de curinga de sessão contornar restrição explícita de papel;
- autorização de ação permitida;
- rejeição de permissões antigas armazenadas na sessão;
- falha fechada quando a fonte de autorização está indisponível;
- tratamento de cookie malformado.

`tests/bola-idor-scope.test.js` cobre o escopo por unidade nas rotas legadas: acesso entre unidades negado, paciente sem unidade negado, ausência de unidade ativa negada, registro órfão excluído da lista e CPF mascarado sem `patients.identity.read`.

## Escopo por unidade nas rotas legadas

Implementado na branch `feat/bola-idor-scope` (P0-1, parcial — ver limitações declaradas abaixo). A unidade ativa vem da sessão (`req.user.unit`, definida no login e alterável somente via `POST /api/v1/units/active`, com vínculo validado em `user_unit_memberships`). O filtro vive em `backend/src/services/legacyScope.js` e é aplicado nas rotas legadas de `backend/server.js`; a plataforma clínica versionada (`/api/v1/*`) já filtrava por unidade no PostgreSQL e não foi alterada.

Comportamento (falha fechada):

- Sem unidade ativa na sessão, a rota responde HTTP 409 com `codigo: UNIT_CONTEXT_REQUIRED` (mesmo código da plataforma clínica).
- Paciente de outra unidade, ou sem unidade atribuída, é tratado como fora de escopo: listas o excluem; acesso direto responde HTTP 403 com `codigo: SCOPE_DENIED` e gera evento de auditoria `*_acesso_negado` (com `pacienteId` interno, sem CPF).
- O paciente é a âncora de escopo: triagens, consultas, exames, internações, atendimentos, alertas e atendimentos domiciliares são filtrados pela unidade do paciente que referenciam (`pacienteCpf`). Registros órfãos (paciente inexistente) são excluídos das listas.
- Pacientes criados via `POST /atendimento` recebem a unidade ativa (`unidade`); a unidade é preservada no espelho Postgres (`readAllFromPostgres`) e no sync (`syncPatients`, com `COALESCE` para não apagar atribuição existente). Paciente existente sem unidade recebe a unidade no primeiro contato de escrita; paciente de outra unidade não pode ser alterado por essa rota.
- CPF minimizado por permissão: papéis com `patients.identity.read` recebem o CPF completo (o frontend legado usa o CPF como chave de fluxo entre lista → triagem → prontuário); sem essa permissão, o CPF volta mascarado (`123***.***-01`, mesmo formato de `resourceScope.js`) em `GET /pacientes`, `GET /prontuario/:cpf` e `GET /alertas`. A unidade atribuída nunca é exposta na resposta.

Rotas cobertas: `GET /pacientes`, `GET /triagem`, `GET /triagens`, `GET /prontuario/:cpf`, `GET /consultas/fila`, `GET /fila`, `GET /atendimentos`, `GET /ia/resumo/:cpf`, `GET /alertas`, `GET /medicacoes`, `GET /exames`, `GET /internacoes`, `GET /atendimentos-casa`, `GET /farmacia/prescricoes`, `POST /atendimento`, `POST /triagem`, `POST /triagem/:id/encerrar`, `POST /consulta`, `POST /safety/preview`, `POST /finalizar`, `POST /exames`, `POST /exames/:id/resultado`, `POST /internacoes`, `POST /atendimento-casa`, `POST /atendimento-casa/:id/concluir`, `POST /alertas/:id/resolver`, `POST /tv/chamar`.

Testes negativos em `tests/bola-idor-scope.test.js` (executado em `npm run test:unit`): acesso entre unidades negado, paciente sem unidade negado, sem unidade ativa negado (409), registro órfão excluído da lista, CPF mascarado sem `patients.identity.read` e fiação de cada rota coberta no `server.js`.

### Limitações declaradas (para avaliação — TCC/demo, não produção clínica)

- **Revisão independente BOLA/IDOR pendente.** Este trabalho é a correção + testes automatizados; não houve pentest nem revisão independente, e isso não deve ser afirmado.
- **Vínculo assistencial (care team) não é exigido.** O filtro é por unidade, não por vínculo explícito com o paciente nem por setor. As tabelas `patient_resource_access` e `care_team_assignments` (ver `resourceScope.assertCareTeamAccess`) existem, mas as rotas legadas não as consultam.
- **Rotas sem escopo:** `GET /dashboard`, `GET /relatorios`, `GET /auditoria`, `GET /leitos`, `GET /estoque`, `GET /compras/sugestao`, `GET /usuarios`, `GET /profissionais`, `GET /setores`, `GET /tv/chamada` e `GET /safety/regras` não filtram por unidade. O dashboard e os relatórios agregam totais de todas as unidades; a auditoria expõe eventos com CPF em `detalhes`. Exceção: a fila assistencial e o contador de triagens abertas do dashboard são limitados ao que o perfil pode ver (`triage.read` vê todas; `consultations.queue.read` vê só as aguardando atendimento; sem acesso clínico, 0), para o contador não contradizer a fila exibida.
- **CPF completo para papéis com `patients.identity.read`.** Médico, cardiologia, enfermagem, recepção, atendimento, triagem e supervisor de cadastro recebem o CPF completo nas listas porque o frontend legado usa o CPF como chave de fluxo. A troca dessa chave pelo `id` interno do paciente é trabalho futuro.
- **`perfil` continua na lista de pacientes.** `GET /pacientes` devolve o perfil cardiovascular completo; a minimização ali cobre o CPF e a unidade, não o perfil.
- **Pacientes sem unidade ficam invisíveis.** Registros legados e pacientes importados por `database/migrate-json-to-postgres.js` sem `unit_id` não aparecem em nenhuma unidade até receberem atribuição (ou serem tocados por uma escrita na unidade correta, que carimba a unidade).
- **Leito não verificado em `POST /internacoes`.** O paciente é verificado; o leito ocupado pode pertencer a outra unidade. Mesma ressalva para `GET /leitos` (sem filtro).
- **Alertas sem paciente permanecem visíveis.** Em `GET /alertas`, alertas sem `pacienteCpf` não carregam dado de paciente e não são filtrados; em `POST /alertas/:id/resolver`, o mesmo caso não é verificado.
- **Sem RLS no PostgreSQL.** O filtro é aplicado na aplicação, não por Row-Level Security no banco; acesso direto ao banco fora da aplicação não é restringido por estas regras.
- **Oráculo 404/403 residual.** Em acessos por id (ex.: triagem inexistente vs. triagem de outra unidade), a ordem das verificações pode revelar a existência do registro.
- **Usuários sem unidade ativa recebem 409.** Contas sem vínculo em `user_unit_memberships` não acessam as rotas cobertas até que um administrador atribua uma unidade (`PUT /api/v1/admin/users/:userId/units`).

## Pendências para completar autorização contextual

- Escopo por unidade nas rotas legadas: implementado (ver seção própria). Falta aplicar às rotas restantes (`/dashboard`, `/relatorios`, `/auditoria`, `/leitos`, `/estoque` e demais listadas nas limitações declaradas).
- Escopos por setor associados ao usuário.
- Vínculo assistencial explícito com o paciente e validade temporal desse vínculo.
- Filtros de linha no PostgreSQL para pacientes, triagens, prontuários, consultas, exames, internações e arquivos. (Parcial: a plataforma clínica versionada já filtra por unidade; as rotas legadas filtram em aplicação, sem RLS.)
- Minimização de campos retornados por papel e finalidade. (Parcial: CPF por permissão nas rotas cobertas; `perfil` ainda integral em `GET /pacientes`.)
- Testes negativos BOLA/IDOR para cada endpoint e tentativa entre unidades. (Parcial: cobertos os endpoints listados na seção de escopo; falta cada endpoint restante e revisão independente BOLA/IDOR.)
- Processo de concessão, revisão periódica e revogação de permissões individuais.

**Não usar dados reais de pacientes para validar a matriz.** Usar contas e registros sintéticos em ambiente isolado.


## Complemento — PR de fluxos operacionais e autorização de interface

A interface React passa a aguardar a resposta de `/me` antes de renderizar as rotas protegidas. A matriz de caminhos do frontend é explícita: caminho sem permissão mapeada não aparece na navegação e o acesso direto à URL é negado. Isso é uma camada de UX; a autorização real continua sendo responsabilidade do middleware do backend.

Foram criadas áreas operacionais conectadas aos endpoints existentes:
- **Recepção:** cadastro/atualização de paciente e abertura de atendimento, com encaminhamento para a fila.
- **Triagem:** consulta à lista de pacientes e à fila, registro de sintomas e sinais observados, e acompanhamento do estado.
- **Atendimento médico:** fila de triagens pendentes e registro de consulta, com a verificação de segurança mantida no servidor.

Ao persistir uma consulta, a triagem vinculada passa ao estado `atendida`; a triagem não é excluída. Uma segunda tentativa de registrar consulta para a mesma triagem é recusada com HTTP 409.

A matriz de papéis padrão permanece segregada: recepção pode abrir atendimentos, triagem pode registrar avaliações e o perfil médico pode registrar consultas. Esses fluxos ainda são protótipos operacionais e não substituem validação clínica, escopo por paciente/unidade, transações e auditoria durável.


## Integração de estoque e dispensação — etapa seguinte

- O cadastro e a consulta de lotes usam `/api/v1/medication-lots`, com validação do catálogo RENAME, validade, saldo e escopo por unidade.
- A tela de dispensação usa `/api/v1/dispensations`; o backend exige prescrição vigente e aprovada, confere saldo prescrito e executa baixa FEFO com bloqueio transacional dos lotes, evento de dispensação e auditoria.
- O histórico de dispensações é consultado em `/api/v1/dispensations` e permanece limitado à unidade da sessão.
- Perdas, ajustes e transferências de estoque ainda exigem endpoints próprios e não devem ser simulados pelo cadastro de lotes.


## Incidentes, protocolos e estoque

- Incidentes são registrados em `/api/v1/incidents` como eventos append-only, com categoria e gravidade controladas. O registro inicial não equivale à investigação ou encerramento.
- Protocolos são cadastrados em `/api/v1/protocols` como minutas versionadas; a criação não aprova nem publica conteúdo clínico.
- Entradas, perdas e ajustes de estoque são registrados em `/api/v1/stock-movements`. O saldo do lote é atualizado sob bloqueio transacional e cada movimentação gera evento imutável e auditoria na mesma transação.
- Transferências entre unidades, inventário físico e aprovação/publicação formal de protocolos permanecem fora desta etapa.


## Compras e escalas profissionais

- Solicitações de compras usam `GET/POST /api/v1/purchase-requests`; o backend fixa a unidade e o solicitante a partir da sessão, valida item/quantidade/prioridade/justificativa e grava auditoria.
- Decisões usam `POST /api/v1/purchase-requests/:id/decision`. Somente `purchasing.approve` pode decidir; quem solicitou não pode aprovar nem rejeitar a própria solicitação. Rejeição exige justificativa.
- O papel `farmacia` pode abrir solicitações (`purchasing.write`), mas não aprová-las. O papel `direcao` pode aprovar/rejeitar (`purchasing.approve`).
- Escalas usam `GET/POST /api/v1/professional-shifts`, vinculam profissional ativo registrado na unidade, limitam plantões a 24 horas e bloqueiam sobreposições sob bloqueio transacional do vínculo profissional.
- Transições de plantão usam `POST /api/v1/professional-shifts/:id/status`; somente direção recebe `professionals.schedule.write`. Troca de plantão e frequência ainda não estão implementadas.

## Validação interna de lotes de faturamento

- Lotes são criados e consultados em `/api/v1/billing-batches`; os registros vinculados precisam pertencer à unidade e ao domínio de faturamento, e não podem estar em outro lote ativo.
- Somente `billing.validate` permite validar ou rejeitar lotes. A permissão é concedida ao papel `direcao`; a criação continua sob `billing.write`.
- `POST /api/v1/billing-batches/:id/validate` confere unidade, tipo de registro, instrumento, competência, código de procedimento e quantidade. As inconsistências são persistidas em `validation_summary`, auditadas e devolvidas como HTTP 422.
- `POST /api/v1/billing-batches/:id/reject` exige justificativa e só opera sobre lotes pendentes. Transições inválidas retornam HTTP 409.
- A validação é administrativa/estrutural. Não valida código contra tabela SIGTAP vigente, não aplica regras oficiais AIH/BPA/APAC, não calcula valores, não gera arquivo e não transmite produção.
