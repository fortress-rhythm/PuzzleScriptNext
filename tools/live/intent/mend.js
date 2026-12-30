#!/usr/bin/env node
// A broken promise counts for more when one small change makes it hold and leaves the kept ones alone.
// Takes the changes from repair.js; says how much that sorts true findings from misreadings.
//   node tools/live/intent/mend.js [-v] [--floor 0.2]
'use strict';
const I = require('../../../src/js/live/intent.js'), FE = require('../../../src/js/live/fast_engine.js'), LR = require('../../../src/js/live/repair.js');
const { compileSource } = require('../check-explain.js'), D = require('../repair/data.js');
const argv = process.argv.slice(2), floor = argv.includes('--floor') ? +argv[argv.indexOf('--floor') + 1] : 0.2, rows = [];
const all = D.broken().filter(g => g.right), games = all.filter(g => !g.ok).concat(D.correct().filter(g => g.set === 'practice').map(g => Object.assign({}, g, { ok: true })));
for (const g of games) {
	const c = compileSource(g.src); if (c.errors.length || !c.state) continue;
	const r = I.check(g.src, c, { FastEngine: FE, floor }); if (!r.broken.length) { rows.push({ g: g.name, ok: g.ok, l: [] }); continue; }
	const G = LR.gather(g.src, { compile: compileSource, FastEngine: FE, budget: 60, noClock: true, probes: 0 }), l = [];
	const right = g.ok ? null : I.prepare('', null, { FastEngine: FE, promises: r.broken }).check(compileSource(g.right));
	r.broken.forEach((p, i) => {
		const names = new Set([].concat(p.what || [], p.to || [], p.by || [])), t = I.prepare('', null, { FastEngine: FE, promises: [p].concat(r.kept) });
		const near = G.cands.map(x => x.e).filter(e => !e.bare && e.ch.length < 8 && e.ch.some(([n]) => { const s = G.d.section[n]; return p.lines.includes(n + 1) || (p.act === 'goal' ? s === 'winconditions' : s === 'rules' && !p.lines.length) && [...names].some(x => String(G.d.lines[n]).toLowerCase().includes(x)) || s === 'collisionlayers' || s === 'legend'; })).slice(0, 220);
		let by = null, tried = 0;
		for (const e of near) { const c2 = compileSource(LR.applyTo(G.d.lines, e.ch)); tried++; if (c2.errors.length || !c2.state) continue; const k = t.check(c2); if (k[0] === true && !k.slice(1).includes(false)) { by = e; break; } }
		l.push({ s: p.confidence, by: by && by.tag, names: right ? right[i] === true : false, act: p.act, said: p.said, tried });
	});
	rows.push({ g: g.name, ok: g.ok, l });
	if (argv.includes('-v')) for (const p of l) if (p.by) console.log(g.ok ? '  correct' : p.names ? 'NAMES' : '  other', g.name, p.s, p.act, p.by, JSON.stringify(p.said));
}
const B = rows.filter(r => !r.ok), K = rows.filter(r => r.ok);
for (const need of [false, true]) for (const t of [0.2, 0.3, 0.4, 0.5, 0.6, 0.7]) { const f = r => r.l.filter(p => p.s >= t && (!need || p.by)); console.log(`${need ? 'mendable' : 'any     '} from ${t}: broken games that compile where it names the mistake ${B.filter(r => f(r).some(p => p.names)).length}/${B.length}, speaks of something else ${B.filter(r => f(r).length && !f(r).some(p => p.names)).length}; correct games disturbed ${K.filter(r => f(r).length).length}/${K.length}`); }
