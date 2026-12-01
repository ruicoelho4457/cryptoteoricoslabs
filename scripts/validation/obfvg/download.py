"""Descarrega klines spot da Binance desde 2017-08-17: 1d, 1h e 1w. Campos: t, o, h, l, c, volume BASE.
Uso: SYMBOL=ETHUSDT python3 -I download.py <pasta destino> [intervalos...]   (por omissão: BTCUSDT; 1d 1w 1h)"""
import os, json, sys, time, urllib.request, urllib.error, datetime
OUT = sys.argv[1].rstrip('/') + '/'
SYM = os.environ.get('SYMBOL', 'BTCUSDT')
START = int(datetime.datetime(2017, 8, 17, tzinfo=datetime.timezone.utc).timestamp() * 1000)
# A 1.ª semana (segunda-feira 2017-08-14) é parcial (só há dados desde 08-17): o TradingView inclui-a, por isso o semanal começa aí.
START_BY = {'1w': int(datetime.datetime(2017, 8, 14, tzinfo=datetime.timezone.utc).timestamp() * 1000)}
STEP = {'1d': 86_400_000, '1h': 3_600_000, '1w': 7 * 86_400_000}
def get(url):
    for a in range(8):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'user-agent': 'Mozilla/5.0'}), timeout=30) as r: return json.loads(r.read())
        except urllib.error.HTTPError as e:
            if e.code == 418: raise SystemExit('418: banido temporariamente')
            time.sleep(min(60, 2 ** a))
        except Exception: time.sleep(min(60, 2 ** a))
    raise SystemExit('falhou')
for iv in (sys.argv[2:] or ['1d', '1w', '1h']):
    t = START_BY.get(iv, START); n = 0; now = int(time.time() * 1000)
    with open(OUT + f'binance_{SYM}_{iv}.csv', 'w') as f:
        f.write('t,o,h,l,c,v\n')
        while t < now:
            rows = get(f'https://api.binance.com/api/v3/klines?symbol={SYM}&interval={iv}&limit=1000&startTime={t}')
            if not rows: break
            for r in rows: f.write(f'{r[0]},{r[1]},{r[2]},{r[3]},{r[4]},{r[5]}\n')
            n += len(rows); t = rows[-1][0] + STEP[iv]
            time.sleep(0.2)
    print(iv, n, flush=True)
