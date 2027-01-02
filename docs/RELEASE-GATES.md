# Release gates

O que **precisa** ser verdade antes de cada etapa. Este trabalho cobre só a
etapa 1. Cada etapa seguinte exige autorização explícita do responsável.

## Etapa 1 — demonstração local (situação atual)

| Gate | Situação |
|---|---|
| `npm test` sem falhas | ✅ 2964/2970 pass, 0 fail, 6 skip |
| E2E do redesign | ✅ 60/60 |
| Build do cliente | ✅ |
| ESLint sem problemas novos | ✅ (140 pré-existentes, inalterados) |
| `leak-scan`, `lint:tenancy`, `lint:tenant-sockets` | ✅ |
| `HOMOLOGATION_MODE=true` e as rotas de dinheiro respondendo 403 | ✅ (teste unitário, de integração e E2E) |
| Faixa “Demonstração — sem dinheiro real” em todas as páginas do jogador | ✅ |
| `DEMO_FAKE_WINNERS=false`, `DEMO_BOTS=false`, `DEMO_INSTANT_DEPOSIT=false` | ✅ (verificar no `.env`) |
| Nenhum segredo versionado (`server/.env` fora do git) | ✅ |
| Entrada no CHANGELOG em `[Yayınlanmadı]` | ✅ |

## Etapa 2 — homologação compartilhada (rede interna)

Bloqueadores:

- [ ] Autorização para expor o ambiente e definição de quem acessa.
- [ ] `client/vite.config.js`: remover `allowedHosts: true` e o proxy `/gs2c`
      (AUDIT F-10), ou servir o build estático atrás de um proxy reverso.
- [ ] HTTPS, `CLIENT_URL` com a origem real, segredos novos fora do repositório.
- [ ] Turnstile (ou outro anti-bot) configurado, ou acesso restrito por rede.
- [ ] Varredura axe-core e teste com leitor de tela (VoiceOver/NVDA).
- [ ] Revisão das traduções pt-BR/es por falante nativo.
- [ ] Nome e logo definidos pelo responsável (hoje: “Plataforma demo”).

## Etapa 3 — qualquer uso com dinheiro real (fora do escopo)

Exige decisões que este trabalho **não** tomou nem simulou:

- [ ] Jurisdição, licença e responsável legal.
- [ ] Provedores de pagamento e KYC contratados, com credenciais próprias.
- [ ] Add-ons comerciais licenciados (conteúdo de cassino, jogos, apostas).
- [ ] Migração do saldo para representação exata (centavos inteiros ou
      `Decimal128`), em mudança própria e revisada (AUDIT F-05).
- [ ] Correção do contrato de exportação de dados (AUDIT F-07).
- [ ] `HOMOLOGATION_MODE=false` **somente** depois de todos os itens acima.
- [ ] Revisão de segurança e de conformidade (jogo responsável, LGPD).
- [ ] Remoção da faixa de demonstração e dos dados fictícios.
