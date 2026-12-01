# Painel de fluxo (Volume · CVD · Delta · Liq Δ)


Tabela sob o gráfico, alinhada com as velas (mesma escala de tempo). Mostra, por vela, quatro linhas que se ligam/desligam no botão de fluxo do gráfico. A **mesma** informação sai pelo MCP (`get_order_flow`) e pela API (`GET /api/flow`).

## Aspeto
- Texto simples por vela (2 algarismos: −22M, +7.1M, −1.2K, +915), a verde/vermelho; Volume em cinzento; rótulos à esquerda sobre fundo translúcido. Cabeçalho de uma linha: fonte do dado (● exato / ● gravado / sem Delta), liquidações (parcial), unidades e valores da vela sob o cursor.
- Sem espaço por vela (< 34 px) não cabem números: as linhas com sinal passam a células de intensidade e o cabeçalho mostra o botão «ver valores» (ajusta o zoom para os números caberem); os valores da vela ficam sempre no cabeçalho ao passar o cursor.
- **Volume sem redundância:** o histograma de volume do gráfico fica escondido sempre que a linha Volume do painel está visível (era redundante), com zoom grande ou pequeno; o espaço passa para as velas. Desligar o painel ou a linha Volume repõe-no. Sem espaço para números o Volume é uma célula neutra de intensidade (sem barras) e os valores aparecem no cabeçalho ao passar o cursor ou com o botão «ver valores».
- **Volume do painel:** na Binance é o volume exato em moeda de cotação; nas restantes é o volume da própria vela (a unidade do gráfico), para a linha nunca ficar vazia nem misturar unidades. O cabeçalho indica as unidades.

## Fórmulas (únicas; `src/flow/formulas.ts`)
Todos os valores em **moeda de cotação** (USDT/USDC/USD; contratos COIN-M convertidos para USD), para serem comparáveis entre velas com preços diferentes.

| Linha | Definição |
|---|---|
| Volume | Σ preço × quantidade das transações da vela (Binance; nas outras exchanges, o volume da vela na unidade do gráfico) |
| Compra agressiva (*taker buy*) | volume em que o **agressor comprou** |
| Venda agressiva | Volume − Compra agressiva |
| **Delta** | Compra agressiva − Venda agressiva = 2 × Compra − Volume |
| **CVD** | soma acumulada do Delta, relativa ao início da janela carregada (carregar histórico anterior desloca-o por uma constante; o desenho não muda). Uma vela sem Delta fiável recomeça o acumulado |
| **Liq Δ** | liquidações forçadas de **compra** (shorts liquidados) − de **venda** (longs liquidados), em moeda de cotação. Positivo = pressão compradora forçada (mesmo sinal que o Delta) |

`null`/«—» significa **desconhecido, nunca zero**. Nada é estimado nem interpolado.

## De onde vem cada número (e porquê é fiável)
| Fonte | Cobre | Como |
|---|---|---|
| **Binance, klines nativos** (`/api/v3/klines`, `/fapi/v1/klines`, `/dapi/v1/klines`) | spot, USDⓈ-M, COIN-M; **histórico completo** | Cada kline traz o volume de compra agressiva. Validado contra a soma das `aggTrades` com `isBuyerMaker = false` (igual ao último dígito). COIN-M: contratos × tamanho do contrato = USD |
| **Gravação em direto** (Bybit, OKX; lineares e spot) | desde que a app começou a seguir o instrumento | O lado agressor das transações está validado nestas exchanges. Cada minuto só conta se o canal esteve ligado **o minuto inteiro** (ver abaixo) |
| **Liquidações** (Binance, Bybit, OKX; só derivados) | gravadas em direto, cobertura **parcial** | Não existe histórico público. A Binance envia no máximo uma por segundo por símbolo; nunca apresentar como total de mercado |
| Restantes exchanges | — | Sem lado agressor validado → sem Delta/CVD (a interface diz porquê) |

### Regra de integridade da gravação
`src/flow/recorder.ts` grava um registo por minuto (`flow_minutes`):
- um minuto só é gravado como completo se o canal esteve em estado `live` durante **todo** o minuto; minutos sem negócios com o canal ligado valem zero (valor real); com o canal em baixo ficam por gravar → «—»;
- ao perder a ligação, só se fecham minutos anteriores ao último dado recebido (menos 5 s de tolerância);
- uma transação sem lado conhecido invalida o seu minuto; uma transação que chega depois de o minuto fechar marca-o como não fiável;
- a gravação só corre enquanto o painel (ou o MCP) estiver a pedir esse instrumento (45 s sem pedidos libertam as recolhas); retenção `CTL_FLOW_RETENTION_DAYS` (30 por omissão).
- vela em formação: só mostra valor se todos os minutos desde a abertura da vela estão completos (um Delta parcial seria enganador).

## Unidades das transações (medido contra o turnover das exchanges)
Comparação minuto a minuto do volume gravado com o publicado pela exchange (Bybit `turnover`, OKX `volCcyQuote`): Bybit perpétuo e spot e OKX spot coincidem **ao dólar** (diferença 0,000 %). Nos perpétuos/futuros da OKX o CCXT entrega as transações em **contratos** (BTC-USDT-SWAP: 0,01 BTC) — a app multiplica pelo tamanho do contrato (sem isso o valor dava 100×).

## Convenções das liquidações (medidas ao vivo)
Mesma descida de preço, mesmo segundo: Binance `S: SELL` (lado da ordem), OKX `side: sell, posSide: long` (lado da ordem) e Bybit `S: Buy` — na Bybit é o lado da **posição** (long liquidada). A app normaliza tudo para o **lado da ordem** (`sell` = long liquidado): a Bybit é invertida. OKX envia contratos (× tamanho do contrato do catálogo); inversos: USD = contratos × tamanho.

## Limites conhecidos
- Bybit/OKX: sem Delta histórico (as exchanges não o publicam); aparece a partir do momento em que a app começa a gravar.
- Contratos inversos da Bybit/OKX: ainda não validados → sem Delta.
- Janelas muito pequenas: com menos de 34 px por vela só se vê a cor (intensidade); os valores aparecem no cabeçalho ao passar o cursor.
- CVD é relativo à janela; não é um acumulado de sessão.
