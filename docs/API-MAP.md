# Mapa de integração: telas × API

Endpoints conferidos no código (`server/src/routes/*`, `server/src/app.js`) e nas
chamadas do cliente. Nenhum endpoint foi inventado. Onde o core não tem
contrato, a tela usa um adaptador de demonstração isolado e rotulado.

Legenda de estado: **real** (API do core) · **demo** (adaptador local
rotulado) · **bloqueado** (servidor recusa em homologação) · **indisponível**
(módulo ausente).

| Tela | Ação | Método e endpoint real | Auth | Módulo | Estado | Teste |
|---|---|---|---|---|---|---|
| Todas (shell) | Faixa “Demonstração” | `GET /api/demo/environment` | — | core | real (novo) | `server/test/homologationLock.test.js`; E2E `shell.spec.js`, `safety.spec.js` |
| Todas (shell) | Módulos disponíveis | `GET /api/modules` | — | core | real | `navModel` (unit); E2E `shell.spec.js` (rótulo “Off”) |
| Todas (shell) | Marca, tema, moeda, idioma padrão | `GET /api/branding`, `GET /api/theme`, `GET /api/currency`, `GET /api/locale-config` | — | core | real (stores existentes) | `server/test/themeRegistry.test.js` |
| Todas (shell) | Sessão | `POST /api/auth/refresh` | cookie | core | real | testes de auth do servidor |
| Lobby `/` | Estado dos módulos | `GET /api/modules` + `GET /api/demo/environment` | — | core | real | E2E `responsive.spec.js` |
| Lobby `/` | Prévia do catálogo | — (sem contrato no core) | — | inhouse-games | demo | `catalog.test.js` |
| Catálogo `/catalog` | Buscar, filtrar, paginar | — (sem contrato no core) | — | inhouse-games | demo | `catalog.test.js`; E2E `catalog.spec.js` |
| Catálogo `/catalog` | Disponibilidade | `GET /api/modules` | — | core | real | `availabilityOf` (unit); E2E |
| Detalhe `/catalog/:slug` | Abrir título | Nenhuma chamada: botão desabilitado enquanto `inhouse-games` estiver indisponível | — | inhouse-games | indisponível | E2E `catalog.spec.js` |
| Catálogo de provedores | Listar jogos | `GET /api/igames/*` | — | casino-content | indisponível (503 `MODULE_NOT_INSTALLED`) | E2E `safety.spec.js` |
| Esportes | Eventos | `GET /api/events` | — | betting | indisponível (503 `MODULE_DISABLED`) | — |
| Entrar `/login` | Login | `POST /api/auth/login` | — | core | real | E2E `auth.spec.js` |
| Entrar `/login` | 2FA | `POST /api/auth/2fa/login` | desafio | core | real (UI sem E2E) | testes de 2FA do servidor |
| Entrar `/login?tab=register` | Cadastro | `POST /api/auth/register` | — | core | real | E2E `auth.spec.js` |
| Entrar | Reenviar verificação | `POST /api/auth/resend-verification` | — | core | real (e-mail desligado no demo) | — |
| Conta `/account` | Perfil | `GET /api/users/me` | Bearer | core | real | E2E `auth.spec.js` |
| Conta → Preferências | Idioma | `PUT /api/users/me/preferences` `{language}` | Bearer | core | real | E2E (aba) |
| Conta → Segurança | Trocar senha | `PUT /api/users/me/password` `{currentPassword,newPassword}` | Bearer | core | real | `validateNewPassword` (unit) |
| Conta → Carteira demo | Saldo (somente leitura) | `GET /api/users/me` (`balance`) | Bearer | core | real | E2E `auth.spec.js` |
| Conta → Carteira demo | Histórico | `GET /api/users/me/transactions?page&limit` | Bearer | core | real | E2E; `txFormat` (unit) |
| Conta → Carteira demo | Depositar | `POST /api/transactions/deposit` | Bearer | core | **bloqueado** (403 `PAYMENTS_LOCKED_HOMOLOGATION`); a UI não oferece a ação | `homologationLock.test.js`; E2E `safety.spec.js` |
| Conta → Carteira demo | Sacar | `POST /api/transactions/withdraw` | Bearer | core | **bloqueado** | idem |
| — | Cripto | `GET /api/crypto/deposit-address`, `POST /api/crypto/check-deposit`, `POST /api/crypto/withdraw-request` | Bearer | crypto-payment | **bloqueado** | idem |
| — | Cartão | `POST /api/slikair/deposit`, `POST /api/slikair/webhook*` | Bearer / assinatura | slikair-payment | **bloqueado** | idem |
| Conta → Privacidade | Cookies | — (armazenamento local, `services/consent.js`) | — | core | real (local) | — |
| Conta → Privacidade | Exportar dados | `GET /api/users/me/data-export` | Bearer | core | indisponível na UI (AUDIT F-07) | — |
| Conta → Privacidade | Excluir conta | fluxo legado em `/settings` | Bearer | core | real (legado) | — |
| Limites `/responsible-gaming` | Status, pausa, autoexclusão | `GET /api/responsible-gaming/me/status`, `POST …/me/cool-off`, `POST …/me/self-exclusion` | Bearer | core | real (página legada mantida) | testes do servidor |
| Ajuda `/help-center` | FAQ, aviso de demo | — (conteúdo estático traduzido) | — | — | real (estático) | E2E `shell.spec.js` |
| Ajuda → Contato | Tickets | `/help` (página legada, rotas `/api/tickets*`) | Bearer | core | real (legado) | — |
| Cabeçalho | Sair | `POST /api/auth/logout` | Bearer | core | real | E2E `auth.spec.js` |

## Operações administrativas usadas na homologação

| Ação | Endpoint | Controle |
|---|---|---|
| Ajustar saldo de demonstração de um jogador | `PATCH /api/admin/users/:id/balance` | `requirePermission`, auditado, via ledger. Não é bloqueado pela trava, porque é a forma autorizada de definir saldo fictício |
| Seed local | `node server/scripts/demo-homologation-seed.mjs` | recusa execução sem `HOMOLOGATION_MODE=true`, com `NODE_ENV=production`, em modo `multi` ou com banco remoto |
