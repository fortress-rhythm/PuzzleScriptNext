#!/usr/bin/env node
// Scores the repairs on games broken by other writers.
//   node tools/live/repair/eval.js [--set p4] [--held] [--model file] [--out file] [-v] [--alarms]
// --held looks at the games kept aside (p1/closed and p5): only for a final score.
// --alarms: correct games, how often something is said at 0.5 or more.
// right: the first edit is the answer. place: it changes a line the answer changes.
'use strict';
const fs = require('fs');
const LR = require('../../../src/js/live/repair.js');
const FE = require('../../../src/js/live/fast_engine.js');
const { compileSource } = require('../check-explain.js');
const { broken, correct } = require('./data.js');
const { judge, changedLines } = require('./match.js');
const argv = process.argv.slice(2), flag = f => argv.includes(f), value = f => flag(f) ? argv[argv.indexOf(f) + 1] : null;
const model = value('--model') ? require(require('path').resolve(value('--model'))) : LR.model || LR.HAND;
const budget = +(value('--budget') || 1000);

// --folds: each game with the weights learned without it (train.js fit --cv --save)
const { WORK, countsOf } = require('./train.js'), { group } = require('./fit.js');
const folds = flag('--folds') ? [0, 1, 2, 3, 4].map(k => JSON.parse(fs.readFileSync(WORK + '/fold' + k + '.json', 'utf8'))) : null;
const ownOf = g => g.right ? countsOf(g.right) : countsOf(g.src);

function one(g) {
	const t0 = Date.now(), c0 = process.cpuUsage(), r = LR.rank(g.src, { compile: compileSource, FastEngine: FE, budget, debug: true, model: folds ? folds[group(g.group) % folds.length] : model, own: folds ? ownOf(g) : null, noClock: true }), ms = Date.now() - t0, cu = process.cpuUsage(c0), cpu = (cu.user + cu.system) / 1000;
	const out = { name: g.name, set: g.set, ok: g.ok, compiles: !r.g.errs, none: r.none, ms, cpu, work: Math.round(r.g.work.spent / 1000), p: r.list[0] ? r.list[0].p : 0, first: r.edits[0] };
	if (g.ok) { out.right = out.p < 0.5; return out; }
	const lines = changedLines(g.src, g.right), say = judge(compileSource, r.g, g.src, g.right);
	out.rank = 0;
	r.list.slice(0, 12).some((x, i) => { if (x.l.slice(0, 6).some(c => say(c))) { out.rank = i + 1; return true; } return false; });
	out.right = out.rank === 1;
	out.place = !!r.list[0] && r.list[0].l.slice(0, 1).some(c => c.e.ch.some(x => lines.has(x[0])));
	out.said = out.p >= out.none;
	return out;
}
function report(title, res) {
	const pc = (a, b) => `${a} of ${b} (${Math.round(100 * a / Math.max(1, b))}%)`, bad = res.filter(r => !r.ok), ok = res.filter(r => r.ok);
	console.log(`\n${title}`);
	for (const [n, l] of [['all broken', bad], ['compile but misbehave', bad.filter(r => r.compiles)], ['do not compile', bad.filter(r => !r.compiles)]])
		console.log(`  ${n}: right first ${pc(l.filter(r => r.right).length, l.length)}, in the first 3 ${pc(l.filter(r => r.rank && r.rank < 4).length, l.length)}, right line first ${pc(l.filter(r => r.place || r.right).length, l.length)}, right and said at 0.5+ ${pc(l.filter(r => r.right && r.p >= 0.5).length, l.length)}`);
	if (ok.length) console.log(`  correct games: something said at 0.5+ in ${pc(ok.filter(r => r.p >= 0.5).length, ok.length)}, "nothing wrong" below 0.5 in ${pc(ok.filter(r => r.none < 0.5).length, ok.length)}`);
	const steps = [0, 0.2, 0.4, 0.6, 0.8, 1.01];
	console.log('  said at -> right: ' + steps.slice(1).map((hi, i) => { const l = res.filter(r => r.p >= steps[i] && r.p < hi); return `${steps[i]}+: ${l.filter(r => !r.ok && r.right).length}/${l.length}`; }).join('  '));
	const ms = res.map(r => r.ms).sort((a, b) => a - b);
	if (ms.length) console.log(`  time: median ${ms[ms.length >> 1]} ms, 9 in 10 under ${ms[Math.floor(ms.length * 0.9)]} ms, slowest ${ms[ms.length - 1]} ms`);
}
module.exports = { one, report };
if (require.main === module) {
	let list = flag('--alarms') ? correct().filter(g => g.set !== 'drill').map(g => Object.assign(g, { ok: true })) : broken({ held: flag('--held') }).filter(g => g.right);
	if (value('--set')) list = list.filter(g => g.name.includes(value('--set')));
	const res = [];
	for (const g of list) {
		const r = one(g);
		res.push(r);
		if (flag('-v') && !(r.right && r.p >= 0.5 && !r.ok) && !(r.ok && r.p < 0.3)) console.log(`${r.right ? 'ok  ' : 'MISS'} ${r.name} none ${r.none} rank ${r.rank} ${r.first ? `${r.p.toFixed(2)} ${r.first.detail} ${r.first.line}: ${JSON.stringify(r.first.before)} => ${JSON.stringify(r.first.after)}` : ''}${g.ok ? '' : `\n       KEY ${JSON.stringify(g.key.fix)}`}`);
	}
	if (value('--out')) fs.writeFileSync(value('--out'), JSON.stringify(res));
	const sets = [...new Set(res.map(r => r.set))];
	if (sets.length > 1) for (const s of sets) report(s, res.filter(r => r.set === s));
	report('together', res);
}
