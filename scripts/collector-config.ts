// Gestão das recolhas persistentes (retomadas no arranque do servidor). Só escreve configuração local na base de dados.
//   npm run collector -- list
//   npm run collector -- add trades binance:spot:BTC/USDT [--persist]
//   npm run collector -- add candles binance:swap:BTC/USDT:USDT 1m
//   npm run collector -- remove <id>
import { collectorId } from '../src/market-data-service.ts';
import { loadConfig } from '../src/config.ts';
import { parseInstrumentKey } from '../src/contracts/index.ts';
import { MarketStore } from '../src/store/market-store.ts';

const [cmd, kind, key, tf] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const persist = process.argv.includes('--persist');
const store = new MarketStore(loadConfig().dbPath);
try {
  if (cmd === 'list') {
    for (const r of store.listCollectorConfigs()) console.log(`${r.id}  persist=${r.persist}  enabled=${r.enabled}`);
  } else if (cmd === 'add' && (kind === 'trades' || kind === 'candles') && key && parseInstrumentKey(key)) {
    if (kind === 'candles' && !tf) throw new Error('timeframe obrigatório para velas');
    const id = collectorId(kind, key, tf);
    store.saveCollectorConfig({ id, kind, instrument: key, timeframe: kind === 'candles' ? tf! : null, enabled: true, persist, createdAt: Date.now() });
    console.log(`adicionada: ${id} (persist=${persist}). Reinicia o servidor para a ativar.`);
  } else if (cmd === 'remove' && kind) {
    console.log(store.deleteCollectorConfig(kind) ? 'removida' : 'não encontrada');
  } else {
    console.error('uso: collector list | add <trades|candles> <instrumento> [timeframe] [--persist] | remove <id>');
    process.exitCode = 2;
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  store.close();
}
