# OB/FVG v14.7.4-R — plano por fases

Spec: `docs/superpowers/specs/2026-11-08-obfvg-indicator-design.md`. Regra de ouro: **TDD contra o CSV do TradingView**; nenhuma fase fecha sem 100 % das colunas aplicáveis exatas (ver spec §2). Sem `git commit`.

## Fase 0 — dados e paridade (antes de qualquer lógica) — CONCLUÍDA
- [x] Descarregar da API pública da Binance: BTCUSDT 1d desde 2017-08-17, 1h desde 2017-08-17 (OHLCV base) e semanal (1w).
- [x] Comparar as 600 velas do CSV (open/high/low/close) com a API: relatório de igualdade exata. Volume do CSV: `ST_volume` vs volume base.
- [x] Fixtures comprimidas em `test/fixtures/obfvg/` (diário completo, 1 h em formato compacto, semanal, CSV).
## Fase 1 — motor de sinais e zonas (aceitação: `ST_*` exatas) — CONCLUÍDA: 4 exportações (BTC/ETH × v14.7.3/v14.7.4-R), 253 testes
1. Primitivas Pine (+ testes com valores do CSV: `ST_ema_fast/slow`, `ST_atr`, `ST_rsi`, `ST_stoch_k`).
2. Indicadores de base por vela: compressão, CVD (LTF), volume médio, regime, vol_expansion, regime.
3. HTF semanal (`htf_fast/slow/k`).
4. Zonas: OB, FVG, RJB, BOS, pivots, PPDD, HVB, estado lógico (tocada, viva), flags de proximidade (`ST_near_zone_flags`), `ST_top/bottom_price`.
5. Pontuação por categorias e flags (`ST_category_*`, `ST_raw_flags`, scores).
6. Explosão, climax, SUPER SELL (3 motores), combustível (`ST_fuel_ratio`), provas estruturais (`ST_structural_*`).
7. Portas, qualidade, sinais, entrada/SL/TP/R:R, afinada (`ST_entry/sl/tp/rr/plan_ok/has_ref`, `ST_star`, `ST_source_code`, `ST_direction`).
8. Harness de comparação completo + relatório por coluna.
## Fase 2 — estatísticas — IMPLEMENTADA; invariantes verificadas; falta o painel técnico do TradingView (as capturas recebidas mostram só o resumo da carteira)
## Fase 3 — carteira simulada — CONCLUÍDA: `EX_*` exatos nos CSV v14.7.3 e v14.7.4-R (BTC e ETH) e resumo da carteira igual ao ecrã do TradingView; simulação A/B implementada (sem verdade-terreno)
## Fase 4 — painel, tabela de sinais, parâmetros, gráfico e MCP — IMPLEMENTADA e verificada no browser (2026-11-08); suite 775/775, tsc e audit:readonly OK
