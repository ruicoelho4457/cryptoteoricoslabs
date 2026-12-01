> **Histórico:** parte deste documento (footprint/níveis de preço) foi eliminada em 2026-11-08; ver `docs/AUDITORIA.md` (Auditoria 9). Mantém-se o painel Volume/CVD/Delta/Liq Δ.

> **DESCARTADO (2026-11-07):** o utilizador achou o desenho demasiado complexo. Substituído por `docs/superpowers/specs/2026-11-07-order-flow-page-design.md` (só ao vivo, sem histórico por pedidos). Mantido apenas como registo das medições.

# Alicerce de dados de order flow — plano de implementação

> **Para executores:** SUB-SKILL OBRIGATÓRIA: usar `superpowers:subagent-driven-development` (recomendado) ou `superpowers:executing-plans` para implementar tarefa a tarefa. Os passos usam caixas `- [ ]`.

**Objetivo:** gravar e servir o order flow por minuto e nível de preço (base do footprint), com histórico da Binance por pedidos limitados e por ficheiros diários, e visibilidade da saúde dos dados.

**Arquitetura:** o `FlowRecorder` existente passa a acumular também o mapa nível → (compra, venda) e grava-o na mesma transação do minuto (`flow_levels` + `levels_ok` em `flow_minutes`). Um `RequestBudget` por exchange limita os pedidos históricos novos. O histórico da Binance entra por pedidos (`aggTrades`, horas recentes) e por ficheiros diários públicos (dias anteriores); a Bybit só grava em direto. `FlowService` expõe `footprint()` e `health()`; API e MCP são camadas finas por cima.

**Tech stack:** Node 26 / TypeScript (`.ts` nos imports), `node:sqlite`, CCXT confinado à fachada `PublicExchange`, vitest (projetos `unit`, `web`, `live`), nova dependência `fflate` (descompressão de zip, MIT).

**Spec:** `docs/superpowers/specs/2026-11-06-order-flow-data-layer-design.md` (contexto: `docs/PLATAFORMA.md`, `docs/ORDER_FLOW.md`).

## Global Constraints
- Só dados públicos e só leitura; sem chaves, contas ou ordens. `npm run audit:readonly` tem de continuar a passar (o CCXT só é importado em `src/connector/`).
- Valores exatos ou `null`/«—»; nunca estimados. Um minuto só é completo se o canal esteve `live` o minuto inteiro.
- Compra e venda em moeda de cotação (inversos em USD = contratos × tamanho do contrato; OKX derivados vêm em contratos).
- Nível = preço ÷ tick da exchange (`precision.price` do CCXT, só em modo TICK_SIZE); retenção `CTL_FLOW_RETENTION_DAYS` (30 por omissão).
- Orçamento de pedidos históricos: 35 % do limite da exchange; Binance spot 6000/min, USDⓈ-M 2400/min; pesos medidos: `aggTrades(1000)` = 4 (spot) e 20 (futuros).
- Um 429 pára e respeita `Retry-After`; nunca insistir (evitar o 418).
- Ficheiros diários da Binance: `https://data.binance.vision/data/{spot|futures/um|futures/cm}/daily/aggTrades/<SÍMBOLO>/<SÍMBOLO>-aggTrades-<AAAA-MM-DD>.zip` + `.zip.CHECKSUM` (SHA-256); o do dia UTC corrente não existe (404).
- Documentação e texto de interface em português europeu; código, nomes e mensagens de commit em inglês/verbatim.
- **Não fazer `git commit` nem `git push` sem pedido explícito e atual do utilizador** (o repositório não tem commits e o utilizador decide quando). Por isso as tarefas terminam em verificação, não em commit.
- Antes de dar uma tarefa por concluída: `npm run typecheck`, `npm test` e `npm run audit:readonly` limpos.

## Review Focus
Entradas e falhas que a spec implica e que mais provavelmente morderiam (cada uma tem teste na tarefa indicada):
1. **Preço fora da grelha do tick** (tick mudou a meio do dia ou dado corrompido) → nunca se desenha uma célula errada; o minuto fica sem níveis (Tarefas 1, 3, 4).
2. **O mesmo minuto chegar por duas vias** (direto + pedido, ou pedido + ficheiro) → substituir, nunca somar duas vezes (Tarefas 3, 8, 9).
3. **Esquemas diferentes dos ficheiros diários** (spot: sem cabeçalho, microssegundos, `True`/`False`; futuros: cabeçalho, milissegundos, `true`/`false`) (Tarefa 9).
4. **429/418 a meio do preenchimento** → pausa, sem gravar minutos parciais (Tarefas 7, 8).
5. **Fronteira do dia UTC**: ficheiro de hoje inexistente (404) e janela que atravessa as 00:00 → cai para pedidos sem lacuna nem duplicação (Tarefa 10).

## Estrutura de ficheiros
| Ficheiro | Responsabilidade |
|---|---|
| `src/flow/levels.ts` (novo) | aritmética pura de níveis, agrupamento em células, POC/delta |
| `src/flow/budget.ts` (novo) | `RequestBudget` (orçamento, prioridade, pausa em 429) |
| `src/flow/trade-aggregator.ts` (novo) | agrega negociações em minutos+níveis (comum a direto, pedidos e ficheiros) |
| `src/flow/backfill.ts` (novo) | preenchimento por pedidos `aggTrades` da Binance |
| `src/flow/dumps.ts` (novo) | importação de um dia a partir do ficheiro diário |
| `src/flow/history.ts` (novo) | decide o que falta (dias/horas) e orquestra dumps + pedidos |
| `src/connector/public-exchange.ts` | `priceTick()` e `fetchBinanceAggTrades()` |
| `src/store/market-store.ts` | `flow_levels`, `flow_meta`, coluna `levels_ok`, métodos |
| `src/flow/recorder.ts`, `src/flow/service.ts`, `src/flow/formulas.ts` | níveis no gravador; `footprint()`, `health()`; tipo `FlowMinute` |
| `src/api/server.ts`, `src/mcp/tools/flow.ts` | `/api/footprint`, `/api/flow/health`, ferramenta `get_footprint` |
| `web/src/flow.ts`, `web/index.html`, `web/style.css` | vista «Estado dos dados» |

---

### Task 1: Matemática de níveis (puro)
**Files:** Create `src/flow/levels.ts`; Test `test/unit/flow-levels.test.ts`

**Interfaces:**
- Produces (usados por todas as tarefas seguintes):
  - `type LevelBook = Map<number, { buy: number; sell: number }>` (chave = nível inteiro)
  - `levelOf(price: number, tick: number): number | null` — `Math.round(price / tick)`; devolve `null` se `tick <= 0`, preço não finito ou `|price/tick − round| ≥ 1e-6` (fora da grelha)
  - `addToBook(book: LevelBook, level: number, side: 'buy' | 'sell', quote: number): void`
  - `mergeBook(into: LevelBook, from: LevelBook): void` (soma por nível)
  - `groupBook(book: LevelBook, cellTicks: number): Map<number, { buy: number; sell: number }>` — célula = `Math.floor(level / cellTicks)`; `cellTicks` inteiro ≥ 1
  - `cellPrice(cell: number, cellTicks: number, tick: number): number` — `cell * cellTicks * tick` arredondado a 12 casas
  - `barStats(cells: ReadonlyMap<number, { buy: number; sell: number }>): { volume: number; delta: number; poc: number | null }` — POC = célula de maior `buy + sell`; empate → a célula de índice menor; mapa vazio → `poc: null`, 0, 0

- [ ] **Step 1: testes** (`flow-levels.test.ts`): `levelOf(80504.01, 0.01)` = `8050401` (e `levelOf(0.1 + 0.2, 0.1)` = `3`); `levelOf(80504.013, 0.01)` = `null`; `levelOf(1, 0)` e `levelOf(NaN, 0.1)` = `null`; `addToBook` soma no mesmo nível; `mergeBook` não altera `from`; `groupBook` com `cellTicks=25` junta os níveis 0–24 na célula 0 e 25 na célula 1 e **preserva o total** (Σ buy+sell antes = depois); `cellPrice(3, 25, 0.1)` = `7.5`; `barStats` com empate devolve a célula menor; mapa vazio devolve `poc: null`.
- [ ] **Step 2:** `npx vitest run --project unit test/unit/flow-levels.test.ts` → FALHA (módulo inexistente).
- [ ] **Step 3: implementar** `src/flow/levels.ts` com as assinaturas acima (sem dependências).
- [ ] **Step 4:** o mesmo comando → PASSA; `npm run typecheck` limpo.

---

### Task 2: Fachada — tick e `aggTrades` da Binance
**Files:** Modify `src/connector/public-exchange.ts`; Test `test/unit/public-exchange-flow.test.ts`

**Interfaces:**
- Produces:
  - `PublicExchange.priceTick(symbol: string): number | null` — `markets[symbol].precision.price` **só** se `exchange.precisionMode` for o modo TICK_SIZE (`ccxt.TICK_SIZE`); caso contrário `null`; `null` também se o mercado não estiver carregado ou o valor não for > 0
  - `interface RawAggTrade { a: number; p: string; q: string; T: number; m: boolean }`
  - `PublicExchange.fetchBinanceAggTrades(args: { kind: 'spot' | 'linear' | 'inverse'; nativeId: string; fromId?: number; startTime?: number; endTime?: number; limit?: number }): Promise<{ rows: RawAggTrade[]; usedWeight: number | null }>` — usa `publicGetAggTrades` / `fapiPublicGetAggTrades` / `dapiPublicGetAggTrades`; `usedWeight` lido (sem distinguir maiúsculas) do cabeçalho `x-mbx-used-weight-1m` em `this.ex.last_response_headers`; só existe na venue `binance`. Em 429/418 do CCXT lança `class RateLimitedError extends Error { retryAfterSec: number }` (exportada), com `retryAfterSec` do cabeçalho `retry-after` (por omissão 60).

- [ ] **Step 1: testes** com o ponto de injeção `exchange` (como `test/unit/unwatch-race.test.ts`): `priceTick` devolve `0.01` em TICK_SIZE e `null` em DECIMAL_PLACES e com mercado em falta; `fetchBinanceAggTrades` escolhe o método certo por `kind`, repassa `fromId/limit`, devolve `usedWeight` de um cabeçalho `X-MBX-USED-WEIGHT-1M: '37'`, e lança `RateLimitedError` com `retryAfterSec = 30` quando o duplo lança um erro de rate limit com cabeçalho `retry-after: 30`; numa venue que não é `binance` lança.
- [ ] **Step 2:** correr o ficheiro → FALHA.
- [ ] **Step 3: implementar** os dois métodos e `RateLimitedError` (detetar por `instanceof ccxt.DDoSProtection`/`RateLimitExceeded` ou `HTTP 429/418` na mensagem; ler cabeçalhos de `last_response_headers`).
- [ ] **Step 4:** testes PASSAM; `npm run audit:readonly` limpo (nenhum símbolo proibido novo).

---

### Task 3: Armazenamento — `flow_levels`, `flow_meta`, `levels_ok`
**Files:** Modify `src/store/market-store.ts`, `src/flow/formulas.ts` (campo opcional `levelsComplete?: boolean` em `FlowMinute`); Test `test/unit/flow-levels-store.test.ts`

**Interfaces:**
- Consumes: `LevelBook` (Tarefa 1) — apenas como forma dos dados.
- Produces (em `MarketStore`):
  - tabela `flow_levels(instrument, ts, level, buy, sell, PRIMARY KEY (instrument, ts, level)) WITHOUT ROWID`; tabela `flow_meta(instrument PRIMARY KEY, tick REAL NOT NULL)`; coluna `levels_ok INTEGER NOT NULL DEFAULT 0` em `flow_minutes` (migração: `ALTER TABLE … ADD COLUMN` só se `PRAGMA table_info` não a tiver; minutos antigos ficam `levels_ok = 0`)
  - `upsertFlowTradesAndLevels(key: string, rows: ReadonlyArray<{ t: number; buy: number; sell: number; levels: ReadonlyArray<{ level: number; buy: number; sell: number }> | null }>): void` — numa só transação, por minuto: grava `buy/sell/trades_ok=1`; apaga os níveis do minuto e, se `levels !== null`, insere-os e põe `levels_ok=1`, senão `levels_ok=0`
  - `getFlowLevels(key: string, from: number, to: number): Map<number, Array<{ level: number; buy: number; sell: number }>>` (minutos com início em `[from, to)`, só os de `levels_ok = 1`)
  - `getFlowTick(key: string): number | null`; `setFlowTick(key: string, tick: number): void` — se já existir um tick **diferente**, apaga os níveis do instrumento e põe `levels_ok = 0` em todos os seus minutos
  - `getFlowMinutes` passa a devolver `levelsComplete`; `invalidateFlow(key, ts, 'trades')` também põe `levels_ok = 0`; `purgeFlow` apaga também níveis antigos.

- [ ] **Step 1: testes**: (a) `upsertFlowTradesAndLevels` com 2 níveis → `getFlowLevels` devolve-os e `getFlowMinutes(...)[0].levelsComplete === true`; (b) **idempotente**: repetir a mesma chamada não duplica nem soma (Review Focus 2); (c) chamar com `levels: null` para um minuto que já tinha níveis apaga-os e `levelsComplete === false`; (d) `setFlowTick` com tick diferente apaga níveis e invalida; com o mesmo tick não toca; (e) `invalidateFlow(..., 'trades')` põe `levelsComplete = false`; (f) abrir uma base antiga (criada só com o esquema anterior, sem `levels_ok`) migra sem perder dados; (g) `purgeFlow` remove níveis anteriores à retenção.
- [ ] **Step 2:** correr → FALHA.
- [ ] **Step 3: implementar** no `SCHEMA`/construtor com a migração guardada por `PRAGMA table_info`; usar `this.tx` existente.
- [ ] **Step 4:** PASSA; `npm test` completo limpo (os testes de `flow_minutes` existentes não podem partir).

---

### Task 4: Gravador acumula níveis
**Files:** Modify `src/flow/recorder.ts`; Test `test/unit/flow-recorder-levels.test.ts`

**Interfaces:**
- Consumes: `levelOf`, `addToBook`, `LevelBook` (T1); `upsertFlowTradesAndLevels` (T3).
- Produces: `TrackSpec.tick?: number` (se definido, o gravador regista níveis desse instrumento); `const MAX_LEVELS_PER_MINUTE = 2000` (exportada); `FlowRecorder.pendingLevels(key: string, from: number, to: number): Map<number, LevelBook>` — níveis dos minutos **ainda abertos** e elegíveis (mesma regra de `pending()`), sem os minutos com níveis inválidos. As negociações passam a ser gravadas **só** por `upsertFlowTradesAndLevels` (deixa de se usar `upsertFlowTrades` no gravador).
- Regras: por minuto `levels` é `null` (e `levels_ok = 0`) se algum preço não estiver na grelha (`levelOf === null`), se houver negociação sem lado/valor inválido (já invalida o minuto inteiro como hoje), ou se `book.size > MAX_LEVELS_PER_MINUTE`; negociação tardia invalida minuto e níveis (via `invalidateFlow`).

- [ ] **Step 1: testes** (mesmo equipamento de `test/unit/flow-recorder.test.ts`, com `tick: 0.1`): três negociações a `100.0/100.1/100.0` → minuto gravado com níveis `{1000: …, 1001: …}` e **Σ níveis = buy+sell do minuto**; preço `100.05` (fora da grelha) → minuto com `trades_ok` mas `levelsComplete=false` e sem níveis (Review Focus 1); mais de `MAX_LEVELS_PER_MINUTE` níveis distintos → sem níveis; `pendingLevels` devolve o minuto aberto e não devolve um minuto inválido; sem `tick` no `TrackSpec` nenhum nível é gravado e os testes antigos do gravador continuam a passar; OKX derivados (`amountIsContracts`) multiplica pelo tamanho do contrato antes de somar no nível.
- [ ] **Step 2:** correr → FALHA.
- [ ] **Step 3: implementar** (acumulador de nível dentro do `TradeAcc`; `finalize` constrói as linhas para `upsertFlowTradesAndLevels`).
- [ ] **Step 4:** PASSA; `npx vitest run --project unit test/unit/flow-recorder.test.ts test/unit/flow-recorder-levels.test.ts test/unit/flow-service.test.ts` limpo.

---

### Task 5: `FlowService.footprint()` e suporte
**Files:** Modify `src/flow/service.ts`; Test `test/unit/flow-footprint.test.ts`

**Interfaces:**
- Consumes: `priceTick` (T2), `getFlowLevels/getFlowTick/setFlowTick` (T3), `pendingLevels` (T4), `groupBook/barStats/cellPrice` (T1).
- Produces:
  - `FlowSupport.footprint: boolean` — `true` para Binance (todos os mercados) e para Bybit/OKX em spot e lineares (`kind === 'quote'`); `false` nas restantes (com nota). 
  - `interface FootprintBar { t: number; forming: boolean; complete: boolean; volume: number | null; delta: number | null; poc: number | null; cells: Array<[price: number, buy: number, sell: number]> }`
  - `interface FootprintResult { instrument: string; timeframe: string; unit: string; tick: number; cellTicks: number; support: FlowSupport; recording: { trades: boolean }; bars: FootprintBar[] }`
  - `FlowService.footprint(key: string, tf: string, from: number, to: number, cellTicks: number, signal?: AbortSignal): Promise<FootprintResult>` — erros `BadRequestError`: `cellTicks` não inteiro ou fora de 1–1000; timeframe não fixo; sem suporte; tick desconhecido (mensagem com o motivo). Efeitos: `setFlowTick(key, tick)` antes de ler; `keepAlive` passa a ligar as transações também na Binance quando se pede footprint e regista o `TrackSpec` com `tick`. Uma vela só tem `cells` se **todos** os seus minutos têm `trades_ok` e `levels_ok` (vela em formação: todos os minutos desde a abertura até ao corrente, como em `aggregateMinutes(…, { until })`); senão `complete: false`, `cells: []`, números `null`.
  - Invariante: para velas completas, `Σ(buy + sell)` das células = `volume` = soma dos minutos de `flow_minutes`.

- [ ] **Step 1: testes** (equipamento de `flow-service.test.ts`): vela de 5 min completa agrupa níveis em células de `cellTicks` e devolve `volume`, `delta`, `poc` corretos (valores à mão); **a soma das células = volume** para `cellTicks` 1, 5 e 25; vela com um minuto em falta → `complete: false` e `cells: []`; vela em formação respeita `until`; Coinbase → `BadRequestError` com a nota de suporte; `cellTicks = 0`/`1.5`/`1001` → `BadRequestError`; tick `null` → erro explícito; mudar o tick devolvido pela fachada invalida os níveis antigos (a vela deixa de estar completa).
- [ ] **Step 2:** correr → FALHA.
- [ ] **Step 3: implementar**; reutilizar `aggregateMinutes` para a completude e o `FlowMinute.levelsComplete`.
- [ ] **Step 4:** PASSA; mutação manual: trocar `Math.floor(level / cellTicks)` por `Math.round` ou inverter `buy/sell` num caso de teste → pelo menos um teste falha.

---

### Task 6: API e MCP do footprint
**Files:** Modify `src/api/server.ts`, `src/mcp/tools/flow.ts`, `src/mcp/tools/index.ts`; Test `test/unit/footprint-api.test.ts` (mais o teste de contagem de ferramentas em `test/unit/mcp.test.ts`)

**Interfaces:**
- Consumes: `FlowService.footprint`, `FootprintResult` (T5).
- Produces: `GET /api/footprint?instrument=&timeframe=&from=&to=&cell=` (todos obrigatórios; `cell` inteiro 1–1000; parâmetros validados como em `/api/flow`; devolve `FootprintResult`); ferramenta MCP `get_footprint` (`access: 'read'`; `instrument`, `timeframe`, `candles` 1–300 por omissão 60, `cell` por omissão 10) cuja descrição (em inglês) diz: unidades, `null` = desconhecido, cobertura, que Bybit só tem dados gravados e que outras exchanges não têm footprint.

- [ ] **Step 1: testes**: API com serviço simulado: parâmetro em falta → 400; `cell=abc` → 400; resposta feliz repassa o resultado; MCP: aparece em `listTools` com `readOnlyHint = true`; `ALL_TOOLS.length` e o teste de nomes proibidos continuam a passar; chamada feliz devolve `bars` e `unit`.
- [ ] **Step 2:** correr → FALHA. **Step 3: implementar** (camadas finas, sem lógica). **Step 4:** PASSA; `npm test` limpo.

---

### Task 7: `RequestBudget`
**Files:** Create `src/flow/budget.ts`; Test `test/unit/flow-budget.test.ts`

**Interfaces:**
- Produces:
  - `class RequestBudget { constructor(opts: { limitPerMin: number; fraction?: number /*0.35*/; now?: () => number; sleep?: (ms: number) => Promise<void> }) }`
  - `run<T>(priority: 'visible' | 'background', weight: number, fn: () => Promise<{ value: T; usedWeight: number | null }>): Promise<T>` — espera até haver orçamento (`gasto na janela móvel de 60 s + weight ≤ limitPerMin × fraction`), executa `fn`, regista o peso gasto e, se `usedWeight` vier, usa `max(gasto local, usedWeight)` como o gasto da janela; pedidos `visible` passam à frente dos `background` na fila; **se `fn` lançar `RateLimitedError` (T2)** suspende tudo durante `retryAfterSec` (via `sleep`) e relança o erro **sem repetir**;
  - `status(): { usedWeight: number; budget: number; pausedUntil: number | null }`.
- Consumes: `RateLimitedError` (T2).

- [ ] **Step 1: testes** com relógio e `sleep` simulados: nunca excede `limit × fraction` numa janela de 60 s (100 pedidos de peso 4 com limite 6000 e fração 0.35 → no máx. 525 de peso por janela); um pedido `visible` enfileirado depois de vários `background` é servido antes deles; `usedWeight` do servidor acima do local trava os seguintes; **Review Focus 4**: um `RateLimitedError(retryAfterSec: 30)` pára todos durante 30 s e o erro chega ao chamador uma só vez (sem reexecução automática); `status()` reflete a pausa.
- [ ] **Step 2:** correr → FALHA. **Step 3: implementar** (fila simples + janela móvel). **Step 4:** PASSA; mutação: remover a pausa ou a prioridade → o teste correspondente falha.

---

### Task 8: Preenchimento por pedidos (Binance, horas recentes)
**Files:** Create `src/flow/trade-aggregator.ts`, `src/flow/backfill.ts`; Test `test/unit/flow-backfill.test.ts`

**Interfaces:**
- Consumes: `fetchBinanceAggTrades`, `RawAggTrade` (T2); `RequestBudget` (T7); `levelOf/addToBook/LevelBook` (T1); `upsertFlowTradesAndLevels` (T3).
- Produces:
  - `class TradeAggregator { constructor(opts: { tick: number; kind: 'quote' | 'inverse'; contractSize: number }); add(trade: { ts: number; price: number; qty: number; buyerMaker: boolean }): void; take(): Array<{ t: number; buy: number; sell: number; levels: Array<{level:number; buy:number; sell:number}> | null }>` — lado agressor: `buyerMaker === false` ⇒ compra; valor = `tradeQuote(price, qty, kind, contractSize)` (de `formulas.ts`); níveis `null` se algum preço fora da grelha ou > `MAX_LEVELS_PER_MINUTE`
  - `backfillRecent(deps: { exchange: PublicExchange; store: MarketStore; budget: RequestBudget; inst: Instrument; tick: number; log: Logger }, from: number, to: number, priority: 'visible' | 'background', signal?: AbortSignal): Promise<{ minutesWritten: number }>` — `from`/`to` múltiplos de 60 000; pagina por `fromId` (1.º pedido com `startTime = from`), todas as chamadas via `budget.run` com o peso de 1 pedido (4 spot, 20 futuros); pára ao ver uma negociação com `T ≥ to`; **verifica que os `a` são consecutivos**: uma lacuna aborta sem gravar nada; só grava minutos completamente cobertos (de `from` até ao último minuto anterior à primeira negociação com `T ≥ to`, que tem de existir).

- [ ] **Step 1: testes** com `PublicExchange` simulado que serve `aggTrades` sintéticos: (a) 3 minutos → minutos gravados com níveis e `Σ níveis = buy+sell`; (b) `buyerMaker=true` conta como venda; (c) paginação (3 páginas de 1000) sem perder nem duplicar; (d) **lacuna nos ids → nada gravado**; (e) **Review Focus 2**: correr duas vezes o mesmo intervalo (ou depois de o gravador ter escrito o mesmo minuto) deixa os mesmos valores; (f) **Review Focus 4**: `RateLimitedError` a meio → relança e **não grava nenhum minuto** (transação por execução); (g) inverso (COIN-M): quantidade em contratos × tamanho = USD; (h) intervalo desalinhado → `BadRequestError`.
- [ ] **Step 2:** correr → FALHA. **Step 3: implementar** (acumular tudo em memória para a janela pedida e gravar numa só chamada `upsertFlowTradesAndLevels`; janelas > 6 horas rejeitadas — usar ficheiros). **Step 4:** PASSA.

---

### Task 9: Importação de um dia a partir do ficheiro diário
**Files:** Modify `package.json` (dependência `fflate`); Create `src/flow/dumps.ts`; Test `test/unit/flow-dumps.test.ts`

**Interfaces:**
- Consumes: `TradeAggregator` (T8); `upsertFlowTradesAndLevels` (T3).
- Produces:
  - `dumpUrls(kind: 'spot' | 'linear' | 'inverse', nativeId: string, day: string /*AAAA-MM-DD*/): { zip: string; checksum: string }` (caminhos das Global Constraints: spot → `spot`, linear → `futures/um`, inverse → `futures/cm`)
  - `parseDumpLine(line: string): { ts: number; price: number; qty: number; buyerMaker: boolean } | null` — ignora a linha de cabeçalho; **tempo ≥ 1e15 é microssegundos (÷1000), senão milissegundos**; `true/True` ⇒ `buyerMaker`
  - `importBinanceDay(deps: { store: MarketStore; inst: Instrument; tick: number; fetchImpl?: typeof fetch; tmpDir?: string; log: Logger }, day: string): Promise<{ minutes: 1440; trades: number }>` — descarrega o `.CHECKSUM` e o zip para uma pasta temporária própria, **confere o SHA-256** (falha ⇒ erro, nada gravado), lê o CSV em fluxo (`fflate`), agrega, valida (primeira negociação < 00:05 UTC e última > 23:55 UTC do dia; senão aborta), grava os 1440 minutos numa só transação (minutos sem negociações = zero real) e apaga os ficheiros temporários (também em caso de erro). Dia ≥ hoje UTC ⇒ `BadRequestError`.

- [ ] **Step 1: testes** com um servidor HTTP local de teste que serve um zip construído com `fflate`: linha spot real (`4106938166,80504.01000000,0.00029000,6820762988,6820762988,1793836800262305,False,True`) → `ts = 1793836800262`, `buyerMaker = false`; linha de futuros com cabeçalho e `true` em ms; **Review Focus 3** (os dois esquemas dão resultados idênticos para as mesmas negociações); soma de verificação errada → erro e **nada na base** (nem `flow_minutes`); ficheiro cortado a meio (zip inválido) → erro sem escrever; dia de hoje → erro; ficheiros temporários removidos nos três casos; importar o mesmo dia duas vezes não duplica (Review Focus 2); COIN-M converte contratos × tamanho para USD.
- [ ] **Step 2:** `npm install fflate` (verificar versão com ≥ 2 semanas e `npm audit --omit=dev` = 0 vulnerabilidades); correr → FALHA. **Step 3: implementar.** **Step 4:** PASSA; `npm run audit:readonly` limpo (usa `fetch`, não o CCXT).

---

### Task 10: Orquestração do histórico e saúde
**Files:** Create `src/flow/history.ts`; Modify `src/flow/service.ts`, `src/api/server.ts`; Test `test/unit/flow-history.test.ts`

**Interfaces:**
- Consumes: `backfillRecent` (T8), `importBinanceDay` (T9), `RequestBudget` (T7), `getFlowMinutes` (T3).
- Produces:
  - `planHistory(opts: { now: number; from: number; to: number; completeMinutes: ReadonlySet<number> }): { days: string[]; recent: Array<{ from: number; to: number }> }` — puro: dias UTC **inteiramente** dentro de `[from, to)` e anteriores ao dia corrente e com algum minuto em falta → `days`; o resto em falta (incluindo o dia corrente) → `recent` em janelas de até 6 h, nunca depois do último minuto fechado
  - `FlowService.requestHistory(key: string, from: number, to: number): void` — só para exchange `binance`; sem espera; deduplica por `chave|dia`; ficheiro de hoje/404 → cai para `recent`; erros e `RateLimitedError` ficam registados no estado (não rebentam); prioridade `visible` para o que cobre a janela pedida, `background` para o resto; `footprint()` chama-o quando há minutos em falta
  - `FlowService.health(key: string): Promise<FlowHealth>` com `interface FlowHealth { instrument: string; recordingSince: number | null; incompleteMinutes24h: number; lastTradeTs: number | null; budget: { exchange: string; usedWeight: number; budget: number; pausedUntil: number | null } | null; historyDays: string[]; lastError: string | null }`
  - `GET /api/flow/health?instrument=` → `FlowHealth`.

- [ ] **Step 1: testes**: `planHistory` — janela de 3 dias com o do meio completo → só os outros dois; **Review Focus 5**: janela que atravessa as 00:00 UTC de hoje → dias anteriores em `days` e `[00:00, último minuto fechado)` em `recent`, sem sobreposição nem lacuna; o dia corrente nunca vai para `days`; `requestHistory` com `importBinanceDay` a lançar 404 → usa `backfillRecent` para esse dia; dois pedidos iguais seguidos disparam um só trabalho; `RateLimitedError` fica em `lastError` e o `budget.pausedUntil` aparece em `health`; `health` conta minutos incompletos das últimas 24 h; rota `/api/flow/health` sem `instrument` → 400.
- [ ] **Step 2:** correr → FALHA. **Step 3: implementar.** **Step 4:** PASSA; `npm test` limpo.

---

### Task 11: Vista «Estado dos dados» (web)
**Files:** Modify `web/src/flow.ts`, `web/src/api.ts` (`FlowHealthDto`), `web/index.html`, `web/style.css`; Test `test/web/flow-health.test.ts`

**Interfaces:**
- Consumes: `GET /api/flow/health` (T10).
- Produces: botão «estado» no cabeçalho do painel de fluxo que abre um pequeno painel (`role="dialog"`, fecha com Esc e clique fora, como `#flow-pop`) com: gravação desde, minutos incompletos (24 h), última negociação, pedidos usados contra o orçamento (e «em pausa até HH:MM» se aplicável), dias de histórico preenchidos, último erro; texto em português europeu; atualiza-se ao abrir e a cada 10 s enquanto aberto.

- [ ] **Step 1: testes** (equipamento de `test/web/flow.test.ts`): abre → faz `GET /api/flow/health?instrument=…`, mostra os campos; `pausedUntil` mostra «em pausa»; erro da API mostra mensagem e não apaga o painel; Esc fecha; o botão tem `aria-expanded` e nome acessível.
- [ ] **Step 2:** `npx vitest run --project web test/web/flow-health.test.ts` → FALHA. **Step 3: implementar.** **Step 4:** PASSA; `npm run build:web` e conferir no browser da app que o painel abre (captura de ecrã).

---

### Task 12: Validação real, documentação e fecho
**Files:** Create `test/live/11-footprint.test.ts`; Modify `docs/ORDER_FLOW.md`, `docs/MCP.md`, `docs/AUDITORIA.md`, `docs/superpowers/specs/2026-11-06-order-flow-data-layer-design.md` (§7: esquemas dos ficheiros medidos), memória do projeto

- [ ] **Step 1: teste real** (`--project live`, sem mocks): (a) Binance perpétuo: 3 minutos fechados gravados em direto → `Σ níveis` por minuto = soma do volume do kline nativo desse minuto (erro < 1e-6) **e** = `aggTrades` independentes (`fromId`); (b) `backfillRecent` de 5 minutos de há ~1 h = ficheiro/`aggTrades` independentes; (c) `importBinanceDay` do dia de anteontem (spot **e** USDⓈ-M): `Σ níveis` do dia = soma do kline diário (`1d`) em moeda de cotação, erro < 1e-6; (d) Bybit e OKX: 2 minutos gravados = `turnover`/`volCcyQuote` (método de `10-flow.test.ts`); (e) `RequestBudget` real: 20 pedidos seguidos não ultrapassam 35 % do limite (ler o peso dos cabeçalhos).
- [ ] **Step 2:** correr `npx vitest run --project live test/live/11-footprint.test.ts` → PASSA (pode demorar vários minutos; correr em segundo plano).
- [ ] **Step 3: mutação** (script descartável fora do repositório, como em sessões anteriores): ≥ 15 mutações em `levels.ts`, `recorder.ts` (níveis), `budget.ts`, `history.ts` (`planHistory`), `dumps.ts` (microssegundos, checksum, lado) → 0 sobreviventes; cada sobrevivente gera um teste novo.
- [ ] **Step 4: documentação**: `ORDER_FLOW.md` (níveis, limitador, histórico, saúde), `MCP.md` (`get_footprint`), `AUDITORIA.md` (nova auditoria com o que a validação encontrar), spec §7 atualizada; memória do projeto com o estado.
- [ ] **Step 5: verificação final**: `npm run typecheck`, `npm test`, `npm run audit:readonly`, `npm audit --omit=dev` (0 vulnerabilidades) e `npm run build:web`; reiniciar a app (`npm run start` no separador `c3`) e confirmar `GET /api/footprint` e `GET /api/flow/health` ao vivo para `binance:swap:BTC/USDT:USDT`.

---

## Auto-revisão (cobertura da spec)
| Spec | Tarefa |
|---|---|
| §4.1 modelo, invariante, retenção | 3, 5 (invariante), 3 (`purgeFlow`) |
| §4.2 gravação e integridade do minuto | 4 |
| §4.3 limitador (35 %, prioridades, 429) | 7, usado em 8–10 |
| §4.4 histórico (pedidos, ficheiros, OKX/Bybit, fronteira) | 8, 9, 10 (Bybit: só direto — `footprint: true` sem `requestHistory`; OKX por pedidos: **fora deste plano**, ver abaixo) |
| §4.5 saúde dos dados | 10, 11 |
| §4.6 API e MCP | 6 |
| §5 erros/limites (tick desconhecido, janela, níveis por minuto, relógio) | 2, 4, 5, 6 |
| §6 validação | 12 (+ testes em cada tarefa) |

Fora deste plano, por decisão explícita: **histórico da OKX por pedidos** (os limites dela ainda não foram medidos; a OKX grava em direto como a Bybit até esse trabalho), desenho do footprint no gráfico, DOM ladder, layouts e instalação em PCs de amigos.
