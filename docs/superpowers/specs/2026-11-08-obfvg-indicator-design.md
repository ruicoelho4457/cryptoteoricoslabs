# OB/FVG v14.7.4-R — porte para a app (spec)

Data: 2026-11-08 · Estado: aprovado pelo utilizador («é isso… faz por fases»). Fonte: (ficheiro local do autor) (2 786 linhas, Pine v6) e a exportação do TradingView `BINANCE_BTCUSDT, 1D (1).csv` (600 velas, 2025-03-19 → 2026-11-08, 60 colunas).

## 1. Objetivo
Incorporar o indicador na app **com rigor máximo**: os mesmos sinais, zonas, níveis e **os mesmos números dos painéis** (eficácia estatística e carteira simulada), calculados pelo mesmo motor no browser (gráfico e painel) e no MCP. O Pine do utilizador é a referência: nada se remove, simplifica ou «melhora». Só dados públicos e só leitura.

## 2. Verdade-terreno e critério de aceitação
- O CSV do TradingView é a verdade-terreno: traz, por vela, as séries `ST_*` (sinal, direção, origem, entrada/SL/TP/R:R, qualidade, pontuações, EMAs, ATR, RSI, estocástico, CVD, regime, HTF, flags de zona/categorias, combustível…) e `EX_*` (caixa, patrimônio, lotes abertos, realizado).
- **Aceitação de cada fase:** o motor TS reproduz **todas** as colunas aplicáveis em **todas** as velas confirmadas do CSV — inteiros, flags e sinais **exatos**; reais com tolerância relativa ≤ 1e-9 (mesma aritmética IEEE; qualquer desvio maior é um erro a explicar, nunca a tolerar). Um relatório por coluna (n, desvios, primeiro desvio) é gerado em cada corrida.
- **Aviso de versão:** o CSV traz `ST_version = 14703` e o ficheiro Pine imprime `14704` (v14.7.4-R). Os sinais (`ST_*`) estão declarados «preservados» na revisão; a gestão por lotes (`EX_*`) pode ter mudado. Fases 1–2 validam-se contra o CSV; a fase 3 (`EX_*`) exige uma exportação feita **com a v14.7.4-R**.
- Mais cobertura = mais confiança: 11 sinais em 600 velas é pouco para os ramos raros; pedem-se mais exportações (outros ativos/timeframes) da mesma versão.

## 3. Dados de entrada que o Pine usa
| Pine | Na app |
|---|---|
| OHLCV do gráfico (Binance BTCUSDT spot) | velas da exchange; para reproduzir o estado é preciso **todo o histórico** desde a 1.ª vela (`var`, zonas, regime, contadores dependem dele) |
| `request.security_lower_tf` (delta por velas de timeframe inferior; 1D → velas de 1 h) | velas 1 h da exchange agrupadas por vela do gráfico |
| `request.security` HTF (1D → semanal; `emaFast[1]`, `emaSlow[1]`, `slowK[1]`, `lookahead_on`) | velas semanais da exchange (segunda-feira UTC) |
| Funding/OI (`oiSym`, `fundSym`, `…_OI`) | vazios por omissão no Pine → `na` (documentado); fora do âmbito |

## 4. Motor
- `src/indicators/obfvg/`: funções puras, **uma vela de cada vez, na mesma ordem de avaliação do Pine** (secções 1–24 e a gestão por lotes). Estado explícito para tudo o que é `var` (zonas, regime, contadores, filas de ordens, lotes…). Primitivas Pine (`ta.ema` com semente no 1.º valor, `ta.rma`/`atr` com semente SMA, `ta.stoch`, `ta.rsi`, `ta.bb`, `pivothigh/low`, `valuewhen`, `crossover`, `highest/lowest`, `sum`) com o tratamento de `na` do Pine.
- Saída por vela = um registo com **todas** as grandezas do CSV (mesmos nomes) além dos objetos para desenhar (zonas, linhas, etiquetas).
- Só velas fechadas contam (o Pine usa `barstate.isconfirmed`); a vela em formação só mostra pré-visualização.

## 5. Fases
1. **Motor de sinais e zonas** — primitivas, EMAs/ATR/compressão, CVD (LTF), estocástico/RSI/divergências/BB/padrões, HTF, regime, explosão, climax, SUPER SELL (estrutural/armado/clássico), combustível de liquidações, zonas OB/FVG/RJB/BOS/pivots/PPDD/HVB, pontuação por categorias, portas, qualidade, entrada/SL/TP/R:R, afinada. Aceitação: todas as colunas `ST_*` exatas.
2. **Estatísticas de eficácia** — fila de benchmark (A/B, ×1/×1,5/×2, emparelhadas, MAE/MFE, W/L/X/U), contadores por família/célula (que alimentam `f_cellOk`), contador de sinais por janela, combustível. Aceitação: o auto-filtro por célula reproduz a qualidade/sinais do CSV; o painel técnico reproduz-se contra uma exportação que contenha as tabelas (ver §6).
3. **Carteira simulada** — modos A/B e lotes por saída (cenários 1 e 2, EMA, break-even, comissão, slippage). Aceitação: `EX_*` do CSV da v14.7.4-R.
4. **Painel, tabela de sinais, parâmetros e MCP** — painel do indicador (Estado · Eficácia · Carteira · Legenda), tabela de sinais exportável, parâmetros agrupados como no Pine, desenho no gráfico (zonas, setas/etiquetas, linhas E/SL/TP, EMAs, fundo de regime), `get_indicator` e CSV. «Histórico para estatísticas» configurável (1 000 · 5 000 · 20 000 · máximo), guardado em local; o painel diz sempre «desde AAAA-MM-DD, N sinais».

## 6. Limites assumidos
- As tabelas do painel do Pine (`table.*`) **não** saem no CSV: só se podem validar as suas componentes (sinais, resultados por sinal) e, para os totais, por recálculo independente + uma captura/exportação do utilizador.
- Diferenças de dados entre TradingView e API da Binance (se existirem) são medidas na Fase 0 (OHLCV das 600 velas do CSV contra a API) e relatadas.
- O Pine tem 232 inputs: os que alteram cálculo ficam como parâmetros com os mesmos nomes e valores por omissão; cores/tamanhos/estilos de desenho ficam fixos nos valores por omissão do Pine.
