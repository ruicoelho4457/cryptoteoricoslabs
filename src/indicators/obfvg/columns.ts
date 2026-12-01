/** Colunas `ST_*` / `EX_*` do Pine (janela de dados) ↔ campos do registo por vela do motor. Usado no export CSV e nos testes contra o TradingView. */
export const ST_COLUMNS: ReadonlyArray<readonly [csv: string, rec: string]> = [
  ['ST_bar_index', 'barIndex'], ['ST_direction', 'direction'], ['ST_star', 'star'], ['ST_source_code', 'sourceCode'], ['ST_signal_close', 'signalClose'],
  ['ST_entry', 'entry'], ['ST_sl', 'sl'], ['ST_tp', 'tp'], ['ST_rr', 'rr'], ['ST_plan_ok', 'planOk'], ['ST_has_ref', 'hasRef'],
  ['ST_quality_buy', 'qualityBuy'], ['ST_quality_sell', 'qualitySell'], ['ST_score_buy', 'scoreBuy'], ['ST_score_sell', 'scoreSell'],
  ['ST_ema_fast', 'emaFast'], ['ST_ema_slow', 'emaSlow'], ['ST_atr', 'atr'], ['ST_rsi', 'rsi'], ['ST_stoch_k', 'slowK'],
  ['ST_cvd_proxy', 'cvdProxy'], ['ST_cvd_delta', 'cvdDelta'], ['ST_cvd_ltf_used', 'cvdLtfUsed'], ['ST_volume_avg', 'volAvg'],
  ['ST_regime', 'regime'], ['ST_vol_expansion', 'volExp'], ['ST_compression', 'compression'],
  ['ST_htf_fast', 'htfFast'], ['ST_htf_slow', 'htfSlow'], ['ST_htf_k', 'htfK'], ['ST_fuel_ratio', 'fuelRatio'],
  ['ST_structural_proofs', 'structuralProofs'], ['ST_structural_state', 'structuralState'], ['ST_top_price', 'top'], ['ST_bottom_price', 'bottom'],
  ['ST_near_zone_flags', 'nearZoneFlags'], ['ST_raw_flags', 'rawFlags'], ['ST_category_buy_flags', 'categoryBuyFlags'], ['ST_category_sell_flags', 'categorySellFlags'],
  ['ST_body_atr', 'bodyAtr'], ['ST_ema_distance_atr', 'emaDeviation'], ['ST_close_position', 'closePosition'],
  ['EX_cash', 'exCash'], ['EX_equity', 'exEquity'], ['EX_open_lots', 'exOpenLots'], ['EX_realized', 'exRealized'],
];
