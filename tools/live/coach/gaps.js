#!/usr/bin/env node
// Do the checks of the exercises let wrong rules through?
//   node tools/live/coach/gaps.js --extras           every working solution and every answer in drills/ passes extra-checks.js
//   node tools/live/coach/gaps.js [--old] [--drill 04] [-v]
//        small changes to working solutions that pass every check and yet, on random boards, play differently from
//        every working solution where those all agree. --old: with the checks of drills/ alone.
//   node tools/live/coach/gaps.js --starter [--old] [--without other-checks.js] [-v]
//        wrong versions of the rules and win conditions that the exercises come with (not 08 and 11, those are to be mended):
//        how many pass every check? --without: with the checks in that file in place of extra-checks.js.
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
if (argv.includes('--starter')) {
	const X = val('--without') ? require(path.resolve(val('--without'))) : EXTRA, sum = {};
	// other ways to write the push that go wrong: too far, through walls, over things, only the thing, ...
	const pushes = (P, C, pre) => [`[ > ${P} | ${C} | ] -> [ > ${P} | | > ${C} ]`, `[ > ${P} | ${C} | ] -> [ | > ${P} | > ${C} ]`, `[ > ${P} | ${C} | ] -> [ | ${P} | ${C} ]`, `[ > ${P} | ${C} | | ] -> [ | ${P} | | ${C} ]`, `[ > ${P} | ${C} | | ] -> [ > ${P} | | | ${C} ]`, `[ > ${P} | ${C} | no Wall no ${C} ] -> [ | > ${P} | > ${C} ]`, `[ > ${P} | ${C} | no Wall no ${C} ] -> [ > ${P} | | > ${C} ]`, `[ > ${P} | ${C} | no Wall ] -> [ | ${P} | ${C} ]`, `[ > ${P} | ${C} | no ${C} ] -> [ | ${P} | ${C} ]`, `[ > ${P} | ${C} | Wall ] -> [ > ${P} | | ]`,
		`[ > ${P} | ${C} ] -> [ > ${P} | ]`, `[ ${P} | ${C} ] -> [ > ${P} | > ${C} ]`, `[ > ${P} ] [ ${C} ] -> [ > ${P} ] [ > ${C} ]`, `[ > ${P} | ... | ${C} ] -> [ > ${P} | ... | > ${C} ]`, `[ > ${P} | ${C} ] -> [ ${C} | ${P} ]`, `[ moving ${P} | ${C} ] -> [ moving ${P} | > ${C} ]`, `[ moving ${P} | ${C} ] -> [ moving ${P} | moving ${C} ]`, `[ > ${P} | ${C} | ${C} ] -> [ > ${P} | > ${C} | > ${C} ] + `, `late [ ${P} | ${C} ] -> [ ${P} | | ]`].filter(x => !/\+ $|\| \| \]$/.test(x) || x.split('->')[0].split('|').length === x.split('->')[1].split('|').length && !/\+ $/.test(x)).map(x => pre && !/^late/.test(x) ? pre + ' ' + x : x);
	const MORE = { '05': pushes('Player', 'Crate', ''), '06': pushes('Player', 'Gem', ''), '10': pushes('Player', 'Boulder', 'horizontal') };
	const REAL = { '05': '[ > Player | Crate ] -> [ > Player | > Crate ]', '06': '[ > Player | Gem ] -> [ > Player | > Gem ]', '10': 'horizontal [ > Player | Boulder ] -> [ > Player | > Boulder ]' };
	for (const id of Object.keys(EXTRA)) {
		if (id === '08' || id === '11' || val('--drill') && val('--drill') !== id) continue;
		const mine = GOOD.filter(g => g.d === id && !g.quirk), first = build(mine[0]), d = base(first), start = new Set(d.start.split('\n').filter(Boolean)); if (!start.size) { sum[id] = 'comes without rules'; continue; }
		const all = C.bench(d, options), l0 = C.readLines(first); all.run(l0); const dict = all.state.glyphDict, glyphs = Object.keys(dict).filter(g => g.length === 1 && !/[#.pqyz%]/i.test(g)), boards = [];
		let s = 23; const rnd = n => { s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0; return ((s ^ (s >>> 13)) >>> 0) % n; };
		for (let k = 0; k < 160; k++) { const some = [glyphs[rnd(glyphs.length)], glyphs[rnd(glyphs.length)]], rows = Array.from({ length: 4 }, () => Array.from({ length: 5 }, () => { const x = rnd(20); return x < 12 ? '.' : x < 14 ? '#' : some[rnd(2)]; })); if (id === '09') { let m = 0; for (const r of rows) r.forEach((x, i) => { if (/m/i.test(x) && m++) r[i] = '.'; }); } rows[rnd(4)][rnd(5)] = 'P';
			boards.push({ name: 'b' + k, map: ['#######', ...rows.map(r => '#' + r.join('') + '#'), '#######'], keys: Array.from({ length: 1 + rnd(3) }, () => 'UDLR'[rnd(4)]).join(''), expect: 'win' }); }
		const look = C.bench({ cases: boards }, options), check = C.bench({ cases: d.cases.concat(argv.includes('--old') ? [] : X[id]) }, options), ends = mine.map(g => look.run(C.readLines(build(g)))), agree = boards.map((b, i) => ends.every(e => e && e.ends[i] === ends[0].ends[i]) ? i : -1).filter(i => i >= 0), seen = new Set();
		let wrong = 0, pass = 0; const through = [];
		for (const g of mine) {
			const lines = C.readLines(build(g)); check.run(lines); const { w } = C.known(lines, d, check.state), at = lines.map((l, i) => start.has((l.section === 'rules' ? 'r' : l.section === 'winconditions' ? 'w' : '-') + l.code.toLowerCase().replace(/\s+/g, '')) ? i : -1).filter(i => i >= 0);
			const tries = C.changes(lines, w).filter(e => at.includes(e.line) && !e.add && !e.swap && e.set && e.what.cmd !== 'win').map(e => C.apply(lines, e)).concat(at.filter(i => lines[i].section === 'rules').flatMap(i => (MORE[id] || []).map(x => C.apply(lines, { set: [[i, x]] }))));
			for (const l of tries) {
				const text = l.map(x => x.code).join('\n'); if (seen.has(text)) continue; seen.add(text);
				const r = check.run(l), q = look.run(l); if (!r || !q) continue;
				const off = agree.filter(i => q.ends[i] !== ends[0].ends[i]); if (!off.length) continue;
				wrong++; if (r.pass.every(Boolean)) { pass++; through.push([off.length, l.map(x => x.code).filter((x, i) => x !== lines[i].code).join(' + ') || '(line out)', boards[off[0]], g.r.length]); }
			}
		}
		sum[id] = `${pass} of ${wrong} wrong versions pass`;
		if (argv.includes('-v')) for (const [n, t, b, of] of through.sort((a, b) => b[0] - a[0]).slice(0, 30)) console.log(id, n, t, '  e.g.', b.map.slice(1, -1).join('/'), b.keys, 'in a solution with', of, 'rules');
	}
	console.log('wrong versions of what the exercise came with:', sum); process.exit(0);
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
