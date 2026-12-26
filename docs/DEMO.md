# Ambiente de demonstração / homologação

> **Demonstração — sem dinheiro real.** Este ambiente é local, usa dados
> fictícios e não processa pagamentos, KYC nem jogos comerciais.

## O que garante que não há dinheiro real

1. **Trava no servidor** (`server/src/middleware/homologationLock.js`). Com
   `HOMOLOGATION_MODE=true`, antes de qualquer autenticação ou handler, o servidor
   responde **403 `PAYMENTS_LOCKED_HOMOLOGATION`** para:
   - `POST /api/transactions/deposit`, `POST /api/transactions/withdraw`
   - `GET /api/crypto/deposit-address`, `POST /api/crypto/check-deposit`, `POST /api/crypto/withdraw-request`
   - `POST /api/slikair/deposit`, `POST /api/slikair/webhook` (e subcaminhos)

   A comparação ignora maiúsculas, barras duplicadas ou finais e *query string*.
   Nenhum cabeçalho, corpo ou parâmetro do cliente desliga a trava (há teste para
   isso). O valor só é lido na inicialização do processo.
2. **Sem flags só no cliente**: `VITE_DEMO_MODE` (padrão ligado) só decide se a
   faixa aparece. Se o servidor informar homologação, a faixa aparece mesmo com
   `VITE_DEMO_MODE=false`. Se o servidor não responder, a faixa também aparece.
3. **A interface não oferece** depósito nem saque: a carteira mostra o saldo da
   API e um aviso de que o servidor bloqueia pagamentos.
4. **Módulos comerciais ausentes** continuam respondendo 503 e aparecem como
   indisponíveis. Nada é simulado como se estivesse ativo.
5. **O saldo de demonstração** só é criado pelo seed (ledger, transação Mongo,
   chave de idempotência) ou pelo ajuste administrativo auditado.

## Pré-requisitos

- Node 20+ (testado em 23.11) e npm.
- MongoDB 7 **em replica set** (o ledger usa transações). Exemplo local:

```sh
mkdir -p ~/vx7-devdb
mongod --replSet rs-dev --port 27250 --bind_ip 127.0.0.1 --dbpath ~/vx7-devdb --fork --logpath ~/vx7-devdb/mongod.log
mongosh --port 27250 --eval 'rs.initiate({_id:"rs-dev",members:[{_id:0,host:"127.0.0.1:27250"}]})'
```

## Configuração

Copie `server/.env.example` para `server/.env` e ajuste. **Não versione esse
arquivo.** Gere segredos novos com
`node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`.

```ini
MONGODB_URI=mongodb://127.0.0.1:27250/vx7_demo?replicaSet=rs-dev
JWT_SECRET=<gerado>
JWT_REFRESH_SECRET=<gerado>
GAME_HOST_SECRET=<gerado>
PROVIDER_SESSION_SECRET=<gerado>
OPERATOR_SECRET_ENCRYPTION_KEY=<gerado, 64 hex>
PORT=3001
NODE_ENV=development
CLIENT_URL=http://localhost:5173
TENANCY_MODE=single
HOMOLOGATION_MODE=true
DEMO_BOTS=false
DEMO_FAKE_WINNERS=false
DEMO_INSTANT_DEPOSIT=false
DEMO_DATA=false
DISABLE_TURNSTILE=true
MAIL_SYSTEM_DISABLED=true
SMTP_GATEWAY_ENABLED=false
EMAIL_VERIFICATION_REQUIRED=false
```

`DEMO_FAKE_WINNERS` e `DEMO_BOTS` **devem ficar `false`**: geram atividade
fictícia que pareceria real.

## Subir

```sh
npm ci && (cd server && npm ci) && (cd client && npm ci)
(cd server && node src/server.js)                 # API em :3001
(cd client && VITE_PLAYER_UI=redesign npx vite --host 127.0.0.1)   # UI em :5173 (proxy /api → :3001)
```

A nova interface é opcional: sem `VITE_PLAYER_UI=redesign` (variável de
ambiente ou `client/.env`) o cliente usa a interface clássica
(`client/src/playerUi.js`).

Abra **http://localhost:5173**. Use `localhost`, não `127.0.0.1`: o CORS só
aceita a origem de `CLIENT_URL` (AUDIT F-06).

Confira a trava:

```sh
curl -s localhost:3001/api/demo/environment
# {"homologation":true,"realMoney":false,"paymentsLocked":true}
curl -s -X POST localhost:3001/api/transactions/deposit
# 403 {"error":{"code":"PAYMENTS_LOCKED_HOMOLOGATION",...}}
```

## Dados de demonstração

```sh
cd server
DEMO_PLAYER_PASSWORD='<escolha uma senha: 8+ caracteres, 1 maiúscula, 1 dígito>' \
  node scripts/demo-homologation-seed.mjs
```

O script é idempotente e:

- recusa rodar sem `HOMOLOGATION_MODE=true`, com `NODE_ENV=production`, em
  `TENANCY_MODE=multi` ou com `MONGODB_URI` fora de *loopback* (este último pode
  ser liberado com `--allow-non-loopback`, por sua conta e risco);
- cria as configurações iniciais (como `scripts/seed.js`, sem administrador);
- cria o jogador `demo_player` (`DEMO_PLAYER_USERNAME`) com o e-mail reservado
  `demo_player@demo.local`. Sem `DEMO_PLAYER_PASSWORD`, gera uma senha e a mostra
  **uma única vez** no terminal;
- credita `DEMO_PLAYER_BALANCE` (padrão 1000, na moeda configurada) pelo ledger,
  como `admin_adjustment` com a nota “Demo balance — no real money”;
- define o idioma padrão do site (`DEMO_DEFAULT_LOCALE`, padrão `pt`);
- opcionalmente define o nome do site (`DEMO_SITE_NAME`, até 60 caracteres, ex.: `VX7 Bet`)
  em `branding.siteName`, pelo mesmo setter do painel de marca — sem logo gerado.

O script recusa tocar num usuário existente com o mesmo nome e outro e-mail. A
conta não é marcada `isSeed`, porque o core bloqueia login de contas `isSeed`.

Para um administrador local, use o fluxo existente
(`node server/scripts/seed.js --admin`, com credenciais definidas por você no
ambiente).

## Catálogo

O core não tem endpoint de catálogo: os títulos de provedores e os jogos
próprios são add-ons comerciais. A tela `/catalog` usa
`client/src/features/catalog/catalogFixtures.js`, que contém só *slugs*,
categorias e chaves de tradução dos 15 jogos próprios que o core já conhece.
Não há imagens, URLs ou promessa de disponibilidade. Tudo aparece com o rótulo
“Dados de demonstração”, e a disponibilidade vem de `GET /api/modules`. Para
ligar a uma API real, substitua apenas `catalogAdapter.js` (mesma interface
`list/get`, com `AbortSignal`).

## Prévia estática (só a interface)

Uma prévia pública da interface, sem API, está em https://vx7-bet-demo.vercel.app
(Vercel, enviada a partir de `client/dist`). Sem servidor não há login, saldo nem
nenhuma rota financeira — o que existe é a casca, o catálogo de demonstração e a
faixa de demonstração, que aparece mesmo sem API. Os módulos aparecem como
“Estado desconhecido”. As respostas levam `X-Robots-Tag: noindex` e `robots.txt`
bloqueia indexação.

Para gerar: `VITE_PLAYER_UI=redesign VITE_SITE_NAME='VX7 Bet' npx vite build` em `client/`. `VITE_SITE_NAME`
é só um nome de reserva para quando `/api/branding` não responde; com API, vale o
`branding.siteName` do operador.

## Desligar

Pare os processos que você iniciou (API, Vite, `mongod`). O banco de
demonstração pode ser apagado com segurança.
