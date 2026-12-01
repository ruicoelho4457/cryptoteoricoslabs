"""Gera `src/indicators/obfvg/params-spec.ts` a partir dos `input.*` do Pine (rótulos, grupos, limites e opções originais).
Uso: python3 -I gen_params.py <ficheiro.pine> <saída.ts>. Só entram os parâmetros que o motor (ObFvgParams) ou o desenho usam."""
import re, sys, json
src = open(sys.argv[1]).read()
COMPUTE = set(re.findall(r"^\s{2}([a-zA-Z0-9]+)(?:\??):", open('src/indicators/obfvg/params.ts').read().split('export const OBFVG_DEFAULTS')[0], re.M))
COMPUTE |= set(re.findall(r"([a-zA-Z0-9]+): (?:number|boolean|string)", open('src/indicators/obfvg/params.ts').read().split('export const OBFVG_DEFAULTS')[0]))
VIEW = {'history': 'enum', 'cleanMode': 'bool', 'plotOB': 'bool', 'plotFVG': 'bool', 'plotRJB': 'bool', 'plotBOS': 'bool', 'showLevels': 'bool', 'levelBars': 'int', 'showSigLabel': 'bool', 'xMarksOn': 'bool', 'xPanelOn': 'bool', 'showPanel': 'bool', 'showLegend': 'bool'}
def split_args(s):
    out, depth, cur, q = [], 0, '', None
    for ch in s:
        if q:
            cur += ch
            if ch == q: q = None
            continue
        if ch in '\'"': q = ch; cur += ch; continue
        if ch in '([': depth += 1
        if ch in ')]': depth -= 1
        if ch == ',' and depth == 0: out.append(cur.strip()); cur = ''
        else: cur += ch
    if cur.strip(): out.append(cur.strip())
    return out
def lit(v):
    v = v.strip()
    if v in ('true', 'false'): return v == 'true'
    m = re.match(r"^['\"](.*)['\"]$", v)
    if m: return m.group(1)
    try: return int(v) if re.match(r'^-?\d+$', v) else float(v)
    except: return None
specs = []
for m in re.finditer(r"^(\w+)\s*=\s*input\.(int|float|bool|string)\((.*)\)(?:\s*(?:and not cleanMode|/ 100\.0|\* syminfo\.mintick))?\s*$", src, re.M):
    name, kind, body = m.group(1), m.group(2), m.group(3)
    if name not in COMPUTE and name not in VIEW: continue
    args = split_args(body); pos = [a for a in args if not re.match(r'^\w+\s*=', a) or a.startswith(("'", '"'))]
    kw = {a.split('=', 1)[0].strip(): a.split('=', 1)[1].strip() for a in args if re.match(r'^\w+\s*=', a)}
    d = lit(args[0]); title = lit(args[1]) if len(args) > 1 and not re.match(r'^\w+\s*=', args[1]) else lit(kw.get('title', "''"))
    spec = {'key': name, 'label': title or name, 'type': {'int': 'int', 'float': 'float', 'bool': 'bool', 'string': 'enum'}[kind], 'default': d, 'view': name in VIEW}
    g = lit(kw.get('group', "''")); 
    if g: spec['group'] = re.sub(r'^[◆◈◉\s]+', '', g)
    if kind in ('int', 'float'):
        nums = [a for a in args[2:] if not re.match(r'^\w+\s*=', a)]
        mn = lit(kw['minval']) if 'minval' in kw else (lit(nums[0]) if len(nums) > 0 else None)
        mx = lit(kw['maxval']) if 'maxval' in kw else (lit(nums[1]) if len(nums) > 1 else None)
        if mn is not None: spec['min'] = mn
        if mx is not None: spec['max'] = mx
        if 'step' in kw: spec['step'] = lit(kw['step'])
    if kind == 'string':
        mo = re.search(r"options\s*=\s*\[(.*?)\]", body)
        if not mo: continue
        spec['options'] = [{'value': o, 'label': o} for o in [lit(x) for x in split_args(mo.group(1))]]
    specs.append(spec)
# Parâmetros cujo `input` não tem o mesmo nome no Pine ou é de outro tipo (tempo, timeframe, valor em % / ticks).
specs += [
    {'key': 'htfManual', 'label': 'Manual', 'type': 'enum', 'default': '240', 'view': False, 'group': 'FILTROS DE ENTRADA', 'options': [{'value': v, 'label': v} for v in ['15', '30', '60', '240', 'D', 'W', 'M']]},
    {'key': 'simFrom', 'label': 'Simular desde', 'type': 'date', 'default': 1735689600000, 'view': False, 'group': 'SIMULAÇÃO'},
    {'key': 'xFrom', 'label': 'Data inicial da simulação', 'type': 'date', 'default': 1735689600000, 'view': False, 'group': 'SAÍDAS CONSOLIDADAS'},
    {'key': 'xFeePct', 'label': 'Comissão em cada lado (%)', 'type': 'float', 'default': 0.20, 'min': 0, 'max': 10, 'step': 0.01, 'view': False, 'group': 'SAÍDAS CONSOLIDADAS'},
    {'key': 'xSlipTicks', 'label': 'Slippage em ticks por execução', 'type': 'int', 'default': 1, 'min': 0, 'max': 100, 'view': False, 'group': 'SAÍDAS CONSOLIDADAS'},
]
specs.append({'key': 'history', 'label': 'Histórico para estatísticas (velas)', 'type': 'enum', 'default': '5000', 'view': True, 'group': 'ESTATÍSTICA', 'options': [{'value': v, 'label': ('máximo disponível' if v == 'max' else v)} for v in ['1000', '5000', '20000', 'max']]})
missing = sorted((COMPUTE | set(VIEW)) - {s['key'] for s in specs})
print('parâmetros gerados:', len(specs), '| sem input no Pine:', missing, file=sys.stderr)
open(sys.argv[2], 'w').write("/* GERADO por scripts/validation/obfvg/gen_params.py a partir dos `input.*` do Pine v14.7.4-R. Não editar à mão. */\nimport type { ParamSpec } from '../types.ts';\n\nexport interface ObFvgSpec extends ParamSpec { view: boolean }\nexport const OBFVG_SPECS: readonly ObFvgSpec[] = " + json.dumps(specs, ensure_ascii=False, indent=1) + ';\n')
