# Design do terminal (UI)

Terminal de mercado escuro de alta densidade. Decisões (e porquê):

| Tema | Decisão |
|---|---|
| Estilo | Terminal "Swiss/Dark OLED": painéis separados por linhas de 1 px, sem cartões flutuantes, cantos de 6 px, sombras só em sobreposições (paleta, popover). Densidade alta (linhas de 19–28 px). |
| Tipografia | **Fira Sans** (interface) e **Fira Code** (todos os números, tabulares), servidas localmente (OFL-1.1, sem CDN). Números sempre com `tabular-nums` para as colunas não "dançarem". |
| Cor | Fundos `#05080e → #15203a`; acento **âmbar `#f5a524`** (marca, seleção, ação primária); compra `#26a69a`, venda `#ef5350` (valores recomendados para velas); texto com contraste ≥ 4,5:1. Tema claro completo (auto pelo sistema ou manual). |
| Daltonismo | Paleta alternativa azul/laranja (Definições). A direção nunca depende só da cor: triângulos ▲▼, sinais +/−, e opção de velas ocas. |
| Movimento | Só `transform`/`opacity`/cor; flash de 0,7 s ao mudar um preço; tudo desligado com `prefers-reduced-motion`. |
| Ícones | SVG de traço único (estilo Lucide, ISC), `aria-hidden` quando decorativos; sem emojis. |

## Estrutura
Topo (marca · separadores de exchange · pesquisa global `Ctrl K` · estado · tema · definições) → três colunas (mercados 24h · instrumento + gráfico · livro + separadores)
→ barra de estado (saúde de cada feed, latência, relógio UTC, MCP).

- **Mercados**: tabela 24h (último, variação, volume USD) ordenável, favoritos (★, locais), filtro, tipo Spot/Perp/Fut. Atualiza a cada 15 s.
- **Cabeçalho do instrumento**: preço grande com flash, variação 24h ao vivo, máx/mín/volume e, em derivados, mark, index, funding com contagem decrescente e open interest.
- **Gráfico**: timeframes da própria exchange (rápidos + "Mais"), legenda OHLC em sobreposição (com estado: em formação / fechada / confirmada), "Ir para agora", imagem PNG, modo gráfico.
- **Livro**: lista com barras acumuladas, spread e desequilíbrio, ou profundidade (SVG). **Separadores**: Negócios (lado agressor só onde validado), Derivados, Liquidações, Dados (cobertura e notas da exchange).
- **Recolher painéis**: botões nas extremidades da barra do gráfico (mercados à esquerda, livro à direita), atalhos `[` e `]`, e o modo gráfico (esconde ambos). A escolha fica guardada. O botão "escala automática" repõe o eixo de preços (que também se repõe sozinho ao mudar de ativo).
- **Paleta `Ctrl K` ou `/`**: pesquisa de ativos em todas as exchanges e ações (tema, timeframe, exchange, copiar comandos MCP, …).

## Responsivo e acessibilidade
- ≥ 1240 px: 3 colunas · < 1240 px: mercados em gaveta · < 900 px: coluna única com exchanges numa segunda linha.
- Navegação por teclado completa (separadores com setas, paleta com setas/Enter/Esc, foco visível, ligação de salto), papéis ARIA (`tablist`, `radiogroup`, `switch`, `combobox`, `dialog`), `aria-live` no estado.

## Código (web/src)
`main.ts` (arranque e seleção) · `chart.ts` · `panels.ts` (livro, negócios, derivados, liquidações, dados) · `markets.ts` · `chrome.ts` (cabeçalho, barra de estado, separadores) · `palette.ts` · `feed.ts` (WebSocket único com reconexão) · `state.ts` · `format.ts` · `icons.ts`. Estilos em `web/style.css` (tokens no topo).
