# Baseline do repositório (antes do redesign)

Registro do estado do core **antes** de qualquer alteração, para comparar com o
estado final (ver [QA.md](QA.md)).

| Item | Valor |
|---|---|
| Upstream | `https://github.com/AfiliKod/vip90-bet-core` (AGPL-3.0-only) |
| Commit base | `752cae40a72457b807aeb61642c3afc6d7b35b9d` — "Merge pull request #125 from AfiliKod/release/2.0.0" (2026-12-15), versão 2.0.0 |
| Branch de trabalho | `redesign/demo-ui` (local; nada foi enviado ao upstream) |
| Node / npm usados | v23.11.0 / 11.14.1 (o projeto não fixa versão em `engines`) |
| MongoDB usado | 7.0.28 (binário oficial macOS arm64), replica set local |
| Sistema | macOS 15 (Darwin 24.6), Apple Silicon |

O baseline foi medido numa worktree limpa, no commit base, sem nenhuma alteração
local.

## Pilha identificada

- **Cliente** (`client/`): React 19, Vite 8 (rolldown), Tailwind 3, Zustand 5,
  React Router 7, Socket.IO client, PWA (vite-plugin-pwa). i18n próprio
  (`client/src/i18n`, padrão e fallback `tr`, demais idiomas sob demanda).
- **Servidor** (`server/`): Express 4, Mongoose 8, Socket.IO, Zod, JWT
  (player/staff separados), ledger transacional (`server/src/services/ledger.js`).
- **Console** (`console/`): painel do proprietário da plataforma (modo multi).
- **Testes**: `node:test` na raiz (`npm test`), Playwright 1.61 em `tests/e2e`.
- **Módulos premium** (`server/src/premium/*`): **ausentes** neste repositório.
  Apostas esportivas, conteúdo de cassino e jogos próprios respondem 503.

## Auditoria antes da instalação

Antes de rodar `npm ci`, foram lidos `package.json` e lockfiles da raiz, de
`server/`, `client/` e `console/`, além dos Dockerfiles, de `docker-compose*.yml`
e de `scripts/test-env.sh`.

- Scripts `preinstall`/`postinstall`/`prepare` próprios: **nenhum**.
- Dependências com script de instalação nos quatro lockfiles: apenas `fsevents`
  (binário opcional do macOS).
- URLs remotas relevantes: `client/vite.config.js` faz proxy de `/gs2c` para um
  servidor de demonstração de um provedor comercial (ver AUDIT F-10). Não foi
  alterado nem usado.
- Credenciais versionadas: nenhuma encontrada (`node scripts/leak-scan.mjs` limpo).

## Comandos e resultados (baseline)

| Comando | Resultado |
|---|---|
| `npm ci` (raiz, server, client, console) | exit 0 nos quatro |
| `npm test` (com `--test-concurrency=4`, ver nota) | **2905 testes, 2899 pass, 0 fail, 6 skipped**, ~604 s, exit 0 |
| `cd client && npx eslint .` | exit 1: **140 problemas pré-existentes** (103 erros, 37 avisos) |
| `npm run lint:tenancy` | 0 violações |
| `npm run lint:tenant-sockets` | limpo |
| `node scripts/leak-scan.mjs` | limpo |
| `cd client && npm run build` | exit 0, manifesto com 97 rotas, PWA OK, 142 entradas de precache |
| Servidor (`node server/src/server.js`) | sobe, conecta ao MongoDB, porta 3001 |
| Cliente (`vite dev`) | **página em branco**: `ReferenceError: Cannot access 'LOCALE_STORAGE_KEY' before initialization` (AUDIT F-02) |

### Nota sobre o ambiente de testes no macOS

`scripts/test-env.sh` sobe um `mongod` dedicado (porta 271xx). No macOS, com o
limite padrão de descritores (`launchctl maxfiles` 256), o `mongod` caiu com
`WiredTiger error 24 (EMFILE)` no meio da suíte e quatro arquivos de teste
ficaram pendurados. O que resolveu:

```sh
ulimit -n 10240
# mesmo dbpath/replSet/bind do test-env.sh, mais:
--wiredTigerEngineConfigString "file_manager=(close_idle_time=15,close_scan_interval=5,close_handle_minimum=250)"
```

e rodar a suíte com `--test-concurrency=4`. Não é defeito do código: é limite
do sistema operacional. Está registrado em [QA.md](QA.md).

## Endpoints sondados no servidor original

| Endpoint | Resposta |
|---|---|
| `GET /api/health` | 200 |
| `GET /api/modules` | 200, todos os módulos opcionais com `available:false` |
| `GET /api/igames/*` | 503 `MODULE_NOT_INSTALLED` |
| `GET /api/events` | 503 `MODULE_DISABLED` |
| `GET /api/users/me` (sem token) | 401 |
| `GET /api/theme` | cores padrão verdes (`#63d629` …) |
| `GET /api/branding` | `siteName: "localhost"` |
| `GET /api/currency` | USD |
| `GET /api/locale-config` | `defaultLocale: "tr"` |
