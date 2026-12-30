#!/usr/bin/env node
// Reads whole games. On a correct game every promise should hold: one called broken was misread.
//   node tools/live/intent/games.js [-v] [--at 0.6] [--set p4]
'use strict';
const I = require('../../../src/js/live/intent.js'), FE = require('../../../src/js/live/fast_engine.js');
const { compileSource } = require('../check-explain.js'), D = require('../repair/data.js');
const argv = process.argv.slice(2), at = argv.includes('--at') ? +argv[argv.indexOf('--at') + 1] : 0.6, set = argv.includes('--set') ? argv[argv.indexOf('--set') + 1] : '';
if (argv.includes('--broken')) {
	// Broken games: a promise that is broken in the broken game and kept by the corrected one names the mistake
	const S = {};
	for (const g of D.broken().filter(g => !g.ok && g.right && g.name.includes(set))) {
		const c = compileSource(g.src), t = S[g.set] = S[g.set] || { games: 0, compile: 0, speaks: 0, names: 0, first: 0, other: 0 };
		t.games++; if (c.errors.length || !c.state) continue; t.compile++;
		const r = I.check(g.src, c, { FastEngine: FE, floor: at }); if (!r.broken.length) continue;
		r.broken.sort((a, b) => b.confidence - a.confidence);
		const fixed = I.prepare(g.right, null, { FastEngine: FE, promises: r.broken }).check(compileSource(g.right));
		t.speaks++; if (fixed.includes(true)) t.names++; else t.other++; if (fixed[0] === true) t.first++;
		if (argv.includes('-v')) r.broken.forEach((p, i) => console.log(`${fixed[i] === true ? 'NAMES' : '  no '} ${g.name}:${p.line} ${p.confidence} ${p.act} ${JSON.stringify(p.names)} "${p.said}"`));
	}
	const sum = {}; for (const k in S) for (const q in S[k]) sum[q] = (sum[q] || 0) + S[k][q]; console.log(S, 'all', sum); process.exit();
}
const T = {}, ms = [], work = [];
for (const g of D.correct().filter(g => g.set !== 'drill' && g.name.includes(set))) {
	const c = compileSource(g.src); if (c.errors.length || !c.state) continue;
	const t0 = process.cpuUsage(), r = I.check(g.src, c, { FastEngine: FE, floor: at }), u = process.cpuUsage(t0);
	ms.push((u.user + u.system) / 1000); work.push(r.work);
	const t = T[g.set] = T[g.set] || { games: 0, withPromise: 0, kept: 0, broken: 0, untestable: 0, gamesBroken: 0 };
	t.games++; if (r.kept.length + r.broken.length + r.untestable.length) t.withPromise++;
	for (const k of ['kept', 'broken', 'untestable']) t[k] += r[k].length;
	if (r.broken.length) t.gamesBroken++;
	if (argv.includes('-v')) for (const p of r.broken) console.log(`${g.name}:${p.line} ${p.confidence} ${JSON.stringify(Object.assign({ act: p.act }, p.names, Object.fromEntries(I.HAS[p.act].filter(k => p[k] !== undefined).map(k => [k, p[k]]))))} "${p.said}"`);
}
console.log(T); const m = l => { l.sort((a, b) => a - b); return [l[l.length >> 1], l[Math.floor(l.length * 0.9)], l[l.length - 1]].map(x => Math.round(x)).join('/'); };
console.log('ms median/90%/most', m(ms), 'moves played', m(work));
