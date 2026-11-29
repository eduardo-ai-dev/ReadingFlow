# ReadingFlow

**Biblioteca pessoal digital** para livros físicos, e-books e audiobooks — individual, privada (só para amigos convidados), sem rede social e com estética editorial.

Organize seu acervo em estantes 2D e 3D personalizáveis, acompanhe leituras e metas no seu fuso horário, descubra novos títulos fora da estante e mantenha portabilidade total dos seus dados.

---

## Principais Funcionalidades

- **Mesa de Leitura (`/painel`)**: visão consolidada do que está em leitura, ritmo diário/semanal, calendário de consistência, metas anuais/mensais e atividade recente.
- **Estante 3D & Estúdio de Personalização (`/estante-3d`, `/estante-3d/arrumar`)**:
  - Estante em **CSS 3D nativo** com lombadas proporcionais ao número de páginas, agrupamento por gênero/cor e Ficha Rápida lateral.
  - Presets de 1 clique, materiais de tábua, suportes, iluminação LED 3000K, objetos decorativos e modos individuais por livro (`lombada`, `capa_frente`, `inclinado`).
  - Modo Lista e Grade 2D (`/estantes`) com busca tolerante a acentos, filtros rápidos e ordenação.
- **Catalogação e Capas (`/adicionar`)**:
  - Busca online em cascata (BrasilAPI, Google Books, Open Library, Hardcover) com fallback editorial tipográfico.
  - Leitor de código de barras ISBN por câmera (`BarcodeDetector` + fallback `@zxing/browser`).
  - Upload e importação por link de capas em WebP (≤ 100 KB) persistidas diretamente no **Cloudflare D1** (`cover_files`).
- **Leitura & Canto de Foco (`/leitura`, `/leitura/foco`)**:
  - Controle de progresso em páginas, porcentagem ou tempo (áudio), releituras com histórico preservado e avaliações em meia estrela (0,5 a 5,0).
  - Cronômetro livre / Pomodoro com persistência de sessão e **mixer de 12 sons ambiente** (9 faixas licenciadas + 3 ruídos sintetizados localmente) com presets, timer e créditos visíveis na interface.
- **Explorar & Sugestões de Leitura (`/explorar`, `/desejos`)**:
  - Sugestões interativas alternando entre **Lista de Desejos** e **Novos Livros**, com compra atômica para a estante.
- **4 Temas Curados + Acessibilidade WCAG 2.2 AA**:
  - **Caderno** (padrão claro), **Dark Academia** (escuro), **Escandinavo** (claro), **Gótico** (escuro) e modo **Automático** (segue o sistema), com validação estática e renderizada de contraste.
- **Portabilidade e Privacidade (`/configuracoes`, `/api/export`)**:
  - Exportação completa em **JSON** e **CSV** com neutralização de fórmulas (`=`, `+`, `-`, `@`).

---

## Stack Técnica

- **Framework & Runtime:** Next.js 16 (App Router + Turbopack), React 19, `@opennextjs/cloudflare` (Cloudflare Workers)
- **Banco de Dados:** Cloudflare D1 (SQLite) + Drizzle ORM + migrações versionadas (`migrations/0001`–`0005`)
- **Autenticação:** Cloudflare Access (Zero Trust One-time PIN + validação JWT RS256 em Web Crypto + allowlist `allowed_emails` no D1)
- **Linguagem & Validação:** TypeScript estrito (`strict` + `noUncheckedIndexedAccess`), Zod v4
- **Estilização & Animações:** Tailwind CSS v4, tokens semânticos `--rf-*` (`src/styles/themes/`) e Framer Motion
- **Testes & Qualidade:** Vitest (`@vitest/coverage-v8`), Testing Library, `workerd`/Miniflare D1, Playwright, `@axe-core/playwright`, ESLint, Prettier, Husky

---

## Como Rodar Localmente

### Pré-requisitos

- **Node.js 24+** (recomendado; mínimo 20+) e **npm 10+**

### Instalação e desenvolvimento

```bash
# 1. Clone o repositório
git clone https://github.com/eduardo-ai-dev/ReadingFlow.git
cd ReadingFlow

# 2. Instale as dependências
npm ci

# 3. Configure as variáveis de ambiente locais
cp .env.example .env.local
# Para desenvolvimento local sem Cloudflare Access, defina em .env.local:
# AUTH_DEV_ALLOW_MOCK=1
# AUTH_DEV_MOCK_EMAIL=teste@readingflow.local

# 4. Inicie o servidor de desenvolvimento
npm run dev
```

Acesse `http://localhost:3000`.

### Build e preview no runtime Cloudflare Workers (`workerd`)

```bash
npm run build
npx opennextjs-cloudflare build
npx opennextjs-cloudflare preview
```

---

## Variáveis de Ambiente

Consulte [`.env.example`](.env.example) e [`docs/cloudflare-env.md`](docs/cloudflare-env.md) para a lista completa. Nunca exponha chaves privadas com prefixo `NEXT_PUBLIC_` nem comite `.env.local` ou `.dev.vars`.

---

## Scripts Disponíveis

```bash
npm run dev                     # Servidor de desenvolvimento Next.js
npm run build                   # Otimização de heróis + manifesto + contraste + imagens + next build
npm run lint                    # check:middleware + ESLint (inclui readingflow/no-hardcoded-colors)
npm run typecheck               # Verificação TypeScript (tsc --noEmit)
npm test                        # Suíte unitária e de integração (Vitest)
npm run test:coverage           # Cobertura de testes (@vitest/coverage-v8)
npm run test:d1:workerd         # Testes reais de D1, FKs compostas e Access RS256 no workerd
npm run test:e2e                # Testes ponta a ponta (Playwright)
npm run check:contrast          # Validador estático WCAG AA dos 4 temas
npm run check:contrast:rendered # Validador de contraste computado real via Playwright
npm run check:images            # Orçamento de imagens da landing (AVIF/WebP, 0 .jfif)
npm run format:check            # Verifica formatação Prettier
```

---

## Documentação Operacional e Arquitetura

- **Schema D1:** [`docs/schema.md`](docs/schema.md)
- **Acesso para Amigos (Cloudflare Zero Trust):** [`docs/acesso-amigos.md`](docs/acesso-amigos.md)
- **Runbook Operacional (Deploy, Rollback, Migrações, Backups e Alertas):** [`docs/runbooks/operacao-cloudflare.md`](docs/runbooks/operacao-cloudflare.md)
- **Decisões Arquiteturais (ADRs):** [`docs/adr/0007-cloudflare-access-e-plano-b.md`](docs/adr/0007-cloudflare-access-e-plano-b.md) (inclui Plano B Vercel + Neon)
- **Relatório de Prontidão:** [`docs/RELATORIO-PRONTIDAO.md`](docs/RELATORIO-PRONTIDAO.md)

---

## Licença

Projeto privado — todos os direitos reservados.
