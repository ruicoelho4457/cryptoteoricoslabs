# CRYPTO TEÓRICOS LABS

Terminal local de dados de mercado cripto (**CCXT Pro**): gráfico em tempo real, indicadores, estratégias com simulação de
carteira e um editor de scripts (JavaScript e Pine). Só dados públicos: sem chaves, sem contas, sem ordens. Corre no teu
computador, em `http://127.0.0.1:8788`.

**Vens testar?** Começa por [`TESTADORES.md`](TESTADORES.md). Uso privado: ver [`LICENSE.md`](LICENSE.md).

## O que tem
- **Mercados e gráfico:** velas, volume, painel de fluxo, livro de ordens, negócios, derivados e liquidações.
- **Indicadores:** Supertrend, SMC, UT Bot, EMA, RSI divergence, OB/FVG e a Galaxylevel r24 (sinais).
- **Estratégias e carteira:** backtest de uma estratégia no gráfico e simulação de vários ativos com um só saldo (Spot, Futuros, Perpétuos).
- **Editor de scripts** (botão `</>`): JavaScript no estilo do Pine ou um subconjunto de Pine v5/v6, com «Adicionar à app».

## Requisitos
Node 26 (a partir da 26.9.0, ver `.nvmrc`), Internet para as exchanges e um browser moderno (Chrome recomendado). Testado em macOS; Windows e Linux por verificar.

## Arrancar
```bash
npm install
npm run start        # constrói a interface e serve em http://127.0.0.1:8788
```
Abre <http://127.0.0.1:8788>. Escolhe exchange (Binance, Coinbase, Kraken, Bybit, OKX, KuCoin; extra: Hyperliquid, Bitget), mercado (Spot / Perpétuos / Futuros com vencimento — só os
que a exchange tem, com a contagem), ativo (clica para ver a lista completa, ordenada com os maiores primeiro, ou escreve
para pesquisar, p.ex. `SOL`) e timeframe. Arrastar/zoom no gráfico; ao chegar ao início do histórico carregado, pede velas
anteriores. O indicador no topo mostra: A ligar · Ligado · Sem dados recentes · A recuperar · Interrompido.

Parar: `Ctrl+C` (fecha as ligações CCXT e a base de dados de forma ordenada).

## Comandos
| Comando | O que faz |
|---|---|
| `npm run start` | build do frontend + servidor |
| `npm run dev` | servidor com *watch* (corre `npm run build:web` antes) |
| `npm run typecheck` | TypeScript estrito |
| `npm test` | testes unitários e do frontend (jsdom) — sem rede; numa cópia nova corre antes `npm run build:web` |
| `npm run test:web` | só os testes do frontend (`test/web`) |
| `npm run test:live` | **testes reais** contra a Binance pública (≈4 min, requer Internet) |
| `npm run audit:readonly` | auditoria da política só-leitura |
| `npm run test:all` | tudo o anterior |
| `npm run collector -- add trades binance:spot:BTC/USDT --persist` | configura uma recolha persistente (retomada no arranque) |

## Dados
Base SQLite em `data/ctl.db` (ignorada pelo git). Configuração por variáveis `CTL_*`: ver `docs/ARCHITECTURE.md`.

## Documentação
- `docs/ARCHITECTURE.md` — componentes, fluxo de dados, contratos, retenção, limitações de precisão.
- `docs/SCRIPTS.md` — editor de scripts: API, Pine suportado, segurança e limites.
- `docs/STRATEGIES.md` — estratégias e simulação de carteira.
- `docs/INDICATORS.md` — indicadores no gráfico e no MCP (Supertrend, SMC, UT Bot, EMA), como se validam e como acrescentar mais.
- `docs/ORDER_FLOW.md` — painel de fluxo sob o gráfico (Volume, CVD, Delta, Liq Δ): fórmulas, fontes e regras de integridade.
- `docs/SECURITY.md` — política só-leitura, como é imposta, builder fees.
- `docs/THIRD_PARTY.md` — licenças.

## Interface
Terminal escuro de alta densidade (também com tema claro): mercados 24h com favoritos à esquerda, cabeçalho do instrumento com preço ao vivo, gráfico, livro de ordens
(lista ou profundidade), negócios, derivados, liquidações e uma barra de estado com a saúde de cada feed. `Ctrl K` (ou `/`) abre a pesquisa global e os comandos.
Detalhes e decisões em `docs/DESIGN.md`.

## Painel direito
O botão **Mercado** abre um painel com: chips do que a exchange oferece para o mercado escolhido (tempo real / REST / emulado /
indisponível), **livro de ordens L2** (10 níveis, spread, desequilíbrio), **derivados** (mark, index, prémio, funding e contagem
decrescente, open interest), **fita de transações** (colorida por lado só onde o lado agressor foi validado) e **liquidações**
(cobertura parcial). Só subscreve enquanto está aberto.

## MCP (Claude Code e Codex)
A app serve um MCP em `http://127.0.0.1:8788/mcp` com 23 ferramentas (descoberta, velas, exportação de datasets, livro, transações, derivados,
liquidações, gravação). Ligar: ver `docs/MCP.md` (`claude mcp add ...` e `codex mcp add ...`). A app tem de estar a correr.

## API interna (local, só GET)
`/api/health` · `/api/exchanges` · `/api/exchanges/:id/capabilities` · `/api/exchanges/:id/instruments?marketType=&q=&limit=` ·
`/api/candles?instrument=&timeframe=&limit=&before=` · `/api/exchanges/:id/market-types` · `/api/derivatives/history?instrument=&metric=openInterest|funding|longShort` · `/api/derivatives/samples?instrument=` · `/api/collectors` ·
WebSocket `/ws` (`{"op":"subscribe","id":"x","channel":"candles|trades|book|derivatives|liquidations","instrument":"binance:spot:BTC/USDT","timeframe":"1m"}`).
