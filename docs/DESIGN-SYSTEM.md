# Design system do jogador

Sistema visual original, escuro por padrão e neutro. Categorias de produto
semelhantes serviram apenas como referência de *tipo de tela*. Nenhum layout,
marca, ilustração, ícone proprietário ou texto foi copiado. Nome e logo finais
**não foram definidos**: o cabeçalho usa o nome configurado em
`GET /api/branding` e, enquanto ele for `localhost`, mostra “Plataforma demo”.

## Ativação

A interface redesenhada é **opcional** e escolhida no build do cliente:
`VITE_PLAYER_UI=redesign` (`client/src/playerUi.js`). Sem ela, o cliente usa a
interface clássica: cores de tema padrão `#63d629` / `#4fae20` / `#3a9e18`,
fonte raiz de 110 %, `Navbar`/`BottomNav`/`HomeSidebar` e `LandingPage` em `/`.
`main.jsx` grava o valor em `<html data-player-ui>`; as regras globais do
redesign (`index.css`, foco e movimento reduzido em `ds/tokens.css`) só valem sob
`html[data-player-ui="redesign"]`. Os nomes de cor antigos do Tailwind (`bg-*`,
`text-*`, `success`…) leem a camada `--ui-*` de `index.css`: paleta clássica por
padrão, tokens `--ds-*` no redesign. A cor de destaque recomendada para o
redesign (`#70c4b5` / `#4fa595` / `#9cd9d0`) é configurada no painel (tema).

## Onde está

| Caminho | Conteúdo |
|---|---|
| `client/src/ds/tokens.css` | Tokens (variáveis CSS), foco global, *skip link*, `ds-sr-only`, *skeleton*, movimento reduzido |
| `client/tailwind.config.js` | Paleta `ds.*`, raios `ds-sm/md/lg`, sombras `ds-1/2`, fonte `ds` — tudo ligado aos tokens |
| `client/src/ds/*.jsx` | Componentes (exportados por `client/src/ds/index.js`) |
| `client/src/shell/*` | Estrutura da aplicação: faixa demo, cabeçalho, menu lateral, barra móvel, gaveta, rodapé |
| `client/test/redesign/contrast.test.js` | Contraste WCAG calculado a partir de `tokens.css` |

## Tokens

As cores são canais RGB (`--ds-bg: 16 19 24`), para o Tailwind aplicar opacidade
(`bg-ds-surface/60`). A cor de destaque vem do tema do servidor
(`--color-primary`), então o operador pode mudá-la pelo painel sem rebuild.

| Token | Uso | Valor padrão |
|---|---|---|
| `--ds-bg` | fundo da página | `rgb(16 19 24)` |
| `--ds-surface`, `-2`, `-3` | cartões, campos, realces | `25 30 38` · `34 41 51` · `43 51 63` |
| `--ds-border`, `--ds-border-strong` | divisórias, contorno de controles | `48 58 70` · `69 82 98` |
| `--ds-text`, `-2`, `-3` | texto principal, secundário, terciário | `241 244 248` · `165 175 189` · `139 150 166` |
| `--ds-accent` | ação principal (= `--color-primary`) | tema do painel (padrão `#63d629`; sugerido no redesign `#70c4b5`) |
| `--ds-on-accent` | texto sobre a cor de destaque e sobre o aviso | `10 27 24` |
| `--ds-focus` | anel de foco | `156 217 208` |
| `--ds-danger` / `warning` / `success` / `info` | estados | `232 121 121` · `227 182 97` · `111 201 151` · `127 178 229` |
| `--ds-radius-sm/md/lg` | raios | 8 · 10 · 14 px |
| `--shell-*` | geometria do shell (faixa 32 px, cabeçalho 56 px, menu 248/72 px, barra móvel 60 px) | — |

Tipografia: Manrope (já incluída no projeto) com pilha de fontes do sistema. A
fonte raiz passou de 110% para 100%.

### Contraste (verificado por teste)

Texto principal, secundário e terciário, além das cores de estado, atingem
**4,5:1** sobre `bg`, `surface` e `surface-2`. O texto sobre a cor de destaque e
sobre o aviso também atinge 4,5:1. Anel de foco: **≥ 3:1** (WCAG 1.4.11). Se um
token mudar e quebrar o contraste, `contrast.test.js` falha.

## Componentes

| Componente | Notas de acessibilidade |
|---|---|
| `Button`, `IconButton` | `IconButton` exige `label` (vira `aria-label`). `loading` aplica `aria-busy` e `aria-disabled`. Com `to`, vira `Link` |
| `Field`, `Input`, `Select` | `label` ligado por `for`/`id`, `aria-describedby` para dica e erro, `aria-invalid`, erro com `role="alert"` |
| `Dialog`, `Drawer` | portal, `aria-modal`, título em `aria-labelledby`, foco preso, Esc fecha, foco volta ao gatilho, rolagem do fundo travada |
| `Tabs`, `TabPanel` | padrão WAI-ARIA com *roving tabindex*: setas, Home e End |
| `Badge`, `StatusMessage`, `EmptyState`, `ErrorState`, `Skeleton` | `StatusMessage live` usa região viva; o *skeleton* fica oculto para leitores de tela |
| `PageContainer`, `PageHeader`, `SectionHeader`, `Card`, `ResponsiveGrid`, `Breadcrumb` | `ResponsiveGrid` garante no mínimo 2 colunas em celulares (`twoUp`) |
| `SearchBox`, `FilterChips`, `Pagination` | os chips usam `aria-pressed`; a paginação usa `aria-current="page"` e botões nomeados |

## Padrões de interface

- **Estado na URL**: busca, categoria, página e aba de conta (`?q`, `?cat`,
  `?page`, `?tab`). Recarregar e voltar mantêm o estado.
- **Carregamento → vazio → erro → sucesso**, sempre explícitos. Os erros passam
  por `features/apiErrors.js`, que nunca exibe texto bruto do servidor.
- **Indisponível não é escondido**: módulos ausentes aparecem com rótulo
  (“Off”, “Indisponível”) e com ação desabilitada e explicada. Nada redireciona
  para fora do site.
- **Dinheiro**: o saldo vem só da API, formatado com `Intl`, sempre rotulado
  “Demo”. Não há cálculo de saldo no cliente.
- **Responsivo**: o menu lateral aparece a partir de `md` (compacto em `md`,
  recolhível em `lg`). Abaixo de `md`, barra inferior com alvos ≥ 44 px e menu
  em gaveta.
- **Movimento**: transições curtas; `prefers-reduced-motion` desliga as
  animações.

## Como estender

1. Use os tokens (`bg-ds-surface`, `text-ds-text-2` …), nunca cores hexadecimais.
2. Texto novo entra nos quatro dicionários de `client/src/i18n/dictionaries/redesign/`.
   O teste `client/test/redesign/i18n.test.js` falha se faltar chave, se os
   *placeholders* divergirem ou se um `t('…')` literal não existir.
3. Ícones: só os que estão no subconjunto
   `client/public/fonts/material-symbols-outlined-subset.json`
   (`client/test/iconSubset.test.js` verifica).
