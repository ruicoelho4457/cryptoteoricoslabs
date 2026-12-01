# Guia para testadores

## Instalar e arrancar
1. Instala o **Node 26** (26.9.0 ou superior da versão 26): <https://nodejs.org>. Confirma com `node -v`.
2. Descompacta o ZIP, abre um terminal na pasta `crypto-teoricos-labs` e corre:

```bash
npm install
```

```bash
npm run start
```

3. Abre <http://127.0.0.1:8788>. Para parar: `Ctrl+C` no terminal.

Precisa de Internet (dados públicos das exchanges). Se a porta 8788 estiver ocupada: `CTL_PORT=8790 npm run start`
(no Windows, define a variável `CTL_PORT` antes do comando). Se a tua rede ou país bloquear uma exchange, escolhe outra no topo.

## Regras
- **Não exponhas a porta à Internet** (túneis, reencaminhamento): a API não tem autenticação e é só para o teu computador.
- Os resultados são **simulações**: não são execução real, não são garantia de nada nem aconselhamento financeiro.
- No editor de scripts, cola só código em que confies. Corre isolado e sem rede, mas é código a correr no teu browser.

## O que vale a pena testar
1. **Instalação** no teu sistema (macOS está testado; Windows e Linux não).
2. **Gráfico:** mudar de exchange, mercado, ativo e timeframe; histórico antigo ao arrastar.
3. **Indicadores e estratégias:** ligar, mudar parâmetros, comparar com o TradingView.
4. **Simulação de carteira** (botão Estratégias): Spot, Futuros e Perpétuos, limites, custos, alavancagem, listas grandes de ativos.
5. **Editor de scripts** (`</>`): exemplos, os teus próprios scripts Pine, `request.security`, «Adicionar à app». Ver `docs/SCRIPTS.md`.

## Limites já conhecidos
- O Pine suportado é um subconjunto: sem `switch`, `type`, `method`, bibliotecas; tabelas, linhas e caixas não se desenham.
- Os `ta.*` mais recentes do editor (`dmi`, `kc`, `linreg`, pivots, `supertrend`, `percentrank`) ainda não foram comparados com exportações do TradingView.
- `request.security` usa a última vela já fechada do outro timeframe (não repinta).
- A liquidação na carteira verifica-se só ao fecho do dia; o funding é constante e introduzido à mão.

## Como reportar um problema
Indica: sistema operativo, versão do Node e browser; exchange, ativo e timeframe; passos para reproduzir; o que esperavas e o que
viste (captura de ecrã); mensagens do terminal ou da consola do browser; se for um script, o código ou a parte que falha.
