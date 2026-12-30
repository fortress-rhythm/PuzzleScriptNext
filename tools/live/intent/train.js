#!/usr/bin/env node
// Teaches src/js/live/intent.js to read, from sentences by several writers (scratchpad/intent/lines).
//   node tools/live/intent/train.js cv [-v] [--at 0.6]   each writer read with weights learned from the others
//   node tools/live/intent/train.js write                learns from all and puts the weights into intent.js
//   node tools/live/intent/train.js held DIR             writers never learned from: totals only
'use strict';
const fs = require('fs'), path = require('path');
const FILE = path.join(__dirname, '../../../src/js/live/intent.js'), DIR = process.env.INTENT || '/tmp/claude-0/s/725496518437/scratchpad/intent';
const I = require(FILE), FE = require('../../../src/js/live/fast_engine.js'), { game, check } = require('./lines.js');
const { compileSource } = require('../check-explain.js');
const argv = process.argv.slice(2), val = (f, d) => argv.includes(f) ? +argv[argv.indexOf(f) + 1] : d;
const low = s => String(s).toLowerCase(), many = x => x === undefined || x === null ? [undefined] : [].concat(x);

function load(dir) {
	const out = [];
	for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).sort()) fs.readFileSync(path.join(dir, f), 'utf8').split('\n').forEach((l, i) => {
		if (!l.trim()) return;
		let e; try { e = JSON.parse(l); } catch (x) { return; }
		if (!e.text || !e.layers || !e.promises || e.problem) return;
		let bad; try { bad = check(e); } catch (x) { bad = ['?']; }
		if (bad.some(b => !/^the wrong rules/.test(b))) return;
		e.id = f.replace(/\d*\.jsonl$/, '') + ':' + (i + 1); e.by = f[0]; e.useWrong = !bad.length;
		out.push(e);
	});
	return out;
}
function context(e, rules) {
	const things = [], names = e.layers.join(' ').split(/[\s,]+/).filter(x => x && !/^background$/i.test(x)), groups = {};
	for (const g of e.groups || []) { const [k, v] = g.split('='); if (v) groups[k.trim()] = v.trim().split(/\s+(?:or|and)\s+/i).map(low); }
	const pg = Object.keys(groups).find(k => /^player$/i.test(k)), one = names.find(n => /^player$/i.test(n)) || names[0];
	for (const n of names) things.push(I.thing(n, [low(n)], !pg && n === one, false));
	for (const k in groups) things.push(I.thing(k, groups[k], k === pg, true));
	const rule = ['rule', 'section'].includes(e.where) && rules && rules.length ? { left: new Set(), right: new Set(), cmds: [], moves: false } : null;
	if (rule) for (const r of rules) { const [l, q] = r.split('->'); for (const t of things) { const re = new RegExp('(^|[^a-z0-9_])' + low(t.name) + '($|[^a-z0-9_])'); if (re.test(low(l))) rule.left.add(t.name); if (re.test(low(q || ''))) rule.right.add(t.name); } for (const c of ['again', 'restart', 'win', 'cancel', 'late', 'random']) if (new RegExp('\\b' + c + '\\b', 'i').test(r)) rule.cmds.push(c); if (/action/i.test(r)) rule.cmds.push('action'); }
	return { where: e.where, things, me: things.find(t => t.me), rule };
}
// what the writer says, one entry for each thing it is about
function gold(e, ctx) {
	const out = [], me = low(ctx.me ? ctx.me.name : 'player'), nm = x => x === undefined ? undefined : low(x);
	const others = q => { // the same thing said another way
		const l = [q], c = o => Object.assign({}, q, o);
		if (q.act === 'make' && q.by && !q.on && q.by !== me) l.push(c({ what: q.by, by: q.what }), c({ act: 'become' }), c({ act: 'become', what: q.by, by: q.what }));
		if (q.act === 'become' && !q.not) l.push(c({ act: 'make' }));
		if ((q.act === 'lose' || q.act === 'win') && q.by && q.what && q.what !== me) l.push(c({ what: q.by, by: q.what }));
		if (q.act === 'win' && !q.what) q.what = me;
		if (q.act === 'push' && q.not && !q.who) l.push(c({ act: 'block', not: undefined }));
		return l;
	};
	for (const p of e.promises) for (const o of many(p.on)) for (const w of many(p.what)) for (const t of many(p.to)) for (const b of many(p.by)) for (const h of many(p.who)) {
		const q = Object.assign({}, p, { what: nm(w), to: nm(t), by: nm(b), who: nm(h), on: nm(o) });
		if (q.by === me && q.what !== me) delete q.by; if (q.who === me) delete q.who;
		if (p.act === 'lose' && q.what !== me && !q.by) { q.by = q.what; q.what = me; }
		if (q.on && !q.by) q.by = me;
		out.push(...others(q));
	}
	return out;
}
const eq = (c, g) => c.act === g.act && low(c.what || '') === (g.what || '') && low(c.to || '') === (g.to || '') && low(c.by || '') === (g.by || '') && low(c.who || '') === (g.who || '') && low(c.on || '') === (g.on || '');

function learn(samples, l2) {
	// only what several sentences have shown
	const seenIn = new Map(), least = val('--least', 3);
	for (const x of samples) { const all = new Set(); for (const c of x.c) if (c.y || val('--both', 0)) { for (const k of c.base) all.add(k); for (const k of c.f) all.add(k); } for (const k of all) seenIn.set(k, (seenIn.get(k) || 0) + x.w); }
	const keep = k => (seenIn.get(k) || 0) >= least - 0.01, memoB = new Map();
	for (const x of samples) for (const c of x.c) { let b = memoB.get(c.base); if (!b) memoB.set(c.base, b = c.base.filter(keep)); c.base = b; c.f = c.f.filter(keep); }
	const w = new Map(), G = new Map(), at = k => w.get(k) || 0;
	const step = (k, g) => { if (!g) return; const h = (G.get(k) || 0) + g * g; G.set(k, h); const lr = 0.25 / Math.sqrt(h + 0.01); let v = at(k) - lr * (g + l2 * at(k)); w.set(k, v); };
	let s = 99; const rnd = () => { s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0; return ((s ^ (s >>> 13)) >>> 0) / 4294967296; };
	const order = samples.map((_, i) => i);
	for (let ep = 0; ep < val('--epochs', 12); ep++) {
		for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
		for (const n of order) {
			const x = samples[n], memo = new Map(), sum = f => { let t = 0; for (const k of f) t += at(k); return t; };
			let top = -1e9;
			for (const c of x.c) { if (!memo.has(c.base)) memo.set(c.base, sum(c.base)); c.s = memo.get(c.base) + sum(c.f); if (c.s > top) top = c.s; }
			let z = 0, zg = 0; for (const c of x.c) { c.e = Math.exp(c.s - top); z += c.e; if (c.y) zg += c.e; }
			if (!zg) continue;
			const g = new Map(), add = (f, v) => { for (const k of f) g.set(k, (g.get(k) || 0) + v); }, bs = new Map();
			for (const c of x.c) { const v = (c.e / z - (c.y ? x.y : 0)) * x.w; if (Math.abs(v) < 1e-4) continue; bs.set(c.base, (bs.get(c.base) || 0) + v); add(c.f, v); }
			for (const [b, v] of bs) add(b, v);
			for (const [k, v] of g) step(k, v);
		}
	}
	const o = {}; for (const [k, v] of w) { const r = Math.round(v * 100) / 100; if (Math.abs(r) >= val('--cut', 0.04)) o[k] = r; }
	return o;
}
function train(list) {
	const read = [], fine = [];
	for (const e of list) {
		const versions = e.useWrong && e.wrong && ['rule', 'section'].includes(e.where) ? [e.rules, e.wrong] : [e.rules || []];
		for (const rules of versions) {
			const ctx = context(e, rules), g = gold(e, ctx), { list: L, grams } = I.readings(e.text, ctx), w = 1 / versions.length;
			const c = L.map(x => ({ base: x.base, f: x.f, y: g.some(q => eq(x.p, q)) }));
			if (!g.length || c.some(x => x.y)) { c.push({ base: ['none', 'none@' + ctx.where, ctx.rule ? 'none.rule' : 'none.norule'].concat(grams.map(q => 'none|' + q)), f: [], y: !g.length }); read.push({ c, w, y: 1 / c.filter(x => x.y).length }); }
			if (rules === versions[0]) for (const q of e.promises) for (const k of I.HAS[q.act]) { const cc = [{ base: ['no:' + k], f: [], y: q[k] === undefined }]; for (const v of I.FINE[k]) cc.push({ base: I.fineFacts(k, v, q.act, grams), f: [], y: q[k] === v }); fine.push({ c: cc, w: 1, y: 1 }); }
		}
	}
	const l2 = val('--l2', 0.002), m = learn(read, l2), f = learn(fine, l2), M = { act: {}, none: {}, fine: {} };
	for (const k in m) (/^none([.@|]|$)/.test(k) ? M.none : M.act)[k] = m[k];
	const no = {}; for (const k in f) if (k.startsWith('no:')) no[k.slice(3)] = f[k]; else M.fine[k] = f[k];
	for (const k in no) for (const v of I.FINE[k]) M.fine[k + ':' + v] = Math.round(((M.fine[k + ':' + v] || 0) - no[k]) * 100) / 100;
	if (val('--size', 88)) { /* the smallest weights go until it fits */ const all = []; for (const p of ['act', 'none', 'fine']) for (const k in M[p]) all.push([Math.abs(M[p][k]), p, k]); all.sort((a, b) => a[0] - b[0]); let size = JSON.stringify(M).length; const want = val('--size', 88) * 1000; for (const [, p, k] of all) { if (size <= want) break; size -= JSON.stringify(k).length + String(M[p][k]).length + 2; delete M[p][k]; } }
	return M;
}
// How a reading compares with what the writer said
function verdict(p, g) {
	const c = g.filter(q => q.act === p.act && low(p.what) === q.what && low(p.to || '') === (q.to || '') && low(p.on || '') === (q.on || ''));
	if (!c.length) return 'wrong';
	const fits = q => I.HAS[p.act].every(k => ['when', 'while'].includes(k) || (p[k] === undefined ? q[k] !== undefined && ['not', 'quant'].includes(k) ? false : true : p[k] === q[k])) && (!p.by || p.by && low(p.by) === q.by) && (!p.who || low(p.who) === q.who);
	return c.some(fits) ? 'right' : 'wrong';
}
function measure(list, model, at, show) {
	const T = { lines: 0, promising: 0, right: 0, wrong: 0, silent: 0, falseTalk: 0, quietRight: 0, alarms: 0, breaks: 0, wrongs: 0, ms: 0 };
	const worlds = (e, rules, wins) => { const c = compileSource(game(e, rules || [], wins)); return c.errors.length ? null : I.makeWorld(c.state, FE); };
	for (const e of list) {
		const t0 = process.hrtime.bigint();
		const ctx = context(e, e.useWrong && e.wrong ? e.wrong : e.rules), g = gold(e, ctx), all = I.understand(e.text, ctx, model), said = all.filter(p => p.confidence >= at);
		T.ms += Number(process.hrtime.bigint() - t0) / 1e6;
		T.lines++; if (g.length) T.promising++;
		const v = said.map(p => verdict(p, g));
		if (!said.length) { if (g.length) T.silent++; else T.quietRight++; }
		else if (v.includes('wrong')) { if (g.length) T.wrong++; else T.falseTalk++; } else T.right++;
		let ok = null, br = null;
		if (said.length) { const w = worlds(e, e.rules, e.wins); if (w) { ok = said.map(p => I.test(w, p).kept); if (ok.includes(false)) T.alarms++; } }
		if (e.useWrong && (e.wrong || e.wrongWins)) { T.wrongs++; if (said.length) { const w = worlds(e, e.wrong || e.rules, e.wrongWins || e.wins); if (w) { br = said.map(p => I.test(w, p).kept); if (br.some((x, i) => x === false && ok[i] === true)) T.breaks++; } } }
		if (show && (v.includes('wrong') || ok && ok.includes(false) || show > 1 && !said.length && g.length)) console.log(`${e.id} "${e.text}"\n     said ${JSON.stringify((said.length ? said : all.slice(0, 1)).map(p => Object.assign({}, p)))} ${v} kept ${ok}\n     gold ${JSON.stringify(e.promises)}`);
	}
	return T;
}
// Read and held against the game together: what is called broken, on the wrong rules and on the right ones
function together(list, model) {
	const pts = [];
	for (const e of list) for (const bad of [false, true]) {
		if (bad && !(e.useWrong && (e.wrong || e.wrongWins))) continue;
		const rules = bad && e.wrong || e.rules || [], c = compileSource(game(e, rules, bad && e.wrongWins || e.wins)); if (c.errors.length) continue;
		const w = I.makeWorld(c.state, FE), ctx = context(e, rules), l = I.understand(e.text, ctx, model, 10), r = I.weigh(l, l.map(p => { try { const k = I.test(w, p).kept; return k === false && (p.maybe || []).some(q => I.test(w, Object.assign({}, p, q)).kept === true) ? true : k; } catch (x) { return null; } }), model);
		pts.push({ by: e.by, f: r.f, bad, s: r.broken ? r.sure : 0, right: !!r.broken && verdict(r.broken, gold(e, ctx)) === 'right', id: e.id, said: r.broken, e, r });
	}
	return pts;
}
// How much a broken promise is worth, learned from readings of writers left out
function surer(pts) {
	const L = pts.filter(p => p.f), w = {}, G = {};
	for (let ep = 0; ep < 400; ep++) { const g = {}; for (const p of L) { let s = 0; for (const k in p.f) s += p.f[k] * (w[k] || 0); const d = 1 / (1 + Math.exp(-s)) - (p.bad && p.right ? 1 : 0); for (const k in p.f) g[k] = (g[k] || 0) + d * p.f[k] / L.length; } for (const k in g) { const x = g[k] + 0.002 * (w[k] || 0); G[k] = (G[k] || 0) + x * x; w[k] = (w[k] || 0) - 0.3 * x / Math.sqrt(G[k] + 1e-6); } }
	for (const k in w) w[k] = Math.round(w[k] * 100) / 100;
	return w;
}
const rate = (p, w) => { if (!p.f) return 0; let s = 0; for (const k in p.f) s += p.f[k] * (w[k] || 0); return 1 / (1 + Math.exp(-s)); };
function curve(name, pts) {
	const B = pts.filter(p => p.bad), G = pts.filter(p => !p.bad);
	for (const t of [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) console.log(`${name} from ${t}: slip found ${B.filter(p => p.s >= t && p.right).length}/${B.length} (${Math.round(100 * B.filter(p => p.s >= t && p.right).length / B.length)}%), found but misread ${B.filter(p => p.s >= t && !p.right).length}; false alarm ${G.filter(p => p.s >= t).length}/${G.length} (${(100 * G.filter(p => p.s >= t).length / G.length).toFixed(1)}%)`);
}
const line = (n, T) => { const pc = (a, b) => `${a}/${b} (${Math.round(100 * a / Math.max(1, b))}%)`; return `${n}: of ${T.promising} promising sentences right ${pc(T.right, T.promising)}, wrong ${pc(T.wrong, T.promising)}, says nothing ${pc(T.silent, T.promising)}; of ${T.lines - T.promising} that promise nothing, reads something into ${T.falseTalk}; false break on correct rules ${pc(T.alarms, T.lines)}; finds the slip in ${pc(T.breaks, T.wrongs)}; ${(T.ms / T.lines).toFixed(1)} ms each`; };
const add = (a, b) => { for (const k in b) a[k] = (a[k] || 0) + b[k]; return a; };
module.exports = { load, train, measure, line, context, gold, verdict };
if (require.main === module) {
	const list = load(path.join(DIR, 'lines')), at = val('--at', 0.6);
	if (argv[0] === 'cv') {
		const pts = [], sums = {}, ats = argv.includes('--at') ? [at] : [0.3, 0.5, 0.7, 0.85];
		for (const w of [...new Set(list.map(e => e.by))]) { const m = train(list.filter(e => e.by !== w)), mine = list.filter(e => e.by === w); pts.push(...together(mine, m)); for (const a of ats) { const T = measure(mine, m, a, a === at ? argv.filter(x => x === '-v').length : 0); console.log(line(`${w} at ${a}`, T)); add(sums[a] = sums[a] || {}, T); } }
		for (const a of ats) console.log(line('ALL at ' + a, sums[a]));
		for (const w of new Set(pts.map(p => p.by))) { const m = surer(pts.filter(p => p.by !== w)); for (const p of pts) if (p.by === w) p.s = rate(p, m); }
		curve('ALL', pts);
		const sure = surer(pts); console.log(JSON.stringify(sure)); fs.writeFileSync(path.join(DIR, 'sure.json'), JSON.stringify(sure));
		if (argv.includes('-w')) for (const p of pts) if (!p.bad && p.s >= 0.5) console.log(p.id, p.s.toFixed(2), p.e.text, JSON.stringify(p.said), JSON.stringify(p.e.promises));
	} else if (argv[0] === 'write') {
		const m = train(list); m.sure = JSON.parse(fs.readFileSync(path.join(DIR, 'sure.json'), 'utf8')); const text = fs.readFileSync(FILE, 'utf8'), a = text.indexOf('/*MODEL*/') + 9, b = text.indexOf('/*END*/');
		fs.writeFileSync(FILE, text.slice(0, a) + JSON.stringify(m) + text.slice(b));
		console.log(list.length, 'sentences,', JSON.stringify(m).length, 'bytes of weights,', fs.statSync(FILE).size, 'in all');
	} else if (argv[0] === 'held') { { const l = load(path.resolve(argv[1])); for (const w of [...new Set(l.map(e => e.by))]) { const mine = l.filter(e => e.by === w); for (const a of [0.3, 0.5, 0.7, 0.85]) console.log(line(`${w} at ${a}`, measure(mine, null, a, 0))); curve(w, together(mine, null)); } } } else if (argv[0] === 'old') { const l = load(path.resolve(argv[1])); for (const a of [0.3, 0.5, 0.7, 0.85]) { for (const w of [...new Set(l.map(e => e.by))]) console.log(line(`${w} at ${a}`, measure(l.filter(e => e.by === w), null, a, 0))); } }
}
