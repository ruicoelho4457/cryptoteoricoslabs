# Indicadores

## Desenho (porquê assim)
- **Um só motor, em `src/indicators/`**: funções puras sobre velas (sem Node, sem DOM, sem rede). O **browser** (gráfico) e o **MCP** (`get_indicator`, para o Claude Code e o Codex) usam exatamente o mesmo código: o que o modelo lê é o que vês no gráfico.
- **Calculado a partir das velas da própria app** (as mesmas do gráfico), não de uma fonte externa: nunca fica desatualizado em relação ao que está desenhado e funciona em todas as exchanges, mercados e timeframes.
- **Sempre atual**: `IndicatorRun` guarda o estado após cada vela. A vela em formação só recalcula o **último ponto**; uma vela nova acrescenta um; uma vela antiga corrigida (reconciliação REST) recalcula dali para a frente; carregar histórico anterior recalcula tudo. O resultado é sempre idêntico ao cálculo completo (testado vela a vela).
- **Atualizável**: cada indicador é um módulo versionado (`id`, `version`, esquema de parâmetros com valores por omissão). O MCP devolve a `version` com que calculou. Para mudar o cálculo sobe-se a versão e atualiza-se o teste de referência.
- **Ligar/desligar e parâmetros** no botão de indicadores do gráfico; ficam guardados no browser (`settings.indicators`). Desligado por omissão.

## Supertrend (v1.0.0)
Porte fiel do script Pine v4 "Supertrend" fornecido (ATR 10, multiplicador 3, fonte hl2, ATR de Wilder, sinais Buy/Sell, realce).
Parâmetros: período, multiplicador, fonte (`hl2`, `close`, `hlc3`, `ohlc4`, `open`, `high`, `low`), ATR de Wilder (RMA) ou média simples, mostrar sinais, realçar tendência.

Equivalência com o Pine (o que foi reproduzido, incluindo o tratamento de `na`):
- `atr(Periods)` = RMA de `tr(handle_na = true)`: a 1.ª vela usa máx − mín; a semente é a SMA das primeiras N; o 1.º valor surge na vela N.
- `sma(tr, Periods)` (ATR por média simples) usa a variável `tr`, que é `na` na 1.ª vela: o 1.º valor surge na vela N + 1.
- `up`/`dn` são ajustadas com as da vela anterior (`nz(up[1], up)`); a tendência arranca em 1 e muda quando o fecho cruza a banda da vela **anterior**. Comparações e `max`/`min` com `na` comportam-se como no Pine.
- Desenho: as linhas das bandas são desenhadas por uma primitiva própria (não por séries de linha), porque o Lightweight Charts liga os pontos através dos períodos sem valor e criava diagonais entre tendências; assim a linha parte-se nas viragens, como no Pine (`plot.style_linebr`). Linha verde em alta / vermelha em baixa (cores do tema, incluindo a paleta para daltonismo), círculo na viragem, etiquetas Buy/Sell, realce entre o ohlc4 e a banda ativa.

Limites a conhecer:
- O valor depende do histórico carregado (a app carrega 1000 velas; o ATR converge e a banda/tendência alinham-se a partir da primeira viragem). Os primeiros N pontos não têm valor.
- **Na vela em formação os valores e as viragens são provisórios** (como no TradingView em tempo real): podem aparecer e desaparecer até a vela fechar.
- Pode divergir ligeiramente do TradingView se este usar um histórico mais longo ou velas de outra fonte; as fórmulas são as mesmas.

## SMC — Smart Money Concepts (v1.0.0)
Porte do script Pine v5 «SMC Crypto | Perfis e Correcoes» (derivado do «Smart Money Concepts» da LuxAlgo). **Licença: CC BY-NC-SA 4.0** — uso **não comercial**, com atribuição à LuxAlgo, e qualquer derivado (incluindo este) tem de manter a mesma licença. Serve o uso pessoal desta app; não pode ser vendido nem incluído num produto comercial. Ver `docs/THIRD_PARTY.md`.

O que desenha (tudo ligável/desligável por parâmetro): estrutura **BOS/CHoCH** interna (tracejada) e swing (contínua), **order blocks** (os N mais recentes, até serem invalidados), **EQH/EQL**, pontos HH/LH/HL/LL, **Strong/Weak High/Low**, **fair value gaps**, zonas **Premium/Equilibrium/Discount** e **máximos/mínimos do período anterior** (PDH/PDL, PWH/PWL, PMH/PML).

Como funciona (igual ao script):
- **Perfis por timeframe** (5m, 15m, 1h, 4h, 1D, 1W, 1M): «Auto» escolhe o perfil do timeframe do gráfico (swing 50/40/30/25/20/10/10, ATR 200, só CHoCH na estrutura interna, OB swing, etc.). Num timeframe sem perfil usa «Manual» com os campos que definires. Um perfil explícito só opera no seu timeframe (noutro mostra «SUSPENSO»). Nos perfis só o aspeto, tamanhos e modo contam; os campos «Manual · …» só valem em Manual.
- **Só velas fechadas**: a vela em formação nunca altera nada (como `barstate.isconfirmed`). A estrutura, os OB e os sinais atualizam-se uma vez por vela, ao fecho.
- Ordem das operações em cada vela fechada (idêntica ao Pine): ATR e filtro de volatilidade → pernas → pivôs swing, interno, EQ → cruzamentos do fecho com os pivôs já atualizados → estrutura interna → estrutura swing → invalidação de OB → FVG → extremos.
- **Níveis do período anterior**: vêm das velas D/W/M da própria exchange (o que o `request.security` do Pine devolve), pedidos ao carregar e quando muda o dia/semana/mês. Se a exchange não tem o timeframe, o nível não se desenha (nunca se inventa).

Diferenças assumidas face ao Pine (estão no cabeçalho de `src/indicators/smc.ts`):
- **Sem «Color Candles»** (colorir as velas pela tendência interna).
- **FVG só no timeframe do gráfico** (o Pine admite um timeframe superior via `request.security`).
- Cores de cada elemento fixas nas do script (modo «Cores» ou «Monocromático»); não há seletor por elemento.
- O painel de configuração do Pine é substituído pela linha de legenda («SMC · 1h · swing 30 / interno 5 …» ou o aviso de suspenso).
- O Pine mantém no máximo 500 objetos; aqui 250 por tipo.
- O índice da primeira vela é o da primeira vela carregada (a app carrega 1000; o ATR de 200 precisa de histórico, por isso os primeiros resultados só valem depois de ~200 velas).
- Os alertas do Pine não existem; os eventos estão disponíveis no MCP (`get_indicator`).

MCP: `get_indicator` com `indicator: "smc"` devolve a tendência swing/interna, as últimas quebras de estrutura (BOS/CHoCH), os order blocks ativos, EQH/EQL, FVG, Strong/Weak, premium/discount e os níveis anteriores, com o perfil **efetivamente aplicado**.

## UT Bot Alerts (v1.0.0)
Porte do script Pine v4 «UT Bot Alerts». O script colado não indica autor nem licença (é uma publicação da comunidade do TradingView): tratado como uso pessoal; se alguma vez este projeto for distribuído, convém confirmar a licença do original. Ver `docs/THIRD_PARTY.md`.

O que faz: um **trailing stop** baseado no ATR (`Key Value` × ATR, período 10). **Buy** quando o preço cruza para cima do stop, **Sell** quando cruza para baixo. As **velas ficam verdes acima do stop e vermelhas abaixo** (`barcolor`). Parâmetros: Key Value (1), período do ATR (10), sinais com Heikin Ashi (desligado), colorir as velas (ligado, como o script) e **mostrar o trailing stop** (extra, desligado: o script original não o desenha).

Equivalência com o Pine (incluindo `na`):
- `atr(c)` = RMA de `tr(handle_na=true)`; enquanto o ATR não existe o stop é `na` e não há sinais nem cor.
- O stop encadeia os `iff` do script com `nz(stop[1], 0)`; `pos` usa o stop da vela **anterior**; `ema(src, 1)` é igual a `src`; `crossover` inclui a igualdade na vela anterior (`<=`).
- **Heikin Ashi**: o fecho da vela Heikin Ashi é (abertura+máx+mín+fecho)/4 da vela normal, e é isso que se usa como fonte; o ATR continua a ser o da vela normal (como no script).
- Cores do Pine v4 (verde `#4CAF50`, vermelho `#FF5252`) e etiquetas «Buy»/«Sell» brancas sobre caixa colorida, por baixo/por cima da vela.
- **Na vela em formação os sinais e a cor são provisórios** (o script não usa `barstate.isconfirmed`): podem aparecer, mudar ou desaparecer até a vela fechar. Os alertas do Pine não existem; os sinais estão no MCP (`get_indicator`, `indicator: "utbot"`).
- Mecanismo novo no gráfico: um indicador pode **pintar as velas** (`barcolor`). O gráfico pede a cor de cada vela ao indicador ao carregar, em cada atualização e quando se liga/desliga ou se muda um parâmetro, e volta às cores normais ao desligar.

## RSI divergence (v1.0.0)
Porte do script Pine v6 «RSI divergence indicator» (origem TradingView, sem autor/licença no texto colado: uso pessoal, ver `docs/THIRD_PARTY.md`). **Não é sobreposto**: abre uma janela própria sob o gráfico de preços (um painel do Lightweight Charts, que desaparece ao desligar) com o RSI (azul), as linhas pontilhadas 30/50/70 e a faixa 30–70.

O que faz: `osc = ta.rsi(RSI Source, RSI Period)`; procura pivôs do RSI (`Pivot Lookback Left/Right`, 5/5) e compara cada pivô com o anterior. **Regular alta**: o preço faz um mínimo mais baixo e o RSI um mínimo mais alto; **oculta alta**: o inverso; **regular baixa**: máximo mais alto no preço e mais baixo no RSI; **oculta baixa**: o inverso. Só conta se a distância ao pivô anterior estiver entre `Min of Lookback Range` (5) e `Max of Lookback Range` (60). Desenho como no Pine: uma linha liga cada pivô ao anterior (colorida só quando há divergência), e etiquetas « Bull » / « H Bull » (por baixo) e « Bear » / « H Bear » (por cima) no pivô. Por omissão só as regulares (`Plot Hidden Bullish/Bearish` desligados). Cores do Pine v6: verde `#4CAF50`, vermelho `#F23645`; as ocultas a 80 % de transparência.

Equivalência com o Pine (incluindo `na`):
- `ta.rsi`: RMA das subidas/descidas, semente = SMA das primeiras `len` variações (1.º valor na vela `len`); igual ao `Rsi` já validado contra o TradingView no OB/FVG.
- `ta.pivotlow/pivothigh(osc, lbL, lbR)`: o pivô é a vela `lbR` atrás; esquerda inclusiva, direita estrita (regra medida no OB/FVG); `na` na janela = sem pivô.
- `_inRange(plFound[1])` = `ta.barssince` da série **deslocada uma vela**: conta desde a deteção anterior (por isso a distância entre pivôs é a contagem menos 1). `ta.valuewhen(plFound, x[lbR], 1)` = valor no pivô anterior ao atual.
- **A divergência só é conhecida `lbR` velas depois do pivô** (o pivô precisa de `lbR` velas à direita): o desenho recua `lbR` velas (`offset=-lbR`), tal como no Pine. As condições de alerta (`alertcondition`) não enviam nada: ficam nos dados (`get_indicator`, `lastDivergences` com a hora do pivô e a da deteção).
- Na vela em formação o resultado é provisório (o script não usa `barstate.isconfirmed`).
- Os interruptores `Plot …` só decidem o desenho; as quatro condições saem sempre dos dados.

Validação: RSI igual ao validado (≤ 1e-12) e, para as fontes `close/open/high/low/hl2/hlc3/ohlc4/hlcc4`, a uma referência independente (≤ 1e-9); pivôs e as quatro divergências iguais vela a vela a uma referência independente (laços diretos sobre arrays completos) em 9 configurações (pivôs 3/8, 8/2, `lbR`/`lbL` = 0, intervalos, RSI 7 com `hl2`, RSI 30), BTC e ETH 1d; mutações (intervalo, deslocamento do `barssince`, empates dos pivôs, ocorrência do `valuewhen`, tipos trocados) são apanhadas. **Sem export do TradingView** para este indicador: os empates de pivô e o `na` no aquecimento seguem o medido noutros indicadores.

## EMA (v1.0.0)
Porte do script Pine «EMA 20/50/100/200» (`ema(close, n)`), com a diferença pedida: **os períodos são configuráveis e há até 6 linhas**. Por omissão estão visíveis as 4 do script (20 vermelha, 50 laranja, 100 aqua, 200 azul, cores do Pine v4) e há mais 2 escondidas (9 roxa, 21 verde). Cada linha tem «Período» (1 a 1000) e «Mostrar»; as escolhas ficam guardadas. A legenda mostra o valor de cada linha visível.

Cálculo (igual ao Pine): `alpha = 2 / (período + 1)`; o 1.º valor é o 1.º fecho e depois `alpha × fecho + (1 − alpha) × EMA anterior`, por isso a linha existe desde a 1.ª vela. O valor das primeiras velas depende da semente e converge: por isso o histórico pedido ao carregar cresce com o maior período **visível** (≈ 5 períodos, entre 1000 e 5000 velas); com 1000 velas a EMA 200 coincide com a de 5000 até menos de 0,01 %.

MCP: `get_indicator` com `indicator: "ema"` e `params` (`p1..p6`, `s1..s6`) devolve os valores, a posição do fecho face a cada EMA, a ordem das EMA (alinhadas em alta/baixa ou mistas) e os últimos cruzamentos entre EMA vizinhas.

## OB/FVG v14.7.4-R (remoto, calculado no servidor)
Porte do Pine «OB/FVG v14.7.4-R Consolidado» do utilizador, em `src/indicators/obfvg/` (motor barra a barra pela ordem de avaliação do Pine, `na` = NaN, primitivas com estado atualizadas sempre). É o único indicador **remoto** (`kind: 'remote'`): precisa de velas de timeframe inferior (CVD) e superior (filtro HTF) e de todo o histórico para as estatísticas, por isso o gráfico pede `GET /api/obfvg` e o MCP usa `get_obfvg`. Parâmetros com os nomes e valores por omissão do Pine (156) agrupados como no Pine; «Histórico para estatísticas» (1000/5000/20000/max) é só da app.
- **Desenho**: setas e etiquetas SUPER BUY/SELL, marcas de lotes (SAIDA SL / TP 50% / SAIDA EMA), linhas E/SL/TP e zonas (por omissão como no Pine «Consolidado»: zonas desligadas).
- **Painel** (`#obfvg-panel`), por pedido do utilizador só três separadores: Carteira (lotes, património, DD, simulação A/B; abre aqui), Sinais (tabela com resultado «fecho» e «limite» + CSV) e Legenda. Os separadores Estado e Eficácia saíram da interface (eram confusos); os dados continuam em `panel` na API `/api/obfvg` e na ferramenta MCP `get_obfvg`. Pontuações e qualidade não são probabilidades.
- **Validação (verdade-terreno = CSV da janela de dados do TradingView, BTCUSDT e ETHUSDT 1D, v14.7.3 e v14.7.4-R)**: inteiros e flags exatos, reais ≤ 1e-9 relativo (`test/unit/obfvg/`), resumo da carteira igual aos ecrãs do TradingView, 18 SUPER do BTC idênticos. **Não validado contra o TradingView:** os números do painel técnico de estatísticas (só invariantes), timeframes 1h/4h/15m, parâmetros não predefinidos, e vela em formação (o motor usa só velas fechadas). O volume da API da Binance difere do do TradingView em poucos dias (≤ 0,05 %); o CVD só é exato fora dessas janelas.
- **Custo**: primeiro cálculo em `max` ≈ 40 s (BTC spot 1d) a ≈ 2 min (perpétuo); depois há cache de resultados (15 s) e de velas.

## Como se valida
1. **Supertrend** — `scripts/ref/supertrend_ref.py`: tradução literal e **independente** do Pine em Python (série a série, `na` = `None`), que gera `test/fixtures/supertrend.json` com velas reais da Binance (BTCUSDT 1h, NEARUSDT 5m, SHIBUSDT 15m) e 5 configurações (RMA/SMA, várias fontes, período 1…21). `test/unit/indicators.test.ts` exige igualdade (≤ 1e-9) em todas as linhas, mais casos feitos à mão, equivalência ao vivo = completo, e mutações (11 alterações deliberadas ao cálculo, todas apanhadas).
2. Ponta a ponta (2026-11-03): 1000 velas BTC/USDT perpétuo 15m da app ao vivo → `get_indicator` (motor TypeScript) vs. referência Python: 0 divergências.
3. `test/web/indicators.test.ts`: painel, parâmetros, séries, marcadores, realce, tempo real, persistência (com um duplo do Lightweight Charts; 11 mutações apanhadas).

## Acrescentar um indicador (ou atualizar um)
1. Mandas o Pine (ou a fórmula). Eu porto-o para `src/indicators/<id>.ts` como `IndicatorDef` (esquema de parâmetros + `init`/`step` puros) e registo-o em `src/indicators/index.ts`.
2. Escrevo a referência independente (Python, vela a vela) e gero o ficheiro de teste com dados reais.
3. Acrescento a vista do gráfico (`web/src/ind-<id>.ts`, séries/marcadores/realce) e uma linha em `VIEWS` (`web/src/indicators.ts`). O painel de ligar/desligar e os parâmetros são gerados do esquema.
4. O `get_indicator` do MCP passa a conhecê-lo (catálogo com `list_indicators`).
Uma atualização é o mesmo caminho: nova versão do módulo + referência + teste.

### Validação do SMC
- `scripts/ref/smc_ref.py`: tradução literal e **independente** do Pine para Python (vela a vela, `na` = `None`), que gera `test/fixtures/smc.json` com velas reais da Binance (BTC 1h/4h/1d, NEAR 15m, ETH 5m, SOL 1h, DOGE 30m: 8 casos, perfis Auto, Manual com tudo ligado, filtros, perfil suspenso). `test/unit/smc.test.ts` exige igualdade em **cada vela** (order blocks, FVG, extremos, viés) e no fim (todas as quebras de estrutura, pontos swing, EQ, OB, FVG, trailing), mais um caso construído à mão (order block e regra «a vela da rutura não conta») e tempo real = cálculo completo (vela em formação ignorada, reconciliação). 21 alterações deliberadas ao motor, todas apanhadas.
- `test/web/smc-model.test.ts` e `test/web/smc-host.test.ts`: desenho (linhas/caixas/etiquetas, cores, estilos, proporções das zonas, níveis permitidos por timeframe, modo «só o mais recente») e ciclo de vida no gráfico (14 alterações apanhadas).
- Ponta a ponta (2026-11-05): velas BTC/USDT 1h da app ao vivo → `get_indicator smc` vs. referência Python: **0 divergências** (12 quebras de estrutura, order blocks, EQH/EQL, tendência, extremos); PDH/PDL/PWH/PWL iguais aos da API crua da Binance.

### Auditoria do SMC (2026-11-05): o que foi medido, o que se corrigiu e o que continua suposto
Corrigido:
- **Gráfico mensal (1M) e níveis PMH/PML não funcionavam** (defeito geral, anterior ao SMC): o histórico pedia `since` = agora − 1000 velas × 30 dias ≈ 83 anos, ou seja, um instante anterior a 1970; a Binance recusava o pedido. Agora o `since` nunca é anterior a 2009 (`test/unit/candle-history-since.test.ts`). Confirmado: 112 velas mensais iguais às da API crua; PMH/PML iguais às do mês anterior da Binance.
- **Níveis do instrumento anterior apareciam por instantes no seguinte** e **o pedido de níveis repetia-se a cada vela** quando mudava o período: ambos corrigidos e testados.
- **Histórico insuficiente:** com 1000 velas faltavam order blocks antigos ainda válidos (medido: no ETH 15m o 2.º e o 3.º OB tinham 1455 e 2167 velas). O SMC passa a pedir **3000 velas** (ao carregar e ao ligar); a estrutura (BOS/CHoCH) e a tendência já eram iguais com 1000 (0 diferenças nas últimas 250 velas em BTC 1h/4h/1d e ETH 15m).

Verificado de novo (independente da ordem de operações do porte): em dados reais, cada rutura é um fecho do lado certo de um pivô que é de facto um extremo estrito das N velas seguintes; CHoCH ⇔ viragem face à rutura anterior do mesmo âmbito; cada pivô só é rompido uma vez; EQH/EQL estão dentro do limiar × ATR; HH/LH/HL/LL coerentes; FVG ativos nunca foram preenchidos.

Continua suposto (não se consegue verificar sem executar o script no TradingView):
- **`na != x` é verdadeiro** (semântica de NaN) na condição «pivô interno ≠ pivô swing». Se o TradingView o tratasse como falso, mudariam as primeiras rupturas internas do histórico carregado (medido: 0–8 por caso, nas primeiras 50–200 velas; depois igual). Não afeta as velas recentes.
- **O início do histórico é o das velas carregadas** (3000), enquanto o TradingView costuma ter mais: a zona mais antiga do gráfico pode diferir; a recente converge.
- Tamanhos de letra e posição fina das etiquetas são aproximações do desenho do TradingView.

### Validação do UT Bot
- `scripts/ref/utbot_ref.py`: tradução literal e **independente** do Pine para Python (séries indexadas, `na` = `None`, os `iff` aninhados do script) que gera `test/fixtures/utbot.json` com velas reais da Binance (BTC 1h e 1d, NEAR 5m, SHIB 15m) e 6 configurações (Key Value 1/2/3/5, ATR 1/5/10/20, com e sem Heikin Ashi). `test/unit/utbot.test.ts` exige igualdade (≤ 1e-9) em todas as velas: fonte, ATR, stop, posição, sinais e cor. Mais casos à mão (aquecimento, ramos do stop, Heikin Ashi, cruzamento com igualdade) e tempo real = cálculo completo. 12 alterações deliberadas ao motor: 11 apanhadas e 1 equivalente (comparar `pos` com o stop atual ou o anterior dá sempre o mesmo, porque o stop atual fica sempre do lado certo do preço).
- `test/web/utbot-chart.test.ts`: cor de cada vela igual à do motor, etiquetas, desligar/ligar repõe as cores, parâmetros, tempo real (cor da vela em formação e repintura ao corrigir uma vela antiga), stop opcional (11 alterações deliberadas, todas apanhadas).
- Ponta a ponta (2026-11-05): velas ao vivo de BTC/USDT 1h (Binance), ETH/USDT perpétuo 15m com Heikin Ashi (Key Value 2, ATR 7) e BTC/USD 1h (Kraken) → `get_indicator utbot` vs. referência Python: **0 divergências** em ~2800 velas.

### Auditoria do UT Bot (2026-11-06)
- **Depende do histórico?** Medido em BTC 1h/4h/1d e ETH 15m (3 configurações cada): com **500 velas ou mais** os sinais, a cor, a posição e o valor do stop das últimas 250 velas são **idênticos** aos de 3000–5000 velas. Com 200 velas os sinais e as cores continuam iguais mas o valor do stop difere (o stop só sobe/desce e guarda extremos antigos); com 100 pode mudar a posição. O gráfico carrega ≥ 1000 velas, por isso não há efeito. Num ativo novo com poucas velas os valores são os que o TradingView também teria com esse histórico.
- **Suposição do Pine que só afeta o aquecimento:** `max(x, na)` = `na`. Se fosse o contrário, mudavam apenas as primeiras `período − 2` velas do histórico carregado (0 a 18 velas, nunca depois).
- **13 mercados de 8 exchanges** (Binance, Coinbase, Kraken, Bybit, OKX, KuCoin, Hyperliquid, Bitget; spot e perpétuos; 1h e 15m com Heikin Ashi): **25 488 velas comparadas com a referência Python, 0 divergências**, dados de entrada coerentes (OHLC válido, ordenados, sem duplicados). As diferenças entre exchanges (uma pode dar «curto» e outra «longo» na mesma hora) são do preço de cada uma, não do cálculo: observado na vela em formação, onde o sinal é provisório.
- **Caminho ao vivo (WebSocket → gráfico) no browser, BTC/USDT 1m:** a cor de cada vela no gráfico = a calculada pelo servidor (`get_indicator`) em 902 velas, depois de chegarem velas novas pelo WebSocket: 0 diferenças.

### Validação das EMA
- `scripts/ref/ema_ref.py`: duas referências independentes — a recursão literal do Pine e a **forma fechada** (soma ponderada sem recursão) — que o próprio script obriga a coincidir (diferença relativa máxima 1,5e-15) antes de escrever `test/fixtures/ema.json` (velas reais da Binance: BTC 1h/1d, NEAR 5m, SHIB 15m; 4 configurações, incluindo períodos 1, 2, 3, 500 e 1000 e linhas escondidas). `test/unit/ema.test.ts` exige igualdade (≤ 1e-9) em todas as velas e linhas, mais casos à mão (período 3: 10, 10,5, 11,25, 15,625), propriedades (constante, período 1, dentro de [mín, máx], ordem das médias numa subida), tempo real = cálculo completo e histórico pedido. 11 alterações deliberadas ao motor: 10 apanhadas e 1 equivalente (o estado das linhas escondidas nunca chega a sair).
- `test/web/ema.test.ts`: painel, 4 linhas com as cores do Pine, mudar períodos, mostrar/esconder (cria/remove séries), valores corrigidos (0 → 1, 5000 → 1000), tempo real (só o último ponto), legenda, histórico dinâmico e persistência (9 alterações apanhadas).

### Auditoria das EMA (2026-11-06)
Corrigido:
- **Histórico não era pedido ao aumentar um período** depois de ligar o indicador (só no carregamento seguinte): agora pede-se logo (`applyParams`). Medido no browser: período 200 → 500 levou o gráfico de 1002 para 3002 velas em ~1 s.
- **Perpétuos da Bitget saltavam ~800 velas por página** (defeito geral do histórico, anterior às EMA, exposto ao pedir históricos grandes): para janelas antigas o endpoint devolve no máximo 200 velas e, se o pedido cobre mais, as **últimas** 200 da janela em vez das primeiras; o paginador seguia em frente sem erro e ficavam buracos de ~800 velas (5000 pedidas → 1805 velas com 3 buracos). Qualquer indicador calculava por cima. Agora a página encolhe para o limite real quando devolve menos do que o pedido e começa muito depois do cursor (`test/unit/candle-history-tail-window.test.ts`: falha sem a correção). Depois da correção: 4202 velas contínuas.
- **Buracos já guardados na cache** (de versões anteriores) ficavam marcados como «cobertos» para sempre: lacunas de 20 ou mais velas são agora pedidas de novo à exchange uma vez por execução; se a exchange não tem esses dados (ex.: a Coinbase não serve 8 mai 2026 02:00–06:00, confirmado na API crua) a lacuna mantém-se assinalada.
- Comentário errado no código sobre o peso da semente (0,7 % → 0,005 %, e^−10).

Medido (dados reais, BTC 1h/4h/1d e ETH 15m): a diferença entre uma janela curta e o histórico completo nas últimas 100 velas é, com 1000 velas, ≤ 0,002 % para as EMA ≤ 200 e até 3,8 % para a EMA 1000 (daí o histórico dinâmico: com ≈ 5 períodos fica ≤ 0,0003 %). Com 720 velas (Kraken) as EMA 20/50/100/200 diferem ≤ 0,004 % (1h/4h) e ≤ 0,075 % (EMA 200 diária). A convenção da semente (1.º fecho, como o Pine, ou SMA dos n primeiros) só muda as primeiras velas: a partir da vela 1000 a EMA 200 difere ≤ 0,0004 %.
Ao vivo: 9 mercados com períodos até 1000 (5000 velas pedidas; 0 divergências face à referência Python, dados ordenados e sem duplicados; Kraken devolve só 793 por limite da exchange; Bitget perpétuos 4202 por limite de histórico); no browser, 300 velas fechadas × 4 linhas, já com velas recebidas por WebSocket, iguais às do servidor (diferença máxima 0,005 = arredondamento a 2 casas). Nota: duas janelas que comecem em velas diferentes diferem ~0,01 USD na EMA 200 do BTC (convergência da semente), não é erro.

