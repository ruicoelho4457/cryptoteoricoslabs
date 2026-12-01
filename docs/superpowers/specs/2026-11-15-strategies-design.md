# Estratégias (backtest do Pine) — desenho

Pedido do utilizador (2026-11-15): um botão **Estratégias** ao lado do botão dos indicadores; a 1.ª estratégia é o Pine «BTC SPOT | StochRSI + CCI + Fisher | Multi-TF v1.2», «exatamente como está, programação milimétrica».

## Âmbito
- Só leitura: a app simula (backtest) sobre velas públicas; **não envia ordens nem alertas**. O `alert_message` JSON do Pine é calculado e mostrado na lista de operações, nunca enviado.
- Cálculo **no servidor** (`GET /api/strategy`, ferramenta MCP `get_strategy`), sobre todo o histórico pedido (`history` 1000/5000/20000/max, como o OB/FVG), só com velas **fechadas** (o Pine decide tudo em `barstate.isconfirmed`).
- Parâmetros com os **nomes, rótulos, grupos, padrões, limites e dicas** dos `input.*` do Pine. As propriedades da declaração `strategy()` que o TradingView deixa mudar em *Settings › Properties* (capital inicial 10 000, comissão 0,80 %, derrapagem 2 ticks) também são editáveis; `pyramiding=0`, `margin_long/short=100`, `calc_on_every_tick=false`, `calc_on_order_fills=false`, `process_orders_on_close=false` são fixos.

## Semântica do emulador de ordens (TradingView, histórico, `calc_on_every_tick=false`)
O script corre **uma vez por vela, ao fecho**. Em cada vela, por esta ordem:
1. **Ordens pendentes** (colocadas ao fecho da vela anterior) executam-se:
   - *market* (`strategy.entry`, `strategy.close`) ao **open** da vela ± derrapagem (compra: `open + slip`; venda: `open − slip`);
   - *stop* de venda (`strategy.exit(stop=)`) com posição aberta: se `open ≤ stop` o preço é o `open` (gap), senão, se `low ≤ stop`, é o `stop`; a derrapagem aplica-se também (`− slip`). O Pine só coloca o *stop* ao fecho da vela de entrada, por isso ele só vale a partir da vela seguinte.
   - se um *market* de venda e o *stop* coincidem, fecha o *market* ao open (o *stop* fica sem posição).
2. O script corre com o estado do broker já atualizado (`strategy.position_size`, `position_avg_price`, `equity`) e **coloca** ordens para a vela seguinte.
- Comissão percentual: `qty × preço_de_execução × 0,80 %` em cada execução (entrada e saída). Lucro da operação = `(saída − entrada) × qty − comissões`.
- `strategy.equity = capital inicial + lucro líquido fechado + lucro aberto`, com o lucro aberto já líquido da comissão de entrada (a equity é contínua ao fechar).
- A quantidade (`qty`) calcula-se no fecho do sinal com `close`, mas executa-se ao `open` seguinte: o valor real difere do «valor de cada LONG» — é assim no TradingView.
- O preço do `stop` arredonda-se para BAIXO ao tick (`syminfo.mintick` = `priceTick` da exchange).

## Suposições que só o export do TradingView pode confirmar (a pedir ao utilizador)
1. ~~Arredondamento do preço do *stop*~~ **confirmado** com o export semanal: arredonda-se para BAIXO ao tick e a derrapagem aplica-se também às ordens *stop*.
2. Lucro aberto líquido da comissão de entrada (só muda a curva de equity e a queda máxima enquanto há posição; não altera operações nem quantidades, porque o tamanho só se usa com a conta sem posição).
3. `str.tostring(x, "#.########")`: `0.00158` e não `.00158` (só no texto do alerta).
4. Aquecimento do Fisher: `na != 0.0` tratado como verdadeiro (só afeta as ~20 primeiras velas).
Validação prevista: export dos *plots* (janela de dados) e da *Lista de operações* do TradingView; até lá, invariantes e cenários feitos à mão.

## Arquitetura
`src/strategies/`: `broker.ts` (emulador, long-only), `stochrsi-cci-fisher/{params,params-spec,engine,def}.ts`, `summary.ts` (métricas), `service.ts` (velas + cálculo), `index.ts` (registo). Servidor: `/api/strategy`, MCP `get_strategy`. Web: botão + popover «Estratégias» (parâmetros agrupados, ligar/desligar), marcas no gráfico (BUY/SELL do Pine, execuções, linha do stop) e painel (Desempenho · Operações · Legenda).

## Estado (2026-11-15)
Implementado: emulador, motor, serviço, API, MCP, botão/painel/desenho. Em aberto: validar as 4 suposições com os exports do TradingView (plots e Lista de operações) e, depois, acrescentar mais estratégias (nova pasta + registo).
