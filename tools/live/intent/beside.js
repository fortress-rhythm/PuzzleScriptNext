#!/usr/bin/env node
// What intent.js adds to explain.js: as a finder of its own, and as a judge of explain.js's notes.
//   node tools/live/intent/beside.js run K N out.json [explain.js]   every N-th game from K, notes through the real worker.js
//   node tools/live/intent/beside.js sum out1.json out2.json
'use strict';
const fs = require('fs'), argv = process.argv.slice(2);
if (argv[0] === 'run') {
	const D = require('../repair/data.js'), LR = require('../../../src/js/live/repair.js'), { judge, changedLines } = require('../repair/match.js');
	const I = require('../../../src/js/live/intent.js'), FE = require('../../../src/js/live/fast_engine.js'), { compileSource } = require('../check-explain.js');
	const W = require('../worker-path.js').makeWorker(argv[4] ? { 'explain.js': argv[4] } : undefined), rows = [];
	let id = 0;
	const notes = src => { W.out.length = 0; id++; W.post({ type: 'game', id, source: src, rules: 'r' + id }); W.post({ type: 'insight', id, what: 'explain', budget: 1500, key: 'k' }); const a = W.out.find(m => m.type === 'insight') || {}; if (a.failed) throw new Error(a.failed); return JSON.parse(JSON.stringify(a.list || [])); };
	const games = [];
	for (const g of D.broken()) { if (g.ok) games.push(g); else { games.push(g); if (g.right) games.push({ name: g.name + '+', set: g.set, src: g.right, ok: true }); } }
	games.forEach((g, n) => {
		if (n % +argv[2] !== +argv[1]) return;
		const list = notes(g.src), c = compileSource(g.src), row = { name: g.name, ok: !!g.ok, noRight: !g.ok && !g.right, notes: [], broken: [] };
		let right = () => 0;
		if (!g.ok && g.right) {
			// the same marking as tools/live/repair/compare.js
			const lines = changedLines(g.src, g.right), say = judge(compileSource, { d: LR.study(LR.read(g.src)), sigOf: () => null }, g.src, g.right), d = LR.read(g.src);
			right = s => { const place = lines.has(s.line - 1), sec = d.section[s.line - 1]; if (s.fix) { const ch = [s.fix].concat(s.fix.more || []).map(c => [c.line - 1, c.after]); if (say({ e: { ch, tag: 'explain', names: [] }, dyn: null })) return 2; return place && ['objects', 'levels', 'top'].includes(sec) ? 1 : 0; } return place ? 1 : 0; };
		}
		const ok = !c.errors.length && c.state, r = ok ? I.check(g.src, c, { FastEngine: FE, floor: 0.4 }) : { broken: [], kept: [] };
		const good = g.right && r.broken.length ? I.prepare('', null, { FastEngine: FE, promises: r.broken }).check(compileSource(g.right)) : [];
		row.broken = r.broken.map((p, i) => ({ s: p.confidence, names: !g.ok && good[i] === true, said: p.said }));
		const all = r.broken.concat(r.kept), asked = all.length ? I.prepare('', null, { FastEngine: FE, promises: all }) : null;
		row.kept = r.kept.map(p => p.confidence);
		for (const s of list) {
			const q = { conf: s.confidence, kind: s.kind, line: s.line, right: right(s), title: s.title, fix: !!s.fix };
			if (s.fix && asked) { const c2 = compileSource(LR.applyTo(g.src.split('\n'), [s.fix].concat(s.fix.more || []).map(c => [c.line - 1, c.after]))); if (!c2.errors.length && c2.state) { const v = asked.check(c2); q.after = v.slice(0, r.broken.length); q.keptAfter = v.slice(r.broken.length); } }
			row.notes.push(q);
		}
		rows.push(row);
	});
	fs.writeFileSync(argv[3], JSON.stringify(rows));
} else {
	const R = argv.slice(1).flatMap(f => JSON.parse(fs.readFileSync(f, 'utf8'))), B = R.filter(r => !r.ok), K = R.filter(r => r.ok), n = (l, f) => l.filter(f).length;
	const shown = r => r.notes.filter(s => s.conf >= 0.5), named = r => shown(r).some(s => s.right), under = r => !named(r) && r.notes.some(s => s.right);
	console.log(`explain.js alone: ${B.length} broken games (${n(B, r => r.noRight)} have no corrected version, so count as not named): named at 0.5+ ${n(B, named)} (top note ${n(B, r => shown(r)[0] && shown(r)[0].right)}), right only below 0.5 ${n(B, under)}, not named ${n(B, r => !named(r) && !under(r))}; correct games ${K.length}, something said at 0.5+ in ${n(K, r => shown(r).length)}`);
	for (const t of [0.5, 0.6, 0.7]) {
		const br = r => r.broken.filter(p => p.s >= t), N = B.filter(r => br(r).some(p => p.names));
		console.log(`\n== ${t} as finder: names ${N.length}: (a) explain.js has it at 0.5+ ${n(N, named)}, (b) only below 0.5 ${n(N, under)}, (c) not at all ${n(N, r => !named(r) && !under(r))}; new false alarms: correct games where explain.js is quiet ${n(K, r => br(r).length && !shown(r).length)}, wrong in broken games where it is quiet ${n(B, r => br(r).length && !br(r).some(p => p.names) && !shown(r).length)}`);
		for (const r of N.filter(r => !named(r))) console.log(`     ${under(r) ? '(b)' : '(c)'} ${r.name} ${JSON.stringify(br(r).find(p => p.names).said)} | explain.js: ${r.notes.slice(0, 3).map(s => `${s.conf.toFixed(2)} ${s.kind}${s.right ? ' RIGHT' : ''}`).join(', ') || 'nothing'}`);
		const vouched = (r, s) => !!s.after && s.after.some((v, i) => v === true && r.broken[i].s >= t) && !s.keptAfter.some((v, i) => v === false && r.kept[i] >= t);
		const low = r => r.notes.filter(s => s.conf < 0.5 && vouched(r, s))[0];
		const lifts = B.filter(low), k = K.filter(low);
		console.log(`   as judge: notes below 0.5 it lifts, first per game: right ${n(lifts, r => low(r).right)} (in games not named yet ${n(lifts, r => low(r).right && !named(r))}), wrong ${n(lifts, r => !low(r).right)}; correct games accused ${k.length} (new ${n(k, r => !shown(r).length)})`);
		for (const r of lifts.concat(k)) console.log(`     lifts ${r.ok ? 'CORRECT GAME' : low(r).right ? 'right' : 'WRONG'} ${r.name} ${low(r).conf.toFixed(2)} ${low(r).kind}: ${low(r).title}`);
		const all = l => l.flatMap(r => r.notes.map(s => [r, s])), up = all(B).filter(([r, s]) => vouched(r, s));
		console.log(`   all notes it vouches for in broken games: right ${n(up, ([, s]) => s.right)}, wrong ${n(up, ([, s]) => !s.right)}`);
		const spoils = (r, s) => !!s.keptAfter && s.keptAfter.some((v, i) => v === false && r.kept[i] >= t), sp = all(B).filter(([r, s]) => spoils(r, s)), sk = all(K).filter(([r, s]) => spoils(r, s));
		console.log(`   the other way, notes whose fix breaks a kept promise: right ${n(sp, ([, s]) => s.right)}, wrong ${n(sp, ([, s]) => !s.right)} (at 0.5+: right ${n(sp, ([, s]) => s.right && s.conf >= 0.5)}, wrong ${n(sp, ([, s]) => !s.right && s.conf >= 0.5)}), in correct games ${sk.length} (at 0.5+ ${n(sk, ([, s]) => s.conf >= 0.5)})`);
	}
}
