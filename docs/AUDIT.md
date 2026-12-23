# Auditoria funcional e técnica

Escopo: a interface do jogador e os contratos que ela usa, no commit base
`752cae4` (ver [BASELINE.md](BASELINE.md)), sem os módulos premium.

Classificação usada:

- **existente e testado**: implementado e coberto por teste automatizado;
- **existente não testado**: implementado, sem teste que exercite o fluxo;
- **parcial**: existe, mas falta parte do fluxo ou há defeito conhecido;
- **indisponível**: depende de módulo ou serviço que não está neste repositório;
- **não aplicável**: fora do escopo da demonstração.

## Capacidades

| Capacidade | Classificação | Evidência |
|---|---|---|
| Cadastro, login, logout, refresh | existente e testado | `server/src/controllers/auth.js`, testes `server/test/*auth*`; E2E `tests/e2e/redesign/auth.spec.js` |
| 2FA do jogador (TOTP) | existente e testado (servidor) / existente não testado (nova UI) | `POST /api/auth/2fa/login`; a tela nova trata o desafio, mas o E2E não ativa 2FA |
| Verificação de e-mail | existente e testado (servidor) | `EMAIL_VERIFICATION_REQUIRED`; desligado no demo (sem envio de e-mail) |
| Perfil, idioma, troca de senha | existente e testado | `GET /api/users/me`, `PUT /api/users/me/preferences`, `PUT /api/users/me/password` |
| Histórico de transações | existente e testado | `GET /api/users/me/transactions`; E2E na carteira |
| Saldo | existente e testado | `User.balance`, alterado só pelo ledger. Ver F-05 |
| Depósito / saque | **bloqueado na demo** | Travado no servidor por `HOMOLOGATION_MODE` (ver [DEMO.md](DEMO.md)); E2E `safety.spec.js` |
| Pagamento cripto | indisponível | módulo `crypto-payment` sem licença/configuração; rotas travadas |
| Gateway de cartão (SlikAir) | indisponível / bloqueado | habilitado por padrão no seed, mas sem credenciais; rotas travadas (F-09) |
| KYC | indisponível | módulo `kyc-verification` não habilitado; nenhum fluxo real foi acionado |
| Catálogo de jogos de provedores | indisponível | `/api/igames/*` → 503 `MODULE_NOT_INSTALLED` (add-on comercial) |
| Jogos próprios (15 títulos) | indisponível | `/api/inhouse-provider` → 503; rotas `/games/<id>` existem no cliente |
| Apostas esportivas | indisponível | `/api/events` → 503 `MODULE_DISABLED` |
| Catálogo navegável | **parcial (demo)** | Não existe endpoint de catálogo no core. Usamos dados de demonstração rotulados (`features/catalog/catalogFixtures.js`), com disponibilidade lida de `GET /api/modules` |
| Jogo responsável (limites, pausa, autoexclusão) | existente e testado | `/api/responsible-gaming/me/*`, página `/responsible-gaming` mantida |
| Suporte (tickets) | existente não testado (nova UI) | `/help` (Tickets) mantido; a Central de Ajuda nova aponta para ele |
| Exportação de dados (LGPD/KVKK) | **parcial: com defeito** | F-07 |
| Exclusão de conta | existente não testado | fluxo legado em `/settings`, mantido |
| Consentimento de cookies | existente e testado | `services/consent.js`; controles na aba Privacidade |
| Promoções, torneios, bônus, chuva, VIP | não aplicável | incentivo fora do escopo; não aparecem na navegação nova; rotas legadas preservadas e não alteradas |
| Painel administrativo | existente e testado | intocado; protegido pelo servidor (`requireAdmin`/`requirePermission`) |
| Modo multi-tenant | não aplicável | a demo roda `TENANCY_MODE=single`; o seed recusa `multi` |

## Achados

| ID | Severidade | Achado | Situação |
|---|---|---|---|
| F-01 | Alta (UX) | A interface original misturava visual de cassino agressivo (estádio, 💎, ticker de vencedores) com dados de demonstração sem rótulo | Substituída na experiência do jogador; páginas legadas preservadas fora da navegação |
| F-02 | Alta | `vite dev` mostrava página em branco: `I18nProvider.jsx` lia `LOCALE_STORAGE_KEY` no topo do módulo antes da inicialização (ciclo de import, TDZ) | **Corrigido** (leitura movida para dentro de `setLocale`) |
| F-03 | Média | `<html lang>` fixo em `en` em qualquer idioma | **Corrigido** no shell (`pt` → `pt-BR`) |
| F-04 | Média | Novos textos não existiam em de/ja/ko/th e cairiam para o turco | Mitigado: esses idiomas usam a camada em inglês para as telas novas |
| F-05 | Média (débito) | `User.balance` é `Number` (ponto flutuante) no Mongoose; o ledger arredonda com `toFixed(2)` | **Não alterado** (o briefing proíbe mexer em cálculo financeiro/ledger). A UI só exibe o valor da API e nunca calcula saldo. Recomenda-se migrar para inteiros em centavos ou `Decimal128`, numa mudança própria |
| F-06 | Baixa | Origem não listada em `CLIENT_URL` gera 500 em vez de 403 (o callback do `cors` lança erro) | Não alterado; documentado. Usar `http://localhost:5173` |
| F-07 | Média | Exportação de dados: o servidor registra `GET /api/users/me/data-export` com validação de corpo, mas a tela legada chama `POST` → a exportação falha | Não alterado (contrato do servidor). A aba Privacidade mostra a função como indisponível em vez de oferecer um botão quebrado |
| F-08 | Baixa | `sync_health` registra CRITICAL a cada 3 min sobre o feed ao vivo (add-on de apostas ausente) | Ruído de log esperado sem o add-on; não alterado |
| F-09 | Média | `slikair-payment` vem habilitado no seed padrão | Coberto pela trava de homologação (todas as rotas de dinheiro → 403) |
| F-10 | Média | `client/vite.config.js`: `allowedHosts: true` e proxy `/gs2c` para o servidor de demo de um provedor comercial | Não alterado; não usado pela UI nova. Recomenda-se remover o proxy e restringir `allowedHosts` antes de qualquer exposição |
| F-11 | Baixa | O login legado oferece carteira Web3 e login social (serviços externos) | A tela nova não oferece esses métodos; o código legado foi mantido |
| F-12 | Baixa | O perfil legado (`/profile`) tem UI de depósito e saque | Rota mantida e fora da navegação; o servidor recusa as operações (403) |
| F-13 | Informativo | Contas `isSeed` não conseguem fazer login, por desenho | Mantido. O seed de demonstração cria uma conta normal identificada pelo domínio reservado `@demo.local` |
| F-14 | Informativo | O rate limit global (1200 req/15 min por IP) é atingido ao rodar o E2E várias vezes seguidas | Mantido. Ver [QA.md](QA.md) |
| F-15 | Baixa | A cor primária nova tornava ilegível `text-white` sobre `bg-primary` em telas legadas | **Corrigido** (12 linhas em 11 arquivos → `text-ds-on-accent`) |

## O que não foi feito, de propósito

- Nenhum módulo premium foi instalado, emulado ou “desbloqueado”.
- Nenhuma regra de jogo, RNG, RTP, cálculo financeiro, permissão ou ledger foi
  alterada. A única mudança no servidor é aditiva: um middleware que **recusa**
  rotas de dinheiro quando `HOMOLOGATION_MODE=true` e um endpoint público de
  leitura do ambiente.
- Nenhum serviço externo foi conectado (e-mail, SMS, KYC, pagamentos, Web3,
  Turnstile).
