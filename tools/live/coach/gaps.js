#!/usr/bin/env node
// Do the checks of the exercises let wrong rules through?
//   node tools/live/coach/gaps.js --extras           every working solution and every answer in drills/ passes extra-checks.js
//   node tools/live/coach/gaps.js [--old] [--drill 04] [-v]
//        small changes to working solutions that pass every check and yet, on random boards, play differently from
//        every working solution where those all agree. --old: with the checks of drills/ alone.
'use strict';
const fs = require('fs'), path = require('path'), ROOT = path.join(__dirname, '../../..'), { build, options } = require('./check.js'), C = require(ROOT + '/src/js/live/coach.js'), EXTRA = require('./extra-checks.js'), GOOD = require('./solutions.js');
const argv = process.argv.slice(2), val = f => argv.includes(f) ? argv[argv.indexOf(f) + 1] : null, base = src => { const d = options.exercises.find(src); return { id: d.id, start: d.start, title: d.title, cases: d.cases.slice() }; };
let bad = 0;
if (argv.includes('--extras')) {
	const files = fs.readdirSync(ROOT + '/drills/answers').filter(f => /^\d\d-.*\.txt$/.test(f)).map(f => ['drills/answers/' + f, fs.readFileSync(ROOT + '/drills/answers/' + f, 'utf8').replace(/\r\n?/g, '\n')]).concat(GOOD.map((g, i) => [`solution ${i} of ${g.d}: ${g.r.join(' ; ')}`, build(g)]));
	for (const [name, src] of files) {
		const d = base(src), n = d.cases.length; d.cases = d.cases.concat(EXTRA[d.id]);
		const r = C.bench(d, options).run(C.readLines(src));
		if (!r) { bad++; console.log('CANNOT RUN', name); } else r.pass.forEach((p, i) => { if (!p) { bad++; console.log(i < n ? 'FAILS A CHECK OF THE DRILL' : 'FAILS AN EXTRA CHECK', name, '|', d.cases[i].name); } });
	}
	console.log(`${files.length} solutions, ${Object.values(EXTRA).flat().length} extra checks, ${bad} failures`); process.exit(bad ? 1 : 0);
}
let seed = 11; const rnd = n => { seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0; return ((seed ^ (seed >>> 13)) >>> 0) % n; };
const sum = {};
for (const id of Object.keys(EXTRA)) {
	if (val('--drill') && val('--drill') !== id) continue;
	const mine = GOOD.filter(g => g.d === id), first = build(mine[0]), d = base(first), glyphs = [...new Set(d.cases.flatMap(c => c.map.join('')).join(''))].filter(g => !'#P.Q'.includes(g)), boards = [];
	for (let k = 0; k < 70; k++) { const rows = Array.from({ length: 4 }, () => Array.from({ length: 5 }, () => { const x = rnd(20); return x < 11 ? '.' : x < 13 ? '#' : glyphs[rnd(glyphs.length)]; })); rows[rnd(4)][rnd(5)] = id === '07' && k % 3 === 0 ? 'Q' : 'P'; if (id === '09') { let m = 0; for (const r of rows) r.forEach((x, i) => { if (x === 'M' && m++) r[i] = '.'; }); }      // between two magnets nobody says what should happen
		boards.push({ name: 'b' + k, map: ['#######', ...rows.map(r => '#' + r.join('') + '#'), '#######'], keys: Array.from({ length: 1 + rnd(3) }, () => 'UDLR'[rnd(4)]).join('') + (id === '08' ? 'X' : ''), expect: 'win' }); }
	const look = C.bench({ cases: boards }, options), check = C.bench({ cases: d.cases.concat(argv.includes('--old') ? [] : EXTRA[id]) }, options), ends = mine.map(g => look.run(C.readLines(build(g))));
	mine.forEach((g, i) => { if (!ends[i]) console.log('goes round and round on a random board:', id, g.r.join(' ; ')); });
	const agree = boards.map((b, i) => ends.every(e => e && e.ends[i] === ends[0].ends[i]) ? i : -1).filter(i => i >= 0), seen = new Set();
	let tried = 0, pass = 0; const gaps = [];
	for (const g of mine) {
		const lines = C.readLines(build(g)); if (!check.run(lines)) continue; const { w } = C.known(lines, d, check.state);
		for (const e of C.changes(lines, w)) {
			if (e.cost > 2.5 || e.add || /^layer/.test(e.what.t) || e.what.cmd === 'win') continue;      // other lists number the things differently; and nobody writes win there
			const l = C.apply(lines, e), r = check.run(l); tried++;
			if (!r || !r.pass.every(Boolean)) continue;
			pass++;
			const q = look.run(l); if (!q) continue;
			const off = agree.filter(i => q.ends[i] !== ends[0].ends[i]);
			if (off.length) { const t = e.swap ? 'swap ' + e.swap : l.map(x => x.code).filter((x, i) => x !== (lines[i] || {}).code).slice(0, 2).join(' + ') || '(line out)'; if (!seen.has(t)) { seen.add(t); gaps.push([off.length, t, boards[off[0]], lines[e.line].code]); } }
		}
	}
	sum[id] = `${gaps.length} (of ${tried} changes, ${pass} pass; solutions agree on ${agree.length} of ${boards.length} boards)`;
	if (argv.includes('-v')) for (const [n, t, b, was] of gaps.sort((a, b) => b[0] - a[0]).slice(0, +val('--top') || 14)) console.log(id, n, t, '   WAS', was, '  e.g.', b.map.slice(1, -1).join('/'), b.keys);
}
console.log('changes that pass every check and play wrong:', sum);
