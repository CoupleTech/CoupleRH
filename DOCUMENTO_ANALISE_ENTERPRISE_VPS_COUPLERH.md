# CoupleRH v2.0 Enterprise — Análise Técnica Completa, Arquitetura VPS Oracle (PostgreSQL 17 Puro) & Blueprint de Evolução (Padrão Apdata / TOTVS / ADP)

| Item | Detalhe |
|---|---|
| **Versão / Data** | 2.1 (100% Open-Source / PostgreSQL Puro) · 19/11/2026 |
| **Repositório Oficial v2.0** | `https://github.com/cf95souza/CoupleRHVPS.git` *(histórico zerado via `git init -b main`)* |
| **Decisão Arquitetural** | **Zero Supabase · Zero Vercel · 100% Código Aberto na VPS Oracle Cloud Always Free (ARM64)** |
| **Escopo** | Auditoria real do código-fonte legado, criação de **novo repositório Git limpo**, migração completa para **PostgreSQL 17 puro + API REST/Worker Node.js 22 (Fastify + `pg-boss`) + React 19 + Caddy TLS**, **Autenticação própria + MFA TOTP**, **Controle de Perfis (RBAC Dinâmico + Escopo + Sigilo Salarial)**, **Motor de Folha nível Apdata / TOTVS / ADP**, **Ponto Eletrônico com Geolocalização & Portal 2.0** e **eSocial Real** |
| **Infraestrutura Alvo** | VPS Oracle Cloud Always Free (`VM.Standard.A1.Flex` — ARM64 Ampere, até 4 OCPUs, 24 GB RAM, 200 GB Block Volume + 20 GB OCI Object Storage Always Free) |
| **Stack 100% Open-Source** | **Banco:** PostgreSQL 17 oficial (`postgres:17-alpine`) · **Backend & Workers:** Node.js 22 + Fastify + TypeScript + Zod + `pg` + `pg-boss` + Argon2id + `otplib` · **Núcleo de Cálculo:** `packages/payroll-core` (TS puro) · **Frontend:** React 19 + Vite 8 + Tailwind 4 · **Proxy/TLS:** Caddy 2 (Let's Encrypt automático) · **Storage:** Volume local criptografado servido por URLs assinadas HMAC-SHA256 + sync 3-2-1 OCI |
| **Como o agente deve usar** | Este documento define **o diagnóstico real do legado, a arquitetura PostgreSQL puro, os algoritmos, o SQL e os critérios de aceite**. O arquivo `fase.md` define **a ordem obrigatória de execução (V0 a V10), status e Gates**. Antes de implementar qualquer tarefa (`REPO-xx`, `VPS-xx`, `SEC-xx`, `RBAC-xx`, `BUG-xx`, `FOLHA-xx`, `CONT-xx`, `PONTO-xx`, `ESOC-xx`, `ENT-xx`), leia integralmente a seção correspondente aqui e escreva o teste TDD primeiro. |

> **Diretrizes Inegociáveis de Engenharia (v2.0)**
> 1. **Zero Lock-in Proprietário / Zero Supabase:** Proibido importar `@supabase/supabase-js`, depender de `auth.users`, `auth.uid()`, `storage.objects`, PostgREST, GoTrue, Kong ou Edge Functions Deno no novo repositório. Todo acesso a dados passa exclusivamente pela **API REST Fastify** autenticada + **PostgreSQL 17 puro** com RLS nativo via `SET LOCAL app.current_*`.
> 2. **Novo Repositório com Histórico Zerado:** A auditoria detectou credenciais de administrador em texto claro commitadas no histórico legado (`test_db*.js`). O novo repositório **NÃO pode** clonar o `.git` atual — nasce de `git init -b main` limpo, com rotação imediata das senhas do ambiente legado.
> 3. **Regra Legal e Alíquotas:** Nenhum agente deve inventar alíquotas, faixas, tetos ou regras sindicais. Toda tabela legal reside versionada em `legal_versions` / `inss_parameters` / `irrf_parameters` / `general_legal_parameters` / `collective_agreements` e é validada pelo contador da empresa.
> 4. **Invariantes do Motor:** Zero cálculo legal no frontend · Zero `eval()`/`new Function()` · Zero `float` para dinheiro (`money.ts` / centavos inteiros HALF_UP) · Memória de cálculo obrigatória · Imutabilidade de folha fechada, ponto original e logs de auditoria.

---

# 1. Sumário Executivo da Auditoria do Código Legado (v1)

O **coupleRH v1** construiu uma fundação valiosa de domínio: 80+ tabelas modeladas, aritmética monetária em centavos (`money.ts`), parser de fórmulas próprio com AST sem `eval` (`RubricFormulaParser.ts`), validador estrito de tabelas legais (`LegalTableValidator.ts`), motor de jornada CLT (`workShiftEngine.ts`), trilha imutável de ponto REP-P e assinatura eletrônica com manifesto SHA-256.

Contudo, a auditoria linha a linha do código-fonte revelou **4 blocos críticos** que justificam plenamente a migração limpa para **PostgreSQL 17 puro + Backend Fastify na VPS Oracle**:

| Bloco | Achados Críticos Comprovados no Código Legado | Severidade |
|---|---|---|
| **1. Infra, Migrations e Higiene do Repo** | (a) **10 tabelas obrigatórias + 1 RPC** usadas em produção (`workplaces`, `employee_deductions`, `general_legal_parameters`, `legal_versions`, `inss_parameters`, `irrf_parameters`, `sectors`, `cost_centers`, `holidays`, `contract_types` + `import_afd_punch_records`) **não existem em `supabase/migrations/`** — subir migrations limpas quebra em `00068`, `00075` e `00078`.<br>(b) Divergência de nome `benefit_catalogs` (frontend) vs `benefits_catalog` (`payroll-engine/index.ts:279`).<br>(c) **Credenciais reais em texto claro** em `test_db*.js` na raiz + 40 `.sql` e 31 `.cjs`/`.js` soltos + `supabase/.temp/` versionado.<br>(d) **95 de 157 arquivos do frontend** acessam 73 tabelas diretamente pelo browser (PostgREST), dificultando sigilo salarial, mascaramento real e controle fino de API. | 🔴 Bloqueador |
| **2. Segurança, Autenticação e Controle de Perfis (RBAC)** | (a) **RBAC 100% desconectado da aplicação:** `RBACService` nunca é executado fora de testes; `AuthContext` não carrega `role`/`permissions`/`scopes`; `ProtectedRoute` só checa `if (!session)`; `DashboardLayout` exibe todos os 31 menus a qualquer usuário.<br>(b) **Escalada de privilégio para `system_admin`:** `invite-user` não checa role do chamador e faz `upsert` em `tenant_users`; `update_tenant_user_access` (`00105`) deixa `dp_analyst` promover até `system_admin`.<br>(c) **IDOR total no Portal do Colaborador:** `/portal/login` não usa sessão real (`localStorage` + ~15 RPCs `anon`), expondo CPF, salário, dados bancários, PIX, holerites e ponto de qualquer `worker_id`; bucket `employee-documents` (RG/CPF/CNH) é `public = true` e `private-documents` permite leitura cross-tenant.<br>(d) **Endpoints/RPCs sem proteção:** `termination-engine` sem auth (`CORS *`); `sign-document` não valida JWT; `save_payroll_period` aberta a `authenticated`; bug SQL `NULL NOT IN` em `close_payroll_period`/`reopen_payroll_period`; `is_active = FALSE` ignorado.<br>(e) **Zero escopo organizacional** (gestor vê salários de toda a empresa) e **zero sigilo salarial / ocultação de CID-10**. | 🔴 Crítico (P0) |
| **3. Bugs de Runtime no Motor Atual** | (a) **Férias quebram sempre:** `payroll-engine/index.ts:628` referencia `fixedEventsByContract` (inexistente → `ReferenceError`); `Vacations/Wizard.tsx` cria período com `status: 'OPEN'` e solicitação `'REQUESTED'`.<br>(b) **1ª parcela 13º quebra sempre:** `index.ts:693` exclui rubrica `903`, mas `602` gera FGTS → erro 422.<br>(c) **Ponto → Folha zera HE/Noturno/Faltas:** grava `amount: 0`, tratado como `MANUAL_VALUE_ZERO`.<br>(d) **Consolidação T16 INSS quebra:** `index.ts:1018` chama `sumMoney(sum, val)` em vez de `addMoney` (`TypeError`).<br>(e) **Wizard de Rubricas incompatível:** gera variáveis em inglês (`SALARY`, `MINIMUM_WAGE`) que quebram o motor (`SALARIO_BASE`, `SALARIO_MINIMO`).<br>(f) **Duplo FGTS na 2ª parcela 13º**, **dupla dedução de INSS no IRRF da rescisão**, **dupla subtração de INSS na complementar**, **guias INSS/IRRF zeradas** (`payrollObligationsService.ts:638` omite `id`), tabela inexistente `employee_leaves` na pré-folha e `DAGResolver` confundindo `101`/`150`/`806`. | 🔴 Crítico (P0) |
| **4. Gap de Domínio vs. Apdata / TOTVS / ADP** | Ausência de: **IRRF Regime de Caixa**; **Pensão Alimentícia sobre Líquido (cálculo circular Pensão ↔ IRRF) e multi-beneficiário**; **Afastamentos (`leaves`) no motor** (auxílio-doença 15d, acidente trabalho c/ FGTS, maternidade com dedução DCTFWeb); **Salário-Família**; **Múltiplos Vínculos (`indMV`)**; **Motor de Médias por CCT** (`variableAverages = 0` hardcoded); **Sindicatos/CCT**; **Dissídio Retroativo multi-competência + RRA**; **Categorias especiais** (Pró-Labore 11%, RPA/Autônomo, Estagiário, Intermitente, Horista/Comissionista); **Prioridade de descontos + Estouro `499`/`899` + Margem 35%**; **Rateio multi-CC/Tomadores/CNO**; **Provisões acumuladas com baixa**; **Rescisão unificada + Complementar**; **Worker assíncrono em lotes**; **Anti-spoofing GPS / Múltiplos locais / Offline PWA / Aprovação do Gestor**; **eSocial real A1/mTLS**. | 🟠 Evolução Enterprise |

---

# 2. Arquitetura Alvo 100% Open-Source na VPS Oracle Cloud Always Free (ARM64)

## 2.1 Capacidade da VPS Oracle Cloud Always Free (`VM.Standard.A1.Flex`)
- **4 OCPUs ARM64 (Ampere Altra)** · **24 GB RAM** · **200 GB SSD Block Volume** · **10 TB/mês de saída** · **20 GB OCI Object Storage Always Free** (para backups 3-2-1).

## 2.2 Topologia Ultra Enxuta, Soberana e Sem Supabase (~1,5 GB RAM em idle!)

Ao eliminar toda a pilha Supabase (Kong, GoTrue, PostgREST, Storage API, Edge Runtime, Realtime, Vector, Studio), ficamos com apenas **3 containers core 100% código aberto** + **1 monitor leve**:

```
                        Internet (HTTPS 443 / HTTP 80)
                                      │
                        ┌─────────────▼─────────────┐
                        │   Caddy 2 (Apache 2.0)    │
                        │   TLS Let's Encrypt auto  │
                        │   HSTS + CSP + Gzip/Zstd  │
                        └──────┬────────────┬───────┘
                               │            │
          app.seudominio.com   │            │   api.seudominio.com
                               ▼            ▼
                 ┌─────────────────┐  ┌─────────────────────────────────────┐
                 │  Frontend SPA   │  │   CoupleRH API & Worker (Node 22)   │
                 │  React 19 dist/ │  │   Fastify + TypeScript + Zod + pg   │
                 │  (no-store em   │  │   • Auth Própria (Argon2id + JWT +  │
                 │   version.json) │  │     Refresh Cookie + MFA otplib)    │
                 └─────────────────┘  │   • RBAC + Escopo + Sigilo Salarial │
                                      │   • Módulos REST (Org, DP, Ponto,   │
                                      │     Folha, Portal, Docs, SST, BI)   │
                                      │   • packages/payroll-core (Motor)   │
                                      │   • pg-boss Workers (Folha Lotes,   │
                                      │     eSocial A1/mTLS, Cron Alertas)  │
                                      │   • Storage Local + Signed URLs HMAC│
                                      └──────────┬───────────────┬──────────┘
                                                 │               │
                                 Rede Docker Interna             │
                                                 ▼               ▼
                           ┌──────────────────────────┐  ┌─────────────────────┐
                           │ PostgreSQL 17 Oficial    │  │ Volume Local SSD    │
                           │ (postgres:17-alpine)     │  │ /var/lib/couplerh/  │
                           │ • 100% SQL puro + pg_boss│  │   storage/          │
                           │ • RLS via SET LOCAL app.*│  │   backups/          │
                           │ • shared_buffers = 4GB   │  │ + rclone sync 3-2-1 │
                           │ • audit.logs imutável    │  │   OCI Object Storage│
                           └──────────────────────────┘  └─────────────────────┘
```

### Ganhos Diretos de Usar PostgreSQL 17 Puro + API Própria (vs. Supabase)
1. **100% Código Aberto e Soberano:** Sem dependência de imagens customizadas, contratos de BaaS ou mudanças de licença/versão. Tudo roda com `postgres:17-alpine`, `node:22-alpine` e `caddy:2-alpine` (ARM64 nativos).
2. **Segurança Muito Superior (Defesa em Profundidade):** O browser **nunca mais acessa tabelas diretamente**. Toda leitura/escrita passa por endpoints REST validados com **Zod**, aplicando **RBAC + Escopo + Sigilo Salarial** na API **e** reforçando **Row Level Security nativo no PostgreSQL 17** via `SET LOCAL app.current_user_id / app.current_tenant_id / app.current_role_id` dentro de cada transação!
3. **Consumo Mínimo de Memória (~1,2 a 1,8 GB de 24 GB):** Sobram **> 22 GB de RAM** livres para o cache do PostgreSQL 17 (`shared_buffers=4GB`, `effective_cache_size=12GB`) e processamento paralelo de folha.
4. **Zero Timeout & eSocial Nativo:** `pg-boss` usa o próprio PostgreSQL 17 como fila transacional durável (sem nem precisar de Redis!) para processar folhas de milhares de contratos em chunks, disparar notificações agendadas e transmitir XML-DSig/mTLS com certificado A1 via OpenSSL nativo do Node.js.
5. **Segurança de Rede na Oracle Cloud:**
   - OCI VCN Security List + `ufw` (Ubuntu 24.04 ARM64): abrir publicamente **apenas 80/TCP e 443/TCP**.
   - SSH (22) restrito a chave pública + **Tailscale/WireGuard** + `fail2ban`.
   - PostgreSQL (`5432`) e API (`4000`) ligados exclusivamente à rede Docker interna (nunca expostos na internet).
6. **Tuning do PostgreSQL 17 (para 24 GB RAM / 4 OCPU ARM64):**
   ```ini
   shared_buffers = 4GB
   effective_cache_size = 12GB
   maintenance_work_mem = 512MB
   work_mem = 32MB
   wal_buffers = 16MB
   max_connections = 150
   checkpoint_completion_target = 0.9
   random_page_cost = 1.1
   effective_io_concurrency = 200
   max_worker_processes = 4
   max_parallel_workers = 4
   ```

---

# 3. Especificação Executável por Fase e Código de Tarefa (Instruções para o Agente)

---

## FASE V0 — Novo Repositório Git Limpo, Monorepo Open-Source & Baseline PostgreSQL 17 Puro (`REPO-01` a `REPO-06`)

### `REPO-01` — Rotação de Credenciais e Criação do Repositório Limpo (`git init` Zerado)
- **Problema real:** `test_db.js`, `test_db_fix.js`, `test_db_rubrics.js`, `test_engine.js`, `test_folha_mensal.js` versionaram e-mail e senha de admin no Git legado; `supabase/.temp/` versionou `project-ref` (`wcvgpnmaryumfcfwyrrj`) e `org_id`.
- **Como o agente deve fazer:**
  1. **Não clonar nem copiar `.git`** do repositório legado. Criar novo repositório local limpo com `git init -b main` e configurar o remoto oficial `git remote add origin https://github.com/cf95souza/CoupleRHVPS.git`.
  2. Migrar **apenas** código de domínio aproveitável (`src/`, `public/`, `docs/` higienizada, `skills/`, `fase.md`, `documentacao.md`, `database.md`, `DOCUMENTO_ANALISE_ENTERPRISE_VPS_COUPLERH.md`, `.oxlintrc.json`, configs de TS/Vite/Vitest).
  3. **Excluir definitivamente:** pasta `supabase/` inteira após extrair `packages/payroll-core`, todos os 40 `.sql` soltos na raiz, todos os 31 scripts `.cjs`/`.js` da raiz, `vercel.json`, `fase-old.md`, `DOCUMENTO_MELHORIAS_PRODUCAO_COUPLERH.md`, `src/dependents_schema_tmp.txt`, `src/App.tsx` (tela "Fase 0" órfã), páginas órfãs (`EmployeeDetails.tsx`, `EmployeeForm.tsx`, `Employees.tsx`, `Benefits/Catalog.tsx`) e hardcode de nomes reais em `afdImportService.ts:183`.
  4. Remover `@supabase/supabase-js` e `dotenv` do frontend; renomear o pacote raiz para `couplerh`.
  5. Configurar `.gitignore` bloqueando `.env*` (exceto `.env.example`), `*.pfx`, `*.p12`, `backups/`, `docker/volumes/`, `dist/`, `node_modules/`.
- **Aceite:** `git log` nasce limpo; busca global por `supabase`, `wcvgpnmaryumfcfwyrrj`, `vercel.app`, `couplerh.com.br`, senhas ou nomes próprios hardcoded retorna **0 ocorrências** (exceto histórico documental se citado).

### `REPO-02` — Estruturação do Monorepo Open-Source (`packages/payroll-core`, `apps/api`, `apps/web`)
- **Como o agente deve fazer:**
  1. Configurar npm workspaces:
     - `packages/payroll-core`: núcleo TypeScript puro extraído de `payroll-engine/{engine,legal,rubrics,utils}/` + `workShiftEngine.ts`, `afdParser.ts`, `timeBankService.ts`, `timeTrackingGeoService.ts`, `documentSignatureModel.ts`, `numberToWordsPtBr.ts` — **zero dependência de browser, HTTP ou banco**.
     - `apps/api`: servidor **Node.js 22 + Fastify 5 + TypeScript + Zod + `pg` + `pg-boss` + `argon2` + `otplib` + `nodemailer` + `pdf-lib` + `qrcode` + Pino**.
     - `apps/web`: frontend **React 19 + Vite 8 + Tailwind 4** com `src/config/env.ts` parametrizado por `VITE_API_URL`, `VITE_APP_PUBLIC_URL`, `VITE_ESOCIAL_ENVIRONMENT`.
  2. Parametrizar `ALLOWED_ORIGINS` e `APP_PUBLIC_URL` no backend via `.env`.
- **Aceite:** `npm run lint && npm run typecheck && npm run test && npm run build` verdes em todos os workspaces.

### `REPO-03` — Baseline SQL 100% PostgreSQL 17 Puro (`apps/api/db/migrations/0001_baseline_schema.sql`)
- **Problema real:** 10 tabelas obrigatórias + 1 RPC faltavam em `supabase/migrations/`; 40 migrations dependiam de `auth.uid()`, `auth.users`, `anon`/`authenticated`/`service_role` e `storage.objects`; `benefit_catalogs` vs `benefits_catalog` estavam divergentes.
- **Como o agente deve fazer:**
  1. Criar runner de migrations versionado (`apps/api/db/migrate.ts` com tabela `public.schema_migrations(version TEXT PRIMARY KEY, checksum TEXT, applied_at TIMESTAMPTZ)`).
  2. Construir `apps/api/db/migrations/0001_baseline_schema.sql` **100% PostgreSQL 17 puro e auto-contido**:
     - `CREATE EXTENSION IF NOT EXISTS "uuid-ossp";`
     - `CREATE EXTENSION IF NOT EXISTS pgcrypto;`
     - `CREATE EXTENSION IF NOT EXISTS pg_trgm;`
     - `CREATE SCHEMA IF NOT EXISTS audit;`
     - **Tabelas de Identidade & Segurança Próprias (substituindo `auth.*` e `storage.*`):**
       - `public.users (id UUID PK, email CITEXT UNIQUE, cpf VARCHAR(11), password_hash TEXT NOT NULL, full_name TEXT, phone TEXT, email_verified_at TIMESTAMPTZ, failed_login_attempts INT DEFAULT 0, locked_until TIMESTAMPTZ, must_change_password BOOLEAN DEFAULT FALSE, is_active BOOLEAN DEFAULT TRUE, last_login_at TIMESTAMPTZ, created_at, updated_at)`
       - `public.user_sessions (id UUID PK, user_id UUID FK users, refresh_token_hash TEXT UNIQUE NOT NULL, aal TEXT DEFAULT 'aal1', ip_address INET, user_agent TEXT, expires_at TIMESTAMPTZ NOT NULL, revoked_at TIMESTAMPTZ, last_seen_at TIMESTAMPTZ, created_at)`
       - `public.user_mfa_factors (id UUID PK, user_id UUID FK users, factor_type TEXT DEFAULT 'TOTP', friendly_name TEXT, secret_encrypted TEXT NOT NULL, recovery_codes_hash JSONB, is_verified BOOLEAN DEFAULT FALSE, verified_at TIMESTAMPTZ, created_at)`
       - `public.auth_tokens (id UUID PK, user_id UUID FK users, token_type CHECK ('INVITE', 'PASSWORD_RESET', 'PORTAL_ACTIVATION', 'SIGN_OTP'), token_hash TEXT NOT NULL, metadata JSONB, expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ, attempts INT DEFAULT 0, created_at)`
       - `public.stored_files (id UUID PK, tenant_id UUID FK tenants, worker_id UUID, category TEXT, original_name TEXT, mime_type TEXT, byte_size BIGINT, sha256_hash TEXT NOT NULL, storage_rel_path TEXT UNIQUE NOT NULL, is_private BOOLEAN DEFAULT TRUE, uploaded_by UUID FK users, deleted_at TIMESTAMPTZ, created_at)`
     - **Funções de Contexto de Sessão PostgreSQL Puro (substituindo `auth.uid()`):**
       ```sql
       CREATE OR REPLACE FUNCTION public.current_app_user_id() RETURNS UUID
       LANGUAGE sql STABLE AS $$
         SELECT NULLIF(current_setting('app.current_user_id', true), '')::uuid;
       $$;

       CREATE OR REPLACE FUNCTION public.current_app_tenant_id() RETURNS UUID
       LANGUAGE sql STABLE AS $$
         SELECT NULLIF(current_setting('app.current_tenant_id', true), '')::uuid;
       $$;
       ```
     - Todas as 80+ tabelas de negócio do CoupleRH (incluindo as 10 antes ausentes: `workplaces`, `employee_deductions`, `legal_versions`, `inss_parameters`, `irrf_parameters`, `general_legal_parameters`, `sectors`, `cost_centers`, `holidays`, `contract_types`), unificando definitivamente em **`public.benefit_catalogs`**, trocando todas as FKs de `auth.users` para `public.users`, e instalando triggers de auditoria `audit.audit_trigger_func()` (lendo `current_app_user_id()`!) + triggers de imutabilidade em `audit.logs`, `time_punch_records`, `signatures_log`, `document_events`, `payslips`, `payslip_items`, `payroll_memory_calc`, `payroll_company_taxes`.
  3. Criar `apps/api/db/seeds/001_system_and_legal_2026.sql` com seeds limpos (catálogo de ~28 permissões, 8 papéis padrão, rubricas base CLT v2 com incidências contextuais, parâmetros legais 2026 de referência).
- **Aceite:** Subir container `postgres:17-alpine` limpo, executar `migrate.ts` + `seeds` com **0 erros SQL** e validar integridade de todas as tabelas, índices, FKs e triggers.

### `REPO-04` — Script ETL de Migração de Dados (Legado → PostgreSQL 17 Puro)
- **Como o agente deve fazer:** Criar `apps/api/db/etl/import_from_legacy.ts` idempotente e auditável que lê um dump JSON/SQL higienizado do banco antigo, migra `auth.users` → `public.users` (preservando IDs UUID para manter integridade de histórico e `audit.logs`; marcando `must_change_password = true` ou preservando hashes bcrypt compatíveis se desejado), migra todas as tabelas de negócio, mapeia `benefits_catalog` → `benefit_catalogs`, copia arquivos de storage para `/var/lib/couplerh/storage` populando `stored_files` e emite relatório de reconciliação (contagem de linhas + soma de `payslips.net_salary` + saldos de `time_bank_accounts` + hashes H1/H2 de `employee_documents`).
- **Aceite:** Dry-run executado em dump de teste com divergência `R$ 0,00` e 100% de integridade referencial.

### `REPO-05` e `REPO-06` — CI com Postgres 17 Oficial + Documentação Sincronizada
- **Como o agente deve fazer:** Configurar `.github/workflows/ci.yml` com 5 gates (`lint`, `typecheck`, `test`, `build`, `db-migration-check` em `services: postgres:17-alpine`) e gerar `database.md` + `documentacao.md` do novo repositório 100% sincronizados com `0001_baseline_schema.sql`.
- **Aceite:** Pipeline CI verde em todos os 5 gates.

---

## FASE V1 — Infraestrutura VPS Oracle Cloud Always Free (ARM64) — 100% Open-Source (`VPS-01` a `VPS-07`)

### `VPS-01` — Provisionamento e Hardening da Instância Oracle Cloud ARM64
- **Como fazer:** Instância `VM.Standard.A1.Flex` (Ubuntu 24.04 LTS Minimal ARM64, 4 OCPU / 24 GB RAM / 200 GB SSD); OCI Security List + `ufw` liberando apenas `80/TCP` e `443/TCP`; SSH só por chave pública + Tailscale/WireGuard + `fail2ban` + `unattended-upgrades`; NTP `chrony` em `America/Sao_Paulo` (exigência Portaria MTP 671/2021); Docker Engine + Compose v2 ARM64.
- **Aceite:** `docker info` ARM64, `ufw` restrito, relógio sincronizado via NTP.

### `VPS-02` — Stack `docker/docker-compose.yml` 100% Open-Source (`postgres:17` + `api` + `caddy`)
- **Arquivos:** `docker/docker-compose.yml`, `docker/postgres/postgresql.conf`, `docker/Caddyfile`, `docker/.env.vps.example`.
- **Especificação:**
  - `db`: `postgres:17-alpine` oficial com `postgresql.conf` tunado para 24 GB RAM, volume persistente `/var/lib/couplerh/pgdata`, role de aplicação não-superuser `couplerh_app` (para garantir que **RLS seja sempre aplicado** — superuser ignora RLS, portanto a API DEVE conectar como `couplerh_app` sem `BYPASSRLS`! Apenas o runner de migrations usa a role administrativa!).
  - `api`: Dockerfile multi-stage Node 22 ARM64 rodando Fastify + `pg-boss` (workers assíncronos + cron), conectado apenas na rede interna Docker, montando `/var/lib/couplerh/storage`.
  - `caddy`: `caddy:2-alpine` com TLS automático Let's Encrypt:
    - `app.seudominio.com.br` → `/srv/web` (`dist/`), `try_files {path} /index.html`, `Cache-Control: no-store` em `/index.html` e `/version.json`, `immutable` em `/assets/*`, HSTS + CSP + `X-Frame-Options: DENY`.
    - `api.seudominio.com.br` → `reverse_proxy api:4000` (preservando `X-Forwarded-For` / `X-Real-IP` confiável).
- **Aceite:** Stack rodando com `< 2 GB RAM` em idle, HTTPS nota A+, `couplerh_app` sem `BYPASSRLS`, `/health` respondendo `200 OK`.

### `VPS-03` — Storage Privado Local + URLs Assinadas HMAC-SHA256 (`StorageService`)
- **Como o agente deve fazer:**
  1. Criar interface `StorageAdapter` com implementação padrão `LocalFsStorageAdapter` gravando em `/var/lib/couplerh/storage/{tenant_id}/{worker_id}/{category}/{uuid}.{ext}` (validando `path.resolve` contra path traversal, tamanho máximo e MIME real via magic bytes!).
  2. Registrar metadados + SHA-256 em `public.stored_files`.
  3. **Download seguro:** endpoint `GET /api/v1/files/:id/download?exp=...&sig=...` validando assinatura **HMAC-SHA256** (chave `FILE_SIGNING_SECRET`, expiração de 5 minutos, `timingSafeEqual`) OU sessão JWT com permissão/ownership sobre o `tenant_id`/`worker_id` do arquivo — eliminando para sempre buckets públicos (LGPD)!
- **Aceite (TDD):** Tentativa de path traversal (`../`), download com assinatura expirada/adulterada ou acesso a documento de outro tenant/colaborador retornam `403`.

### `VPS-04` — SMTP Transacional TLS + Templates HTML PT-BR (`MailerService`)
- **Como fazer:** Integrar `nodemailer` via porta **587/465 TLS** (SES/Brevo/Resend/Postmark — Oracle bloqueia porta 25), com templates responsivos PT-BR (Convite RH, Ativação Portal, Recuperação de Senha, Código OTP Assinatura, Alertas DP) e fila de reenvio no `pg-boss`.
- **Aceite:** Envio real entregue com SPF/DKIM válidos.

### `VPS-05`, `VPS-06`, `VPS-07` — Backup 3-2-1 OCI + Observabilidade + Pipeline CD VPS
- **Backup (`VPS-05`):** Script `docker/scripts/backup.sh` rodando a cada 6h (`pg_dump -Fc` → criptografia `age` → `rclone sync` de DB + `/var/lib/couplerh/storage` para OCI Object Storage Always Free 20 GB) + `restore-drill.sh` semanal automatizado.
- **Observabilidade (`VPS-06`):** Logs Pino estruturados com mascaramento LGPD (CPF/PIS/tokens/CID), rotação Docker, Uptime Kuma (~80 MB RAM) monitorando `/health`, TLS e disco/RAM com alerta Telegram/E-mail.
- **CD (`VPS-07`):** `.github/workflows/deploy-vps.yml` buildando web/API, aplicando migrations transacionalmente, swap atômico de `dist/`, restart controlado e smoke test `/health`.
- **Aceite:** Restore Drill aprovado em banco temporário; alerta disparado em simulação de falha; deploy end-to-end funcional.

---

## FASE V2 — Autenticação Própria Open-Source (RH + Portal Unificados), MFA TOTP & Blindagem P0 (`SEC-01` a `SEC-07`)

> **REGRA INEGOCIÁVEL:** Nenhum dado real vai para a VPS antes do Gate V2 estar 100% aprovado.

### `SEC-01` — Motor de Autenticação Nativo (`apps/api/src/modules/auth/`)
- **Como o agente deve fazer:**
  1. **Senhas:** hash **Argon2id** (`argon2` com `memoryCost: 65536`, `timeCost: 3`, `parallelism: 1`). Política mínima: 8+ caracteres, maiúscula, minúscula e número.
  2. **Sessões & Tokens:**
     - `POST /api/v1/auth/login`: valida credenciais, verifica `is_active = TRUE` no usuário e em `tenant_users`, aplica proteção contra brute-force (`failed_login_attempts >= max_login_attempts` → lock temporário 15 min + evento em `audit.logs`), gera **JWT Access Token** curto (15 min, algoritmo HS256/EdDSA) + **Refresh Token** opaco de 256 bits (CSPRNG) enviado em cookie **`HttpOnly; Secure; SameSite=Lax; Path=/api/v1/auth`** e salvo como hash SHA-256 em `user_sessions`.
     - `POST /api/v1/auth/refresh`: rotação obrigatória de refresh token (detecção de reuso revoga toda a família de sessões do usuário!).
     - `POST /api/v1/auth/logout` e `DELETE /api/v1/auth/sessions/:id` (encerramento remoto real de sessões ativas!).
     - `GET /api/v1/auth/me`: retorna perfil completo (`user`, `tenantId`, `role`, `roleId`, `roleName`, `permissions[]`, `scopes`, `workerId`, `aal`, `mfaRequired`, `sessionTimeoutMinutes`).
  3. **Rate Limiting Real (Fastify):** políticas diferenciadas por rota (Login 5/min por IP+conta, Folha 10/min, Ponto 6/min, Ingestão REP 60/min, Verificação Pública 30/min) com headers RFC 6585 (`Retry-After`, `X-RateLimit-*`).
- **Aceite (TDD):** Login, refresh com rotação, detecção de replay de refresh token, logout remoto, bloqueio de conta inativa e brute-force lock 100% verdes.

### `SEC-02` — MFA TOTP Nativo (RFC 6238 / `otplib`) + Timeout Real de Sessão
- **Como o agente deve fazer:**
  1. Endpoints `POST /api/v1/auth/mfa/enroll` (gera secret TOTP, criptografa com AES-256-GCM usando `MFA_ENCRYPTION_KEY`, retorna QR Code SVG + 8 códigos de recuperação), `POST /api/v1/auth/mfa/verify` (valida código 6 dígitos com janela ±1, promove sessão para `aal = 'aal2'`), `POST /api/v1/auth/mfa/challenge` (no login quando usuário tem MFA ativo), `DELETE /api/v1/auth/mfa/:id` (exigindo senha atual + código TOTP).
  2. Se o papel do usuário está em `tenant_settings.require_mfa_roles` e ele ainda não possui MFA verificado, o login emite token restrito (`scope: 'mfa_setup_only'`) redirecionando obrigatoriamente ao wizard de ativação de MFA!
  3. Frontend: hook `useSessionTimeout(sessionTimeoutMinutes)` monitorando inatividade e encerrando sessão no backend ao expirar.
- **Aceite (TDD):** Usuário com MFA obrigatório não acessa nenhum endpoint de negócio com `aal1`; código inválido falha; código válido promove para `aal2`.

### `SEC-03` — Fluxos de Convite, Ativação do Portal do Colaborador e "Esqueceu a Senha?"
- **Problema real resolvido:** Fim definitivo do login `anon` + `localStorage` no Portal do Colaborador e do botão "Esqueceu a senha?" sem ação!
- **Como o agente deve fazer:**
  1. **Convite RH (`POST /api/v1/users/invite`):** exige `manage_users`, cria registro em `users`/`tenant_users` + token CSPRNG (`INVITE`, expira em 48h) e envia link `APP_PUBLIC_URL/update-password?token=...` (jamais usa `Origin`/`Referer`!).
  2. **Recuperação de Senha (`POST /api/v1/auth/forgot-password` e `reset-password`):** resposta genérica anti-enumeração de e-mail, token `PASSWORD_RESET` (expira em 30 min), revoga todas as sessões antigas ao trocar a senha.
  3. **Portal do Colaborador Unificado (`/portal/login`):**
     - **Aba Entrar:** CPF ou e-mail + senha → autentica pelo mesmo motor seguro (`POST /api/v1/auth/login`), recebendo JWT + Refresh Cookie reais!
     - **Aba Primeiro Acesso / Ativar Conta:** colaborador informa CPF + Data de Nascimento → API valida na tabela `people`/`workers`, envia **OTP de 6 dígitos** (`PORTAL_ACTIVATION`) para o e-mail/WhatsApp cadastrado (ou código temporário emitido pelo RH), colaborador valida OTP e cria sua senha → API cria/ativa `users` + `tenant_users(role='employee', worker_id)` e inicia sessão real!
  4. **Separação estrita de rotas pós-login:** `employee` (sem permissões administrativas) vai sempre para `/portal/dashboard`; perfil administrativo vai para a primeira rota permitida no Ambiente RH (e se também tiver `worker_id`, ganha botão **"Acessar Meu Portal"** no avatar).
- **Aceite (TDD):** Fluxo completo de primeiro acesso do colaborador + login por CPF + reset de senha + bloqueio de `employee` no Ambiente RH.

### `SEC-04` — Middleware Transacional de Contexto PostgreSQL (`withTenantContext`)
- **Como o agente deve fazer:** Criar helper central `db.withContext(ctx, async (client) => { ... })` em `apps/api/src/db/context.ts` que abre transação (`BEGIN`), executa:
  ```sql
  SELECT
    set_config('app.current_user_id', $1, true),
    set_config('app.current_tenant_id', $2, true),
    set_config('app.current_role_id', $3, true),
    set_config('app.current_worker_id', $4, true);
  ```
  executa as queries do handler com a role `couplerh_app` (sujeita a RLS!) e dá `COMMIT`/`ROLLBACK`. Toda escrita em tabelas auditadas dispara automaticamente `audit.audit_trigger_func()` gravando o `user_id` real!
- **Aceite (TDD):** Duas requisições simultâneas de Tenants A e B jamais vazam `current_setting` entre conexões do pool (`SET LOCAL` garante escopo estrito à transação).

### `SEC-05` — Fechamento de Todas as Brechas P0 da Auditoria
- **Como o agente deve fazer:**
  1. Proibir escalada de privilégio: apenas `manage_users` altera acessos; `dp_analyst` não tem `manage_users` nem `manage_settings`; `tenant_admin` não pode atribuir `system_admin`.
  2. Garantir `is_active = TRUE` verificado em `users`, `tenant_users`, todas as políticas RLS e todos os endpoints.
  3. Corrigir lógica de fechamento/reabertura de folha (eliminar o bug `NULL NOT IN` e o papel inexistente `dp_manager`, exigindo explicitamente `close_payroll` / `reopen_payroll`).
  4. Autenticar e autorizar 100% dos endpoints críticos: folha, rescisão, assinatura digital (validando ownership do `worker_id`), ponto mobile (validando `worker_id` + contrato `ACTIVE`), coletor REP `time-ingest` (exigindo `api_key_hash` não-nulo + `crypto.timingSafeEqual` + lookup em `workers.pis_pasep`), documentos, banco de horas e BI.
  5. Manter como **únicos endpoints públicos sem login** as rotas de verificação de autenticidade (`/api/v1/public/verify-document/:code` e `/api/v1/public/verify-punch/:code`), retornando exclusivamente metadados mascarados LGPD.
- **Aceite (TDD):** Bateria negativa de segurança cobrindo todos os vetores P0 com 100% de bloqueio (`401`/`403`).

### `SEC-06` e `SEC-07` — `src/lib/apiClient.ts` + Suíte de Segurança P0
- **Como fazer:** Criar `apps/web/src/lib/apiClient.ts` com envio automático de `Authorization: Bearer <accessToken>` em memória + `credentials: 'include'` (Refresh Cookie `HttpOnly`), fila de renovação transparente em `401` (sem race condition), remoção definitiva de `src/lib/supabase.ts` e bateria automatizada de segurança.
- **Aceite:** Zero referência a `@supabase/supabase-js` na autenticação; suíte de segurança 100% verde.

---

## FASE V3 — Controle de Perfis Real (RBAC Dinâmico + Escopo Organizacional + Sigilo Salarial) & API REST Modular (`RBAC-01` a `RBAC-08`)

> **Objetivo central:** O administrador cria e personaliza perfis (ex: *RH Operacional sem ver salários*, *Gestor Filial SP*, *Técnico SST*, *Contador Externo*, *Auditor*, *Analista de Ponto*, *Diretor*), define **quais ações** e **quais filiais/setores/centros de custo/equipes** cada usuário enxerga, e **PostgreSQL (RLS) + API Fastify + UI (Menus/Rotas/Abas/Botões)** obedecem sem exceção.

### `RBAC-01` — Matriz Dinâmica (~28 Permissões) + SQL `public.has_permission()` + Middleware Fastify
- **Catálogo oficial de permissões (`public.permissions`):**
  - *Organização & Cadastros:* `view_dashboard`, `manage_companies`, `manage_org_structure`, `view_employees`, `manage_employees`, `view_pii_unmasked`, `manage_documents`, `approve_personal_docs`
  - *Sigilo Salarial & Folha:* `view_salaries`, `view_executive_payroll`, `manage_rubrics`, `manage_legal_parameters`, `manage_payroll_events`, `calculate_payroll`, `close_payroll`, `reopen_payroll`, `view_payslips`, `manage_terminations`, `manage_vacations`, `manage_leaves`, `manage_benefits`, `manage_loans`
  - *Contabilidade & Fiscal:* `view_payroll_accounting`, `export_financial_reports`, `manage_esocial`
  - *Ponto & Equipe:* `view_time_tracking`, `manage_time_tracking`, `approve_team_requests`, `close_time_period`, `export_time_fiscal`
  - *SST:* `view_sst`, `manage_sst`, `view_medical_cid`
  - *Governança & Portal:* `view_audit_logs`, `manage_users`, `manage_roles`, `manage_settings`, `self_service_portal`
- **Função SQL PostgreSQL 17 Puro (`STABLE`):**
  ```sql
  CREATE OR REPLACE FUNCTION public.has_permission(p_tenant_id UUID, p_permission_slug TEXT)
  RETURNS BOOLEAN
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (
      SELECT 1
      FROM public.tenant_users tu
      JOIN public.users u ON u.id = tu.user_id
      JOIN public.roles r ON r.id = tu.role_id
      LEFT JOIN public.role_permissions rp ON rp.role_id = r.id
      LEFT JOIN public.permissions p ON p.id = rp.permission_id
      WHERE tu.user_id = public.current_app_user_id()
        AND tu.tenant_id = p_tenant_id
        AND tu.is_active = TRUE
        AND u.is_active = TRUE
        AND (tu.role = 'system_admin' OR p.slug = p_permission_slug)
    );
  $$;
  ```
- Eliminar o hack `resolveRoleEnum(role.name)` — perfis customizados funcionam 100% pelo `role_id` e suas `role_permissions`!
- **Aceite (TDD):** Perfil customizado `"Assistente de Ponto"` com 3 permissões marcadas só consegue executar essas 3 permissões na API e no Postgres.

### `RBAC-02` — Escopo Organizacional Multidimensional (`tenant_user_scopes`)
- **Como o agente deve fazer:**
  1. Adicionar `manager_worker_id UUID REFERENCES public.workers(id)` em `employment_contracts` (e opcional em `departments`/`sectors`) + `scope_mode TEXT DEFAULT 'ALL' CHECK (scope_mode IN ('ALL', 'RESTRICTED', 'OWN_TEAM', 'SELF_ONLY'))` em `tenant_users`.
  2. Criar tabela `public.tenant_user_scopes (id, tenant_id, tenant_user_id, scope_type CHECK ('COMPANY', 'DEPARTMENT', 'SECTOR', 'COST_CENTER', 'WORKPLACE'), scope_id UUID, UNIQUE(tenant_user_id, scope_type, scope_id))`.
  3. Criar função SQL `public.can_access_contract(p_tenant_id UUID, p_contract_id UUID) RETURNS BOOLEAN`:
     - `ALL` ou `system_admin`: acessa tudo (respeitando `is_confidential_payroll`!).
     - `SELF_ONLY`: somente `ec.worker_id = tu.worker_id`.
     - `OWN_TEAM`: subordinados (`ec.manager_worker_id = tu.worker_id` ou depto/setor gerenciado) + próprio.
     - `RESTRICTED`: interseção entre cada `scope_type` configurado em `tenant_user_scopes` para aquele `tenant_user_id` (ex: Filial SP **E** Departamento Logística).
     - Se `ec.is_confidential_payroll = TRUE`: exige adicionalmente `public.has_permission(p_tenant_id, 'view_executive_payroll')`.
- **Aceite (TDD):** Gestor restrito à Filial A / Depto X recebe 0 colaboradores da Filial B ou Depto Y tanto na API quanto em queries SQL sob `couplerh_app`.

### `RBAC-03` — Políticas RLS Nativas PostgreSQL 17 Puro em 100% das Tabelas
- **Como o agente deve fazer:** Instalar RLS (`ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`) em todas as tabelas de negócio utilizando `public.has_permission(...)` e `public.can_access_contract(...)`, garantindo `append-only` em `audit.logs`, `time_punch_records`, `signatures_log` e `document_events`.
- **Aceite (TDD):** Testes com a role `couplerh_app` provando isolamento estrito cross-tenant e cross-role direto no PostgreSQL 17.

### `RBAC-04` — Sigilo Salarial, Folha Confidencial (Diretoria) e Mascaramento LGPD Real
- **Como o agente deve fazer:**
  1. Coluna `is_confidential_payroll BOOLEAN DEFAULT FALSE` em `employment_contracts`.
  2. **Na API (Serializer/DTO obrigatório) + Views SQL:**
     - Sem `view_salaries`: `base_salary`, `salary_adjustments`, `payslips`, `employee_loans`, `terminations` são omitidos/retornam `null` ou `403`.
     - Sem `view_executive_payroll`: contratos marcados `is_confidential_payroll = TRUE` ficam ocultos nas telas financeiras/folha.
     - Sem `view_pii_unmasked`: CPF (`***.456.789-**`), PIS, agência/conta e chave PIX são mascarados **no servidor** antes de serializar JSON!
     - Sem `view_medical_cid`: `cid_code` e notas clínicas de `leaves` e `sst_health_exams` nunca saem do servidor (Resolução CFM 1.851/2008 + LGPD Art. 11).
- **Aceite (TDD):** Inspecionar payload HTTP real da API para `sst_specialist` e `manager` comprovando ausência física de `base_salary`, PIX e CID não autorizados.

### `RBAC-05` — Migração Completa do Frontend para API REST Modular (`apps/api/src/modules/*`)
- **Problema real:** Hoje 95 arquivos do frontend chamam `supabase.from(...)` / `supabase.rpc(...)`.
- **Como o agente deve fazer (por domínio, mantendo contratos claros e validados com Zod):**
  - `GET/POST/PUT/DELETE /api/v1/companies`, `/departments`, `/sectors`, `/positions`, `/cost-centers`, `/workplaces`, `/work-schedules`, `/holidays`, `/contract-types`
  - `/api/v1/employees` (+ sub-rotas `contracts`, `dependents`, `benefits`, `fixed-events`, `deductions`, `loans`, `salary-adjustments`, `documents`)
  - `/api/v1/vacations`, `/api/v1/leaves`, `/api/v1/terminations`
  - `/api/v1/payroll` (`periods`, `rubrics`, `events`, `calculate`, `simulate`, `close`, `reopen`, `payslips`, `pre-flight-audit`, `comparison`, `obligations`, `reports`)
  - `/api/v1/time-tracking` (`devices`, `afd-import`, `ingest`, `punch`, `daily-summary`, `adjustments`, `timesheets`, `contests`, `time-bank`, `integrate-payroll`, `exports`)
  - `/api/v1/documents` (`templates`, `vault`, `sign`, `otp`, `personal-inbox`)
  - `/api/v1/sst`, `/api/v1/esocial`, `/api/v1/audit`, `/api/v1/settings` (`general`, `users`, `roles`, `security`, `notifications`, `certificates`, `export`, `alerts`, `legal-tables`), `/api/v1/dashboard/bi`
  - `/api/v1/portal/*` (endpoints dedicados do colaborador derivando tudo de `req.auth.workerId`)
  - `/api/v1/public/verify-document/:code` e `/api/v1/public/verify-punch/:code`
- **Aceite:** 100% do frontend consome exclusivamente `apiClient` REST; zero dependência de Supabase no `package.json`.

### `RBAC-06`, `RBAC-07` e `RBAC-08` — Blindagem da UI, Painel de Perfis 2.0 e Matriz de Testes
- **UI (`RBAC-06`):** `AuthContext` hidratado via `/api/v1/auth/me`; `CompanyContext` só lista empresas do escopo; `<RequirePermission>` em todas as 50+ rotas (remover rota duplicada `/cargos`); página `403 Acesso Restrito`; `DashboardLayout` filtrando `NAV_SECTIONS` e **ocultando seções vazias**; `<Can permission="...">` em botões/abas/campos.
- **Painel de Perfis (`RBAC-07`):** Matriz interativa de checkboxes por domínio em `/configuracoes`, clonagem de perfis, editor de escopo organizacional por usuário e painel de sessões ativas com botão "Revogar Sessão".
- **Testes (`RBAC-08`):** Matriz automatizada 2 tenants × 8 papéis padrão + 2 perfis customizados validando API + PostgreSQL 17 RLS + UI.

---

## FASE V4 — Saneamento de Todos os Bugs Críticos do Motor Atual (`BUG-01` a `BUG-10`)

> Corrigir todos os bugs reais auditados no núcleo `packages/payroll-core` + `apps/api` com testes integrados ponta a ponta antes de adicionar novas camadas enterprise.

| Código | Bug Real Auditado no Legado | Correção Obrigatória para o Agente | Critério de Aceite (TDD) |
|---|---|---|---|
| **`BUG-01`** | `fixedEventsByContract` inexistente nas férias (`ReferenceError`); `Vacations/Wizard.tsx` cria período `'OPEN'` e solicitação `'REQUESTED'` + `toast.error` no sucesso | Filtrar eventos fixos ativos do contrato a partir da carga de `employee_fixed_events`; no Wizard criar período `'DRAFT'`, fluxo de aprovação explícito e corrigir `toast.success` (Férias e Offboarding). | Teste E2E rodando folha `VACATION` com adicionais fixos + abono pecuniário gravando holerite válido. |
| **`BUG-02`** | `sumMoney(sum, p.base_inss)` (`TypeError: amounts.reduce is not a function`) na consolidação T16 INSS | Trocar `sumMoney(sum, ...)` por `addMoney(sum, Number(p.base_inss) \|\| 0)`. | Teste E2E com Férias + Mensal na mesma competência consolidando INSS sem erro. |
| **`BUG-03`** | `THIRTEENTH_1` exclui rubrica `903` (quebra 422); `THIRTEENTH_2` cobra FGTS dobrado (12% total) | Incluir `903` na `THIRTEENTH_1`; na `THIRTEENTH_2` abater da base FGTS o valor já tributado na 1ª parcela (FGTS diferencial exato de 8% no somatório anual). | Salário R\$ 3.000 (12/12): 1ª parcela FGTS R\$ 120 + 2ª parcela FGTS R\$ 120 = R\$ 240 exatos. |
| **`BUG-04`** | Ponto → Folha e Eventos Variáveis gravam `amount: 0`, fazendo o motor tratar como `MANUAL_VALUE_ZERO` e zerar HE/Noturno/Faltas | Permitir `payroll_variable_events.amount NULL` para eventos por quantidade; no `PayrollEngine`, só ativar `hasManualValue` quando `manual_value !== null && manual_value !== undefined` (e para `0`, somente sem quantidade ou flag `force_zero_override`). | Teste E2E: 10h HE 50% + 2h Noturno + 1 falta integrados do Ponto calculam valores corretos + DSR. |
| **`BUG-05`** | Wizard de Rubricas gera variáveis em inglês (`SALARY`, `MINIMUM_WAGE`) incompatíveis com `PayrollContext` (`SALARIO_BASE`, `SALARIO_MINIMO`) | Criar `packages/payroll-core/src/variablesCatalog.ts` como fonte única de verdade PT-BR compartilhada por `PayrollContext`, `rubricWizardService` e API. | Toda rubrica criada por qualquer template do Wizard roda na simulação e no motor real com resultado idêntico. |
| **`BUG-06`** | Hardcodes `5000`/`7350`/`978.62`/`0.133145` no `IRRFCalculator`; fallback `1621.0`; `33.3333` para 1/3; bases legais sem clamping `>= 0` | Ler 100% dos parâmetros de `general_legal_parameters` com controle de vigência (se `irrf_exemption_limit` for nulo/0, não aplica redutor — suportando 2024/2025 e 2027+); eliminar `1621.0`; usar `divideMoney(val, 3)` para 1/3; aplicar `Math.max(0, ...)` nas bases legais. | Competência 2025 sem redutor e 2026 com redutor batem ao centavo; 1/3 exato sem perda de centavos. |
| **`BUG-07`** | `DAGResolver` com códigos hardcoded conflitantes (`101`, `150`, `806`) e regex numérica; perda de `integra_dsr`/`irrf_mode`/`media_*`; `BASE_HORA_EXTRA` com salário proporcional e noturno em HE diurna | Ordenar DAG estritamente por `rubric_kind` + referências `R\d+` da AST; propagar todas as incidências de `rubric_incidences`; montar `BASE_HORA_EXTRA` com **salário contratual integral** + adicionais fixos (Súmula 264 TST) e separar `BASE_HORA_EXTRA_NOTURNA` (OJ 97 SDI-1 TST). | Catálogo T30 ordena sem falso ciclo; admitido dia 15 com 2h HE recebe valor-hora integral; `integra_dsr = true` entra no DSR. |
| **`BUG-08`** | Rescisão legada deduz INSS 2x no IRRF, falha projeção Dez→Jan e > 1 avo, ignora dependentes e usa `toISOString()` | Corrigir base bruta no `IRRFCalculator`, projeção real de avos (30–90 dias inclusive virada de ano), leitura de dependentes e datas sem `toISOString()` (preparando a unificação completa em `FOLHA-13`). | Rescisão em 20/12 com aviso de 45 dias projeta corretamente no ano seguinte e bate IRRF ao centavo. |
| **`BUG-09`** | Guias INSS/IRRF zeradas (`payrollObligationsService.ts:638` omite `id`); pré-folha consulta `employee_leaves` (real: `leaves`) sem `company_id`; backup consulta `lgpd_data_sharing`; FGTS 8% fixo sobre aprendiz no patronal; `save_payroll_period` descarta `legal_version_id` e não incrementa `version`; `Payslips.tsx` mistura empresas | Corrigir todas as queries no backend REST, somar `fgts_month` individual real (2% aprendiz + 8% CLT), gravar `legal_version_id`, `rubric_version_id` e incrementar `payslips.version` na reabertura, e eliminar todos os chutes de encargos no frontend. | Guias batem 100% com soma de holerites; empresa mista CLT + Aprendiz bate FGTS exato; versão do holerite incrementa ao recalcular. |
| **`BUG-10`** | `holidays` sem filtro de `tenant_id`/UF/Município; `total_limit` ignorado em deduções percentuais; limite 1.000 linhas do PostgREST | Filtrar feriados por tenant + âmbito (Nacional / `workplace.state` / `workplace.city_ibge`), respeitar `total_limit` no motor e eliminar truncamento via `pg` direto. | Feriado municipal de SP não afeta DSR de filial no RJ; dedução percentual respeita `total_limit`. |

---

## FASE V5 — Motor de Folha Enterprise Parte 1: Arquitetura em Lotes, Caixa, Pensão Circular, Afastamentos, Salário-Família, Múltiplos Vínculos, Prioridade/Estouro e CCT (`FOLHA-01` a `FOLHA-09`)

> **Instrução ao Agente:** Implemente cada algoritmo abaixo dentro de `packages/payroll-core` (puro e testável) e orquestre via `apps/api/src/modules/payroll/` (PostgreSQL 17 + `pg-boss`).

### `FOLHA-01` — Worker Assíncrono em Lotes (`payroll_calculation_jobs` + `pg-boss`) + Simulação *What-If*
- **Arquitetura:**
  1. Tabela `public.payroll_calculation_jobs (id, tenant_id, company_id, period_id, mode CHECK ('REAL', 'SIMULATION'), scenario_params JSONB, status CHECK ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED'), total_contracts, processed_contracts, error_count, errors_json JSONB, summary_json JSONB, started_by, locked_at, heartbeat_at, finished_at)`.
  2. Adicionar `locked_at TIMESTAMPTZ` em `payroll_periods` + **Watchdog Cron (`pg-boss` a cada 2 min)** destravando períodos em `CALCULATING` cujo `heartbeat_at < now() - interval '5 minutes'` e emitindo alerta operacional.
  3. **Execução em Chunks de 50 contratos:** carrega catálogo, tabelas legais, CCTs e feriados 1x; processa cada chunk atualizando progresso e heartbeat; no modo `'REAL'` grava tudo em transação única (`BEGIN ... COMMIT`); no modo `'SIMULATION'` (*What-If*) aceita cenários (ex: `{ salary_increase_pct: 6.5, department_id: '...', bonus_amount: 500 }`) e salva o comparativo financeiro completo (`antes vs simulado`) sem alterar `payslips`.
- **Aceite:** 1.000 contratos processados/simulados em `< 5s` na VPS ARM64 com barra de progresso em tempo real e recuperação automática de deadlock.

### `FOLHA-02` — IRRF em Regime de Caixa (Lei 7.713/88 / IN RFB 1.500)
- **Regra legal fundamental:** **INSS e FGTS = Regime de Competência** (mês trabalhado); **IRRF = Regime de Caixa** (**mês/ano da data efetiva do pagamento**, `payment_date`). Exemplo: salário de Outubro pago no 5º dia útil de Novembro (06/11) + adiantamento de Novembro pago em 20/11 caem no **mesmo mês de caixa (Novembro)** — o IRRF de 20/11 soma os brutos pagos em Novembro, aplica a tabela progressiva/redutor sobre o acumulado e abate o IRRF já retido em 06/11! Já **13º, Férias e PLR** mantêm buckets separados conforme RIR/2018.
- **Como o agente deve fazer:**
  1. Adicionar `payment_date DATE NOT NULL` e `irrf_regime TEXT DEFAULT 'CASH'` em `payroll_periods` + `companies.labor_config.salary_payment_rule` (`'FIFTH_BUSINESS_DAY' | 'LAST_DAY_OF_MONTH'`) e `withhold_irrf_on_advance BOOLEAN`.
  2. Criar `public.irrf_cash_ledger (id, tenant_id, company_id, worker_id, contract_id, period_id, payslip_id, cash_year, cash_month, payment_date, taxation_bucket CHECK ('MONTHLY_CASH', 'VACATION_EXCLUSIVE', 'THIRTEENTH_EXCLUSIVE', 'PLR_EXCLUSIVE', 'RRA_EXCLUSIVE'), gross_taxable, inss_deducted, alimony_deducted, dependents_deducted, simplified_used, irrf_withheld)`.
  3. Implementar `IRRFCalculator.calculateCashConsolidated(...)` somando o histórico fechado do mesmo `(worker_id, cash_year, cash_month, 'MONTHLY_CASH')`, apurando `irrfTotalCaixa - irrfJaRetidoCaixa` e gravando o detalhamento na memória de cálculo.
- **Aceite (TDD):** Salário Outubro pago em 06/11 (R\$ 4.000) + Adiantamento Novembro pago em 20/11 (R\$ 2.000) → base de caixa Novembro = R\$ 6.000 com retenção incremental exata; Férias e 13º isolados nos seus buckets.

### `FOLHA-03` — Pensão Alimentícia Enterprise (Solver Iterativo Circular Pensão ↔ IRRF + Multi-Beneficiário)
- **Por que diferencia um motor profissional:** Ordens judiciais sobre **rendimentos líquidos** (`Bruto - INSS - IRRF`) geram dependência circular (Pensão deduz IRRF → IRRF cai → Líquido sobe → Pensão sobe → até convergir!).
- **Como o agente deve fazer:**
  1. Criar `public.alimony_beneficiaries (id, tenant_id, contract_id, beneficiary_name, beneficiary_cpf, court_order_number, bank_code, agency, account, pix_key, calc_mode CHECK ('FIXED_AMOUNT', 'PCT_MINIMUM_WAGE', 'PCT_GROSS', 'PCT_NET_AFTER_INSS_IRRF', 'FORMULA'), percentage, fixed_amount, custom_base_rubrics JSONB, apply_on_monthly, apply_on_advance, apply_on_vacation, apply_on_thirteenth, apply_on_termination, apply_on_plr, is_active, start_date, end_date)` e `public.payslip_alimony_splits (payslip_id, beneficiary_id, amount)`.
  2. Executar o **Solver de Convergência de Ponto Fixo** na Fase 4 do `PayrollEngine` (após INSS):
     ```ts
     let pensaoAnterior = 0;
     let irrfAtual = 0;
     let pensaoAtual = 0;
     const MAX_ITER = 25;
     const trace: Array<{ iter: number; irrf: number; pensao: number }> = [];

     for (let iter = 1; iter <= MAX_ITER; iter++) {
       const irrfRes = IRRFCalculator.calculate(
         baseIrrfBruta, inssValue, dependentes, irrfParams, generalParams,
         addMoney(pensoesFixasJaCalculadas, pensaoAnterior)
       );
       irrfAtual = irrfRes.value;

       const baseLiquida = Math.max(0, subtractMoney(subtractMoney(basePensaoBruta, inssValue), irrfAtual));
       pensaoAtual = sumMoney(beneficiariosLiquido.map(b => round2(baseLiquida * (b.percentage / 100))));

       trace.push({ iter, irrf: irrfAtual, pensao: pensaoAtual });

       if (Math.abs(subtractMoney(pensaoAtual, pensaoAnterior)) < 0.01) break;
       if (iter > 15 && Math.abs(subtractMoney(pensaoAtual, pensaoAnterior)) <= 0.02) break;
       pensaoAnterior = pensaoAtual;
     }
     ```
  3. Gravar `trace` completo na `payroll_memory_calc` e `payslip_alimony_splits` para CNAB 240, Informe de Rendimentos e eSocial S-1210.
- **Aceite (TDD):** 5 cenários dourados (1 beneficiário 30% líquido, 2 beneficiários 15%+15%, faixa redutor 2026, salário R\$ 15.000, 13º) provando convergência exata `R$ 0,00`.

### `FOLHA-04` — Integração Completa de Afastamentos (`leaves` — Tabela 18 eSocial)
- **Como o agente deve fazer:** Criar `packages/payroll-core/src/engine/LeaveImpactCalculator.ts` integrado antes do cálculo de salário base:
  - **Auxílio-Doença (`03`):** soma atestados de mesma CID/natureza em janela de 60 dias; primeiros **15 dias** pela empresa (`dias_atestado_empresa`), do **16º em diante** suspende salário (encargo INSS).
  - **Acidente de Trabalho (`01`) e Serviço Militar (`29`):** suspende salário após 15º dia, **mas mantém base virtual de FGTS integral** (Lei 8.036/90 art. 15 §5º) + registra estabilidade 12 meses pós-retorno.
  - **Licença-Maternidade (`17`/`18`/`19`):** paga `Salário-Maternidade` (rubrica dedicada `115` com INSS/IRRF/FGTS normais) e grava em `payslips.maternity_deduction_amount` para **dedução integral na DCTFWeb**.
  - **Licença sem vencimentos (`21`) / Suspensão (`30`):** abate `dias_trabalhados` e `dias_uteis`.
  - **Reflexos automáticos:** perda de avo de 13º se `< 15 dias` efetivos no mês; perda de período aquisitivo de férias se `> 180 dias` afastado (CLT art. 133 IV).
- **Aceite (TDD):** 8 casos dourados cobrindo 10d, 25d, dois atestados em 60d, acidente trabalho (salário 0 + FGTS 8%), maternidade com dedução DCTFWeb, perda de 13º e perda de aquisitivo.

### `FOLHA-05` — Salário-Família Automático + Dedução DCTFWeb
- **Como o agente deve fazer:** Criar `FamilyAllowanceCalculator.ts`: buscar dependentes com `is_family_allowance_dependent = true` (≤ 14 anos ou inválido, alertando vacina/escola), comparar `base_inss` mensal (remuneração bruta previdenciária) contra `family_salary_limit`, proporcionalizar na admissão/demissão (`dias_trabalhados / dias_mes` — Decreto 3.048/99 art. 86), lançar rubrica `305` (sem incidências) e registrar dedução automática na DCTFWeb.
- **Aceite (TDD):** 2 filhos abaixo do limite recebe 2 cotas; HE excedendo o limite em R\$ 0,01 zera; admissão dia 16 proporcionaliza; DCTFWeb abate o valor.

### `FOLHA-06` — Múltiplos Vínculos (INSS Outro Empregador — `indMV`)
- **Como o agente deve fazer:** Criar tabela `employee_other_employments (contract_id, year, month, other_cnpj, other_company_name, category_esocial, ind_mv CHECK (1,2,3), gross_remuneration, inss_withheld, stored_file_id)` + consolidar múltiplos contratos ativos do mesmo CPF no grupo econômico, somando ao `base_inss_already_taxed` do `INSSCalculator` até o teto previdenciário (pronto para `<infoMV>` do S-1200).
- **Aceite (TDD):** R\$ 5.000 em outro CNPJ + R\$ 5.000 aqui → contribui apenas sobre a diferença até o teto.

### `FOLHA-07` — Prioridade Legal de Descontos, Margem Consignável 35% e Insuficiência de Saldo (`499`/`899`)
- **Como o agente deve fazer:**
  1. `discount_priority` nas rubricas (10 INSS/IRRF → 20 Pensão → 30 Faltas/Adiantamento → 40 Consignados com trava legal 35% da remuneração disponível + baixa automática de `paid_installments` ao fechar folha → 50 Benefícios → 60 Convênios).
  2. Política configurável `negative_net_policy` (`BLOCK` | `INSUFFICIENCY_CARRYOVER` | `CAP_OPTIONAL_DISCOUNTS`) e rubricas de sistema **`499` (Insuficiência de Saldo — EARNING neutro)** + **`899` (Desconto Insuficiência Mês Anterior — DEDUCTION neutro)** agendada automaticamente para a competência seguinte!
- **Aceite (TDD):** Holerite com descontos superando proventos em R\$ 350 gera `499 = 350`, fecha com líquido `R$ 0,00` e lança `899 = 350` no mês seguinte; consignado para automaticamente após a última parcela.

### `FOLHA-08` — Benefícios Enterprise (VT Lei 7.418/85, Proporcionalidade, PAT e Plano de Saúde ANS)
- **Como o agente deve fazer:** Teto VT = `MIN(round2(salarioProporcional * 0.06), valorEfetivoVTConcedido)`, proporcionalização em férias/afastamentos/faltas/home-office, estrutura de Plano de Saúde/Odonto por titular + dependentes + código ANS + CNPJ operadora (para Informe/S-1210) e importação CSV de coparticipação.
- **Aceite (TDD):** Salário R\$ 5.000 com VT de R\$ 220 desconta exatos R\$ 220 (não R\$ 300).

### `FOLHA-09` — Sindicatos e Convenções Coletivas de Trabalho (CCT)
- **Como o agente deve fazer:** Tabelas `unions` e `collective_agreements` (vigência, data-base, piso salarial, % HE escalonada, % e horário noturno, base de insalubridade `MINIMUM_WAGE | CCT_FLOOR | BASE_SALARY`, ATS anuênio/triênio/quinquênio automático por `admission_date`, quebra de caixa, auxílio-creche, regras de médias e estabilidade pós-férias) integradas ao motor.
- **Aceite (TDD):** CCT com HE 60%, noturno 30% e quinquênio 5% aplica tudo automaticamente sem fórmula manual.

---

## FASE V6 — Motor de Folha Enterprise Parte 2: Médias, Férias, 13º, Rescisão Unificada, Dissídio e Multi-Regime (`FOLHA-10` a `FOLHA-16`)

### `FOLHA-10` — Motor de Médias Configurável por CCT (`AveragesCalculator`)
- **Como o agente deve fazer:** Adicionar `average_type ('NONE' | 'HOURS_QUANTITY' | 'MONETARY_VALUE' | 'MONETARY_INDEXED')` e flags `include_in_vacation_avg` / `include_in_13th_avg` / `include_in_notice_avg` em `payroll_rubrics`. Ler histórico fechado de `payslip_items` na janela da CCT (aquisitivo, 12m, 6m, melhor média):
  - `HOURS_QUANTITY` (HE, Noturno — Súmula 347 TST): soma horas ÷ divisor da janela × **salário-hora ATUAL** × fator;
  - `MONETARY_VALUE` / `MONETARY_INDEXED` (Comissões, Prêmios, DSR): soma valores (atualizados por índice se CCT exigir) ÷ meses trabalhados.
  - Gravar memória mês a mês auditável!
- **Aceite (TDD):** 20h HE 50% por 6 meses com aumento salarial em Novembro valoriza a média pelo salário atual + reflexo DSR.

### `FOLHA-11` — Férias Enterprise (Completas CLT)
- **Entregas:** Redução automática por faltas no aquisitivo (tabela CLT Art. 130: 30/24/18/12/0d); validação fracionamento Art. 134 §§1º/3º (14+5+5 e vedação 2 dias antes de feriado/DSR); **Férias em Dobro Art. 137** (parcela indenizatória isenta de encargos); **Férias partidas entre dois meses** (rateio INSS/FGTS por competência vs IRRF integral no caixa do pagamento); **Férias Coletivas Art. 139–140** em lote com reinício de aquisitivo para `< 1 ano`; médias automáticas + adiantamento de 13º com adicionais.
- **Aceite (TDD):** 6 cenários dourados validados.

### `FOLHA-12` — 13º Salário Enterprise (1ª, 2ª e Complementar de Janeiro)
- **Entregas:** Avos com faltas e afastamentos (`LeaveImpactCalculator`), médias automáticas (`AveragesCalculator`), tributação exclusiva de INSS/IRRF, FGTS diferencial sem duplicidade, pensão sobre 13º, 13º maternidade dedutível na DCTFWeb e **`THIRTEENTH_COMPLEMENTARY` em Janeiro** (Decreto 10.854/2021 art. 79 — ajuste automático pelas variáveis de Dezembro!).
- **Aceite (TDD):** Ciclo completo Nov + Dez + Jan fechando ao centavo.

### `FOLHA-13` — Motor de Rescisão Unificado ao `PayrollEngine` + Rescisão Complementar
- **Entregas:** Aposentar o protótipo isolado de rescisão e rodar TRCT via `TerminationOrchestrator` dentro de `packages/payroll-core` gerando `payslips`, `payslip_items` e `payroll_memory_calc` auditáveis + TRCT PDF oficial. Cobrir todos os motivos eSocial (sem justa causa, pedido, acordo Art. 484-A, justa causa, término/antecipação experiência Arts. 479/480, morte, indireta, culpa recíproca, extinção), aviso Lei 12.506/2011 (trabalhado, indenizado e **misto NT 184/2012** com projeção inclusive Dez→Jan), férias vencidas/dobro/proporcionais via `vacation_vesting_periods`, médias automáticas, indenização Art. 9º Lei 7.238/84 (30d antes data-base), quitação de banco de horas positivo como HE, teto de descontos Art. 477 §5º (máx 1 remuneração), multa FGTS 40%/20% sobre saldo real, IRRF exclusivo de 13º rescisório e **Rescisão Complementar**.
- **Aceite (TDD):** 10 cenários dourados de TRCT + Rescisão Complementar conferidos por contador.

### `FOLHA-14` — Folha Complementar e Dissídio Coletivo Retroativo Multi-Competência + RRA
- **Entregas:** Entidade `retroactive_adjustments` (percentual/tabela, intervalo de competências, parcelamento); recálculo diferencial mês a mês em memória mantendo os eventos da competência original (recalculando reflexos em HE, DSR, Férias, 13º, INSS diferencial na tabela original e FGTS diferencial); IRRF no caixa do pagamento ou tabela **RRA (Art. 12-A Lei 7.713/88)** quando anos-calendário anteriores; gravação de `payslip_retroactive_breakdown` para `ideADC` do eSocial.
- **Aceite (TDD):** Dissídio 8% retroativo 3 meses com HE em Junho calcula todas as diferenças + INSS/FGTS/IRRF sem dupla subtração.

### `FOLHA-15` — Categorias Especiais de Vínculos (Multi-Regime eSocial)
- **Entregas (`esocial_category_code` + `calculation_regime` em `contract_types`):**
  1. **Pró-Labore (`722`/`723`):** INSS 11% fixo até teto, FGTS 0%, Patronal 20% sem RAT/Terceiros (isento Simples I/II/III/V).
  2. **Autônomo / RPA (`701`/`711`):** INSS 11%, base reduzida transporte carga 20% / passageiros 60%, SEST 1,5% + SENAT 1,0%, ISS municipal, IRRF (base reduzida 10%/60% transportador).
  3. **Estagiário (`901` — Lei 11.788):** sem INSS/FGTS, IRRF normal, Recesso Remunerado 30d/12m sem 1/3.
  4. **Intermitente (`111` — Art. 452-A):** convocações (`intermittent_calls`), pagamento imediato de Salário + Férias prop. + 1/3 + 13º prop. + DSR + alerta de DARF complementação INSS se abaixo do mínimo.
  5. **Horista / Diarista / Comissionista Puro:** separação Horas Normais × DSR Horista; Comissionista com DSR + **Complemento de Garantia Mínima (Piso/CCT)**.
- **Aceite (TDD):** 5 suítes douradas (1 por regime).

### `FOLHA-16` — Encargos Patronais Avançados
- **Entregas:** CPRB proporcional (receita mista) + reoneração gradual Lei 14.973/2024; RAT adicional aposentadoria especial (6%/9%/12% por exposição SST); deduções de Salário-Família e Salário-Maternidade na DCTFWeb; soma exata de `fgts_month` por contrato (8%/2%/0%); **zero cálculo de encargos no frontend**.
- **Aceite (TDD):** Empresa mista (CLT + Aprendiz + Pró-Labore + Maternidade + Salário-Família + RAT 6%) fecha DCTFWeb e FGTS Digital ao centavo.

---

## FASE V7 — Contabilização Enterprise, Rateios, Provisões Reais, Bancos e Obrigações (`CONT-01` a `CONT-05`)

- **`CONT-01` — Rateio Multi-CC, Projetos, Tomadores (Lei 9.711/98) e Obras CNO (S-1020):** `contract_cost_allocations` (soma 100%) e `payslip_cost_allocations` rateando proventos, encargos e provisões com ajuste de arredondamento no maior rateio.
- **`CONT-02` — Provisões Contábeis Reais Acumuladas com Baixa Mensal:** `accounting_provisions_ledger` (`opening_balance + monthly_accrual + salary_adjustment_diff - settlements_paid = closing_balance`) para Férias+1/3 e 13º com encargos reais do regime.
- **`CONT-03` — Motor Contábil Parametrizável + Exportadores ERP:** `accounting_chart_of_accounts` + `accounting_mapping_rules`, validação `SUM(Débito) === SUM(Crédito)` e exportadores nativos **Domínio, Alterdata, TOTVS Protheus, Senior e CSV/TXT parametrizável**.
- **`CONT-04` — CNAB 240 Completo (Bancos + PIX/TED + Pensão + Retorno):** Segmentos A e B no backend (BB, Santander, Caixa, Bradesco, Itaú, Sicredi, Inter), inclusão automática de pensionistas (`payslip_alimony_splits`) e importador de `.ret` conciliando pagamentos.
- **`CONT-05` — Informe de Rendimentos Completo (Quadros 1–7 RFB) & Conciliação DCTFWeb/FGTS Digital:** PDF oficial com rendimentos tributáveis, isentos, exclusiva (13º/PLR), pensão por beneficiário/CPF, previdência privada, plano de saúde por titular/dependente/ANS e RRA.

---

## FASE V8 — Ponto Eletrônico com Geolocalização Enterprise & Portal do Colaborador 2.0 (`PONTO-01` a `PONTO-07`)

- **`PONTO-01` — Endpoint Único `/api/v1/time-tracking/punch` + Anti-Spoofing GPS:** JWT obrigatório + ownership + contrato `ACTIVE`, debounce server-side 60s, IP real via Caddy, `receipt_code` exclusivo server-side, validação de `accuracy_meters` máxima, detecção de `accuracy === 0` e teletransporte/velocidade impossível (`> 120 km/h` entre batidas → `fraud_flags JSONB` + alerta RH).
- **`PONTO-02` — Múltiplos Locais Permitidos (`contract_allowed_workplaces`) + Mapa/Auditoria GPS no RH:** autorizar 1..N locais ou externo auditável; exibir em `TimeManagement.tsx` badge de geofence, distância, precisão e modal de mapa (Leaflet/OpenStreetMap 100% gratuito) comparando raio permitido vs batida.
- **`PONTO-03` — PWA Real + Modo Offline Resiliente para Ponto Mobile:** `vite-plugin-pwa`, ícones PNG 192/512, Service Worker e fila IndexedDB sincronizando ao reconectar com `sync_origin = 'OFFLINE_PWA'`, `device_timestamp` e `server_received_at` separados (Portaria MTP 671).
- **`PONTO-04` — Comprovante REP-P com QR Code Real + `/verificar-ponto` + Selfie Opcional LGPD:** QR Code verdadeiro (`qrcode`) sem CPF na URL, página pública `/verificar-ponto/:codigo`, e captura opcional de selfie condicionada a consentimento ativo em `lgpd_consents` (salva no storage privado).
- **`PONTO-05` — Portal do Colaborador 2.0 (Correções + Escala Visual + Atestado):** padronizar `entry_type` PT-BR, migrar `TimeBankModal` e `TimesheetViewModal` para API autenticada multi-mês (impedindo auto-débito de saldo!), corrigir `get_my_lgpd_dossier` (`positions.title`, `base_salary`), renderizar aba **Meus Benefícios** e âncora Férias, adicionar **Calendário Visual da Escala/Turno** e **Justificativa com Upload de Atestado Médico** (storage privado).
- **`PONTO-06` — Workflow Multinível de Aprovação pelo Gestor do Setor (`/aprovacoes`):** fila isolada por `can_access_contract` para o Gestor aprovar ajustes de ponto, atestados (sem ver CID!), folgas de banco de horas e férias da sua equipe (`PENDING_MANAGER → APPROVED_MANAGER → APPROVED_DP`).
- **`PONTO-07` — Regras Avançadas de Jornada:** HE noturna composta (OJ 97 SDI-1 TST), sobreaviso (1/3), prontidão (2/3), escalas rotativas e banco de horas negativo por CCT.

---

## FASE V9 — eSocial Real na VPS Oracle Cloud (`ESOC-01` a `ESOC-05`)

- **`ESOC-01` — Cofre Criptografado do Certificado Digital A1 (`.pfx`):** upload real + parse X.509 (`node-forge`/OpenSSL validando CNPJ e vigência) + criptografia envelope **AES-256-GCM** (`CERTIFICATE_MASTER_KEY` fora do banco) + alertas 60/30/15/7d antes do vencimento.
- **`ESOC-02` — Gerador XML Layouts S-1.2 / S-1.3 + Validador XSD:** eventos de tabela (`S-1000`, `S-1005`, `S-1010`, `S-1020`), não periódicos (`S-2190`, `S-2200`, `S-2205`, `S-2206`, `S-2230`, `S-2240`, `S-2299`, `S-2300`, `S-2399`) e periódicos (`S-1200`, `S-1210`, `S-1298`, `S-1299`).
- **`ESOC-03` — Assinatura XML-DSig (RSA-SHA256) + Transmissor mTLS Assíncrono (SERPRO/Gov.br):** assinatura nativa no Worker Node.js + HTTPS mTLS com A1 + fila `pg-boss` com retry exponencial + polling de lote salvando recibos oficiais.
- **`ESOC-04` — Ingestão dos Totalizadores (`S-5001`, `S-5002`, `S-5003`, `S-5011`, `S-5012`, `S-5013`):** painel de confronto automático **CoupleRH × Governo** acusando divergências de centavos antes do fechamento DCTFWeb/FGTS Digital.
- **`ESOC-05` — Homologação em Produção Restrita:** 1 ciclo completo aceito pelo Governo Federal antes de ativar Produção.

---

## FASE V10 — Excelência Operacional, BI, Admissão Digital, 100+ Golden E2E & Cutover (`ENT-01` a `ENT-05`)

- **`ENT-01` — Motor Real de Notificações & Cron (`pg-boss`):** disparos diários reais das regras `CONF-04` (e-mail SMTP + WhatsApp opcional + sininho in-app clicável) para férias/dobra, ASO, banco de horas, fechamento do ponto, A1 vencendo e falhas operacionais.
- **`ENT-02` — BI Executivo & Radar de Risco Trabalhista:** `/dashboard` respeitando escopo RBAC com custo real empresa, massa salarial 12m, HE vs banco, turnover, absenteísmo e Radar de Passivo (dobra de férias, interjornada < 11h, intrajornada, HE > 2h/dia).
- **`ENT-03` — Admissão Digital Self-Service:** link seguro temporário para pré-admissão, envio de documentos no storage privado e assinatura eletrônica do contrato, VT, banco de horas e ciência LGPD.
- **`ENT-04` — Suíte Golden Enterprise (100+ Cenários E2E contra API + PostgreSQL 17) + Benchmark na VPS (1.000 e 5.000 contratos).**
- **`ENT-05` — Cutover Controlado (Legado Vercel/Supabase → VPS Oracle PostgreSQL 17 Puro):** congelamento pós-fechamento, execução do ETL (`REPO-04`) com reconciliação `R$ 0,00`, 1–2 competências paralelas conferidas pelo contador, virada de DNS, monitoramento 30 dias e desligamento seguro do ambiente legado.
