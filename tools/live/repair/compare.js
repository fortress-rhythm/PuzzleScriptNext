#!/usr/bin/env node
// repair.js and explain.js side by side on the same games, and where one is right and the other wrong.
//   node tools/live/repair/compare.js [--held] --set p5 [--out file]
// The broken games are followed by their corrected versions, on which both should keep quiet.
// explain.js is right when its first note's fix makes the game play like the corrected one, or, where it
// offers no fix or many answers are as good (a sprite, a level), when the note is at the right line.
'use strict';
const fs = require('fs');
const LR = require('../../../src/js/live/repair.js');
const FE = require('../../../src/js/live/fast_engine.js');
const LiveExplain = require('../../../src/js/live/explain.js');
const { compileSource } = require('../check-explain.js');
const { broken } = require('./data.js');
const { judge, changedLines } = require('./match.js');
const { one, report } = require('./eval.js');
const argv = process.argv.slice(2), value = f => argv.includes(f) ? argv[argv.indexOf(f) + 1] : null;

function explained(g) {
	const t = process.cpuUsage(), compiled = compileSource(g.src);
	const said = LiveExplain.explain(g.src, compiled, { compile: compileSource, budget: 20000 });
	const cpu = process.cpuUsage(t).user / 1000;
	const out = { name: g.name, n: said.length, conf: said[0] ? said[0].confidence : 0, cpu, kind: said[0] && said[0].kind, line: said[0] && said[0].line };
	if (g.ok) return out;
	const lines = changedLines(g.src, g.right), say = judge(compileSource, { d: LR.study(LR.read(g.src)), sigOf: () => null }, g.src, g.right), d = LR.read(g.src);
	const right = s => {
		const place = lines.has(s.line - 1), sec = d.section[s.line - 1];
		if (s.fix) {
			const ch = [s.fix].concat(s.fix.more || []).map(c => [c.line - 1, c.after]);
			if (say({ e: { ch, tag: 'explain', names: [] }, dyn: null })) return 2;
			return place && (sec === 'objects' || sec === 'levels' || sec === 'top') ? 1 : 0;
		}
		return place ? 1 : 0;
	};
	const v = said.slice(0, 6).map(right);
	out.right = v[0] > 0; out.rank = v.findIndex(x => x > 0) + 1; out.place = !!said[0] && lines.has(said[0].line - 1); out.byFix = v[0] === 2;
	return out;
}
const list = broken({ held: argv.includes('--held') }).filter(g => g.right && (!value('--set') || g.name.startsWith(value('--set'))));
const only = value('--only');
const games = list.concat(list.filter(g => !g.ok).map(g => ({ name: g.name + '+', group: g.group, set: g.set + ' working', src: g.right, right: g.right, ok: true, key: {} }))).filter(g => !only || g.name.includes(only));
const res = [];
for (const g of games) {
	const c = process.cpuUsage(), r = one(g);
	void c;
	r.explain = explained(g);
	res.push(r);
	if (value('--out')) fs.writeFileSync(value('--out'), JSON.stringify(res));
}
const bad = res.filter(r => !r.ok), oks = res.filter(r => r.ok && !/working/.test(r.set)), work = res.filter(r => /working/.test(r.set));
const pc = (a, b) => `${a} of ${b} (${Math.round(100 * a / Math.max(1, b))}%)`, med = l => { l.sort((a, b) => a - b); return `median ${Math.round(l[l.length >> 1])} ms, 9 in 10 under ${Math.round(l[Math.floor(l.length * 0.9)])} ms, slowest ${Math.round(l[l.length - 1])} ms`; };
report('repair.js', res);
const X = r => r.explain;
console.log('\nexplain.js');
console.log(`  right first ${pc(bad.filter(r => X(r).right).length, bad.length)} (${bad.filter(r => X(r).byFix).length} by a fix that plays right), in the first 3 ${pc(bad.filter(r => X(r).rank && X(r).rank < 4).length, bad.length)}, right line first ${pc(bad.filter(r => X(r).place).length, bad.length)}, right and at 0.5+ ${pc(bad.filter(r => X(r).right && X(r).conf >= 0.5).length, bad.length)}`);
console.log(`  compile but misbehave: ${pc(bad.filter(r => r.compiles && X(r).right).length, bad.filter(r => r.compiles).length)}; do not compile: ${pc(bad.filter(r => !r.compiles && X(r).right).length, bad.filter(r => !r.compiles).length)}`);
for (const [n, l] of [['unusual correct games', oks], ['corrected games', work]]) console.log(`  ${n}, false alarms at 0.5+: explain ${pc(l.filter(r => X(r).conf >= 0.5).length, l.length)}, repair ${pc(l.filter(r => r.p >= 0.5).length, l.length)}; repair's first edit likelier than "nothing": ${pc(l.filter(r => r.p > r.none).length, l.length)}`);
console.log('  said at -> right: ' + [0, 0.2, 0.4, 0.6, 0.8].map(a => { const l = res.filter(r => X(r).n && X(r).conf >= a && X(r).conf < a + 0.2 + (a === 0.8 ? 1 : 0)); return `${a}+: ${l.filter(r => !r.ok && X(r).right).length}/${l.length}`; }).join('  '));
for (const [n, l] of [['all broken', bad], ['compile but misbehave', bad.filter(r => r.compiles)], ['do not compile', bad.filter(r => !r.compiles)]]) console.log(`${n}: both right ${l.filter(r => r.right && X(r).right).length}, only repair ${l.filter(r => r.right && !X(r).right).length}, only explain ${l.filter(r => !r.right && X(r).right).length}, neither ${l.filter(r => !r.right && !X(r).right).length} (of ${l.length})`);
console.log('processor time: repair ' + med(res.map(r => r.cpu)) + '; explain ' + med(res.map(r => X(r).cpu)));
