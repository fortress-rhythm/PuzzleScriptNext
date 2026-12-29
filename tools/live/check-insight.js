// Hints and shortcut warnings on games that are known to be sound, and on copies
// of them with a deliberate leak.   node tools/live/check-insight.js [--hints]
'use strict';
const fs = require('fs'), path = require('path');
const original = require('./original_program.js');
const LiveSolver = require('../../src/js/live/solver.js');
const LiveInsight = require('../../src/js/live/insight.js');
const FastEngine = require('../../src/js/live/fast_engine.js');
const ROOT = path.join(__dirname, '..', '..');
const compile = source => { const g = original.compile(source); return { state: g && g.state, errors: g && !g.errors ? [] : [{ text: 'does not compile' }] }; };
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

function warnings(source, only) {
	const g = original.compile(source), out = [];
	if (!g) throw new Error('does not compile');
	for (const l of g.levels) if (only === undefined || l.index === only) for (const w of LiveInsight.shortcuts(source, compile, l.index)) out.push(Object.assign({ level: l.index }, w));
	return out;
}
let alarms = 0, remarks = 0, levels = 0, missed = 0;
for (const dir of ['workshop/games', 'drills/answers']) for (const f of fs.readdirSync(path.join(ROOT, dir))) {
	if (!f.endsWith('.txt')) continue;
	const source = read(dir + '/' + f), g = original.compile(source);
	levels += g.levels.length;
	for (const w of warnings(source)) { if (w.mild) { remarks++; continue; } alarms++; console.log('alarm on a sound game:', f, 'level', w.level, w.kind, '-', w.text, w.moves); }
	if (process.argv.includes('--hints')) {
		const program = FastEngine.compile(g.state);
		for (const l of g.levels) {
			const s = LiveSolver.start(program, l, { state: g.state, engine: FastEngine });
			for (let i = 0; i < 40 && !s.step(25); i++);
			console.log(f, l.index, s.result().moves, LiveInsight.hints(program, l, s.result(), { state: g.state }).map(x => x.text));
		}
	}
}
console.log(`${alarms} warnings and ${remarks} remarks on ${levels} sound levels`);
if (alarms) process.exitCode = 1;

// [game, text to find, text to put there, kind of warning expected]
const LEAKS = require('./insight-leaks.json');
for (const k of LEAKS) {
	const source = read(k.game);
	const broken = source.replace(k.find, () => k.put);
	if (broken === source) { console.log('cannot make the leak:', k.game, k.note); missed++; continue; }
	const found = warnings(broken);
	const ok = found.some(w => w.kind === k.kind);
	if (!ok) missed++;
	console.log(ok ? 'found ' : 'MISSED', k.game, '-', k.note, '-', found.map(w => `level ${w.level}: ${w.text} [${w.moves}]`).join(' | ') || 'nothing');
}
console.log(`${LEAKS.length - missed} of ${LEAKS.length} deliberate leaks found`);
if (missed) process.exitCode = 1;

// Small games, one idea each, with and without a way round.
let wrong = 0;
const CASES = require('./insight-cases.js');
for (const c of CASES) {
	const g = original.compile(c.source);
	if (!g || g.errors) { console.log('does not compile:', c.note, g && g.messages); wrong++; continue; }
	const found = warnings(c.source).map(w => Object.assign(w, { level: g.levels.findIndex(l => l.index === w.level) + 1 }));
	const loud = found.filter(w => !w.mild);
	const ok = c.kind ? loud.length === 1 && loud[0].level === c.level && loud[0].kind === c.kind && c.says.test(loud[0].text) : !loud.length && (c.remark || !found.length);
	if (!ok) wrong++;
	if (!ok || process.argv.includes('--all')) console.log(ok ? 'right' : 'WRONG', '-', c.note, '-', found.map(w => `level ${w.level}${w.mild ? ' (remark)' : ''} ${w.kind}: ${w.text} [${w.moves}]`).join(' | ') || 'nothing');
}
console.log(`${CASES.length - wrong} of ${CASES.length} small games right`);
if (wrong) process.exitCode = 1;
