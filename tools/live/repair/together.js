#!/usr/bin/env node
// explain.js alone against both together, on the same games, each with weights learned without
// any game of its writer (first: train.js fit --cv --save). Goes on where it stopped.
//   node tools/live/repair/together.js --out file [--budgets 400,150] [--minutes 20] [--only name]
// Older versions of explain.js, from before a writer's games were known, can be put in $REPAIR_WORK/../explain (e0, e1, e3).
'use strict';
const fs = require('fs');
const path = require('path');
const LR = require('../../../src/js/live/repair.js');
const FE = require('../../../src/js/live/fast_engine.js');
const { compileSource } = require('../check-explain.js');
const { broken, writer } = require('./data.js');
const { judge } = require('./match.js');
const { WORK, ownOfWriters } = require('./train.js');
const argv = process.argv.slice(2), value = (f, d) => argv.includes(f) ? argv[argv.indexOf(f) + 1] : d;
const EX = v => require(path.join(WORK, '../explain/' + v)), VER = { p1: 'e0.js', p2: 'e0.js', p3: 'e0.js', p4: 'e1.js', p5: 'e3.js' };
const file = value('--out', path.join(WORK, 'together.jsonl')), budgets = value('--budgets', '400,150').split(',').map(Number);
const done = new Set(fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l).name) : []);
const own = ownOfWriters(), models = {};
for (const p in VER) models[p] = JSON.parse(fs.readFileSync(path.join(WORK, `fold-${p}.json`), 'utf8'));
const cpu = f => { const c = process.cpuUsage(), r = f(), u = process.cpuUsage(c); return [r, Math.round((u.user + u.system) / 1000)]; };
const list = broken().filter(g => g.right);
const games = list.concat(list.filter(g => !g.ok).map(g => ({ name: g.name + '+', group: g.group, set: g.set, src: g.right, right: g.right, ok: true }))).filter(g => !argv.includes('--only') || g.name.includes(value('--only')));
const t0 = Date.now(), limit = +value('--minutes', 25) * 60000;
for (const g of games) {
	if (done.has(g.name)) continue;
	if (Date.now() - t0 > limit) { console.log('time is up'); break; }
	const w = writer(g.group), compiled = compileSource(g.src);
	const [said, xcpu] = cpu(() => EX(VER[w]).explain(g.src, compiled, { compile: compileSource, budget: 1000 }));
	const out = { name: g.name, w, ok: g.ok, errs: compiled.errors.length > 0, conf: said[0] ? said[0].confidence : 0, xcpu, by: {} };
	for (const b of budgets) {
		const [r, c] = cpu(() => LR.rank(g.src, { compile: compileSource, FastEngine: FE, budget: b, said, model: models[w], own: own[w], noClock: true, debug: true }));
		const o = out.by[b] = { cpu: c, none: r.none, p: r.list[0] ? r.list[0].p : 0, what: r.list[0] ? r.list[0].c.e.tag : '', rank: 0 };
		if (g.ok) continue;
		const say = judge(compileSource, r.g, g.src, g.right), hit = l => l.slice(0, 8).some(x => say(x));
		o.rank = r.list.slice(0, 12).findIndex(x => hit(x.l)) + 1;
		if (!out.x) out.x = said.slice(0, 3).map((n, i) => { const x = r.g.cands.find(y => y.e.note === i); return !!(x && say(x)); });
	}
	fs.appendFileSync(file, JSON.stringify(out) + '\n');
}
