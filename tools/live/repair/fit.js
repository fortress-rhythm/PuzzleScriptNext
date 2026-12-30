// The learning itself, on the cases that train.js wrote down.
//
// Every game is a choice between its edits and "nothing is wrong". The model gives
// each a sum of weights, and the chances are exp(sum) shared out (a conditional
// logit), with all edits that are right counted together. Two sets of weights: w1
// sees only what can be read off the text and decides which edits are worth playing;
// w2 decides at the end. A penalty on large weights keeps rare facts quiet.
'use strict';
const fs = require('fs');
const path = require('path');

function load(WORK) {
	const names = JSON.parse(fs.readFileSync(path.join(WORK, 'names.json'), 'utf8')), rows = [];
	const buf = fs.readFileSync(path.join(WORK, 'cases.jsonl'));
	for (let a = 0; a < buf.length;) { let b = buf.indexOf(10, a); if (b < 0) b = buf.length; if (b > a) { const r = JSON.parse(buf.toString('utf8', a, b)); if (!r.skip && ![r.none, ...r.c.map(x => x[1]), ...r.rest.map(x => x[1])].some(f => f.some((v, i) => i % 2 === 0 && v >= names.length))) rows.push(r); } a = b + 1; }
	return { names, rows };
}
const arg = (f, d) => process.argv.includes(f) ? process.argv[process.argv.indexOf(f) + 1] : d;
const LEAST = +arg('--least', 6), DROP = arg('--drop', null) && new RegExp(arg('--drop', null));
function group(name) { let h = 7; for (const c of name) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0; return h; }

// stage 2: probed edits and "nothing"; stage 1: all edits, text facts only
function build(rows, stage, names, all) {
	const set = [], often = new Uint16Array(names.length);
	for (const r of rows) { const seen = new Set(); for (const [, f] of r.c) for (let i = 0; i < f.length; i += 2) seen.add(f[i]); for (let i = 0; i < r.none.length; i += 2) seen.add(r.none[i]); for (const x of seen) often[x]++; }
	const F = names.map((n, i) => (stage === 2 || !/^[xyz]:/.test(n)) && often[i] >= LEAST && !(DROP && DROP.test(n)));
	for (const r of rows) {
		const items = [], pos = [], w = [];
		const add = (f, p, k) => { const id = [], v = []; for (let i = 0; i < f.length; i += 2) if (F[f[i]]) { id.push(f[i]); v.push(f[i + 1]); } items.push([Int32Array.from(id), Float32Array.from(v)]); pos.push(p ? 1 : 0); w.push(k); };
		if (stage === 2) {
			for (const [p, f] of r.c) add(f, p, 1);
			if (!r.errs) add(r.none, r.ok, 1);
		} else { if (r.ok) continue; for (const [p, f] of r.c) add(f, p, 1); for (const [p, f] of r.rest) add(f, p, p ? 1 : 4); }
		if (!pos.some(x => x) && !all) continue;
		set.push({ name: r.name, group: r.group,  set: r.set, ok: r.ok, errs: r.errs, tag: r.tag, items, pos, lw: w.map(Math.log), weight: 1, cls: r.c.map(c => c[2]), note: r.c.map(c => c[3]), what: r.c.map(c => c[4]), notes: r.notes || [], cost: r.cost });
	}
	return set;
}
function forward(s, w) {
	const n = s.items.length, z = new Float64Array(n);
	let top = -1e9;
	for (let i = 0; i < n; i++) { const [id, v] = s.items[i]; let x = s.lw[i]; for (let k = 0; k < id.length; k++) x += w[id[k]] * v[k]; z[i] = x; if (x > top) top = x; }
	let sum = 0, good = 0;
	for (let i = 0; i < n; i++) { z[i] = Math.exp(z[i] - top); sum += z[i]; if (s.pos[i]) good += z[i]; }
	return { z, sum, good };
}
function learn(set, size, o) {
	const w = new Float64Array(size), m = new Float64Array(size), v = new Float64Array(size), g = new Float64Array(size);
	if (o.prior) w.set(o.prior);
	const total = set.reduce((s, x) => s + x.weight, 0), order = set.map((_, i) => i);
	let step = 0, s = 1;
	const rnd = () => { s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0; return ((s ^ (s >>> 13)) >>> 0) / 4294967296; };
	const B = 24;
	for (let e = 0; e < o.epochs; e++) {
		for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
		const rate = o.rate * (1 - e / o.epochs) + o.rate * 0.03;
		for (let a = 0; a < order.length; a += B) {
			g.fill(0);
			let W = 0;
			for (let b = a; b < Math.min(a + B, order.length); b++) {
				const x = set[order[b]], f = forward(x, w);
				W += x.weight;
				for (let i = 0; i < x.items.length; i++) {
					const d = x.weight * (f.z[i] / f.sum - (x.pos[i] ? f.z[i] / Math.max(f.good, 1e-12) : 0));
					if (Math.abs(d) < 1e-7) continue;
					const [id, val] = x.items[i];
					for (let k = 0; k < id.length; k++) g[id[k]] += d * val[k];
				}
			}
			step++;
			const c1 = 1 - Math.pow(0.9, step), c2 = 1 - Math.pow(0.999, step);
			for (let k = 0; k < size; k++) {
				const gr = g[k] / W + o.l2 * (o.pen ? o.pen[k] : 1) * (w[k] - (o.prior ? o.prior[k] : 0)) * 2 / total;
				m[k] = 0.9 * m[k] + 0.1 * gr; v[k] = 0.999 * v[k] + 0.001 * gr * gr;
				w[k] -= rate * (m[k] / c1) / (Math.sqrt(v[k] / c2) + 1e-6);
			}
		}
	}
	return w;
}
// chance of the best edit (or of nothing), whether it is right
function test(set, w) {
	return set.map(s => {
		const f = forward(s, w);
		let best = 0;
		for (let i = 1; i < s.items.length; i++) if (f.z[i] > f.z[best]) best = i;
		const before = s.pos.reduce((n, p, i) => n + (p && f.z[i] >= f.z[best] ? 1 : 0), 0);
		let ahead = 0, bp = 0;
		for (let i = 0; i < s.items.length; i++) if (s.pos[i]) bp = Math.max(bp, f.z[i]);
		for (let i = 0; i < s.items.length; i++) if (!s.pos[i] && f.z[i] > bp) ahead++;
		const last = s.items.length - 1, noneP = s.errs ? 0 : f.z[last] / f.sum;
		return { name: s.name, set: s.set, ok: s.ok, right: !!s.pos[best], ahead, p: f.z[best] / f.sum, loss: -Math.log(Math.max(1e-9, f.good / f.sum)), noneP, before, w: s.weight };
	});
}
function show(title, t) {
	for (const k of [...new Set(t.map(x => x.set))]) {
		const l = t.filter(x => x.set === k), bad = l.filter(x => !x.ok), ok = l.filter(x => x.ok);
		const pc = (a, b) => b ? `${Math.round(1000 * a / b) / 10}% of ${b}` : '-';
		console.log(`${title} ${k}: broken, right first ${pc(bad.filter(x => x.right).length, bad.length)}, in 3 ${pc(bad.filter(x => x.ahead < 3).length, bad.length)}; correct, quiet ${pc(ok.filter(x => x.right || x.p < 0.5).length, ok.length)}; loss ${(l.reduce((s, x) => s + x.loss, 0) / l.length).toFixed(3)}`);
	}
	const b = [0, 0.2, 0.4, 0.6, 0.8, 1.01];
	console.log('   chance given -> right: ' + b.slice(1).map((hi, i) => { const l = t.filter(x => x.set !== 'made' && x.p >= b[i] && x.p < hi); return `${b[i]}+: ${l.filter(x => x.right).length}/${l.length}`; }).join('  '));
}
function weigh(set, o) { for (const s of set) s.weight = s.set === 'real' ? o.real : s.set === 'okay' ? (/^ok:p/.test(s.name) ? o.okay * 1.5 : o.okay) : o.made; }

// The answer as it is given: edits that play the same are one, the likeliest class first.
function answer(s, w) {
	const f = forward(s, w), by = new Map(), n = s.cls.length;
	for (let i = 0; i < n; i++) { let c = by.get(s.cls[i]); if (!c) by.set(s.cls[i], c = { p: 0, best: i }); c.p += f.z[i] / f.sum; if (f.z[i] > f.z[c.best]) c.best = i; }
	const list = [...by.values()].sort((a, b) => b.p - a.p), first = list[0];
	const rank = list.findIndex(c => s.pos[c.best]) + 1;
	const nt = i => { const k = s.note.indexOf(i); return k >= 0 && !!s.pos[k]; };
	const conf = s.notes[0] || 0;
	return { name: s.name, group: s.group, set: s.set, ok: s.ok, errs: s.errs, p: first ? first.p : 0, right: rank === 1, rank, none: s.errs ? 0 : f.z[n] / f.sum, what: first ? s.what[first.best] : '',
		note: first ? s.note[first.best] : -1, conf, xRight: nt(0), x3: nt(0) || nt(1) || nt(2), loss: -Math.log(Math.max(1e-6, f.good / f.sum)), list: list.slice(0, 3).map(c => [c.p, s.what[c.best], !!s.pos[c.best]]) };
}
const DENSE = /^(E:(?!kind)|[umsp]:|e:|[cdr]:[a-zA-Z]+$|b:[a-zA-Z]+$|z:[^|]+$|x:[^|]+$|g:|mends|mend$|none$|0:|atError$|offError$|atFirstError$|atWarning$|nm:[a-zA-Z]+$|dr:[a-zA-Z]+$|orphan$|l:(mends|breaks|conf\w+)$|w[bcd]:(sh|sameLayer|equal|short)$|v:want|y:)/;
const GROUPS = {
	'explain.js': /^E:/, 'cues in comments (word by edit)': /^[qQ]:/, 'comment against rule': /^(u[+\-0]?:|m:)/, 'messages against rules': /^s[+-]?:/, 'pairs of names': /^p:/, 'names': /^(nm|dr):/,
	'size of the edit': /^e:/, 'played: winnable': /^z:(winnable|unwinnable|allW|stillS|longer|shorter|instant|notInst)/, 'played: comes alive': /^z:(wakes|revives|sleeps|newRule|uses)/, 'played: all': /^[zy]:/, 'usual shapes': /^([bcd]:(sh|low|avg|strange|nowU|nowS)|w[bcd]:)/, 'sort of edit': /^[tag]:/,
};
const pct = (a, b) => `${a}/${b} ${Math.round(1000 * a / Math.max(1, b)) / 10}%`;
function sum(t) {
	const bad = t.filter(x => !x.ok), ok = t.filter(x => x.ok);
	return { first: bad.filter(x => x.right).length, three: bad.filter(x => x.rank && x.rank < 4).length, x: bad.filter(x => x.xRight).length, x3: bad.filter(x => x.x3).length, n: bad.length, ok: ok.length, loss: t.reduce((s, x) => s + x.loss, 0) / t.length };
}
// At which confidence to speak so that at most 2 in 100 correct games are bothered
function line(t, conf, share = 0.02) {
	const l = t.filter(x => x.ok).map(conf).sort((a, b) => b - a), k = Math.floor(l.length * share);
	return (l[k] || 0) + 1e-9;
}
function main(argv) {
	const T = require('./train.js'), WORK = T.WORK, { writer } = require('./data.js');
	const val = (f, d) => argv.includes(f) ? +argv[argv.indexOf(f) + 1] : d;
	const { names, rows } = load(WORK);
	const o = { real: val('--wreal', 4), okay: val('--wokay', 0.6), demo: val('--wdemo', 0.15), made: val('--wmade', 0.5), l2: val('--l2', 1), epochs: val('--epochs', 25), rate: val('--rate', 0.05) };
	const sparse = val('--sparse', 3);
	o.pen = Float64Array.from(names.map(n => DENSE.test(n) ? 1 : sparse));
	const two = build(rows, 2, names), one = build(rows, 1, names), all = build(rows.filter(r => r.set !== 'made'), 2, names, true);
	for (const s of two.concat(one)) s.weight = s.set === 'made' ? o.made : s.ok ? (writer(s.group) === 'demo' ? o.demo : o.okay) : o.real;
	console.log(`${rows.length} cases, ${names.length} facts. Outsiders' broken games whose answer is among the edits played: ${pct(rows.filter(r => r.set === 'real' && !r.ok && r.pos).length, rows.filter(r => r.set === 'real' && !r.ok).length)}`);
	const cut = 0.05, table = w => { const t = {}; names.map((n, i) => [n, w[i]]).filter(x => Math.abs(x[1]) >= cut).sort((a, b) => a[0] < b[0] ? -1 : 1).forEach(([n, x]) => { t[n] = Math.round(x * 100) / 100; }); return t; };
	const W = ['p1', 'p2', 'p3', 'p4', 'p5'];
	const cv = drop => {
		const out = [];
		const oo = drop ? Object.assign({}, o, { pen: Float64Array.from(o.pen, (p, i) => drop.test(names[i]) ? 1e5 : p) }) : o;
		if (drop) oo.off = names.map(n => drop.test(n));
		const strip = l => !drop ? l : l.map(s => Object.assign({}, s, { items: s.items.map(([id, v]) => { const k = []; id.forEach((x, i) => { if (!oo.off[x]) k.push(i); }); return [Int32Array.from(k, i => id[i]), Float32Array.from(k, i => v[i])]; }) }));
		const tw = strip(two), al = strip(all);
		for (const p of W) {
			const w = learn(tw.filter(s => writer(s.group) !== p), names.length, oo);
			out.push(...al.filter(s => writer(s.group) === p).map(s => answer(s, w)));
			if (argv.includes('--save') && !drop) { const w1 = learn(one.filter(s => writer(s.group) !== p), names.length, Object.assign({}, o, { epochs: 12 })); fs.writeFileSync(path.join(WORK, `fold-${p}.json`), JSON.stringify(Object.assign({ w1: table(w1), w2: table(w), k1: 1, unplayed: -3 }, T.loadTables()))); }
		}
		return out;
	};
	if (argv.includes('--cv')) {
		const t = cv(null);
		fs.writeFileSync(path.join(WORK, 'cv.json'), JSON.stringify(t));
		for (const p of W.concat('')) { const l = t.filter(x => !p || x.name.replace('ok:', '').startsWith(p)), s = sum(l), c = sum(l.filter(x => !x.errs)); console.log(`${p || 'all'}: first ${pct(s.first, s.n)} (explain alone ${pct(s.x, s.n)}); compiles: ${pct(c.first, c.n)} (${pct(c.x, c.n)}); in 3 ${pct(s.three, s.n)} (${pct(s.x3, s.n)}); loss ${s.loss.toFixed(3)}`); }
		gates(t);
		if (argv.includes('-v')) for (const x of t) if (!x.ok && !x.right) console.log('  ', x.name, `rank ${x.rank} none ${x.none.toFixed(2)} explain ${x.conf} ${x.xRight ? 'RIGHT' : ''}`, x.list.map(l => l[0].toFixed(2) + ' ' + l[1]).join(' | '));
		if (argv.includes('--ablate')) for (const [n, re] of Object.entries(GROUPS)) { const s = sum(cv(re)); console.log(`  without ${n}: first ${pct(s.first, s.n)}, in 3 ${pct(s.three, s.n)}, loss ${s.loss.toFixed(3)}`); }
		if (argv.includes('--only')) return;
	}
	const w2 = learn(two, names.length, o), w1 = learn(one, names.length, Object.assign({}, o, { epochs: 12 }));
	// what the chances are worth, and when to speak, from games by writers the weights hadn't seen
	const t = cv(null).filter(x => !/^ok:p\w+\/ok-/.test(x.name)), GATE = val('--gate', 0.5);
	const rest = t.filter(x => x.conf < GATE && !x.ok);
	let a = 1, b = 0;
	for (let i = 0; i < 4000; i++) { let ga = 0, gb = 0; for (const x of rest) { const q = Math.min(0.999, Math.max(0.001, x.p)), l = Math.log(q / (1 - q)), e = 1 / (1 + Math.exp(-(a * l + b))) - (x.right ? 1 : 0); ga += e * l; gb += e; } a -= 0.3 * ga / rest.length; b -= 0.3 * gb / rest.length; }
	const calm = t.filter(x => x.ok && x.conf < GATE).map(x => 1 - x.none).sort((x, y) => y - x), speak = Math.ceil(1000 * calm[Math.floor(calm.length * 0.005)]) / 1000;   // on top of explain.js's own false alarms
	const extra = { cal: [a, b].map(x => Math.round(x * 100) / 100), speak, sure: GATE };
	console.log('to ship:', JSON.stringify(extra));
	const model = Object.assign({ w1: table(w1), w2: table(w2), k1: 1, unplayed: -3 }, extra, T.shipped(T.loadTables()));
	fs.writeFileSync(path.join(WORK, 'last.json'), JSON.stringify(Object.assign({}, model, { w1: table(w1) })));
	write(model, T.OUT);
}
// explain.js alone when it is sure enough, the ranking otherwise
function gates(t) {
	const bad = t.filter(x => !x.ok), ok = t.filter(x => x.ok);
	for (const g of [0.5, 0.6, 0.7, 0.8, 0.9, 2]) {
		const alone = x => x.conf >= g, right = x => alone(x) ? x.xRight : x.right;
		const conf = x => alone(x) ? x.conf : x.p, slow = t.filter(x => !alone(x)).length;
		const l = line(t, x => alone(x) ? 1 : x.p), al = ok.filter(alone).length;
		console.log(`   explain alone from ${g === 2 ? 'never' : g}: first ${pct(bad.filter(right).length, bad.length)}; the rest shown from ${l.toFixed(2)}: shown and right ${pct(bad.filter(x => right(x) && (alone(x) || x.p >= l)).length, bad.length)}, false alarms ${pct(ok.filter(x => alone(x) || x.p >= l).length, ok.length)} (${al} from explain); slow part needed in ${pct(slow, t.length)}`);
		void conf;
	}
	console.log(`   explain alone, shown at 0.5+: right ${pct(bad.filter(x => x.conf >= 0.5 && x.xRight).length, bad.length)}, false alarms ${pct(ok.filter(x => x.conf >= 0.5).length, ok.length)}`);
	const b = [0, 0.2, 0.4, 0.6, 0.8, 1.01];
	console.log('   chance given -> right: ' + b.slice(1).map((hi, i) => { const l = t.filter(x => x.p >= b[i] && x.p < hi); return `${b[i]}+: ${l.filter(x => !x.ok && x.right).length}/${l.length}`; }).join('  '));
}
function write(model, file) {
	const s = `// Made by tools/live/repair/train.js. What repair.js has learned: weights for the facts it\n// notes about an edit (w1 before playing, w2 after), and in how many correct games each\n// shape of rule was seen. Don't edit by hand.\n'use strict';\nconst LiveRepairModel = ${JSON.stringify(model)};\nif (typeof module !== 'undefined' && module.exports) module.exports = LiveRepairModel;\n`;
	fs.writeFileSync(file, s);
	console.log('wrote', file, s.length, 'bytes');
}
module.exports = { answer, DENSE, main, load, build, learn, test, show, forward, group, weigh, write };
