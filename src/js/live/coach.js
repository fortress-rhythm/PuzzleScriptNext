// Helps with the course's exercises. The panel knows what an exercise should do (the checks
// in exercises.js), so when a check fails this tries small changes to the student's own rules
// until more checks pass, and then says where to look and why, not what the answer is.
//
//   LiveCoach.look(source, { compile, FastEngine, exercises }) -> null or
//   { id, kind: 'line' | 'missing', line, about, hints: [first, stronger], before, after, afterKind, all, why, sure, begun, work }
//
// kind 'line': hints[0] says where and why, hints[1] is stronger, before and after are the line
//   as it is and as it could be. Show each only when asked for. all: with that change every check passes.
//   after is null unless all. afterKind 'line': after is what the line could be. 'advice': it is a few words
//   that go after "What to try:". why: the kind of change, or 'where' when it only knows where to look.
// kind 'missing': the rule isn't there yet. line, before and after are null.
// about: { name, map, keys, expect }: the check it talks about.
// null: nothing to say (not an exercise, all done, doesn't compile, or not sure).
// LiveCoach.steps(source, options) is the same as a generator that stops for breath after every few tries.
//
// Work is counted in versions tried, never timed. The new rules it tries out are plain shapes that fit
// any game. They only show that a rule is missing, and are never given away. No answers are in here.
'use strict';
var LiveCoach = (function () {
	const SECTIONS = /^(tags|objects|legend|sounds|collisionlayers|mappings|rules|winconditions|levels)$/i;
	const MODS = new Set(['>', '<', '^', 'v', 'up', 'down', 'left', 'right', 'moving', 'stationary', 'parallel', 'perpendicular', 'no', 'random', 'randomdir', 'action', 'horizontal', 'vertical', 'orthogonal']);
	const COMMANDS = /^(cancel|checkpoint|restart|win|again|undo|nosave|quit|sfx\d+)$/i;
	const WAYS = ['up', 'down', 'left', 'right', 'horizontal', 'vertical'];
	const GOES = new Set(['>', '<', '^', 'v', 'up', 'down', 'left', 'right', 'moving', 'parallel', 'perpendicular', 'horizontal', 'vertical', 'orthogonal', 'randomdir']);
	const KEYS = { U: 0, L: 1, D: 2, R: 3, X: 4, T: -1 };
	// Exercises that hand out broken rules to mend. In the others the rules that come with it are fine.
	const TO_MEND = new Set(['08', '11']);
	const GIVEN = 2.2;                   // how unlikely it is that a line that came with the exercise is wrong
	const MOST = 620;                    // versions tried, about three milliseconds each; games with many rules count double or more
	// The COLLISIONLAYERS each exercise comes with (tools/live/coach/check.js --layers says when these are out of date).
	const LAYERS = {
		'01': ['background', 'target', 'player,wall,crate'],
		'02': ['background', 'target', 'player,wall,crate'],
		'03': ['background', 'target', 'player,wall,crate,barrel'],
		'04': ['background', 'eastonly,northonly,goal', 'player,wall'],
		'05': ['background', 'target,hole', 'player,wall,crate'],
		'06': ['background', 'pedestal,coin', 'player,wall,gem'],
		'07': ['background', 'key,goal', 'player,wall,door', 'haskey'],
		'08': ['background', 'gateopen', 'player,wall,gateshut'],
		'09': ['background', 'target', 'player,wall,crate,magnet'],
		'10': ['background', 'player,wall,boulder'],
		'11': ['background', 'portala,portalb', 'player,wall'],
		'12': ['background', 'water,bridge,coin,exit', 'player,wall,crate']
	};
	const low = s => String(s).toLowerCase();

	// ---- reading ----
	// Every line as lead + code + tail, where lead and tail are blanks and notes.
	function readLines(source) {
		const raw = source.replace(/\r\n?/g, '\n').split('\n'), out = [];
		let depth = 0, section = '';
		for (const text of raw) {
			let a = -1, b = -1, broken = false, inNote = false;
			for (let i = 0; i < text.length; i++) {
				const c = text[i];
				if (c === '(') { depth++; inNote = true; } else if (c === ')' && depth) { depth--; } else if (!depth && c === '/' && text[i + 1] === '/') break;
				else if (!depth && !/\s/.test(c)) { if (a < 0) a = i; else if (inNote && b >= 0) broken = true; b = i; inNote = false; }
			}
			const code = a < 0 ? '' : text.slice(a, b + 1), l = { text, code, lead: a < 0 ? '' : text.slice(0, a), tail: a < 0 ? '' : text.slice(b + 1), section, broken };
			if (SECTIONS.test(code)) { section = low(code); l.section = ''; l.head = section; } else if (/^=+$/.test(code)) l.code = '';
			out.push(l);
		}
		return out;
	}
	function readRule(code) {
		const at = code.indexOf('->');
		if (at < 0) return null;
		const side = (s, left) => {
			const o = { pre: [], cells: [], post: [] }, first = s.indexOf('['), last = s.lastIndexOf(']');
			if (first < 0) { if (left || s.includes(']')) return null; o.post = s.trim().split(/\s+/).filter(Boolean); return o; }
			if (last < first) return null;
			o.pre = s.slice(0, first).trim().split(/\s+/).filter(Boolean); o.post = s.slice(last + 1).trim().split(/\s+/).filter(Boolean);
			for (const part of s.slice(first + 1, last).split(/\]\s*\[/)) {
				if (/[[\]]/.test(part)) return null;
				o.cells.push(part.split('|').map(c => {
					const w = c.trim().split(/\s+/).filter(Boolean), atoms = [];
					if (w.length === 1 && w[0] === '...') return null;
					for (let i = 0; i < w.length; i++) { if (MODS.has(low(w[i])) && i + 1 < w.length) { atoms.push({ m: low(w[i]), n: w[i + 1] }); i++; } else atoms.push({ m: '', n: w[i] }); }
					return atoms;
				}));
			}
			return o;
		};
		const L = side(code.slice(0, at), true), R = side(code.slice(at + 2), false);
		if (!L || !R || L.post.length || R.pre.length || R.post.some(c => !COMMANDS.test(c))) return null;
		return { prefix: L.pre.map(low), L: L.cells, R: R.cells, cmds: R.post };
	}
	const writeCell = c => c === null ? ' ... ' : ' ' + c.map(a => (a.m ? a.m + ' ' : '') + a.n + ' ').join('');
	const writeSide = s => s.map(p => '[' + p.map(writeCell).join('|') + ']').join(' ');
	const writeRule = r => [r.prefix.join(' '), writeSide(r.L), '->', writeSide(r.R), r.cmds.join(' ')].filter(Boolean).join(' ');
	const copy = r => ({ prefix: r.prefix.slice(), L: r.L.map(p => p.map(c => c && c.map(a => ({ m: a.m, n: a.n })))), R: r.R.map(p => p.map(c => c && c.map(a => ({ m: a.m, n: a.n })))), cmds: r.cmds.slice() });

	// ---- trying a version ----
	function bench(drill, o) {
		const maps = [], at = [], seen = new Map(), F = o.FastEngine.F;
		// All boards the same size, so that a version is only made ready for one. The maps have walls all round, so what is outside doesn't matter.
		const wide = Math.max(...drill.cases.map(c => c.map[0].length)), high = Math.max(...drill.cases.map(c => c.map.length));
		const full = m => { const l = m.map(r => r + '.'.repeat(wide - r.length)); while (l.length < high) l.push('.'.repeat(wide)); return l.join('\n'); };
		for (const c of drill.cases) { const e = Array.isArray(c.expect); at.push([maps.length, e ? maps.length + 1 : -1]); maps.push(full(c.map)); if (e) maps.push(full(c.expect)); }
		// Only one tiny level is compiled with the game. The boards are filled in here, which is much quicker.
		const levels = '\nLEVELS\n\n.\n', n = wide * high, maps2 = maps.map(m => m.split('\n'));
		const fill = state => {
			const S = state.STRIDE_OBJ, cells = {}, ground = state.layerMasks[state.backgroundlayer].data;
			return maps2.map(m => { const out = new Int32Array(n * S); for (let x = 0; x < wide; x++) for (let y = 0; y < high; y++) {
				const g = m[y][x], c = cells[g] || (cells[g] = (() => { const ids = state.glyphDict[g] || state.glyphDict[low(g)], d = new Int32Array(S); if (!ids) return d; for (const id of ids) if (id >= 0) d[id >> 5] |= 1 << (id & 31); if (!d.some((v, i) => v & ground[i])) d[state.backgroundid >> 5] |= 1 << (state.backgroundid & 31); return d; })());
				for (let k = 0; k < S; k++) out[(x * high + y) * S + k] = c[k];
			} return out; });
		};
		const b = { tried: 0, state: null };
		b.run = lines => {
			let text = '';
			for (const l of lines) { if (l.head === 'levels') break; if (l.head || l.code) text += l.code + '\n'; else if (l.section === 'objects' || l.section === '') text += '\n'; }
			if (seen.has(text)) return seen.get(text);
			b.tried++;
			const first = b.tried === 1;
			let r = null;
			const c = o.compile(text + levels);
			if (!c.errors.length && c.state && maps2.every(m => m.every(r => [...r].every(g => c.state.glyphDict[g] || c.state.glyphDict[low(g)])))) {
				let program = null;
				try { program = o.FastEngine.compile(c.state); } catch (e) { program = null; }
				if (program && !program.unsupported) { program.backend = 'js'; b.state = b.state || c.state; if (!first) b.tried += Math.floor(c.state.rules.reduce((a, g) => a + g.length, 0) / 40); r = play(c.state, program, first); }
			}
			seen.set(text, r);
			return r;
		};
		function play(state, program, first) {
			const S = state.STRIDE_OBJ, filled = fill(state), board = program.board(wide, high), shown = new Int32Array(S), pass = [], miss = [], ends = [];
			for (const k in state.glyphDict) if (k.length === 1) for (const id of state.glyphDict[k]) if (id >= 0) shown[id >> 5] |= 1 << (id & 31);
			let stuck = false;
			drill.cases.forEach((c, i) => {
				if (stuck) return;
				const l = filled[at[i][0]];
				let won = false, crash = false;
				if (board.setRandom) { let s = 7; board.setRandom(() => { s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0; return (s >>> 0) / 4294967296; }); }
				board.load(l);
				for (const k of c.keys || '') if (k in KEYS) { const fl = board.move(KEYS[k]); if (fl & F.WIN) won = true; if (fl & F.CRASH) crash = true; if (fl & F.LOOPED && !first) { stuck = true; b.tried += 4; return; } if (fl & F.RESTART) board.load(l); }
				const now = board.objects, n = wide * high * S;
				let bad = 0, hash = won ? 1 : 2;
				for (let k = 0; k < n; k++) hash = Math.imul(hash ^ (now[k] & shown[k % S]), 0x01000193) + (hash >>> 13) | 0;
				if (c.expect === 'win') bad = won ? 0 : 1; else if (c.expect === 'no win') bad = won ? 1 : 0;
				else { const want = filled[at[i][1]]; for (let k = 0; k < n; k++) if ((now[k] ^ want[k]) & shown[k % S]) bad++; }
				pass.push(!bad && !crash); miss.push(crash ? 9 : bad); ends.push(hash);
			});
			if (stuck) return null;          // rules that go round and round are no help, and slow
			return { pass, miss, ends, passed: pass.filter(Boolean).length };
		}
		return b;
	}

	// ---- the small changes ----
	// Each: { line, cost, what: how to talk about it, set: [[line, code or null]], add: [line, code] }
	function changes(lines, w, only) {
		const out = [], rules = [], R = w.names;
		lines.forEach((l, i) => { if (l.section === 'rules' && l.code && !l.broken) { const r = readRule(l.code); if (r) rules.push([i, r]); } });
		const mentioned = new Set(); for (const [, r] of rules) for (const c of r.L.concat(r.R).flat()) if (c) for (const a of c) mentioned.add(low(a.n));
		for (const [i, r] of rules) {
			if (only !== undefined && only !== i) continue;
			const idle = !r.cmds.length && writeSide(r.L) === writeSide(r.R);
			const put = (cost, what, f) => { const q = copy(r); if (f(q) === false) return; const code = writeRule(q), off = !idle && !q.cmds.length && writeSide(q.L) === writeSide(q.R); if (code !== writeRule(r)) out.push({ line: i, cost: cost + (off ? 0.9 : 0) + (w.given.has(i) ? GIVEN : 0), off, what: Object.assign({ rule: r }, what), set: [[i, code]] }); };
			// late, directions, commands
			const late = r.prefix.includes('late'), way = r.prefix.find(p => WAYS.includes(p));
			const anyMove = r.L.concat(r.R).flat().some(c => c && c.some(a => GOES.has(a.m) || a.m === 'action'));
			if (late) put(anyMove ? 0.9 : 1.6, { t: 'late-' }, q => { q.prefix = q.prefix.filter(p => p !== 'late'); });
			else if (!anyMove) put(0.8, { t: 'late+' }, q => { q.prefix.unshift('late'); });
			else put(1.7, { t: 'late+', still: true }, q => { q.prefix.unshift('late'); for (const c of q.L.concat(q.R).flat()) if (c) for (const a of c) if (GOES.has(a.m)) a.m = ''; });
			for (const d of [''].concat(WAYS)) if (d !== (way || '')) put(way ? 1 : 1.3, { t: 'way', from: way || '', to: d }, q => { q.prefix = q.prefix.filter(p => !WAYS.includes(p)); if (d) q.prefix.push(d); });
			for (const c of ['again', 'cancel', 'win']) if (r.cmds.some(x => low(x) === c)) put(1.2, { t: 'cmd-', cmd: c }, q => { q.cmds = q.cmds.filter(x => low(x) !== c); }); else put(c === 'again' ? 1.2 : 2.2, { t: 'cmd+', cmd: c }, q => { q.cmds.push(c); });
			const signs = r.L.concat(r.R).flat().filter(Boolean).flat().filter(a => a.m === '>' || a.m === '<');
			if (signs.length > 1) put(1, { t: 'turn', name: signs[0].n }, q => { for (const c of q.L.concat(q.R).flat()) if (c) for (const a of c) a.m = a.m === '>' ? '<' : a.m === '<' ? '>' : a.m; });
			// the atoms
			const each = (side, f) => r[side].forEach((p, pi) => p.forEach((c, ci) => { if (c) c.forEach((a, ai) => f(a, pi, ci, ai, c)); }));
			for (const side of ['L', 'R']) each(side, (a, pi, ci, ai, cell) => {
				const spot = q => q[side][pi][ci], base = { side, name: a.n, from: a.m, pi, ci };
				const twin = side === 'L' ? r.R[pi] && r.R[pi][ci] && r.R[pi][ci].find(b => low(b.n) === low(a.n)) : r.L[pi] && r.L[pi][ci] && r.L[pi][ci].find(b => low(b.n) === low(a.n));
				const set = side === 'L' ? [['', 1.1], ['>', 1], ['<', 1], ['stationary', 1.3], ['no', 1.5], ['^', 1.9], ['v', 1.9], ['moving', 1.7], ['action', 1.4], ['up', 1.8], ['down', 1.8], ['left', 1.8], ['right', 1.8]] : [['', 0.9], ['>', 0.9], ['<', 1], ['^', 1.8], ['v', 1.8], ['up', 1.6], ['down', 1.5], ['left', 1.7], ['right', 1.7], ['stationary', 1.7]];
				for (const [m, cost] of set) if (m !== a.m) {
					put(cost, Object.assign({ t: 'move', to: m }, base), q => { spot(q)[ai].m = m; });
					// the same on both sides
					if (side === 'L' && twin && twin.m === a.m && m !== 'no') put(cost + 0.3, Object.assign({ t: 'move', to: m, both: true }, base), q => { spot(q)[ai].m = m; q.R[pi][ci].find(b => low(b.n) === low(a.n)).m = m; });
				}
				for (const n of R) if (low(n) !== low(a.n) && !cell.some(b => low(b.n) === low(n))) {
					const group = w.props.has(low(n)) || w.props.has(low(a.n)), cost = (group ? 1.2 : 1.6) + (mentioned.has(low(n)) ? 0 : 0.4);
					put(cost, Object.assign({ t: 'name', to: n }, base), q => { spot(q)[ai].n = n; });
					if (side === 'L' && twin) put(cost + 0.1, Object.assign({ t: 'name', to: n, both: true }, base), q => { spot(q)[ai].n = n; q.R[pi][ci].find(b => low(b.n) === low(a.n)).n = n; });
				}
				put(side === 'R' ? 1.2 : 1.6, Object.assign({ t: 'atom-' }, base), q => { spot(q).splice(ai, 1); });
				if (side === 'L' && twin) put(1.8, Object.assign({ t: 'atom-', both: true }, base), q => { spot(q).splice(ai, 1); const c = q.R[pi][ci]; c.splice(c.findIndex(b => low(b.n) === low(a.n)), 1); });
			});
			for (const side of ['L', 'R']) r[side].forEach((p, pi) => p.forEach((c, ci) => {
				if (!c) return;
				for (const n of R) if (!c.some(a => low(a.n) === low(n))) {
					const back = side === 'R' && r.L.flat().some(x => x && x.some(a => low(a.n) === low(n) && a.m !== 'no')), own = side === 'R' && r.L[pi] && r.L[pi][ci] && r.L[pi][ci].some(a => low(a.n) === low(n) && a.m !== 'no');
					const cost = side === 'R' ? own ? 0.8 : back ? 1.1 : 1.7 : 1.8;
					put(cost, { t: 'atom+', side, name: n, m: '', pi, ci, own }, q => { q[side][pi][ci].push({ m: '', n }); });
					if (side === 'R') put(cost + 0.3, { t: 'atom+', side, name: n, m: '>', pi, ci, own }, q => { q.R[pi][ci].push({ m: '>', n }); });
					else {
						put(1.4, { t: 'atom+', side, name: n, m: 'no', pi, ci }, q => { q.L[pi][ci].push({ m: 'no', n }); });
						if (r.R[pi] && r.R[pi][ci]) { put(1.9, { t: 'atom+', side, name: n, m: '', pi, ci, both: true }, q => { q.L[pi][ci].push({ m: '', n }); q.R[pi][ci].push({ m: '', n }); }); put(2.1, { t: 'atom+', side, name: n, m: '>', pi, ci, both: true }, q => { q.L[pi][ci].push({ m: '>', n }); q.R[pi][ci].push({ m: '>', n }); }); }
					}
				}
			}));
			// a thing in the wrong square on the right side
			each('R', (a, pi, ci, ai) => r.R.forEach((p, pj) => p.forEach((c, cj) => { if (c && (pj !== pi || cj !== ci) && !c.some(b => low(b.n) === low(a.n))) put(1.2, { t: 'place', name: a.n, side: 'R' }, q => { const [x] = q.R[pi][ci].splice(ai, 1); q.R[pj][cj].push(x); }); })));
			if (late && !anyMove) each('R', (a, pi, ci, ai) => { for (const m of ['>', '<']) put(1.5, { t: 'late-', name: a.n }, q => { q.prefix = q.prefix.filter(p => p !== 'late'); q.R[pi][ci][ai].m = m; }); });
			// the cells
			const same = r.L.length === r.R.length && r.L.every((p, k) => p.length === r.R[k].length);
			if (same) r.L.forEach((p, pi) => {
				if (p.length > 1 && !p.includes(null)) for (let k = 1; k < p.length; k++) put(p.some(c => c.some(a => GOES.has(a.m))) ? 4 : 1.2, { t: 'dots+' }, q => { q.L[pi].splice(k, 0, null); q.R[pi].splice(k, 0, null); });
				if (p.includes(null)) put(1.3, { t: 'dots-' }, q => { const k = p.indexOf(null); q.L[pi].splice(k, 1); q.R[pi].splice(k, 1); });
				if (p.length === 2 && !p.includes(null)) { put(1.3, { t: 'flip', side: 'R' }, q => { q.R[pi].reverse(); }); put(late ? 1.1 : 1.4, { t: 'join' }, q => { q.L[pi] = [q.L[pi].flat()]; q.R[pi] = [q.R[pi].flat()]; }); }
				if (p.length === 1 && p[0] && p[0].length > 1 && r.R[pi][0]) for (let k = 1; k < p[0].length; k++) put(1.6, { t: 'split' }, q => { const names = new Set(p[0].slice(0, k).map(a => low(a.n))), c = q.R[pi][0]; q.L[pi] = [q.L[pi][0].slice(0, k), q.L[pi][0].slice(k)]; q.R[pi] = [c.filter(a => names.has(low(a.n))), c.filter(a => !names.has(low(a.n)))]; });
				for (const n of w.things) { put(2, { t: 'cell+', name: n, m: 'no' }, q => { q.L[pi].push([{ m: 'no', n }]); q.R[pi].push([]); }); }
				put(1.9, { t: 'cell+', name: '', m: '' }, q => { q.L[pi].push([]); q.R[pi].push([]); });
				if (p.length > 2) for (const k of [0, p.length - 1]) put(1.9, { t: 'cell-' }, q => { q.L[pi].splice(k, 1); q.R[pi].splice(k, 1); });
			});
			if (same && r.L.length === 2) { put(1.2, { t: 'beside' }, q => { q.L = [q.L.flat()]; q.R = [q.R.flat()]; }); for (const f of [0, 1]) put(1.4, { t: 'beside' }, q => { q.L = [q.L[f].concat([null], q.L[1 - f])]; q.R = [q.R[f].concat([null], q.R[1 - f])]; }); put(1.4, { t: 'beside' }, q => { q.L = [q.L[1].concat(q.L[0])]; q.R = [q.R[1].concat(q.R[0])]; }); }
			if (same && r.L.length === 1 && r.L[0].length === 2 && !r.L[0].includes(null)) put(r.L[0].some(c => c.some(a => GOES.has(a.m))) ? 4 : 1.5, { t: 'apart' }, q => { q.L = q.L[0].map(c => [c]); q.R = q.R[0].map(c => [c]); });
			if (r.R.length) put(1.5, { t: 'sides' }, q => { const l = q.L; q.L = q.R; q.R = l; });
			// other places among the rules
			for (const [j] of rules) if (j !== i) { if (j > i && j === (rules.find(x => x[0] > i) || [])[0]) out.push({ line: i, cost: 1.1, what: { t: 'order', rule: r, other: j }, swap: [i, j] }); else if (Math.abs(rules.findIndex(x => x[0] === i) - rules.findIndex(x => x[0] === j)) > 1 && i < j) out.push({ line: i, cost: 1.5, what: { t: 'order', rule: r, other: j }, swap: [i, j] }); }
			if (rules.length > 1) out.push({ line: i, cost: 1.7 + (w.given.has(i) ? GIVEN : 0), what: { t: 'drop', rule: r }, set: [[i, null]] });
			if (rules.some(([j, x]) => j < i && !/^\+/.test(lines[j].code) && x)) put(1.9, { t: 'plus' }, q => { q.prefix.unshift('+'); });
		}
		if (only !== undefined && lines[only].section === 'rules') return out;
		// win conditions
		lines.forEach((l, i) => {
			if (only !== undefined && only !== i || l.broken || !l.code) return;
			const g = w.given.has(i) ? GIVEN : 0, words = l.code.split(/\s+/);
			if (l.section === 'winconditions') {
				const [q, a, , b] = words, put = (cost, t, more, code) => { if (low(code) !== low(l.code)) out.push({ line: i, cost: cost + g, what: Object.assign({ t, win: l.code }, more), set: [[i, code]] }); };
				for (const x of ['All', 'Some', 'No']) if (low(q) !== low(x)) put(0.9, 'win-word', { to: x }, [x].concat(words.slice(1)).join(' '));
				if (b) { put(1, 'win-swap', {}, [q, b, 'on', a].join(' ')); put(1.4, 'win-on-', {}, [q, a].join(' ')); for (const x of ['All', 'Some', 'No']) if (low(q) !== low(x)) put(1.5, 'win-swap', {}, [x, b, 'on', a].join(' ')); }
				for (const n of R) { if (low(n) !== low(a || '')) put(1.4, 'win-name', { name: a }, [q, n].concat(words.slice(2)).join(' ')); if (b && low(n) !== low(b)) put(1.4, 'win-name', { name: b }, [q, a, 'on', n].join(' ')); if (!b && a && low(n) !== low(a)) { put(1.3, 'win-on+', {}, [q, a, 'on', n].join(' ')); put(1.6, 'win-on+', {}, ['All', a, 'on', n].join(' ')); } }
				if (lines.filter(x => x.section === 'winconditions' && x.code).length > 1) out.push({ line: i, cost: 1.6 + g, what: { t: 'win-', win: l.code }, set: [[i, null]] });
			} else if (l.section === 'collisionlayers') {
				const names = l.code.split(/[\s,]+/).filter(Boolean);
				if (names.length > 1) for (const n of names) for (const up of [true, false]) out.push({ line: i, cost: 1.3 + g, what: { t: 'layer', name: n, names }, set: [[i, names.filter(x => x !== n).join(', ')]], add: [up ? i : i + 1, n, 'collisionlayers'] });
				for (const [j, m] of lines.entries()) if (j !== i && m.section === 'collisionlayers' && m.code && names.length > 1 && !/^background$/i.test(m.code) && !m.broken) for (const n of names) out.push({ line: i, cost: 1.6 + g, what: { t: 'layer', name: n, names }, set: [[i, names.filter(x => x !== n).join(', ')], [j, m.code + ', ' + n]] });
				if (names.length === 1 && !/^background$/i.test(l.code)) for (const [j, m] of lines.entries()) if (j !== i && m.section === 'collisionlayers' && m.code && !/^background$/i.test(m.code) && !m.broken) out.push({ line: i, cost: 1.4 + g, what: { t: 'layer-in', name: l.code }, set: [[i, null], [j, m.code + ', ' + l.code]] });
			} else if (l.section === 'legend') {
				const m = /^(\S{2,})\s*=\s*(.+)$/.exec(l.code);
				if (!m) return;
				// a list used as "no Solid" is of things in the way: the player and walls can be in it. In a list of things to push they'd be odd
				const blocks = rules.some(([, r]) => r.L.flat().some(c => c && c.some(a => a.m === 'no' && low(a.n) === low(m[1]))));
				const names = m[2].split(/\s+(?:and|or)\s+/i), word = / and /i.test(m[2]) ? ' and ' : ' or ';
				const put = (cost, t, more, list, by) => out.push({ line: i, cost: cost + g, what: Object.assign({ t, group: m[1] }, more), set: [[i, m[1] + ' = ' + list.join(by || word)]] });
				for (const n of w.things) if (!names.some(x => low(x) === low(n))) put(/^(wall|target|goal|exit|player)$/i.test(n) && !blocks ? 2.2 : 1.2, 'group+', { name: n }, names.concat(n));
				if (names.length > 1) { for (const n of names) put(2, 'group-', { name: n }, names.filter(x => x !== n)); put(1.2, 'group-word', { by: word.trim() }, names, word === ' or ' ? ' and ' : ' or '); }
			}
		});
		return out;
	}
	function apply(lines, e) {
		const l = lines.slice(), line = (old, code) => Object.assign({}, old, { code, text: old.lead + code + old.tail });
		if (e.swap) { const [i, j] = e.swap, a = l[i], b = l[j]; l[i] = b; l[j] = a; return l; }
		for (const [i, code] of e.set || []) l[i] = code === null ? { text: '', code: '', lead: '', tail: '', section: l[i].section } : line(l[i], code);
		if (e.add) l.splice(e.add[0], 0, { text: e.add[1], code: e.add[1], lead: '', tail: '', section: e.add[2] });
		return l;
	}
	// Plain rules that would suit any game: does having one more help?
	function newRules(w) {
		const out = [], P = w.player, T = w.things.filter(n => low(n) !== low(P));
		const add = (n, code) => out.push({ names: n, code });
		for (const x of T) {
			add([x], `[ > ${P} | ${x} ] -> [ ${P} | ${x} ]`); add([x], `[ > ${P} | ${x} ] -> [ > ${P} | > ${x} ]`); add([x], `[ < ${P} | ${x} ] -> [ < ${P} | < ${x} ]`);
			add([x], `late [ ${P} ${x} ] -> [ ${P} ]`); add([x], `[ > ${P} ${x} ] -> [ > ${P} > ${x} ]`); add([x], `[ > ${P} | ${x} | ${x} ] -> [ ${P} | ${x} | ${x} ]`);
			for (const y of T.concat(w.groups)) add([x], `[ > ${x} | ${y} ] -> [ > ${x} | > ${y} ]`);
			for (const y of T) if (y !== x) {
				if (x < y) add([x, y], `late [ ${x} ${y} ] -> [ ]`);
				add([x, y], `[ > ${P} | ${x} ] -> [ > ${P} ${y} | ]`); add([x, y], `[ > ${P} ${y} | ${x} ] -> [ > ${P} | ]`); add([x, y], `[ > ${x} | ${y} ] -> [ ${x} | ${y} ]`); add([x, y], `[ ${x} | ... | ${y} ] -> [ ${x} | ... | < ${y} ]`);
				add([x, y], `late [ ${P} ${x} ] -> [ ${P} ${y} ]`);
				for (const z of T) if (z !== x && z !== y && x < y) add([x, y, z], `late [ ${x} ${y} ] -> [ ${z} ]`);
			}
			add([x], `down [ stationary ${x} | no ${w.wall || P} no ${P} no ${x} ] -> [ > ${x} | ] again`);
		}
		return out.slice(0, 220);
	}

	// ---- saying it ----
	const list = l => l.length < 2 ? l.join('') : l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1];
	const the = n => 'the ' + n;
	const RULE_WAYS = { up: 'upwards', down: 'downwards', left: 'to the left', right: 'to the right', horizontal: 'left and right', vertical: 'up and down' };
	const ARROWS = '> means "the way this part of the rule points", so towards the next square. < means the other way, back from it.';
	function words(e, at) {
		const k = e.what, r = k.rule, n = 'Look at line ' + at + ': ';
		const moved = r ? [...new Set(r.R.flat().filter(Boolean).flat().filter(a => GOES.has(a.m)).map(a => a.n))] : [];
		const others = moved.filter(x => low(x) !== low(k.name || '')).map(the);
		if (e.off || e.idle) return [n + 'what would happen without this rule?', 'This rule makes something happen that shouldn\'t. Follow the key presses of the check that fails through your rules, from the top.'];
		switch (k.t) {
			case 'given': return [n + 'this line came with the exercise, and now it is different.', 'Compare it with the exercise as it was at the start. It was right as it was.'];
			case 'left': return [n + 'this rule makes a ' + k.name + ', but no rule says what happens to ' + the(k.name) + ' after that.', 'Something you make to remember a thing for a moment has to turn into something else again. Which rule does that, and where should it stand?'];
			case 'undo': return [n + 'this rule undoes what the rule on line ' + (k.other + 1) + ' has just done.', 'Both rules run in the same turn, from top to bottom, so the second one starts from what the first one left. The second rule needs a way to tell what was already there from what has only just changed.'];
			case 'late+': return [n + 'this rule looks at the board before anything has moved.', 'Rules normally run before the move happens, when things only plan to go somewhere. If this rule is about where things have ended up, one word at the start makes it wait until after the move.'];
			case 'late-': return [n + 'this rule runs after everything has moved.', 'By the time a late rule runs, the moves are over: it can\'t see who is moving, or stop or start a move. Does this rule need to come before the move instead?'];
			case 'way': return k.from ? [n + 'this rule only works ' + RULE_WAYS[k.from] + '. Is that what this exercise asks for?', k.to ? 'The word at the start picks the directions the rule works in. "' + k.from + '" is not the right one here.' : 'The word "' + k.from + '" at the start keeps the rule from working in the other directions.'] : [n + 'this rule works in all four directions. Should it?', 'A rule is tried in every direction unless a word at the start (up, down, left, right, horizontal, vertical) says otherwise. Which directions should this one be for?'];
			case 'cmd+': return k.cmd === 'again' ? [n + 'this rule happens once for each key press, and then it stops.', 'Something here has to go on by itself after the key press. There is a word you can put at the end of a rule to ask for another turn.'] : k.cmd === 'cancel' ? [n + 'when this rule applies, the move still goes ahead.', 'This looks like a move that should not happen at all. A rule can call off the whole turn with one word after the ->.'] : [n + 'nothing here ends the level.', 'Check what should happen when this rule applies.'];
			case 'cmd-': return [n + 'think about the word "' + k.cmd + '" at the end.', k.cmd === 'again' ? '"again" asks for another turn straight away, without a key press. That makes this happen more often than it should.' : k.cmd === 'cancel' ? '"cancel" calls off the whole turn, so everything else that should happen is lost too.' : 'Should "' + k.cmd + '" really happen every time this rule applies?'];
			case 'move':
				if (k.side === 'R') {
					if (!k.to || k.to === 'stationary') return [n + 'this rule makes ' + the(k.name) + ' move. Should it?', 'On the right side, a sign in front of ' + k.name + ' gives it a movement. Look at what should happen to ' + the(k.name) + ' in the check that fails.'];
					if (!k.from || k.from === 'stationary') return [n + (others.length ? 'this rule moves ' + list(others) + ', but not ' + the(k.name) + '.' : 'after this rule, ' + the(k.name) + ' doesn\'t move.'), 'On the right side, only things with a sign or a direction in front of them move. ' + k.name + ' has none.'];
					return [n + the(k.name).replace(/^t/, 'T') + ' goes the wrong way.', ARROWS + ' Look at the sign in front of ' + k.name + ' on the right side.'];
				}
				if (k.from === 'no' || k.to === 'no') return [n + 'check which things have to be there for this rule, and which must not be.', 'On the left side, look at ' + k.name + '. "no" in front of a thing means the rule only works where that thing is not.'];
				if (!k.to) return [n + 'this rule only works when ' + the(k.name) + (k.from === 'stationary' ? ' stands still.' : k.from === 'action' ? ' presses the action key.' : ' moves a certain way.'), 'On the left side, the word or sign in front of ' + k.name + ' narrows down when this rule works. In the check that fails, is ' + the(k.name) + ' doing that?'];
				if (!k.from) return [n + (k.to === 'stationary' ? 'this rule also works when ' + the(k.name) + ' is already moving.' : k.to === 'action' ? 'this rule works on every turn, whichever key is pressed.' : 'this rule works whatever ' + the(k.name) + ' is doing.'), 'On the left side, ' + k.name + ' has nothing in front of it, so the rule doesn\'t ask ' + (k.to === 'stationary' ? 'for it to be standing still.' : k.to === 'action' ? 'for a certain key.' : 'whether, or which way, it is moving.')];
				return [n + 'on the left side, check which way ' + the(k.name) + ' has to be going for this rule.', GOES.has(k.to) && GOES.has(k.from) ? ARROWS + ' In the check that fails, which way does ' + the(k.name) + ' go, seen from the thing next to it?' : 'The word in front of ' + k.name + ' says when the rule works. Compare it with what ' + the(k.name) + ' does in the check that fails.'];
			case 'name': return [n + 'is ' + k.name + ' the right thing on the ' + (k.side === 'L' ? 'left' : 'right') + ' side?', 'Say the rule aloud, reading ' + k.name + ' where it stands. ' + 'Which thing does the exercise talk about there?'];
			case 'atom-': return k.side === 'R' ? [n + 'after this rule there is still a ' + k.name + '. Should there be?', 'What stands on the right side is what is left afterwards. ' + k.name + ' is in a square there where it shouldn\'t be.'] : [n + 'this rule only works where there is ' + (k.from === 'no' ? 'no ' : 'a ') + k.name + '.', 'The left side asks for more than it should. Look at "' + (k.from ? k.from + ' ' : '') + k.name + '".'];
			case 'atom+': return k.side === 'R' ? k.own ? [n + 'what happens to ' + the(k.name) + ' in this rule?', k.name + ' is on the left side but not in the same square on the right, so the rule removes it.'] : [n + 'something is missing from the right side of this rule.', 'The right side has to show everything that should be there afterwards. Check ' + the(k.name) + '.'] : [n + 'this rule works in places where it shouldn\'t.', k.m === 'no' ? 'The left side doesn\'t say what must not be there. Think about ' + the(k.name) + '.' : 'The left side doesn\'t ask for everything that has to be there. Think about ' + the(k.name) + '.'];
			case 'turn': return [n + 'check which way things are going in this rule.', ARROWS + ' In the check that fails, does ' + the(k.name) + ' go towards the thing next to it, or away from it?'];
			case 'place': return [n + 'is ' + the(k.name) + ' in the right place after this rule?', 'The squares on the right side are the same squares as on the left. Check in which one of them ' + the(k.name) + ' ends up.'];
			case 'dots+': return [n + 'this rule only works when the things are right next to each other.', '| means "in the next square". There is another sign for "any number of squares further along".'];
			case 'dots-': return [n + 'this rule works at any distance.', 'The three dots stand for any number of squares. Should this also work from far away?'];
			case 'flip': return [n + 'compare the squares on the left side with those on the right.', 'The first square on the left becomes the first square on the right, the second becomes the second. Here things change places.'];
			case 'join': return [n + 'this rule is about things in two squares, side by side.', 'The | puts things in squares next to each other. Are they next to each other here, or in the same square?'];
			case 'split': return [n + 'this rule is about things that are in the same square.', 'Without a | between them, things are in one square together. Are they here, or are they next to each other?'];
			case 'cell+': return [n + 'this rule doesn\'t look far enough.', 'The rule sees only the squares it names. The square after the last one matters too' + (k.name ? ': think about ' + the(k.name) + '.' : '.')];
			case 'cell-': return [n + 'this rule asks for more squares than it should.', 'Each | adds a square that has to be there. Count the squares the rule really needs.'];
			case 'beside': return [n + 'the two parts of this rule can be anywhere on the board.', 'Each pair of [ ] is matched on its own, near or far. How do you say that two things are next to each other?'];
			case 'apart': return [n + 'this rule only works when the things are next to each other.', 'Things in one pair of [ ] with a | between them have to be neighbours. Should this work from anywhere?'];
			case 'sides': return [n + 'this rule seems to be back to front.', 'Before the -> is what the rule looks for, after it is what that turns into.'];
			case 'order': return [n + 'think about the order of this rule and the one on line ' + (k.other + 1) + '.', 'Rules run from top to bottom, and each one sees what the ones above it have done. Here the first of the two changes what the second one sees.'];
			case 'drop': return [n + 'what would happen without this rule?', 'This rule works against the others. Follow one key press through all your rules, from the top.'];
			case 'plus': return [n + 'this rule undoes, or does over again, what the rule above it did.', 'Rules run from top to bottom, and each one sees what the ones above it have done. Two rules can also be made to run as one group, so that they are tried together.'];
			case 'win-word': return [n + 'read this win condition aloud. When is it true?', 'Some means at least one, All means every one, No means none are left. Which one does the exercise ask for?'];
			case 'win-swap': return [n + 'check the order of the two things in this win condition.', '"All A on B" asks that every A has a B. It doesn\'t mind a B without an A.'];
			case 'win-name': return [n + 'is ' + k.name + ' the right thing in this win condition?', 'Compare it with what the exercise says has to be done to win.'];
			case 'win-on+': return [n + 'this win condition doesn\'t say where things have to be.', 'A win condition can also ask for one thing to be on another.'];
			case 'win-on-': return [n + 'this win condition asks for more than it should.', 'Does it matter here where the thing is?'];
			case 'win-': return [n + 'is this win condition needed?', 'All the win conditions have to be true at the same moment. This one gets in the way.'];
			case 'layer': return [n + 'think about which of these things can be in the same square.', 'Things on one line of COLLISIONLAYERS can never share a square. ' + k.name + ' has to share one with another thing on this line.'];
			case 'layer-in': return [n + 'should ' + the(k.name) + ' be able to share a square with everything else?', 'On a line of its own, ' + k.name + ' never bumps into anything. Things that should block each other go on the same line.'];
			case 'group+': return [n + 'is anything missing from ' + k.group + '?', 'Rules that say ' + k.group + ' only work for the things in this list. Check it against the exercise.'];
			case 'group-': return [n + 'does everything in this list belong to ' + k.group + '?', 'Rules that say ' + k.group + ' work for everything in this list. One of them shouldn\'t be there.'];
			case 'group-word': return [n + 'think about the word "' + k.by + '" here.', '"A or B" is a name for either of them. "A and B" is both of them together in one square.'];
		}
		return [n + 'something in this line isn\'t right yet.', 'Follow one key press through this line, step by step.'];
	}

	// ---- looking ----
	// the words the game has, and which lines came with the exercise
	function known(lines, drill, state) {
		const spelled = new Map(), given = new Set(), start = new Set(drill.start.split('\n'));
		for (const l of lines) for (const x of l.code.split(/[\s,=|[\]]+/)) if (x && !spelled.has(low(x))) spelled.set(low(x), x);
		const name = x => spelled.get(low(x)) || x, things = Object.keys(state.objects).filter(x => low(x) !== 'background').map(name), props = new Map();
		for (const k in state.propertiesDict || {}) if (k.length > 1 && !state.objects[k]) props.set(low(k), state.propertiesDict[k].map(low));
		const squash = s => low(s).replace(/\s+/g, '');
		let begun = false;
		lines.forEach((l, i) => { if (!l.code || l.head) return; if (l.section === 'rules' || l.section === 'winconditions') { const s = start.has((l.section === 'rules' ? 'r' : 'w') + squash(l.code)); if (!s) begun = true; if (s && !TO_MEND.has(drill.id)) given.add(i); } });
		const asGiven = LAYERS[drill.id] || [];
		lines.forEach((l, i) => { if (l.section === 'collisionlayers' && l.code && asGiven.includes(squash(l.code))) given.add(i); });
		if (lines.filter(l => l.code && (l.section === 'rules' || l.section === 'winconditions')).length < drill.start.split('\n').filter(Boolean).length) begun = true;
		const w = { groups: [...props.keys()].filter(k => k !== 'player').map(name).slice(0, 3), names: things.concat([...props.keys()].filter(k => !(k === 'player' && things.some(t => low(t) === k))).map(name)), things, props, given, player: name('player'), wall: things.find(t => low(t) === 'wall') };
		return { w, name, start, asGiven, squash, begun };
	}
	const FAMILY = { move: 'arrow', turn: 'arrow', name: 'name', 'atom+': 'name', 'atom-': 'name', way: 'way', 'late+': 'late', 'late-': 'late', order: 'order', drop: 'drop', given: 'given', layer: 'list', 'layer-in': 'list' };
	const family = e => e.off || e.idle ? 'drop' : FAMILY[e.what.t] || (/^win/.test(e.what.t) ? 'win' : /^group/.test(e.what.t) ? 'list' : /^cmd/.test(e.what.t) ? 'cmd' : 'shape');
	// asks for less than before: that makes checks pass for the wrong reason more often than the other changes do
	const looser = e => { const k = e.what; return k.side === 'L' && (k.t === 'atom-' || k.t === 'move' && (!k.to || k.to === 'moving') && !!k.from) || k.t === 'cell-' || k.t === 'apart' || k.t === 'win-' || k.t === 'win-on-'; };
	// Is what words() says of the line true whatever the right change turns out to be?
	const plain = e => { const k = e.what; return !e.off && !e.idle && (['way', 'late+', 'late-', 'dots+', 'dots-', 'join', 'split', 'beside', 'apart'].includes(k.t) || k.t === 'move' && (k.side === 'R' ? !k.from || k.from === 'stationary' || !k.to : k.from !== 'no' && k.to !== 'no' && (!k.to || !k.from)) || k.t === 'atom-' || k.t === 'atom+' && k.side === 'R' && !!k.own); };
	// Rules for one direction each: the same rule turned a quarter at a time.
	const ROUND = [['up', 'right', 'down', 'left'], ['>', 'v', '<', '^']], turnWord = (m, by) => { for (const c of ROUND) if (c.includes(m)) return c[(c.indexOf(m) + by) % 4]; return m; };
	const turnRule = (r, by) => { const q = copy(r), abs = q.prefix.concat(q.L.concat(q.R).flat().filter(Boolean).flat().map(a => a.m)).some(m => ROUND[0].includes(m)), f = m => abs && !ROUND[0].includes(m) ? m : turnWord(m, by); q.prefix = q.prefix.map(f); for (const c of q.L.concat(q.R).flat()) if (c) for (const a of c) a.m = f(a.m); return q; };
	// Boards that no check has, made of the same things
	function anyBoards(drill) {
		let seed = 5; const rnd = n => { seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0; return ((seed ^ (seed >>> 13)) >>> 0) % n; };
		const signs = [...new Set(drill.cases.map(c => c.map.join('')).join(''))].filter(g => !/[#.PQ]/.test(g)), keys = [...new Set(drill.cases.map(c => c.keys || '').join(''))].filter(k => /[ULDRX]/.test(k)), out = [];
		for (let n = 0; n < 40; n++) {
			const rows = [0, 1, 2, 3].map(() => [0, 1, 2, 3, 4].map(() => { const x = rnd(20); return x < 11 ? '.' : x < 13 ? '#' : signs[rnd(signs.length)]; }));
			rows[rnd(4)][rnd(5)] = 'P';
			out.push({ name: '', map: ['#######'].concat(rows.map(r => '#' + r.join('') + '#'), '#######'), keys: [0, 1, 2].map(() => keys[rnd(keys.length)]).join(''), expect: 'win' });
		}
		return out;
	}
	function* steps(source, options) {
		const o = options || {}, X = o.exercises || (typeof LiveExercises !== 'undefined' ? LiveExercises : null), it = X && X.find(source), drill = it && Object.assign({}, it, { cases: it.cases.concat(it.extra || []) });
		if (!drill || drill.cases.some(c => /[^ULDRXT ]/i.test(c.keys || ''))) return null;
		const lines = readLines(source), b = bench(drill, o), base = b.run(lines), most = o.most || MOST, total = drill.cases.length;
		if (!base || base.passed === total) return null;
		const state = b.state, { w, name, start, asGiven, squash, begun } = known(lines, drill, state), { things, props, given } = w;
		// lines that came with the exercise and were changed: how about putting them back?
		const back = [];
		if (!TO_MEND.has(drill.id)) {
			const spaced = t => { let x = t.slice(1); if (t[0] === 'w') { const m = /^(all|some|no|any)(.+)$/.exec(x); if (!m) return null; for (const a of things) { const g = low(a); if (m[2] === g) return cap(m[1]) + ' ' + a; for (const c of things) if (m[2] === g + 'on' + low(c)) return cap(m[1]) + ' ' + a + ' on ' + c; } return null; } const r = readRule(x.replace(/([<>])(?=[a-z])/g, '$1 ')); if (!r) return null; for (const c of r.L.concat(r.R).flat()) if (c) for (const a of c) a.n = name(a.n); return writeRule(r); };
			const cap = x => x[0].toUpperCase() + x.slice(1), has = new Set(lines.map(l => (l.section === 'rules' ? 'r' : l.section === 'winconditions' ? 'w' : '-') + squash(l.code)));
			for (const t of start) { if (!t || has.has(t)) continue; const code = spaced(t), sec = t[0] === 'r' ? 'rules' : 'winconditions'; if (code) lines.forEach((l, i) => { if (l.section === sec && l.code && !given.has(i) && !l.broken) back.push({ line: i, cost: 0.2 + (sec === 'rules' ? 0.6 : 0), what: { t: 'given' }, set: [[i, code]] }); }); }
			for (const t of asGiven) if (!lines.some(l => l.section === 'collisionlayers' && squash(l.code) === t)) lines.forEach((l, i) => { if (l.section === 'collisionlayers' && l.code && !given.has(i) && !l.broken) back.push({ line: i, cost: 0.6, what: { t: 'given' }, set: [[i, t.split(',').map(name).join(', ')]] }); });
		}
		const failing = base.pass.map((p, i) => p ? -1 : i).filter(i => i >= 0);

		// which things no rule (or win condition) speaks of yet
		const spoken = new Set(), wins = new Set();
		for (const l of lines) if (l.section === 'rules' || l.section === 'winconditions') for (const x of l.code.split(/[\s|[\]]+/)) { const k = low(x); for (const y of [k].concat(props.get(k) || [])) (l.section === 'rules' ? spoken : wins).add(y); }
		const cast = i => { const c = drill.cases[i], s = new Set(); for (const row of c.map.concat(Array.isArray(c.expect) ? c.expect : [])) for (const g of row) for (const id of state.glyphDict[g] || state.glyphDict[low(g)] || []) if (id >= 0) s.add(low(state.idDict[id])); return s; };
		const unsaid = i => { const win = !Array.isArray(drill.cases[i].expect); return [...cast(i)].filter(x => !['background', 'wall', 'player'].includes(x) && !spoken.has(x) && !(win && wins.has(x)) && !(!win && ['target', 'goal', 'exit'].includes(x))); };

		const pause = 6;
		let n = 0;
		const tryOut = (from, e) => { const l = apply(from, e), r = b.run(l); if (!r) return null; const gain = [], loss = []; r.pass.forEach((p, i) => { if (p && !base.pass[i]) gain.push(i); else if (!p && base.pass[i]) loss.push(i); }); return { e, l, r, gain, loss, all: r.passed === total, cost: e.cost, off: r.miss.reduce((a, x) => a + Math.min(x, 6), 0) }; };
		const first = back.concat(changes(lines, w)).sort((x, y) => x.cost - y.cost), one = [];
		let cap = Infinity;
		for (const e of first) {
			if (b.tried >= most * 0.7 || e.cost > cap) break;
			const t = tryOut(lines, e);
			if (++n % pause === 0) yield;
			if (!t) continue;
			one.push(t);
			if (t.all && cap === Infinity) cap = e.cost + 0.9;
		}
		// what each line is good for: the same game without it
		const without = new Map(), gone = i => { if (!without.has(i)) without.set(i, lines[i].section === 'rules' ? b.run(apply(lines, { set: [[i, null]] })) : null); return without.get(i); };
		const needed = i => { const g = i >= 0 && gone(i); return !!g && g.pass.some((p, k) => !p && base.pass[k]); };
		const mask = code => low(code).replace(/[a-z_]\w*/g, x => MODS.has(x) || x === 'late' || COMMANDS.test(x) ? x : '?').replace(/\s+/g, ' ').trim(), own = lines.map((l, i) => l.section === 'rules' && l.code && !l.head ? { i, code: squash(l.code), like: mask(l.code) } : null).filter(Boolean);
		for (const t of one) {
			if (!t.gain.length || t.loss.length || t.e.swap || lines[t.e.line].section !== 'rules' || t.e.what.t === 'drop' || t.e.what.t === 'given') continue;
			const code = t.e.set && t.e.set[0][1], i = t.e.line, was = own.find(x => x.i === i), g = gone(i);
			// a rule that now never does anything is no rule: the same as leaving it out
			if (g && !t.e.off && g.ends.every((h, k) => h === t.r.ends[k])) { t.e.idle = true; t.cost += 0.9; }
			if (!code || !was) continue;
			const others = own.filter(x => x.i !== i), like = mask(code);
			if (others.some(x => x.code === squash(code))) t.cost += 2;                    // it only says again what another rule says
			else if (like !== was.like && others.some(x => x.like === like)) t.cost -= 0.35;      // now it's built like another rule
			if (like !== was.like && others.some(x => x.like === was.like)) t.cost += 0.35;     // it was, and isn't any more
		}
		// what the board does with no rules at all: where that is no different, none of the rules does anything
		const bare = b.run(lines.map(l => l.section === 'rules' ? Object.assign({}, l, { code: '', text: '' }) : l)), idle = failing.filter(i => bare && bare.ends[i] === base.ends[i] && Array.isArray(drill.cases[i].expect));
		const offBase = base.miss.reduce((a, x) => a + Math.min(x, 6), 0);
		let found = one.filter(t => t.all).map(t => ({ line: t.e.line, e: t.e, cost: t.cost, t }));
		const fresh = [];
		const ends = failing.every(i => drill.cases[i].expect === 'no win');
		if (!found.some(f => f.cost < 2.2 && f.e.what.t !== 'way' && !(ends && !/^(win|given)/.test(f.e.what.t)))) {
			// one more rule?
			const rows = lines.map((l, i) => l.section === 'rules' ? i : -1).filter(i => i >= 0), end = lines.findIndex(l => l.head === 'winconditions' || l.head === 'levels'), top = rows.length ? (lines.findIndex(l => l.section === 'rules' && l.code) + 1 || end + 1) - 1 : end;
			for (const q of newRules(w)) {
				if (b.tried >= most * 0.85) break;
				for (const at of new Set([end, top])) { const t = tryOut(lines, { add: [at, q.code, 'rules'], cost: 2, line: -1 }); if (++n % pause === 0) yield; if (t && t.gain.length && !t.loss.length) fresh.push(Object.assign(t, { names: q.names })); }
			}
			if (failing.some(i => !Array.isArray(drill.cases[i].expect))) for (const a of things) for (const code of ['No ' + a].concat(things.filter(x => x !== a).map(x => 'All ' + a + ' on ' + x))) { const at = lines.findIndex(l => l.head === 'levels'), t = tryOut(lines, { add: [at, code, 'winconditions'], cost: 2, line: -1 }); if (++n % pause === 0) yield; if (t && t.gain.length && !t.loss.length) fresh.push(Object.assign(t, { names: [a], win: true })); }
			// two changes
			const starts = one.filter(t => t.gain.length && !t.loss.length || t.off < offBase && t.gain.length >= t.loss.length || !t.loss.length && t.off <= offBase && t.cost <= 1.2 && (idle.length === failing.filter(i => Array.isArray(drill.cases[i].expect)).length || t.r.ends.some((h, i) => h !== base.ends[i]))).sort((x, y) => (y.gain.length - y.loss.length) - (x.gain.length - x.loss.length) || x.off - y.off || x.cost - y.cost).slice(0, 14);
			let capTwo = Infinity;
			for (const s of starts) {
				const room = Math.max(40, Math.floor((most - b.tried) / 4)), stop = Math.min(most, b.tried + room), more = changes(s.l, w).sort((x, y) => (x.cost + (x.line === s.e.line ? 0 : 0.35)) - (y.cost + (y.line === s.e.line ? 0 : 0.35)));
				for (const e of more) {
					if (b.tried >= stop || s.cost + e.cost > capTwo) break;
					const t = tryOut(s.l, e);
					if (++n % pause === 0) yield;
					if (t && t.all) { const cost = s.cost + e.cost + 0.8; capTwo = Math.min(capTwo, s.cost + e.cost + 0.5); const lead = e.line === s.e.line || s.gain.length ? s.e : s.cost <= e.cost ? s.e : e; found.push({ line: lead.line, e: lead, cost, t, two: true, other: lead === s.e ? e : s.e }); }
				}
				if (b.tried >= most) break;
			}
		}
		// one rule for each direction, and a direction left out?
		const sided = [], single = lines.map((l, i) => l.section === 'rules' && l.code && !l.broken ? [i, readRule(l.code)] : null).filter(x => x && x[1]), norm = r => low(writeRule(r)).replace(/\s+/g, ' ');
		const there = new Set(); for (const [, r] of single) { const d = r.prefix.find(p => p === 'horizontal' || p === 'vertical'); for (const x of d === 'horizontal' ? ['left', 'right'] : d === 'vertical' ? ['up', 'down'] : [null]) there.add(norm(x ? Object.assign(copy(r), { prefix: r.prefix.map(p => p === d ? x : p) }) : r)); }
		const done = new Set();
		for (const [i, r] of single) {
			if (given.has(i)) continue;
			const half = r.prefix.find(p => p === 'horizontal' || p === 'vertical'), r1 = half ? Object.assign(copy(r), { prefix: r.prefix.map(p => p === half ? half === 'horizontal' ? 'left' : 'up' : p) }) : r, round = [0, 1, 2, 3].map(k => turnRule(r1, k)), names = round.map(norm);
			if (new Set(names).size < 4 || done.has(names.slice().sort()[0])) continue;
			done.add(names.slice().sort()[0]);
			const with_ = single.filter(([, y]) => { const d = y.prefix.find(p => p === 'horizontal' || p === 'vertical'); return (d === 'horizontal' ? ['left', 'right'] : d === 'vertical' ? ['up', 'down'] : [null]).some(x => names.includes(norm(x ? Object.assign(copy(y), { prefix: y.prefix.map(p => p === d ? x : p) }) : y))); });
			if (with_.length < 2) continue;
			const at = with_[with_.length - 1][0] + 1;
			round.forEach((q, k) => { if (there.has(names[k])) return; const t = tryOut(lines, { add: [at, writeRule(q), 'rules'], cost: 1, line: -1 }); if (t && t.gain.length && !t.loss.length) sided.push(Object.assign(t, { rules: with_.map(x => x[0] + 1), way: q.prefix.concat(q.L.concat(q.R).flat().filter(Boolean).flat().map(a => a.m)).find(m => ROUND[0].includes(m)) || '' })); });
		}
		sided.sort((x, y) => y.gain.length - x.gain.length);
		// (not when a rule for that direction is there but has a slip in it)
		const absent = sided[0] && !found.some(f => !f.two && !f.e.idle && f.e.what.t !== 'drop' && !sided[0].rules.includes(f.line + 1) && f.line >= 0) && (sided[0].all && !found.some(f => f.e.what.t === 'given') || !found.some(f => !f.two)) ? sided[0] : null;
		// ---- choosing ----
		const weigh = c => Math.exp(-1.6 * c), score = new Map(), put = (key, x, v, kind) => {
			let q = score.get(key); if (!q) score.set(key, q = { sum: 0, best: null, v: 0, kinds: new Map() });
			// many versions of one idea ("the crate goes up", "the crate goes left") count once
			const k = kind || JSON.stringify(x && x.e && !x.two ? [x.e.what.t, x.e.what.side, x.e.what.name, x.e.what.pi, x.e.what.ci] : x && x.two ? 'two' : 0), had = q.kinds.get(k) || 0;
			if (v > had) { q.sum += v - had; q.kinds.set(k, v); }
			if (v > q.v) { q.v = v; q.best = x; }
		}, isMap = i => Array.isArray(drill.cases[i].expect), maps = failing.some(isMap), part = g => Math.pow(g.length / failing.length, 1.5) * (maps && !g.some(isMap) ? 0.2 : 1);
		// lines that make no difference to any check: which way they work can't be what's wrong
		const dead = new Set();
		for (const i of new Set(found.filter(f => f.e.what.t === 'way').map(f => f.line))) { const v = b.run(apply(lines, { set: [[i, null]] })); if (v && v.ends.every((h, k) => h === base.ends[k])) dead.add(i); }
		for (const f of found) put(f.line, f, weigh(f.cost) * (f.e.what.t === 'way' && dead.has(f.line) ? 0.05 : 1) * (!maps && !/^(win|given)/.test(f.e.what.t) && lines[f.line].section !== 'winconditions' && failing.every(i => drill.cases[i].expect === 'no win') ? 0.1 : 1) * (f.two ? f.other.line === f.line ? 4 : 1.5 : 2) * (f.t.r && f.t.gain.some(i => unsaid(i).length) ? needed(f.line) ? 0.12 : f.two ? 1 : f.e.what.t === 'name' ? 1.3 : 0.5 : !f.two && f.e.what.t === 'name' && needed(f.line) ? 0.4 : 1));
		for (const t of one) if (!t.all && t.gain.length && !t.loss.length) {
			const odd = t.gain.some(i => unsaid(i).length);
			put(t.e.line, { line: t.e.line, e: t.e, cost: t.cost, t, part: true }, weigh(t.cost + 0.3) * (t.cost <= 1 ? 2 : 1) * part(t.gain) * (odd ? 0.15 : 1));
		}
		const shape = s => s.map(p => p.map(c => c === null ? '...' : c.map(a => a.m + ' ' + low(a.n)).sort().join()).join('|')).sort().join('][');
		const all2 = lines.map((l, i) => l.section === 'rules' && l.code && !l.broken ? [i, readRule(l.code)] : null).filter(x => x && x[1]);
		if (!found.some(f => !f.two)) for (const [j, y] of all2) for (const [i, x] of all2) if (i < j && shape(x.L) !== shape(x.R) && shape(x.L) === shape(y.R) && shape(x.R) === shape(y.L)) put(j, { line: j, e: { line: j, cost: 0, what: { t: 'undo', rule: y, other: i } }, t: { gain: [failing[0]], all: false } }, 1.5);
		// a rule that makes something no other rule speaks of, and that the exercise doesn't know
		const drawn = new Set(); for (const k in state.glyphDict) if (k.length === 1) for (const id of state.glyphDict[k]) if (id >= 0) drawn.add(low(state.idDict[id]));
		const wanted = new Set(); for (const [, x] of all2) for (const c of x.L.flat()) if (c) for (const a of c) { wanted.add(low(a.n)); for (const y of props.get(low(a.n)) || []) wanted.add(y); }
		if (!found.some(f => !f.two)) for (const [j, x] of all2) for (const a of x.R.flat().filter(Boolean).flat()) if (state.objects[low(a.n)] && !drawn.has(low(a.n)) && !wanted.has(low(a.n))) put(j, { line: j, e: { line: j, cost: 0, what: { t: 'left', rule: x, name: a.n } }, t: { gain: [failing[0]], all: false } }, 0.4);
		const silent = failing.filter(i => unsaid(i).length);
		if (ends || !found.some(f => !f.two && f.cost < 2.2 && !(f.e.what.t === 'way' && dead.has(f.line)))) {
			for (const t of fresh) put('new', t, weigh(t.cost - 0.4 + (t.names.some(x => !(t.win ? wins : spoken).has(low(x))) ? 0 : 0.9)) * (t.all ? 3 : 1.5) * part(t.gain), t.names.join());
			if (idle.length) put('new', null, 0.03 * idle.length / failing.length, 'idle');
			if (![...props.get('player') || [], 'player', low(w.player)].some(x => spoken.has(x)) && idle.length) put('new', null, 0.4, 'player');
			if (silent.length) put('new', null, 0.25 * silent.length / failing.length, 'silent');
			if (!lines.some(l => l.section === 'rules' && l.code && !given.has(lines.indexOf(l)))) put('new', null, 1, 'none');
		}
		// the one that mends the most counts for more
		const mostGain = Math.max(0, ...one.filter(t => !t.loss.length).map(t => t.gain.length));
		if (mostGain > 1 && !found.length) for (const t of one) if (t.gain.length === mostGain && !t.loss.length) put(t.e.line, { line: t.e.line, e: t.e, cost: t.cost, t, part: true }, weigh(t.cost + 0.3) * 1.5 * part(t.gain) * (t.gain.some(i => unsaid(i).length) ? 0.15 : 1), 'most');
		let all = 0, best = null, key = null;
		for (const [k, q] of score) { all += q.sum; if (!best || q.sum > best.sum) { best = q; key = k; } }
		if (o.debug) o.debug({ base, one, found, fresh, score, silent, w });
		if (!best && !absent) return null;
		if (absent) {
			const c = drill.cases[absent.gain.find(i => Array.isArray(drill.cases[i].expect)) || absent.gain[0]], ls = list(absent.rules.map(String));
			return { id: drill.id, kind: 'missing', why: 'direction', line: null, about: { name: c.name, map: c.map, keys: c.keys || '', expect: c.expect }, before: null, after: null, afterKind: null, all: false, sure: absent.all ? 1 : 0.6, begun, work: b.tried,
				hints: ['The rules on lines ' + ls + ' are the same rule for different directions. ' + (absent.way ? 'There is none for "' + absent.way + '" yet.' : 'One direction is still missing.'), 'Write that rule once more for the missing direction. Every direction word or sign in it has to turn with it. The check that shows it: ' + c.name + '.'] };
		}
		const sure = best.sum / all * Math.min(1, best.sum / 0.03), out = { id: drill.id, kind: '', line: null, about: null, hints: [], before: null, after: null, afterKind: null, all: false, sure: Math.round(sure * 100) / 100, begun, work: b.tried };
		if (sure < (o.least === undefined ? 0.45 : o.least)) return null;
		const tell = i => { const c = drill.cases[i]; return { name: c.name, map: c.map, keys: c.keys || '', expect: c.expect }; };
		if (key === 'new') {
			const gains = fresh.filter(t => !t.names.every(x => spoken.has(low(x)))).concat(fresh).sort((x, y) => y.gain.length - x.gain.length)[0];
			const pick = l => l.find(isMap) === undefined ? l[0] : l.find(isMap), i = silent.length ? pick(silent) : gains && (gains.gain.some(isMap) || !idle.length) ? pick(gains.gain) : idle.length ? idle[0] : failing[0], c = drill.cases[i], win = !Array.isArray(c.expect), u = unsaid(i).map(name);
			const some = lines.some(l => l.section === 'winconditions' && l.code), noWins = c.expect === 'no win' || win && (!some || !!gains && !!gains.win);
			out.kind = 'missing'; out.about = tell(i);
			// or is there a rule for it that never gets to do anything?
			if (!u.length && !win && idle.includes(i)) {
				const need = [...cast(i)].filter(x => !['background', 'wall', 'player', 'target', 'goal', 'exit'].includes(x)), of = x => { const s = new Set(); for (const c of x.L.concat(x.R).flat()) if (c) for (const a of c) { s.add(low(a.n)); for (const y of props.get(low(a.n)) || []) s.add(y); } return s; };
				// it waits for something to move, or to be there, and no other rule does that: then that rule is the missing one
				const waits = ([j, x]) => x.L.flat().some(c => c && c.some(a => {
					const all = [low(a.n)].concat(props.get(low(a.n)) || []), by = f => all2.some(([m, y]) => m !== j && y.R.flat().some(d => d && d.some(z => f(z) && [low(z.n)].concat(props.get(low(z.n)) || []).some(q => all.includes(q)))));
					return a.m !== 'no' && !all.includes('player') && !all.includes(low(w.player)) && (GOES.has(a.m) && !by(z => GOES.has(z.m)) || !all.some(q => drawn.has(q)) && !by(() => true));
				}));
				const dead = all2.filter(([j, x]) => { if (given.has(j) || waits([j, x]) || x.prefix.some(p => WAYS.includes(p)) || !need.every(y => of(x).has(y))) return false; const v = b.run(apply(lines, { set: [[j, null]] })); return v && v.ends.every((h, m) => h === base.ends[m]); });
				if (dead.length === 1) {
					const at = dead[0][0];
					return Object.assign(out, { kind: 'line', line: at + 1, before: lines[at].text.trim(), hints: ['Look at line ' + (at + 1) + ': in all the checks, this rule never changes anything.', 'Compare its left side with the board of the check, square by square: is everything there, in the right place, and moving that way? Then see whether the right side is any different.'], work: b.tried });
				}
			}
			// Without any rules this check would pass, so it isn't that something doesn't happen yet: a rule does too much.
			const spoilt = !win && !!bare && bare.pass[i], keeps = /\b(stays?|leaves?|blocks?|stops?|cannot|can't|does not|doesn't|only|nothing|no|not|fine)\b/i.test(c.name) && !/^(step|push|pull|X) /.test(c.name);
			if (spoilt) { out.why = 'spoilt'; out.hints = ['One of your rules spoils this: ' + c.name + '.', 'Follow this check through your rules, from the top, one key at a time. Which rule does something here? Its left side has to ask for more, or another rule has to stop it in this place.']; return out; }
			out.hints = [(noWins ? (some ? 'Your win conditions don\'t say enough yet for this: ' : 'There are no win conditions yet for this: ') : keeps ? 'No rule makes sure of this yet: ' : 'None of your rules does this yet: ') + c.name + '.', noWins ? 'Under WINCONDITIONS, write down what has to be true to win. Each line is one thing, and all of them have to be true at the same moment.' : (u.length ? 'No rule says anything about ' + list(u.map(the)) + '. ' : '') + 'Write one more rule. Left of the ->, draw the squares as they are just before it happens. Right of it, draw the same squares as they should be afterwards.'];
			return out;
		}
		const x = best.best, e = x.e, at = e.line, said = words(e, at + 1), code = l => l.text.trim();
		out.kind = 'line'; out.line = at + 1; out.hints = said; out.all = x.t.all; out.about = tell(x.t.gain[0]); out.why = e.what.t;
		out.before = code(lines[at]);
		if (e.what.t === 'undo' || e.what.t === 'left') return out;
		if (x.two && x.other.line !== at) out.hints = [said[0], said[1] + ' There is something on line ' + (x.other.line + 1) + ' to look at too.'];
		// Different ideas that do equally well: say why only when that is true whichever of them is right. Else only where.
		const rivals = found.filter(f => !f.two && f.line === at && f.cost <= x.cost + 0.3 && family(f.e) !== family(e)), about = out.about;
		const where = lead => { out.why = 'where'; out.hints = [lead + ': something here doesn\'t fit this check: ' + about.name + '.', 'Play that check one key at a time. After each key, ask of this line: should it do something now, and does it? Then read it aloud, one square at a time.']; return out; };
		const unclear = !x.two && x.t.all && e.what.t !== 'given' && (rivals.length > 0 || e.idle);
		if (unclear && !plain(e) || !x.two && x.t.all && looser(e) && !plain(e)) return where('Look at line ' + (at + 1));
		if (e.swap && !x.two) {
			const i = e.swap[0], j = e.swap[1], c = x.t.gain[0], both = 'Look at lines ' + (i + 1) + ' and ' + (j + 1);
			// Another order can pass every check and still be wrong. Does it play like the other changes that pass, on boards of all kinds?
			if (x.t.all) {
				const others = found.filter(f => !f.two && f !== x && !f.e.add && !f.e.idle && !/^(layer|given)/.test(f.e.what.t)).sort((p, q) => p.cost - q.cost).slice(0, 5);
				if (others.length) {
					const more = bench({ cases: anyBoards(drill) }, o), mine = more.run(x.t.l);
					b.tried += 1 + others.length;
					if (mine && others.some(f => { const r = more.run(f.t.l); return r && r.ends.some((h, k) => h !== mine.ends[k]); })) return where(both);
				}
			}
			// what the order really does in this check
			const blank = (l, k) => apply(l, { set: [[k, null]] }), end = l => { const r = b.run(l); return r && r.ends[c]; }, acts = (l, k) => { const p = end(l), q = end(blank(l, k)); return p !== null && q !== null && p !== q; };
			const up = acts(lines, i), low_ = acts(lines, j), up2 = acts(x.t.l, j), low2 = acts(x.t.l, i), rule = k => 'the rule on line ' + (k + 1);
			out.hints = [both + ': think about the order of these two rules.', 'Rules run from top to bottom, and each one sees what the ones above it have done. ' + (!low_ && low2 ? 'In the check "' + about.name + '", ' + rule(j) + ' makes no difference where it stands now. Above the other one it would.' : !up && up2 ? 'In the check "' + about.name + '", ' + rule(i) + ' makes no difference where it stands now. Below the other one it would.' : 'With these two the other way round, the check "' + about.name + '" comes out differently.')];
		}
		const COVERS = { '': WAYS, horizontal: ['left', 'right'], vertical: ['up', 'down'] };
		if (x.t.all && e.what.t === 'way' && !e.off && !e.idle && (COVERS[e.what.to] || []).includes(e.what.from) && needed(at)) {
			out.why = 'wider';
			out.hints = ['Look at line ' + (at + 1) + ': this rule only works ' + RULE_WAYS[e.what.from] + '. Which rule takes care of the other directions?', 'The word "' + e.what.from + '" at the start keeps this rule to one way. Either that word should let in more directions, or the same rule is needed once more for the others.'];
		}
		if (!out.all || unclear) return out;
		const now = x.t.l, turned = x.two ? [x.other, e] : [e], moved = turned.some(k => k.swap || k.add);
		if (!moved) {
			const other = lines.map((l, i) => i !== at && code(l) !== code(now[i]) ? i : -1).filter(i => i >= 0), to = i => code(now[i]) ? '"' + code(now[i]) + '"' : '';
			out.afterKind = other.length || !code(now[at]) ? 'advice' : 'line';
			out.after = out.afterKind === 'line' ? code(now[at]) : [at].concat(other).map((i, n) => to(i) ? 'make ' + (n ? 'line ' + (i + 1) : 'this line') + ' ' + to(i) : 'take ' + (n ? 'line ' + (i + 1) : 'this line') + ' out').join(', and ') + '.';
		} else if (!x.two) {
			out.afterKind = 'advice';
			out.after = e.swap ? 'put this rule and the one on line ' + (e.what.other + 1) + ' the other way round.' : 'make this line "' + code(now[e.add[0] <= at ? at + 1 : at]) + '", and put "' + e.add[1] + '" on a line of its own.';
		} else out.all = false;      // too much to say in one line
		return out;
	}
	function look(source, options) { const s = steps(source, options); let r; do r = s.next(); while (!r.done); return r.value; }
	return { look, steps, bench, changes, apply, known, readLines, readRule, writeRule };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = LiveCoach;
