// Is the change that broke a game found, whatever else was changed since?
//   node tools/live/check-history.js
'use strict';
const fs = require('fs'), path = require('path');
const original = require('./original_program.js');
const live = f => require('../../src/js/live/' + f + '.js');
const H = live('history'), solver = live('solver'), engine = live('fast_engine');
const compile = s => { const g = original.compile(s); return { state: g && g.state, errors: g && !g.errors ? [] : [{}] }; };
const read = f => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8').replace(/\r\n?/g, '\n');
const crates = read('workshop/games/crate-yard.txt'), crumble = read('workshop/games/crumble.txt');
const put = (s, ...pairs) => pairs.reduce((t, [a, b]) => { if (!t.includes(a)) throw new Error('no ' + a); return t.replace(a, () => b); }, s);
const NOISE = [['title Crate Yard', 'title My Yard'], ['author The Workshop', 'author Someone'], ['message Two crates, two targets.', 'message Two of each.'], ['// push\n', '// push it along\n']];

// [what, before, after, level (from 1) or 0 for "compiles", lines that must go back]
const CASES = [
	['a slip in a rule, among other changes', crates, put(crates, ...NOISE, ['[ > Pushers | Pushable ] ->', '[ > Pushers | Pushabel ] ->']), 0, 1],
	['a legend line taken out', crates, put(crates, ...NOISE, ['Pushers = Player\n', '']), 0, 1],
	['a new rule that is wrong', crates, put(crates, ...NOISE, ['late [ Filler Hole ]', 'late [ Filler | Hol ] -> [ ]\nlate [ Filler Hole ]']), 0, 1],
	['a name changed in one place of three', crates, put(crates, ...NOISE, ['B = Boulder', 'B = Rock'], ['Filler = Crate or Boulder', 'Filler = Crate or Rock']), 0, 2],
	['a rule edit that no level survives', crates, put(crates, ...NOISE, ['[ > Pushers | Pushable ] -> [ > Pushers | > Pushable ]', '[ > Pushers | Pushable ] -> [ Pushers | Pushable ]']), 1, 1],
	['a wall drawn in the way', crates, put(crates, ...NOISE, ['#.P*.O#', '#.P*#O#'], ['#.....#\n#.P*#O#\n#.....#', '#.....#\n#.P*#O#\n#...#.#']), 1, 1],
	['two walls that each shut the way', crumble, put(crumble, ['#.####:#\n#.....E#', '#.####:#\n#....#E#'], ['#P::::*#', '#P::::*#'], ['title Crumble', 'title Crumbs'], ['#P::::*#', '#P:#::*#']), 1, 1],
	['a win condition that changed, and a level added before it', crates, put(crates, ...NOISE, ['All Target on Crate', 'All Target on Boulder'], ['message Push the crate onto the target.', 'message First.\n\n#####\n#P.O#\n#####\n\nmessage Push the crate onto the target.']), 1, 1],
];
let wrong = 0, slowest = 0;
for (const [what, before, after, level, lines] of CASES) {
	const then = original.compile(before);
	let goal = null, levelsNow, levelsThen;
	if (level) {
		const l = then.levels[level - 1], j = solver.start(engine.compile(then.state), l, { state: then.state, engine });
		while (!j.step(50));
		const now = original.compile(after);
		levelsThen = then.levels.length; levelsNow = now.levels.length;
		goal = { from: level - 1, to: level - 1 + levelsNow - levelsThen, line: 0, height: 0, moves: j.result().movesDetail };
	}
	const t = Date.now(), steps = H.steps({ before, after, goal, levelsNow, levelsThen, compile, engine, solver });
	let r;
	do r = steps.next(); while (!r.done);
	const ms = Date.now() - t, got = r.value;
	slowest = Math.max(slowest, ms);
	const all = H.align(before, after), back = H.without(all, new Set(all));
	const ok = got && got.tested && got.changes.length === lines && back === before;
	if (!ok) wrong++;
	console.log(ok ? 'right' : 'WRONG', '-', what, '-', got ? got.changes.map(c => `line ${c.line}: ${JSON.stringify(c.before)} -> ${JSON.stringify(c.after)}`).join('; ') : 'nothing', ms + ' ms');
}
console.log(`${CASES.length - wrong} of ${CASES.length} right, slowest ${slowest} ms`);
if (wrong) process.exitCode = 1;
