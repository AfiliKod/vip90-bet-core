# QA — resultados e como reproduzir

Todos os números abaixo foram medidos nesta branch, na mesma máquina do
[baseline](BASELINE.md).

## Resumo

| Verificação | Baseline | Depois | Comando |
|---|---|---|---|
| Suíte completa (`node:test`) | 2905 testes · 2899 pass · 0 fail · 6 skip | **2970 · 2964 pass · 0 fail · 6 skip** | `npm test` |
| E2E do redesign (Playwright) | — | **60 de 60 passam** (com `DEMO_PLAYER_PASSWORD`; sem ela, 59 passam e 1 é pulado) | `npm run test:e2e:redesign` |
| ESLint do cliente | 140 problemas pré-existentes | **140**: os mesmos; **0** nos arquivos novos | `cd client && npx eslint .` |
| Build do cliente | ok, 97 rotas | **ok, 101 rotas**, PWA ok, 162 entradas de precache | `cd client && npm run build` |
| Tenancy lint / sockets | 0 / limpo | **0 / limpo** | `npm run lint:tenancy`, `npm run lint:tenant-sockets` |
| Leak scan | limpo | **limpo** | `node scripts/leak-scan.mjs` |

## Testes novos

| Arquivo | O que cobre |
|---|---|
| `server/test/homologationLock.test.js` | parsing da flag; todas as rotas travadas; resistência a maiúsculas, barras e *query*; leituras e ajuste administrativo liberados; o cliente não consegue desligar a trava; `createApp()` real com e sem a flag; `GET /api/demo/environment` com `no-store` |
| `server/test/demoSeedGuards.test.js` | o seed recusa produção, `multi`, banco remoto ou ausência da flag; regra de senha; e-mail reservado |
| `server/test/themeRegistry.test.js` | atualizado para as novas cores padrão |
| `client/test/redesign/models.test.js` | normalização de erros (sem vazar texto do servidor), faixa *fail-safe*, *open redirect*, validações espelhando o servidor, formatação de transações, navegação (sem incentivos, admin só para admin, módulo indisponível rotulado), paginação |
| `client/test/redesign/catalog.test.js` | dados honestos (sem URL, imagem ou alegação de disponibilidade), busca sem acento, filtro e contagens, paginação, disponibilidade, parâmetros de URL, adaptador com `AbortSignal` e ordem determinística |
| `client/test/redesign/contrast.test.js` | contraste WCAG calculado de `tokens.css` |
| `client/test/redesign/i18n.test.js` | paridade en/pt/es/tr, formato de chave, *placeholders*, não sobrescrita e existência de todo `t('…')` literal da UI nova |
| `client/test/redesign/components.test.js` | contratos de acessibilidade (Input, IconButton, Button `loading`, StatusMessage, Tabs/TabPanel) e teclado em jsdom (setas, Home e End nas abas; foco preso, Esc e retorno de foco no Dialog; paginação) |
| `tests/e2e/redesign/shell.spec.js` | faixa demo e rodapé 18+ em 6 páginas, 404, *skip link*, troca de idioma (en → pt → es) com `<html lang>`, item atual no menu, gaveta móvel (foco preso, Esc, retorno, fecha ao navegar) |
| `tests/e2e/redesign/catalog.spec.js` | filtro com URL e voltar, busca e estado vazio, paginação persistente, módulo ausente (aviso, botão desabilitado, nenhum link externo além do código-fonte AGPL), *slug* inexistente |
| `tests/e2e/redesign/auth.spec.js` | validação no cliente sem requisição, credencial errada, *open redirect*, cadastro → conta → carteira (saldo só leitura, aviso de trava, nenhum botão de depósito ou saque) → abas por teclado → logout → rota protegida; login do jogador do seed |
| `tests/e2e/redesign/safety.spec.js` | **negativos**: `GET /api/demo/environment`, as 7 rotas de dinheiro → 403 mesmo com cabeçalhos ou corpo “demo=false”, add-ons → 503/404, nenhum host de terceiros nas páginas principais, nenhum segredo ou token no HTML ou no `localStorage` |
| `tests/e2e/redesign/responsive.spec.js` | 5 resoluções × 5 páginas: sem rolagem horizontal, navegação certa por tamanho, alvos ≥ 44 px na barra móvel, catálogo com 2 colunas no celular; capturas em `tests/test-results/redesign/screens/` |

## Resoluções verificadas

360×800, 390×844, 768×1024, 1024×768 e 1440×900, nas páginas Início, Catálogo,
Detalhe, Entrar e Ajuda (automatizado), além de Conta/Carteira autenticada a
390 e 1440 (manual, por capturas). Em nenhuma houve rolagem horizontal.

## Acessibilidade

Coberto: navegação por teclado (*skip link*, abas, gaveta, diálogo, paginação),
foco visível global, rótulos e erros associados, regiões vivas, `<html lang>`
por idioma, contraste AA por teste, alvos de toque e movimento reduzido.

Não coberto: varredura automática com axe-core, porque o pacote não está nas
dependências e adicioná-lo é uma decisão do time. Também não houve teste com
leitor de tela real (VoiceOver/NVDA). Ambos estão em
[RELEASE-GATES.md](RELEASE-GATES.md).

## i18n

- en, pt-BR, es e tr: todas as chaves novas traduzidas (280 por idioma).
- de, ja, ko e th: as telas novas usam a camada em inglês (antes cairiam para o
  turco). O resto do site continua nas traduções existentes.
- Datas e valores: `Intl` (via `useFormatters`/`formatMoney` existentes),
  conforme o idioma ativo.

## Como reproduzir

```sh
# ambiente de testes do core (mongod dedicado)
sh scripts/test-env.sh up        # ver nota do macOS em BASELINE.md
source .test-mongo/env
npm test

# E2E: com a stack de homologação no ar (docs/DEMO.md)
npm run test:e2e:install         # uma vez (Chromium)
DEMO_PLAYER_PASSWORD='…' npm run test:e2e:redesign
```

**Rate limit.** A API limita 1200 requisições a cada 15 min por IP. Rodar o E2E
completo mais de duas vezes seguidas na mesma janela gera 429 nos testes de
segurança. Espere a janela fechar ou reinicie a API (o contador fica em memória).
O limite **não** foi relaxado.
