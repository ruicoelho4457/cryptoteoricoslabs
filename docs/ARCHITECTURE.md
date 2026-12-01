# Arquitetura — Fase 1

Aplicação modular única (Node.js + TypeScript), sem microserviços. Fluxo:

```
Binance (REST + WebSocket)
   │  CCXT Pro 4.5.91 (única biblioteca de comunicação)
   ▼
A. Exchange Connector   src/connector/{public-exchange,registry,capabilities}.ts
   ▼
B. Market Data Collector src/collector/{candle-history,candle-collector,trade-collector,resilient-feed}.ts
   ▼
C. Data Normalizer      src/normalizer/{normalizer,trade-candle-builder}.ts
   ▼                                      ┌──────────────────────────┐
D. Market Data Store    src/store/market-store.ts (SQLite)            │
   ▼                                                                  │
   MarketDataBus        src/bus/event-bus.ts  ──► consumidores em processo (futuros módulos analíticos)
   ▼
E. Market Data API      src/market-data-service.ts + src/api/server.ts (HTTP + WebSocket, só local)
   ▼
F. Chart Viewer         web/ (Lightweight Charts 5.2.1)  — consome só a API interna
G. Future Analytics Interface  src/analytics/interfaces.ts (só contratos + verificação de requisitos)
```

## Decisões
| Decisão | Razão |
|---|---|
| `node:sqlite` (nativo do Node 26) | Sem dependências nativas a compilar, ficheiro único, SQL com janelas para deteção de lacunas, WAL. Suficiente para a escala inicial; o esquema separa instrumento/timeframe/ts. |
| `ws` + `node:http` | API pequena; sem framework. |
| Lightweight Charts 5.2.1 (Apache-2.0) | Leve, sem custo, suporta séries de velas/histograma e pontos vazios. Mantém-se a atribuição "Charting by TradingView" exigida pela licença. |
| esbuild | Empacota o frontend TS num único ficheiro; só ferramenta de build. |
| Uma instância CCXT Pro por exchange | Reutiliza ligações e subscrições; rate limit nativo do CCXT (`enableRateLimit`). |
| Cinco exchanges ativas | Binance, Bybit, OKX, Hyperliquid e Bitget, validadas ao vivo (`test/live/04-exchanges.test.ts`). Diferenças tratadas: OKX limita a 300 velas por página; Bitget trata `since` como exclusivo e devolve 500 velas de cache no 1.º `watchOHLCV`; Hyperliquid usa USDC e demora ~9 s a listar mercados (pré-carregado no arranque). |
| Fachada de leitura sobre o CCXT | Impõe a política só-leitura e isola o resto do código do CCXT. |

## Identidade do instrumento
`Instrument.key = <exchange>:<spot|swap|future>:<símbolo unificado CCXT>` — p.ex. `binance:spot:BTC/USDT` ≠
`binance:swap:BTC/USDT:USDT`. Guarda base, quote, settle, tipo de contrato (spot/linear/inverse), `nativeId` e a
**unidade do volume** (`base`/`contracts`/`unknown`). Só consta o que foi **medido** contra a API crua da exchange em
2026-11-02: em todos os casos medidos o CCXT entrega **moeda base** (OKX swap: 4104,54 contratos na API → 41,0454 BTC;
Binance inverso: 3119 contratos → 4,0132 BTC). Medido: spot e perpétuo linear nas 5 exchanges; Binance também inverso e
futuros lineares. O resto (futuros/inversos de Bybit, OKX, Bitget) fica `unknown` — a interface mostra "unid. da exchange".

## Velas: histórico + tempo real + reconciliação
1. **Histórico REST** (`fetchOHLCV`): paginado (`CTL_OHLCV_PAGE_SIZE`), sem duplicados (próxima página a partir de
   `última+1 ms`), com teto de páginas. `sync_state` regista o intervalo já consultado (`covered_from..covered_to`) e o
   início do histórico (`history_floor`, descoberto com uma consulta `since=0`). Depois de reabrir, só se pede o intervalo
   em falta.
2. **Tempo real**: `watchOHLCV` quando existe; senão velas construídas de `watchTrades` (marcadas como `derived`, a primeira
   pode ser parcial); senão sondagem REST. Escolha automática por `has`, forçável por `CTL_LIVE_MODE`.
   Com `newUpdates` (omissão do CCXT), `watchOHLCV` devolve só a vela atualizada (verificado: repete o mesmo `ts` enquanto a
   vela está em formação) — cada linha é tratada como *upsert* por `ts`, nunca como "evento novo".
3. **Estado da vela**: `forming` / `closed`. O fecho é detetado pela mudança de período; a vela fechada vista por WebSocket
   é **provisória** (`reconciled=false`). Depois confirma-se com a fonte oficial (REST): **só fica `reconciled=true` quando duas
   leituras REST consecutivas coincidem** (atrasos 1×, 4×, 10×, 27× `reconcileDelayMs`, 1,5 s de base). Isto existe porque, logo após
   o fecho, o REST do KuCoin Futures devolve volume e máximo ainda parciais (medido: a reconciliação ao fim de 1,5 s falhava a
   comparação com a API crua em 3 de 3 corridas). Se continuar a mudar, guarda-se a última leitura com a nota `rest-unstable`.
   Velas fechadas lidas por REST há menos de 30 s (`REST_SETTLE_MS`) também ficam "fechadas, não confirmadas" e são revistas.
4. **Deduplicação**: o coletor compara a assinatura (OHLCV+estado+reconciliada) com a última conhecida; a store só grava
   se algo mudou e **nunca degrada** (reconciliada não é substituída por não reconciliada; fechada não volta a em formação).
5. **Mercado parado ≠ falha**: se o WebSocket fica em silêncio, o coletor consulta o REST; se a exchange não tem nada de novo,
   o estado mantém-se `live`; se o REST tem dados que o WebSocket não entregou, passa a `stale` e força a recuperação.
6. **Lacunas**: salto de períodos no tempo real, silêncio prolongado ou falha → nova sincronização REST (`recovered`).
   `since` é exclusivo nalgumas exchanges (Bitget): os pedidos recuam 1 ms para não perder a vela que abre em `since`.
   Períodos que a exchange não devolve ficam **ausentes** (não se interpolam); o gráfico mostra-os como espaço vazio e o
   rodapé indica quantos são. Só em timeframes fixos (≤ 1 d); semanal/mensal não têm grelha fixa.

## Resiliência
`ResilientFeed`: ligar → ler → (falha | silêncio) → *backoff* exponencial com jitter (1 s → 30 s) → libertar subscrição →
`setup(recovering)` (backfill REST) → ler. Estados: `connecting → live → stale → recovering → live … stopped`. Coletores
partilhados por contagem de referências com `CTL_LINGER_MS`; `shutdown` espera as paragens em curso antes de fechar as
ligações (evita enviar `unWatch` a um socket a fechar). O cliente web reconecta ao servidor com *backoff* e recarrega.

## Contratos de dados (src/contracts)
`Instrument`, `MarketCandle`, `MarketTrade`, `OrderBookSnapshot`, `OrderBookUpdate`, `DerivativesMarketData`,
`MarketDataEvent` (+ `ConnectionStatus`). Todos preservam exchange, instrumento completo, instante de mercado, instante de
receção, origem (`rest`/`websocket`/`derived`), chave de deduplicação e qualidade (`method`, `reconciled`, `recovered`,
`notes`). `OrderBook*` e `Derivatives*` são **só contratos** (sem coletor).

## Armazenamento e retenção
Tabelas: `markets`, `candles` (PK instrumento+timeframe+ts), `sync_state`, `collector_config`, `trades`.
- **Precisão**: preços/volumes como REAL (double IEEE-754): round-trip exato do valor que o CCXT entrega. **Limite**: o CCXT
  converte as strings da exchange para `number`; valores com mais de ~15–17 algarismos significativos não são
  representáveis. Se for preciso precisão decimal arbitrária, é uma alteração futura (strings + `decimal`).
- **Bruto vs normalizado**: `trades.raw` (payload original) só se `CTL_TRADES_KEEP_RAW=1`, limitado por
  `CTL_TRADES_MAX_RAW_ROWS`; as transações normalizadas têm retenção por idade (`CTL_TRADES_RETENTION_HOURS`) e por linhas
  (`CTL_TRADES_MAX_ROWS`). Persistência de transações desligada por omissão.
- Fora da Fase 1: profundidade histórica e alta frequência (o esquema e o bus aceitam novos tipos sem alterar o conector).

## Extensibilidade (sem implementar indicadores)
`src/analytics/interfaces.ts` define `AnalyticsModule` (requer dados, recebe histórico, subscreve eventos, devolve séries),
`MarketDataReader` e `evaluateRequirements`, que cruza os dados exigidos por um módulo com a matriz de capacidades e
responde `ready` / `needs-collector` / `unavailable` — **sem prometer compatibilidade**. Indicadores só com OHLCV
(`candles`) estão `ready`. Fluxo de ordens (CVD, footprint, delta) exige histórico de transações persistido; profundidade/
heatmap exige coletor de order book com sequência; derivados exigem coletores novos: todos `needs-collector` hoje.

## Configuração (variáveis de ambiente)
`CTL_HOST` (local), `CTL_PORT` (8788), `CTL_DB_PATH`, `CTL_LOG_LEVEL`, `CTL_EXCHANGES`, `CTL_HISTORY_CANDLES` (1000),
`CTL_OHLCV_PAGE_SIZE` (1000), `CTL_LIVE_MODE` (`auto|watchOHLCV|watchTrades|poll`), `CTL_POLL_INTERVAL_MS`,
`CTL_STALE_AFTER_MS` (20000), `CTL_LINGER_MS` (20000), `CTL_MAX_COLLECTORS` (40), `CTL_TRADES_PERSIST`,
`CTL_TRADES_RETENTION_HOURS`, `CTL_TRADES_MAX_ROWS`, `CTL_TRADES_KEEP_RAW`, `CTL_TRADES_MAX_RAW_ROWS`, `CTL_BUILDER_FEE`,
`CTL_BOOK_DEPTH` (20), `CTL_BOOK_INTERVAL_MS` (250), `CTL_DERIVATIVES_POLL_MS` (10000), `CTL_DERIVATIVES_RETENTION_DAYS` (7), `CTL_OKX_HOSTNAME`.


---

# Exchanges, venues e dados completos (atualização)

## Seis principais + duas extra
Principais (por esta ordem na interface): **Binance, Coinbase, Kraken, Bybit, OKX, KuCoin**. Extra, já validadas: Hyperliquid e Bitget.

| Exchange | Venue(s) CCXT Pro | Mercados | Notas medidas |
|---|---|---|---|
| Binance | `binance` | spot, perpétuos, futuros | cobertura completa; liquidações com amostragem de 1/s por símbolo |
| Coinbase | `coinbase` (Advanced Trade) | spot | sem `watchOHLCV` → velas construídas de `watchTrades` e reconciliadas por REST; 300 velas por pedido; livro L2 público por WebSocket. A *Coinbase Exchange* (`coinbaseexchange`) **não** é usada: o livro por WebSocket exige chave |
| Kraken | `kraken` | spot | o REST de OHLC só serve as **720 velas mais recentes**; sem paginação para trás (o histórico acaba aí e a interface deixa de pedir). `watchOrderBook` só aceita limit 10/25/100/500/1000 (usa-se 25) |
| Bybit | `bybit` | spot, perpétuos, futuros | 1000 velas por pedido; lado agressor validado |
| OKX | `okx` | spot, perpétuos, futuros | 300 velas por pedido; volume em contratos convertido para base pelo CCXT; stream de mark sem *index*. Domínio EEA: `CTL_OKX_HOSTNAME=eea.okx.com` (dados públicos funcionam no domínio global) |
| KuCoin | `kucoin` (spot) + `kucoinfutures` (derivados) | spot, perpétuos, futuros | futuros: 200 velas por pedido e **omitem minutos sem negócios**; volume em lotes de contratos (unidade `unknown`). O livro completo por REST exige chave: usa-se o canal público do WebSocket (até ~100 níveis) |

Uma exchange lógica pode ter várias *venues* (`src/connector/venues.ts`); a chave do instrumento usa sempre a exchange lógica e o registo escolhe a venue pelo tipo de mercado.

## Coletores (por instrumento, partilhados por contagem de referências)
| Coletor | Fonte | Publica | Integridade |
|---|---|---|---|
| `candles` | REST + `watchOHLCV` / trades / poll | `candle`, `candle-batch` | deduplicação, fecho, reconciliação, lacunas |
| `trades` | `watchTrades` | `trade` | deduplicação por id/hash; persistência opcional |
| `orderbook` | `watchOrderBook` (CCXT mantém snapshot + incrementais) | `orderbook-snapshot` (top N, ≤ 1 por `CTL_BOOK_INTERVAL_MS`) | níveis ordenados, livro cruzado → não publica e resincroniza, regressão de sequência assinalada, instantâneos idênticos não se repetem |
| `derivatives` | REST periódico (`fetchOpenInterest`, `fetchFundingRate`, `fetchMarkPrice`) + `watchMarkPrice` quando existe | `derivatives` | cada campo só aparece se a exchange o devolveu; falhas listadas em `quality.notes`; persistência opcional em `derivatives_samples` com retenção |
| `liquidations` | `watchLiquidations` (Binance, Bybit; OKX emulado) | `liquidation` | cobertura **parcial** assinalada; estado `live` após 3 s sem erro (o stream só emite quando há liquidações) |

Histórico REST de derivados (open interest, funding, rácio long/short) por `/api/derivatives/history`, só onde o CCXT o oferece.

## WebSocket da API
`{"op":"subscribe","id":"x","channel":"candles|trades|book|derivatives|liquidations","instrument":"<chave>","timeframe":"1m"}`. Mensagens: `subscribed`, `status`, `candle`/`candles`, `book`, `trades` (lotes de 200 ms), `derivatives`, `liquidation`, `error` (com a razão quando a exchange não suporta o canal).

## Lado agressor das transações
Só se declara onde foi **medido** (30 s, preço do negócio vs meio do livro anterior): Binance, Bybit e OKX. Em Coinbase, Kraken, KuCoin e Hyperliquid o resultado foi inconclusivo ou incoerente e Bitget teve poucas amostras: nesses casos `side` fica ausente e a fita aparece sem cor.

## Limitações assumidas (e quando é preciso um adaptador nativo)
- O CCXT **não expõe os incrementais brutos** do livro nem os campos extra das velas (volume taker, número de negócios, flag de fecho `x`). Footprint/CVD rigorosos e heatmap com sequência exigem adaptadores nativos por exchange, atrás dos mesmos contratos.
- Liquidações: nunca somar como total de mercado.
- O index price não vem do stream de mark da OKX; fica ausente. Na Bybit, Hyperliquid e Bitget mark/index vêm por REST (atualização a cada `CTL_DERIVATIVES_POLL_MS`).
- Kraken: histórico de velas limitado a 720 por timeframe pelo REST.
