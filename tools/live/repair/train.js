#!/usr/bin/env node
// Learns the weights of src/js/live/repair.js and writes src/js/live/repair_model.js.
//
//   node tools/live/repair/train.js tables                  how often each rule shape is seen in correct games
//   node tools/live/repair/train.js cases [--n 1500]        breaks correct games and notes what speaks for every edit.
//                                                           Goes on where it stopped. --real: the outsiders' broken games only
//   node tools/live/repair/train.js fit [--cv]              learns. --cv: also tests on games left out
//
// Work files are in $REPAIR_WORK. The answer to a broken game is the edit that makes it
// play like the correct one again. When a game is used, what it adds to the tables is
// taken out first, so that no edit wins for being in the tables because of its own game.
'use strict';
const fs = require('fs');
const path = require('path');
const LR = require('../../../src/js/live/repair.js');
const FE = require('../../../src/js/live/fast_engine.js');
const { compileSource } = require('../check-explain.js');
const { broken, correct, writer } = require('./data.js');
const { judge, plays, same, changedLines } = require('./match.js');
const { ROOT } = require('../../lib/engine.js');
const WORK = process.env.REPAIR_WORK || '/tmp/claude-0/s/725496518437/scratchpad/repair/work';
const OUT = path.join(ROOT, 'src/js/live/repair_model.js');
fs.mkdirSync(WORK, { recursive: true });
const argv = process.argv.slice(2), flag = f => argv.includes(f), value = (f, d) => flag(f) ? argv[argv.indexOf(f) + 1] : d;

// ---- tables
function countsOf(src) {
	const d = LR.study(LR.read(src)), o = { shapes: {}, pieces: {}, wins: {} };
	for (const r of d.rules) if (r.ok) { o.shapes[LR.shape(d, r)] = 1; for (const p of LR.pieces(d, r)) o.pieces[p] = 1; }
	for (const w of d.wins) if (w.ok) o.wins[LR.winShape(d, w)] = 1;
	return o;
}
function tables() {
	const t = { shapes: {}, pieces: {}, wins: {} };
	const seen = new Set();
	for (const g of correct()) {
		if (g.set === 'drill' || seen.has(g.group)) continue;   // nothing of the drills' answers is shipped
		seen.add(g.group);
		const c = countsOf(g.src);
		for (const k in t) for (const x in c[k]) t[k][x] = (t[k][x] || 0) + 1;
	}
	return t;
}
const shipped = t => { const o = {}; for (const k in t) { o[k] = {}; for (const x of Object.keys(t[k]).sort()) if (t[k][x] > 1) o[k][x] = t[k][x]; } return o; };
const loadTables = () => JSON.parse(fs.readFileSync(path.join(WORK, 'tables.json'), 'utf8'));

// ---- breaking games. How often beginners go wrong each way, roughly.
const HOW = { 'late-': 7, 'late+': 2, 'again-': 7, 'again+': 1.5, 'dir-': 4, 'dir~': 4, 'dir+': 2, moveL: 5, moveR: 6, move2: 5, moveall: 1, 'no-': 5, 'no~': 2, 'no+': 1, 'no>yes': 1, 'dots-': 4, 'dots+': 3, 'cells-join': 2, 'cells-split': 3, 'cells-swap': 1,
	'brackets-split': 2, 'brackets-join': 2, 'brackets-next': 1, 'right-swap': 1.5, sides: 1, 'right-cells': 1, 'right-kept': 6, 'right-new': 3, 'right~': 5, 'right+back': 5, 'right+': 1, 'right-carry': 1, 'carry>arrow': 2, 'arrow>carry': 2, 'left~': 3, 'left-': 5, 'left+': 1, 'both~': 2, 'both-': 2, 'both+': 0.5, 'bracket-': 2,
	'rule~': 4, 'rule-': 9, 'rule-order': 8, 'rule-copy': 0.7, 'plus+': 3, 'plus-': 3, 'random-': 1.5, 'random+': 1, 'cmd~': 4, 'cmd-': 2, 'cmd=': 1, 'win-word': 6, 'win-swap': 4, 'win-a': 3, 'win-b': 3, 'win-on-': 3, 'win-on+': 1, 'win-': 2.5, 'win+': 1,
	'layer-move': 7, 'layer-own': 5, 'layer-order': 2, 'layer-merge': 3, 'legend-andor': 3, 'legend-': 5, 'legend~': 4, 'legend-swap': 5, 'legend+or': 2, 'legend+and': 1, 'level-letter': 4, 'level-hole': 0.5, 'level-swap': 1.5, 'level-add': 1.5, 'switch-': 3, 'switch+': 2 };
function breakIt(src, rnd, t) {
	const g = LR.gather(src, { compile: compileSource, FastEngine: FE, budget: 60, noClock: true, model: Object.assign({ w1: {} }, t), probes: 0 });
	const by = new Map();
	for (const c of g.cands) if (HOW[c.e.tag] && !c.e.mend) { if (!by.has(c.e.tag)) by.set(c.e.tag, []); by.get(c.e.tag).push(c.e); }
	// something missing: a rule goes, a wall of a level opens. Lines of the level lost
	const tags = [...by.keys()];
	const total = tags.reduce((s, k) => s + HOW[k], 0);
	const plan = LR.strewPlan(g.d), right = plays(compileSource, src, plan, 700);
	if (!right || right.levels[0] === 'unplayed') return null;
	for (let tries = 0; tries < 25; tries++) {
		let x = rnd() * total, k = 0;
		while (k < tags.length - 1 && (x -= HOW[tags[k]]) > 0) k++;
		const list = by.get(tags[k]), e = list[Math.floor(rnd() * list.length)];
		// beginners mix up some arrows far more than others
		if (/^move/.test(e.tag) && /[\^v]|parallel|perp|horiz|vert|random/.test(e.now + e.was) && rnd() < 0.75) continue;
		const text = LR.applyTo(g.d.lines, e.ch), c = compileSource(text);
		if (c.errors.length ? rnd() > 0.2 : false) continue;
		if (!c.errors.length) {
			const p = plays(compileSource, text, plan, 700);
			if (!p || same(p, right) && (p.looks === right.looks || rnd() < 0.7)) continue;
			// broken so that nobody would notice: as good as another game
		}
		return { text, tag: e.tag, errors: c.errors.length };
	}
	return null;
}

function cases() {
	const t = loadTables(), n = +value('--n', 1500), file = path.join(WORK, 'cases.jsonl'), dictFile = path.join(WORK, 'names.json');
	const names = fs.existsSync(dictFile) ? JSON.parse(fs.readFileSync(dictFile, 'utf8')) : [], ids = new Map(names.map((x, i) => [x, i]));
	const id = k => { let i = ids.get(k); if (i === undefined) { ids.set(k, i = names.length); names.push(k); } return i; };
	const pack = f => { const o = []; for (const k in f) if (f[k]) o.push(id(k), Math.round(f[k] * 1000) / 1000); return o; };
	const done = new Set();
	if (fs.existsSync(file)) for (const l of fs.readFileSync(file, 'utf8').split('\n')) if (l) { const m = /^\{"name":"((?:[^"\\]|\\.)*)"/.exec(l); if (m) done.add(JSON.parse('"' + m[1] + '"')); }
	const model0 = fs.existsSync(path.join(WORK, 'last.json')) ? JSON.parse(fs.readFileSync(path.join(WORK, 'last.json'), 'utf8')) : LR.HAND;
	const model = Object.assign({}, model0, t), budget = +value('--budget', 400);
	// Each writer's games were seen by the explainer's author at some time. The version from before that says
	// what its confidence is worth on a game nobody tuned on. --explain FILE: that one for all.
	const old = v => require(path.join(WORK, '../explain/' + v)), X = value('--explain') ? require(path.resolve(value('--explain'))) : null;
	const explainer = group => X || { p1: old('e0.js'), p2: old('e0.js'), p3: old('e0.js'), p4: old('e1.js') }[writer(group)] || old('e3.js');
	let made = 0;
	const save = () => fs.writeFileSync(dictFile, JSON.stringify(names));
	process.on('exit', save);
	const minutes = +value('--minutes', 25), t0 = Date.now(), over = () => Date.now() - t0 > minutes * 60000;
	const note = (name, group, set, bad, good, extra, own) => {
		const g = LR.gather(bad, { compile: compileSource, FastEngine: FE, budget, noClock: true, model, own, explain: explainer(group) });
		const ok = bad === good;
		const row = { name, notes: g.notes.map(n => n.confidence), cost: Math.round(g.work.spent / 1000), group, set, ok, errs: g.errs, tag: extra || null, none: pack(g.none), c: [], rest: [], pos: 0, posRest: 0 };
		const say = ok ? () => null : judge(compileSource, g, bad, good);
		let k = 0, left = 0, tried = 0;
		const lines = ok ? new Set() : changedLines(bad, good);
		const others = g.cands.filter(c => !c.dyn);
		const cls = new Map();
		for (const c of g.cands) if (c.dyn) {
			const v = say(c);
			if (v) row.pos++;
			// members of a class count together, but one is enough to learn from when it is wrong
			const key = c.dyn.sig && !c.dyn.nothing ? c.dyn.sig + ':' + c.dyn.sig2 : 'x' + k++;
			cls.set(key, 1);
			row.c.push([v ? (v === 'same' ? 1 : 2) : 0, pack(Object.assign({}, c.f, c.dyn.g)), key, c.e.note === undefined ? -1 : c.e.note, c.e.tag + ' ' + (c.e.ch[0][0] + 1)]);
		}
		for (const c of others) { let v = null; const text = LR.applyTo(g.d.lines, c.e.ch); if (!ok) v = text.replace(/\s+/g, '').toLowerCase() === good.replace(/\s+/g, '').toLowerCase() ? 'same' : /^(sprite|level|switch|rule-order|rules|new|else)/.test(c.e.tag) || lines.has(c.e.ch[0][0]) && ++tried < 25 ? say(c) : null; if (v) row.posRest++; if (v || left++ % 4 === 0) row.rest.push([v ? 1 : 0, pack(c.f)]); }
		fs.appendFileSync(file, JSON.stringify(row) + '\n');
		if (made % 10 === 0) save();
		made++;
		if (made % 20 === 0) console.log(made, name, Math.round((Date.now() - t0) / 1000) + 's');
	};
	const good = correct();
	const ownOf = new Map();
	for (const g of good) if (g.set !== 'drill' && !ownOf.has(g.group)) ownOf.set(g.group, countsOf(g.src));
	// all that one writer adds is taken out
	const byWriter = new Map();
	for (const [k, c] of ownOf) if (/^p\d/.test(k)) { const w = writer(k); if (!byWriter.has(w)) byWriter.set(w, { shapes: {}, pieces: {}, wins: {} }); const s = byWriter.get(w); for (const a in c) for (const x in c[a]) s[a][x] = (s[a][x] || 0) + 1; }
	for (const k of ownOf.keys()) if (/^p\d/.test(k)) ownOf.set(k, byWriter.get(writer(k)));
	for (const g of broken()) { if (!g.right || done.has(g.name)) continue; if (over()) return; note(g.name, g.group, 'real', g.src, g.right, g.key.kind, ownOf.get(g.group)); }
	for (const g of good) { const name = 'ok:' + g.name; if (done.has(name) || g.set === 'demo' && (g.src.length > 6000 || LR.read(g.src).rules.length > 25)) continue; if (over()) return; const c = compileSource(g.src); if (c.errors.length || !c.state) continue; note(name, g.group, 'okay', g.src, g.src, null, ownOf.get(g.group)); }
	if (flag('--real')) return;
	// small games more often: they are what the helper meets
	const base = good.map(g => ({ g, rules: LR.read(g.src).rules.length, area: g.src.length })).filter(x => x.rules <= 25 && (x.g.set !== 'demo' || x.area < 6000));
	const weight = x => (x.g.set === 'practice' ? 1 : 0);
	const sum = base.reduce((s, x) => s + weight(x), 0);
	for (let i = 0; i < n; i++) {
		if (over()) return;
		let s = 7919 * (i + 1);
		const rnd = () => { s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0; return ((s ^ (s >>> 13)) >>> 0) / 4294967296; };
		rnd(); rnd();
		let x = rnd() * sum, k = 0;
		while (k < base.length - 1 && (x -= weight(base[k])) > 0) k++;
		const g = base[k].g, name = 'made:' + i;
		if (done.has(name)) continue;
		const b = breakIt(g.src, rnd, t);
		if (!b) { fs.appendFileSync(file, JSON.stringify({ name, skip: 1 }) + '\n'); continue; }
		note(name, g.group, 'made', b.text, g.src, b.tag, ownOf.get(g.group));
	}
	console.log('all there');
}

// What all games of one writer add to the tables
function ownOfWriters() {
	const by = {}, seen = new Set();
	for (const g of correct()) { if (g.set !== 'practice' || seen.has(g.group)) continue; seen.add(g.group); const s = by[writer(g.group)] = by[writer(g.group)] || { shapes: {}, pieces: {}, wins: {} }, c = countsOf(g.src); for (const a in c) for (const x in c[a]) s[a][x] = (s[a][x] || 0) + 1; }
	return by;
}
module.exports = { ownOfWriters, tables, shipped, loadTables, countsOf, WORK, OUT };
if (require.main === module) {
	if (argv[0] === 'tables') { const t = tables(); fs.writeFileSync(path.join(WORK, 'tables.json'), JSON.stringify(t)); const s = shipped(t); console.log(Object.entries(s).map(([k, v]) => k + ' ' + Object.keys(v).length).join(', '), JSON.stringify(s).length, 'bytes'); console.log(Object.entries(t.shapes).sort((a, b) => b[1] - a[1]).slice(0, 12)); }
	else if (argv[0] === 'cases') cases();
	else if (argv[0] === 'fit') require('./fit.js').main(argv.slice(1));
	else console.log('tables | cases | fit');
}
