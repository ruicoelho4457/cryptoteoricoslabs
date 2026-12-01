> **Histórico:** parte deste documento (footprint/níveis de preço) foi eliminada em 2026-11-08; ver `docs/AUDITORIA.md` (Auditoria 9). Mantém-se o painel Volume/CVD/Delta/Liq Δ.

# Alicerce de dados de order flow — spec de desenho

Data: 2026-11-06 · Estado: **DESCARTADO** (ver nota abaixo).

> **DESCARTADO (2026-11-07):** o utilizador achou o desenho demasiado complexo. Substituído por `docs/superpowers/specs/2026-11-07-order-flow-page-design.md` (só ao vivo, sem histórico por pedidos). Mantido apenas como registo das medições. Contexto geral: `docs/PLATAFORMA.md`.

## 1. Objetivo e contexto
Dar à plataforma uma camada única de dados de negociações por nível de preço, da qual dependem o footprint, o order flow agregado entre exchanges e os alertas. Sem ela, cada um destes teria a sua própria recolha e os seus próprios limites de pedidos.

Decisões já tomadas com o utilizador:
- **Uso**: plataforma pessoal, partilhada com 2–3 amigos de confiança. **Cada amigo corre a sua cópia local** (cada IP tem o seu orçamento de pedidos; sem servidor, contas nem autenticação).
- **Só dados públicos e só leitura**, como até aqui. Valores exatos ou «—», nunca estimados.
- **Gravação agregada por minuto e nível de preço** (abordagem 1). Sem negociações brutas guardadas.

## 2. Não-objetivos (YAGNI)
Footprint, DOM ladder, layouts, alertas, repetição negociação a negociação, empacotamento/instalação para amigos (subprojeto H) e order flow agregado entre exchanges ficam fora desta spec; cada um terá a sua.

## 3. Limites medidos que condicionam o desenho (2026-11-06)
- Binance: limite por IP de 6000 de peso/min (spot) e 2400/min (futuros USDⓈ-M). Um pedido de 1000 `aggTrades` pesa 4 (spot) e 20 (futuros); o livro de 1000 níveis pesa 50 (spot) e 20 (futuros).
- Volume: ~127 mil `aggTrades`/hora no BTC spot e ~216 mil nos perpétuos. Um dia de perpétuo por pedidos = ~43 min de 100 % do orçamento → **não se puxa o histórico longo por pedidos**.
- Em direto (WebSocket) não há peso: spot ~46 msg/s (7,5 KB/s); livro dos futuros ~9 msg/s (57 KB/s).
- Ficheiros diários públicos da Binance (`data.binance.vision`): existem para spot, USDⓈ-M (`futures/um`) e COIN-M (`futures/cm`), com ficheiro `.CHECKSUM` (SHA-256) por dia; o do dia corrente **não existe** (só até ontem); ~18 MB/dia comprimidos no BTC spot.
- Bybit: a API pública só devolve ~26 s de negociações recentes → só gravação em direto. OKX: o histórico recuou ≥ 2 dias (limites de pedidos por medir).

## 4. Desenho

### 4.1 Modelo de dados
Tabela `flow_levels(instrument, ts, level, buy, sell)` em SQLite, chave primária (instrument, ts, level), `ts` = início do minuto (UTC), `level` = `floor(preço / tick)` inteiro, `buy`/`sell` = compra/venda agressiva em moeda de cotação (as mesmas unidades do `flow_minutes`; inversos em USD; contratos da OKX × tamanho do contrato). O `tick` vem do catálogo da exchange (`precision.price`) e fica guardado por instrumento em `flow_meta(instrument, tick)`; mudar o tick de um instrumento invalida os seus níveis.
- Invariante testada: para cada minuto completo, `Σ(buy + sell)` sobre os níveis = `buy + sell` de `flow_minutes` desse minuto (ao dólar).
- Retenção: `CTL_FLOW_RETENTION_DAYS` (30 por omissão), a mesma de `flow_minutes`.

### 4.2 Gravação (recorder)
O `FlowRecorder` existente passa a acumular, por minuto, também o mapa nível → (buy, sell) e a gravá-lo na mesma transação que o minuto. Regras de integridade inalteradas: minuto só completo se o canal esteve `live` o minuto inteiro; minuto sem negociações com canal ligado = zero real; negociação sem lado conhecido ou tardia invalida o minuto (também os níveis).

### 4.3 Limitador central de pedidos (`RequestBudget`)
Um por exchange. Por ele passam apenas os pedidos **novos** de negociações históricas (os pedidos de velas, tickers e catálogo atuais não mudam).
- Orçamento por omissão 35 % do limite; lê o peso usado nos cabeçalhos (`x-mbx-used-weight-1m` na Binance) e abranda ao aproximar-se.
- Duas prioridades: *visível* (instrumento e janela abertos) antes de *fundo* (preenchimento).
- Em 429: pára e respeita `Retry-After`; nunca insiste (evita o 418/banimento). Estado exposto à vista «Estado dos dados».
- Bybit e OKX: orçamento fixo e conservador até se medirem os limites reais.

### 4.4 Histórico
- **Binance, horas recentes**: `fetchBinanceAggTrades` na fachada (leitura pública), por `fromId`, pelo limitador, em segundo plano, só para instrumento/janela abertos; agrega para `flow_levels`.
- **Binance, dias anteriores**: ficheiro diário (`aggTrades`) → descarrega para uma pasta temporária própria, confere o SHA-256 do `.CHECKSUM`, agrega em fluxo (sem carregar tudo em memória), grava e apaga o ficheiro. Falha de rede ou de soma = o dia fica por preencher (nunca meio preenchido: o dia grava-se numa só transação).
- **OKX**: histórico por pedidos até onde a exchange der (a confirmar) pelo limitador. **Bybit**: só direto.
- Fronteira entre histórico e direto: o dia corrente vem de pedidos + direto; o limite é marcado como «sem cobertura» enquanto não houver minutos completos.

### 4.5 Saúde dos dados
`GET /api/flow/health?instrument=…`: gravação desde quando, minutos incompletos nas últimas 24 h, última negociação recebida, pedidos usados contra o orçamento, limites atingidos, dias do histórico preenchidos. Mostrado numa vista «Estado dos dados».

### 4.6 Acesso
`GET /api/footprint?instrument&timeframe&from&to&cell=<N ticks>` devolve, por vela, os níveis agrupados (compra, venda) e, por vela: POC, delta e volume; `null` onde não há cobertura completa. Ferramenta MCP `get_footprint` com a mesma resposta e avisos de cobertura.

## 5. Erros e casos-limite
- Tick desconhecido/zero → instrumento sem footprint, com motivo explícito.
- Janela maior do que o máximo por pedido → erro claro (como em `/api/flow`).
- Preços muito dispersos (altcoin ilíquida): o agrupamento é feito ao ler, o armazenamento cresce com o nº de níveis ativos; limite de níveis por minuto (proteção contra ruído) a definir no plano.
- Relógio/ordem: negociação com data > agora + 2 min é descartada e contada (como hoje).

## 6. Validação
1. Invariante de soma por nível = `flow_minutes` (testes unitários + real).
2. Binance: Σ por nível de um minuto = `aggTrades` independentes (`fromId`) e = ficheiro diário do mesmo dia (dia anterior), ao dólar.
3. Bybit/OKX: total por minuto = turnover/`volCcyQuote` publicado (método já usado).
4. Limitador: teste com resposta 429 simulada (pára, respeita o tempo) e orçamento (não ultrapassa a fração).
5. Testes de mutação nas fórmulas de agrupamento, na integridade do minuto e no limitador.
6. Ficheiro diário: soma errada → nada gravado; interrupção a meio → nada gravado.

## 7. Questões em aberto (a medir no início da implementação)
- Limites reais de pedidos da OKX e da Bybit para negociações; profundidade real do histórico da OKX.
- Tamanho real em disco por dia/instrumento (estimativa: ~150 mil linhas/dia no BTC; **não medida**).
- ~~Esquema dos ficheiros diários~~ **medido (2026-11-05):** o spot não tem cabeçalho, usa **microssegundos** e `True`/`False`; os futuros (USDⓈ-M e COIN-M) têm cabeçalho, **milissegundos** e `true`/`false`; COIN-M em contratos. O plano trata os dois.
- O tick de preço **não está** no catálogo (`Instrument`): vem do CCXT em tempo de execução (`precision.price`, só em modo TICK_SIZE) — ver o plano, Tarefa 2.
- Histórico da OKX por pedidos: adiado até medir os limites dela.
