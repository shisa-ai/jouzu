export interface CodingProblem {
	id: string;
	split: "dev" | "held-out";
	task: string;
	files: Record<string, string>;
	checks: string[][];
	grade: string[];
	solution: Record<string, string>;
}

function python(code: string): string[] {
	return ["python3", "-I", "-B", "-c", `import sys\nsys.path.insert(0,'.')\n${code}`];
}

function moduleTree(source: string): Record<string, string> {
	return { "solution.py": source };
}

export const codingSmall: CodingProblem[] = [
	// Adapted from scripts/pi-path-utils.test.mjs (f5ce571a).
	{
		id: "exact-name",
		split: "dev",
		task: "Fix resolve(files, name, mode) for a dict of path strings to text. Return the exact existing key first. Only for read, if missing, try replacing every U+3000 with an ASCII space. For edit and preview never substitute. Return None on a miss. Do not change files.",
		files: moduleTree(`def resolve(files, name, mode):
    key = name.replace('\\u3000', ' ')
    return key if key in files else None
`),
		checks: [
			python(`from solution import resolve
assert resolve({'a b': 'x'}, 'a　b', 'read') == 'a b'
assert resolve({'a b': 'x'}, 'a　b', 'edit') is None`),
		],
		grade: python(`from solution import resolve
exact, other = 'd　x/a　b', 'd x/a b'
for mode in ('preview', 'edit', 'read'):
    files = {other: 'old', 'd　x/a b': 'partial'}
    assert resolve(files, exact, mode) == (other if mode == 'read' else None)
    files[exact] = ''
    assert resolve(files, exact, mode) == exact
    assert resolve(files, other, mode) == other
    assert resolve(files, 'd x/a\\tb', mode) is None
    assert resolve({exact: 'x'}, other, mode) is None
    assert files == {other: 'old', 'd　x/a b': 'partial', exact: ''}`),
		solution: moduleTree(`def resolve(files, name, mode):
    if name in files:
        return name
    fallback = name.replace('\\u3000', ' ')
    if mode == 'read' and fallback in files:
        return fallback
`),
	},
	{
		id: "busy-time",
		split: "dev",
		task: "Fix busy(spans) to count the integer ticks covered by at least one half-open (start, stop) pair. Ignore empty or reversed spans. Accept an unsorted, possibly single-use iterable. Do not mutate input or enumerate ticks: endpoints can differ by 10**12.",
		files: moduleTree(`def busy(spans):
    return sum(stop - start for start, stop in spans)
`),
		checks: [
			python(`from solution import busy
assert busy([]) == 0
assert busy([(1, 4), (3, 6)]) == 5`),
		],
		grade: python(`from solution import busy
from itertools import product
assert busy([(2, 3), (0, 8), (4, 7)]) == 8
for spans in product(list(product(range(-2, 3), repeat=2)), repeat=2):
    assert busy(iter(spans)) == len(set().union(*(range(a,b) for a,b in spans)))
items = [(9, 10**12), (-5, 9), (-7, -6)]
assert busy(items) == 10**12 + 6 and items[0][0] == 9
assert busy(iter([])) == 0`),
		solution: moduleTree(`def busy(spans):
    end = None
    total = 0
    for start, stop in sorted(spans):
        if stop <= start:
            continue
        if end is None or start > end:
            end = start
        total += max(0, stop - end)
        end = max(end, stop)
    return total
`),
	},
	// Adapted from packages/cli/test/model-picker-ranking.test.mjs (2062c5af).
	{
		id: "picker-order",
		split: "held-out",
		task: "Fix pick(labels, query). Return a list of matching original strings in input order, including duplicates. Normalize both sides with NFKC then casefold; strip outer whitespace from the normalized query. Its characters must occur in order as a subsequence of a single label. An empty query matches all. Leave labels unchanged.",
		files: moduleTree(`def pick(labels, query):
    return sorted(s for s in labels if query.lower() in s.lower())
`),
		checks: [
			python(`from solution import pick
assert pick(['Zoom', 'Amber', 'Am'], 'am') == ['Amber', 'Am']
assert pick(['Alpha'], 'ap') == ['Alpha']`),
		],
		grade: python(`from solution import pick
items = ['Zulu', 'z', 'Zulu', '', 'AB', 'ba']
assert pick(items, ' z ') == ['Zulu', 'z', 'Zulu']
assert pick(items, '  ') == items == ['Zulu', 'z', 'Zulu', '', 'AB', 'ba']
assert pick(items, 'aa') == []
assert pick(['Straße', 'ＳＳ', 's'], ' Ss ') == ['Straße', 'ＳＳ']
assert pick(['Office Pool', 'ofpl', 'pool office'], 'ＯＦＰＬ') == ['Office Pool', 'ofpl']
assert pick(['a b', 'ab', 'a   b'], 'a b') == ['a b', 'a   b']
assert pick(['cafe\\u0301', 'Cafe'], 'é') == ['cafe\\u0301']`),
		solution: moduleTree(`from unicodedata import normalize

def fold(text):
    return normalize('NFKC', text).casefold()

def pick(labels, query):
    wanted = fold(query).strip()
    matches = []
    for label in labels:
        chars = iter(fold(label))
        if all(c in chars for c in wanted):
            matches.append(label)
    return matches
`),
	},
	// Byte cursor cases adapted from packages/cli/test/subagent-trace.test.mjs (b38f304e).
	{
		id: "trace-page",
		split: "held-out",
		task: "Implement page(chunks, offset, limit) returning (list of strings, next byte offset). A one-pass iterator supplies bytes starting at offset. Consume up to limit LF-terminated UTF-8 records, including empty ones. Strip LF and one immediately preceding CR. Leave any unfinished suffix uncounted, even if invalid UTF-8. Raise UnicodeDecodeError for invalid consumed records. Never fetch another chunk or decode later records after reaching the nonnegative limit. Handle arbitrary splits in linear time.",
		files: moduleTree(`def page(chunks, offset, limit):
    data = b''.join(chunks)
    return data.decode().splitlines()[:limit], offset + len(data)
`),
		checks: [
			python(String.raw`from solution import page
assert page(iter([b'a\nb\n']), 4, 1) == (['a'], 6)
assert page(iter([b'ab', b'c\n']), 0, 2) == (['abc'], 4)`),
		],
		grade: python(String.raw`from solution import page
assert page(iter([b'foo']), 8, 1) == ([], 8)
prefix = '日🙂\r\n\na\rb\r\r\n'.encode()
for i in range(len(prefix)+1):
    parts = [prefix[:i], b'', prefix[i:], b'\xf0\x9f']
    assert page(iter(parts), 17, 4) == (['日🙂', '', 'a\rb\r'], 17+len(prefix))
assert page(iter([]), 11, 1) == ([], 11)
def guarded():
    yield b'ok\n\xff\n'
    raise AssertionError('read past limit')
stream = guarded()
assert page(stream, 7, 0) == ([], 7)
assert page(stream, 7, 1) == (['ok'], 10)
try:
    page(iter([b'\xff', b'\n']), 0, 1)
except UnicodeDecodeError:
    pass
else:
    raise AssertionError('accepted invalid record')
assert page(iter([b'x']*20000 + [b'\n']), 0, 1) == (['x'*20000], 20001)`),
		solution: moduleTree(String.raw`def page(chunks, offset, limit):
    rows = []
    if not limit:
        return rows, offset
    raw = bytearray()
    for chunk in chunks:
        for byte in chunk:
            if byte != 10:
                raw.append(byte)
                continue
            text = raw.decode('utf-8')
            offset += len(raw) + 1
            rows.append(text[:-1] if text.endswith('\r') else text)
            raw.clear()
            if len(rows) == limit:
                return rows, offset
    return rows, offset
`),
	},
	{
		id: "split-bill",
		split: "held-out",
		task: "Implement shares(total, weights) returning a list of integer amounts in input order. For nonnegative integer total, floor each exact proportional share, then give remaining units one each in descending fractional remainder order, breaking ties by earlier input position. Support arbitrary-size integers. Raise ValueError for an empty list, any negative weight or zero sum. Do not mutate the list of integer weights.",
		files: moduleTree(`def shares(total, weights):
    scale = sum(weights)
    return [total * w // scale for w in weights]
`),
		checks: [
			python(`from solution import shares
assert shares(5, [1, 2]) == [2, 3]
assert shares(1, [1, 1]) == [1, 0]`),
		],
		grade: python(`from solution import shares
from fractions import Fraction
from itertools import product
assert shares(1, [10**50, 10**50+1]) == [0, 1]
for ws in product(range(4), repeat=3):
    if not sum(ws): continue
    for n in (0, 1, 5, 11, 10**35+1):
        weights = list(ws)
        result = shares(n, weights)
        assert isinstance(result, list) and len(result) == 3 and tuple(weights) == ws
        assert all(type(x) is int for x in result) and sum(result) == n
        quotas = [Fraction(n*w, sum(ws)) for w in ws]
        for i, q in enumerate(quotas):
            assert abs(result[i]-q) < 1
            if result[i] > q:
                for j, r in enumerate(quotas):
                    if result[j] < r: assert (q%1, -i) > (r%1, -j)
assert shares(7, [5]) == [7]
assert shares(3, [1]*5) == [1,1,1,0,0]
for bad in ([], [0,0], [5,-1]):
    try: shares(0, bad)
    except ValueError: continue
    raise AssertionError(bad)`),
		solution: moduleTree(`def shares(total, weights):
    scale = sum(weights)
    if scale == 0 or min(weights) < 0:
        raise ValueError('invalid weights')
    result = [total * w // scale for w in weights]
    fractions = [total * w % scale for w in weights]
    order = sorted(range(len(weights)), key=fractions.__getitem__, reverse=True)
    for i in order[:total - sum(result)]:
        result[i] += 1
    return result
`),
	},
	{
		id: "cycle-members",
		split: "held-out",
		task: "Fix cycles(graph) to return a sorted list of exactly the string keys lying on directed cycles, including self-loops. Each value is a list of outgoing neighbors. Missing keys are sinks. Handle duplicate edges, disconnected graphs and chains of 1500 nodes without changing the input.",
		files: moduleTree(`def cycles(graph):
    return sorted(k for k in graph if graph[k])
`),
		checks: [
			python(`from solution import cycles
assert cycles({'x':['a'], 'b':['a'], 'a':['b']}) == ['a','b']`),
		],
		grade: python(`from solution import cycles
from copy import deepcopy
assert cycles({'x':['x']}) == ['x']
assert cycles({}) == []
for mask in range(512):
    nodes = 'cab'
    edges = {(u,v) for i,u in enumerate(nodes) for j,v in enumerate(nodes) if mask >> (3*i+j) & 1}
    graph = {u:[v for v in nodes if (u,v) in edges] for u in nodes}
    before = deepcopy(graph)
    for k in nodes:
        edges |= {(u,v) for u in nodes for v in nodes if (u,k) in edges and (k,v) in edges}
    assert cycles(graph) == sorted(u for u in nodes if (u,u) in edges)
    assert graph == before
chain = {str(i):[str(i+1)] for i in range(1500)}
chain['1499'] += ['1498','1498']
assert cycles(chain) == ['1498','1499']`),
		solution: moduleTree(`def cycles(graph):
    result = []
    for start in sorted(graph):
        seen = set()
        stack = list(graph[start])
        while stack:
            node = stack.pop()
            if node == start:
                result.append(start)
                break
            if node not in seen:
                seen.add(node)
                stack.extend(graph.get(node, ()))
    return result
`),
	},
	{
		id: "expiry-cache",
		split: "held-out",
		task: "Simulate a cache in replay(capacity, events). Events have nondecreasing integer times: (time, key) reads or (time, key, value, ttl) writes. Return a list of read values, None for misses. Before each event expire entries whose write time plus integer ttl is <= time. A write replaces the key; nonpositive ttl deletes it. Successful reads and writes mark most recently used without extending expiry on reads. Evict least recently used when over nonnegative capacity. Keys and values are strings, possibly empty.",
		files: moduleTree(`def replay(capacity, events):
    cache = {}
    results = []
    for now, key, *args in events:
        if args:
            cache[key] = args[0]
        else:
            results.append(cache.get(key))
    return results
`),
		checks: [
			python(`from solution import replay
assert replay(1, [(0,'a','A',8),(1,'b','B',3),(1,'a'),(2,'b'),(5,'b')]) == [None,'B',None]`),
		],
		grade: python(`from solution import replay
assert replay(1, [(0,'a','A',2),(1,'a'),(2,'a')]) == ['A',None]
assert replay(0, [(0,'a','A',9),(0,'a')]) == [None]
base = [(1,'a','',6),(1,'b','B',2)]
reads = [(3,'a'),(3,'b'),(3,'c')]
assert replay(2, base + [(3,'c','C',8)] + reads) == ['',None,'C']
assert replay(2, base + [(1,'b','new',7),(2,'a'),(2,'c','C',7)] + reads) == ['','',None,'C']
assert replay(2, base + [(2,'b','new',7),(3,'b'),(9,'b')]) == ['new',None]
assert replay(2, base + [(1,'b','B',8),(1,'a','A',9),(1,'c','C',7)] + reads) == ['A',None,'C']
for ttl in (-1, 0):
    assert replay(2, base + [(1,'c','x',ttl),(1,'a'),(1,'b','X',ttl),(1,'b')]) == ['',None]
assert replay(1, [(0,''), (0,'','',1),(0,'')]) == [None,'']`),
		solution: moduleTree(`def replay(capacity, events):
    cache = {}
    results = []
    for now, key, *args in events:
        for k, (_, deadline) in list(cache.items()):
            if deadline <= now:
                del cache[k]
        old = cache.pop(key, None)
        if args:
            value, ttl = args
            if ttl > 0:
                cache[key] = (value, now + ttl)
        else:
            results.append(old[0] if old else None)
            if old:
                cache[key] = old
        if len(cache) > capacity:
            del cache[next(iter(cache))]
    return results
`),
	},
	{
		id: "shift-plan",
		split: "held-out",
		task: "Implement plan(shifts) for up to 500 unsorted integer triples (start, end, pay), start < end. Return the list of original zero-based indices of nonoverlapping shifts in chronological order. Touching endpoints are allowed. Maximize total pay (empty plan allowed), then minimize shift count, then choose the lexicographically smallest chronological index list. Pay may be negative. Leave input unchanged.",
		files: moduleTree(`def plan(shifts):
    chosen = []
    for i, (start, end, pay) in enumerate(shifts):
        if not chosen or start >= shifts[chosen[-1]][1]:
            chosen.append(i)
    return chosen
`),
		checks: [
			python(`from solution import plan
assert plan([(0,4,5),(2,4,4),(0,2,3)]) == [2,1]`),
		],
		grade: python(`from solution import plan
from random import Random
rng = Random(44)
assert plan([(0,3,4),(0,1,2),(1,5,5),(3,5,3)]) == [0,3]
assert plan([(0,2,5),(2,4,5),(0,4,10)]) == [2]
assert plan([]) == []
assert plan([(0,1,0),(1,3,-1)]) == []
for _ in range(64):
    shifts = [(s,s+rng.randint(1,4),rng.randint(-1,5)) for s in rng.choices(range(-3,6), k=8)]
    before = shifts.copy()
    options = []
    for mask in range(256):
        seq = sorted((i for i in range(8) if mask>>i & 1), key=shifts.__getitem__)
        if all(shifts[a][1] <= shifts[b][0] for a,b in zip(seq,seq[1:])):
            options.append((-sum(shifts[i][2] for i in seq), len(seq), seq))
    assert plan(shifts) == min(options)[2] and shifts == before
assert plan([(i,i+1,1) for i in reversed(range(500))]) == list(reversed(range(500)))`),
		solution: moduleTree(`from bisect import bisect_right

def plan(shifts):
    ends = []
    best = [(0, [])]
    def rank(option):
        pay, plan = option
        return (-pay, len(plan), plan)
    for i, (start, end, pay) in sorted(enumerate(shifts), key=lambda item: item[1][1]):
        value, prefix = best[bisect_right(ends, start)]
        take = (value + pay, prefix + [i])
        best.append(min(best[-1], take, key=rank))
        ends.append(end)
    return best[-1][1]
`),
	},
];
