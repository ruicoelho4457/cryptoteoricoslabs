# Política de segurança — Fase 1 (só dados públicos)

A Fase 1 **lê dados públicos de mercado**. Não existe, e não pode existir sem nova auditoria, qualquer funcionalidade
autenticada ou de negociação.

## Proibido
- Chaves API, segredos, passwords, tokens, chaves privadas ou carteiras (em código, ficheiros ou variáveis de ambiente).
- Contas autenticadas, saldos, posições, ordens (criar, editar, cancelar), levantamentos, transferências, depósitos,
  empréstimos, alavancagem/margem.
- Autorização de builder fees.
- Dependências comerciais ou serviços pagos/cloud obrigatórios.

## Como é imposto (não é só convenção)
1. **Fachada de leitura** (`src/connector/public-exchange.ts`): único ponto que toca no CCXT. Cria a instância **sem
   credenciais**, **recusa arrancar** se alguma credencial existir na instância, expõe apenas métodos públicos de dados de
   mercado e não devolve a instância CCXT.
2. **Auditoria automática** (`npm run audit:readonly`, também executada em `npm test`): falha se o código de `src/` ou
   `web/` mencionar símbolos de ordens/contas/fundos/credenciais (`createOrder`, `withdraw`, `fetchBalance`, `apiKey`,
   `secret`, …) ou se o `ccxt` for importado fora da fachada (`public-exchange.ts`) e da leitura estática de capacidades
   (`capabilities.ts`). Há um teste negativo que prova que a auditoria deteta violações.
3. **API local sem autenticação, por isso só local**: `CTL_HOST` só aceita `127.0.0.1`, `localhost` ou `::1`; pedidos com
   `Host` ou `Origin` que não sejam o endereço local são recusados em TODAS as rotas (API, ficheiros estáticos, `/mcp` e WebSocket; uma `Origin` ilegível como «null» também), tal como os pedidos que o browser marca `Sec-Fetch-Site: cross-site/same-site` (proteção contra *DNS rebinding* e contra páginas
   web de terceiros a ligarem-se ao servidor); só métodos GET; servidor de ficheiros estáticos confinado a `dist/web`.
4. A API não tem endpoints de escrita: nada na rede altera configuração (as recolhas persistentes configuram-se só por CLI local, `npm run collector`) nem dispara ações além de abrir subscrições de
   leitura (limitadas: 8 por cliente WebSocket, `CTL_MAX_COLLECTORS` no total).

## Regra para futuras alterações
Acrescentar qualquer funcionalidade de negociação ou autenticada exige: (1) rever e alterar esta política por decisão
explícita, (2) estender a fachada e a lista da auditoria de forma deliberada, (3) nova revisão de segurança. Um *pull
request* que apenas "faça passar" a auditoria apagando símbolos da lista deve ser recusado.

## Builder fees e identificadores de broker
A fachada define `options.builderFee = false` (configurável com `CTL_BUILDER_FEE`) **apenas nas exchanges cuja instância
CCXT declara essa opção** (verificado: Hyperliquid; Binance, Bybit, OKX e Bitget não a declaram). Isto **não equivale** a remover todos os
identificadores de broker/referral que o CCXT possa acrescentar a pedidos de **colocação de ordens** (por exemplo, etiquetas
de ordem). Como a Fase 1 nunca coloca ordens, esses identificadores nunca são enviados; a biblioteca não é modificada.

## Dados em disco
`data/ctl.db` (SQLite) contém apenas dados públicos de mercado e metadados de recolha. Está no `.gitignore`.


## MCP (Claude Code / Codex)
`POST /mcp` na mesma porta local. Defesas: Host local, Origin local se existir, só POST, corpo ≤ 1 MB, sem sessões. Nenhuma ferramenta de ordens/contas/fundos; só
`pin_collector`/`unpin_collector` alteram configuração (gravação local), e um teste garante que são as únicas. Os ficheiros exportados ficam na pasta de exportação com nomes gerados.
