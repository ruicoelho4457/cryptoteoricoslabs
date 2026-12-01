# Plataforma — estado

Estado (2026-11-08): app local de dados públicos de mercado (só leitura) com gráfico de velas, indicadores, livro de ordens, negócios, derivados, liquidações e o **painel de fluxo** sob o gráfico (Volume · CVD · Delta · Liq Δ, ver `docs/ORDER_FLOW.md`); a mesma informação sai pela API e pelo MCP (`docs/MCP.md`).

**Eliminado a pedido do utilizador (2026-11-08):** a página Order flow (footprint, DOM ladder, monitor) e a página Risco — ver `docs/AUDITORIA.md` (Auditoria 9). Não voltar a propor sinais de direção nem estas páginas.

## Regras de desenho (a manter)
Números em Fira Code tabulares; cor nunca é o único sinal (+/−, ▲▼); alvos ≥ 24 px (web); foco visível e navegação por teclado; `prefers-reduced-motion`; canvas para zonas densas (60 fps, sem DOM por célula); um único WebSocket; valores exatos ou «—», nunca estimados. Sistema visual em `docs/DESIGN.md`.
