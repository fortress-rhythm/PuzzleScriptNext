#!/usr/bin/env node
// Scores src/js/live/explain.js.
//
//   node tools/live/check-explain.js                 all cases, tuned and set-aside, and the false alarms
//   node tools/live/check-explain.js --tuned         only the cases used while writing the explainer
//   node tools/live/check-explain.js --alarms        only the games with nothing wrong
//   node tools/live/check-explain.js --show ID       everything it says about one case
//   node tools/live/check-explain.js --file F.txt    everything it says about a game file
//   node tools/live/check-explain.js --samples       the first explanation for every case, to read through
//   node tools/live/check-explain.js --engine        plays random keys in the explainer's own small rules
//                                                    engine and in the real one, and compares the boards
//
// A case (explain-cases/*.json) is a base game, one edit that breaks it, and what
// the first explanation has to say:
//   { id, base, edit: [["find", "replace"], ...], at: ["text of a right line", ...], kinds: [...] }
// `at` may also name a section ("LEGEND"): its heading or any line in it counts.
// { ..., quiet: true } is a game whose rules are right and whose level is drawn badly:
// it passes when nothing is said, or when the first explanation is one of `kinds`.
// A case passes when the first explanation has one of the kinds and points at one
// of the lines. Cases in set-aside-*.json were written after the explainer was tuned
// on the others, and scored before anything was changed because of them.
// tuned-2 to tuned-6 began as set-aside rounds too (82, 80, 84, 84 and 76% the first
// time), and joined the tuned cases once their misses had been worked on.

'use strict';
const fs = require('fs');
const path = require('path');
const { makeEngine, ROOT } = require('../lib/engine.js');
const LiveExplain = require('../../src/js/live/explain.js');
const DIR = path.join(__dirname, 'explain-cases');
const SURE = 0.5; // the editor hides anything below this

const engine = makeEngine(`
	function __compile(src) {
		unitTesting = true; errorStrings = []; errorStringsOnly = []; errorCount = 0;
		let st = null;
		try { st = compile(["loadLevel", 0], src, null); } catch (e) { }
		const read = s => { s = String(s); const m = s.match(/jumpToLine\\((\\d+)\\)/); return { line: m ? +m[1] : null, text: s.replace(/<[^>]*>/g, '').replace(/^\\s*line \\d+\\s*:\\s*/, '') }; };
		const only = new Set(errorStringsOnly.map(String));
		return { errors: errorStringsOnly.map(read), warnings: errorStrings.filter(s => !only.has(String(s))).map(read), state: st || null };
	}
	var __won = false;
	DoWin = function () { __won = true; againing = false; };
	function __settle() { let n = 0; while (againing && n++ < 60) { againing = false; processInput(-1); } }
	function __names() {
		const out = [];
		for (let i = 0; i < curLevel.n_tiles; i++) { const c = curLevel.getCell(i), o = []; for (let b = 0; b < 32 * STRIDE_OBJ; b++) if (c.get(b)) o.push(state.idDict[b]); out.push(o.sort().join(' ')); }
		return out;
	}
`);
const compileSource = src => engine('__compile')(src);
const explain = (src, options) => LiveExplain.explain(src, compileSource(src), Object.assign({ debug: true }, options));

function base(name) {
	const file = [path.join(DIR, 'bases', name + '.txt'), path.join(ROOT, name)].find(f => fs.existsSync(f));
	if (!file) throw new Error('no base game ' + name);
	return fs.readFileSync(file, 'utf8').replace(/\r\n?/g, '\n');
}
function build(c) {
	let src = c.source || base(c.base);
	for (const [from, to] of c.edit || []) {
		const at = src.indexOf(from);
		if (at < 0) throw new Error(`${c.id}: "${from}" is not in ${c.base}`);
		src = src.slice(0, at) + to + src.slice(at + from.length);
	}
	return src;
}
const SECTION = /^\s*(objects|legend|sounds|collisionlayers|rules|winconditions|levels)\s*$/i;
function rightLines(c, src) {
	const lines = src.split('\n'), out = new Set();
	for (const a of c.at) {
		let any = false;
		if (SECTION.test(a) && !c.exact) {
			const from = lines.findIndex(l => l.trim().toLowerCase() === a.toLowerCase());
			if (from >= 0) { any = true; for (let i = from; i < lines.length && (i === from || !SECTION.test(lines[i])); i++) out.add(i + 1); }
		}
		lines.forEach((l, i) => { if (l.trim() === a.trim() || a.trim() && l.trim().startsWith(a.trim() + ' ')) { out.add(i + 1); any = true; } });
		if (!any) throw new Error(`${c.id}: no line "${a}"`);
	}
	return out;
}
function score(c) {
	const src = build(c);
	const t0 = Date.now();
	const said = explain(src);
	const ms = Date.now() - t0;
	const first = said[0];
	if (c.quiet) {
		const ok = !first || first.confidence < SURE || c.kinds.includes(first.kind);
		return { c, src, said, ms, ok, hidden: !first || first.confidence < SURE };
	}
	const right = rightLines(c, src);
	const line = !!first && right.has(first.line), kind = !!first && c.kinds.includes(first.kind);
	return { c, src, said, ms, ok: line && kind, line, kind, hidden: !first || first.confidence < SURE };
}

function load(re) {
	return fs.readdirSync(DIR).filter(f => f.endsWith('.json') && re.test(f)).sort().flatMap(f => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')).map(c => Object.assign({ file: f }, c)));
}

function cases(title, set, verbose) {
	if (!set.length) return;
	const res = set.map(score);
	const by = {};
	for (const r of res) { const s = r.c.quiet ? 'zdrawing' : r.c.silent ? 'silent' : 'compile'; (by[s] = by[s] || []).push(r); }
	const good = res.filter(r => r.ok), shown = good.filter(r => !r.hidden);
	console.log(`\n${title}: ${good.length} of ${res.length} named first (${Math.round(100 * good.length / res.length)}%), ${shown.length} of them shown without asking`);
	for (const s of Object.keys(by).sort()) console.log(`  ${s === 'zdrawing' ? 'only a level is wrong  ' : s === 'silent' ? 'compiles but goes wrong' : 'compiler complains     '}: ${by[s].filter(r => r.ok).length} of ${by[s].length}`);
	const ms = res.map(r => r.ms).sort((a, b) => a - b);
	console.log(`  time: median ${ms[ms.length >> 1]} ms, 9 in 10 under ${ms[Math.floor(ms.length * 0.9)]} ms, slowest ${ms[ms.length - 1]} ms`);
	for (const r of res) if (!r.ok || verbose && r.hidden && !r.c.quiet) {
		const f = r.said[0];
		console.log(`  ${r.ok ? 'hidden' : 'MISS'} ${r.c.id} [wanted ${r.c.kinds[0]}${r.c.at ? ` at "${r.c.at[0]}"` : ''}] got ${f ? `${f.kind} line ${f.line} (${f.confidence}) ${f.title}` : 'nothing'}`);
	}
}

// Games with nothing wrong: whatever is said here with some confidence is a false alarm.
function rightGames() {
	const out = [];
	const { devGames, read } = require('./corpus.js');
	for (const f of fs.readdirSync(path.join(ROOT, 'drills', 'answers')).sort()) out.push({ name: 'drill answer ' + f, src: base('drills/answers/' + f), set: 'drill answers' });
	for (const f of fs.readdirSync(path.join(ROOT, 'workshop', 'games')).sort()) {
		const src = base('workshop/games/' + f);
		out.push({ name: 'workshop ' + f, src, set: 'workshop' });
		const lines = src.split('\n');
		lines.forEach((l, i) => {
			const put = (n, text, name) => { const on = lines.slice(); on[n] = text; out.push({ name: `workshop ${f}, ${name}`, src: on.join('\n'), set: 'workshop' }); };
			if (/^\s*\/\/\s*SWITCH:/.test(l)) put(i + 1, lines[i + 1].replace(/^(\s*)\/\/\s?/, '$1'), 'switch: ' + lines[i + 1]);
			if (/^\s*\/\/\s*LIST:/.test(l)) {
				let j = i, value = null;
				for (; /^\s*\/\//.test(lines[j]); j++) { const t = lines[j].match(/Try:\s*([^()]*?)\s*(\(.*)?$/); if (t) value = t[1]; }
				if (value) put(j, lines[j].replace(/=.*/, '= ' + value), lines[j].replace(/=.*/, '= ' + value));
			}
		});
	}
	if (fs.existsSync(path.join(DIR, 'bases'))) for (const f of fs.readdirSync(path.join(DIR, 'bases')).sort()) out.push({ name: 'base ' + f, src: base(f.replace(/\.txt$/, '')), set: 'base games' });
	for (const g of devGames()) out.push({ name: 'example ' + g, src: read(g), set: 'example games' });
	return out;
}
function alarms() {
	const sets = {};
	for (const g of rightGames()) {
		const said = explain(g.src);
		const loud = said.filter(e => e.confidence >= SURE);
		const s = sets[g.set] = sets[g.set] || { games: 0, wrong: 0, quiet: 0 };
		s.games++;
		if (loud.length) { s.wrong++; for (const e of loud) console.log(`  ALARM ${g.name}, line ${e.line}: ${e.kind} (${e.confidence}) ${e.title}`); }
		else if (said.length) s.quiet++;
	}
	console.log('\nGames with nothing wrong:');
	for (const [k, s] of Object.entries(sets)) console.log(`  ${k}: ${s.wrong} false alarms in ${s.games} (${s.quiet} more have only doubtful, hidden notes)`);
	console.log('Drill starters (unfinished, not broken; 08 and 11 have bugs on purpose):');
	for (const d of fs.readdirSync(path.join(ROOT, 'drills')).filter(d => /^\d\d-/.test(d)).sort()) {
		const said = explain(base('drills/' + d + '/starter.txt')).filter(e => e.confidence >= SURE);
		console.log(`  ${d}: ${said.length ? said.map(e => `line ${e.line} ${e.kind} (${e.confidence}) ${e.title}`).join('; ') : 'nothing'}`);
	}
}

// Does the explainer's small rules engine do what the real one does?
function compareEngines() {
	let games = 0, moves = 0, off = 0, skipped = 0;
	for (const g of rightGames()) {
		const m = LiveExplain.readGame(g.src);
		LiveExplain.nameThings(m);
		let sim = null;
		try { sim = LiveExplain.makeSim(m); } catch (e) { console.log('  crash', g.name, e.message); }
		if (!sim) { skipped++; continue; }
		games++;
		let bad = false;
		compileSource(g.src);
		const count = m.levels.length;
		for (let li = 0; li < Math.min(count, 6) && !bad; li++) {
			const l = m.levels[li];
			if (l.kind !== 'map') continue;
			engine('(src, i) => { __won = false; compile(["loadLevel", i], src, null); __settle(); }')(g.src, li);
			if (engine('!curLevel || !curLevel.objects')) continue;
			sim.setLevel(l);
			let seed = 7 + li;
			for (let k = 0; k < 40; k++) {
				seed = seed * 1103515245 + 12345 & 0x7fffffff;
				const d = (seed >> 16) % 5;
				engine('d => { processInput(d); __settle(); }')(d);
				const r = sim.press(d);
				moves++;
				const real = engine('__names()'), [w, h] = sim.size(), ob = sim.cells();
				const mine = [];
				for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) { const o = []; for (let q = 0; q < sim.L; q++) { const i = ob[(x + y * w) * sim.L + q]; if (i) o.push(sim.objs[i - 1].key); } mine.push(o.sort().join(' ')); }
				if (JSON.stringify(real) !== JSON.stringify(mine) || engine('__won') !== r.win) { bad = true; console.log(`  differs: ${g.name}, level ${l.number}, move ${k + 1}`); break; }
				if (r.win) break;
			}
		}
		if (bad) off++;
	}
	console.log(`\nSmall rules engine: ${games - off} of ${games} games the same as the real engine over ${moves} random moves (${skipped} games it doesn't try to play)`);
}

function main(argv) {
	const flag = f => argv.includes(f), value = f => argv[argv.indexOf(f) + 1];
	if (flag('--file') || flag('--show')) {
		let src;
		if (flag('--file')) src = fs.readFileSync(value('--file'), 'utf8').replace(/\r\n?/g, '\n');
		else src = build(load(/./).find(c => c.id === value('--show')));
		const lines = src.split('\n');
		for (const e of compileSource(src).errors.slice(0, 8)) console.log('compiler:', e.line, e.text);
		for (const e of explain(src)) console.log(`\n${e.line}: ${lines[e.line - 1]}\n  [${e.kind} ${e.confidence}] ${e.title}\n  ${e.text}${e.fix ? '\n  fix line ' + e.fix.line + ': ' + e.fix.after.replace(/\n/g, '\n      ') : ''}`);
		return;
	}
	if (flag('--samples')) { for (const c of load(/./)) { const r = score(c), f = r.said[0]; console.log(`${r.ok ? 'ok  ' : 'MISS'} ${c.id}\n  ${f ? `line ${f.line} "${r.src.split('\n')[f.line - 1]}" ${f.title}. ${f.text}${f.fix ? '\n  -> ' + f.fix.after.replace(/\n/g, ' / ') : ''}` : 'nothing'}`); } return; }
	if (flag('--engine')) return compareEngines();
	if (!flag('--alarms')) {
		cases('Tuned cases', load(/^tuned/), flag('-v'));
		if (!flag('--tuned')) cases('Set-aside cases', load(/^set-aside/), flag('-v'));
	}
	if (!flag('--tuned')) alarms();
}
module.exports = { compileSource, explain, build, score };
if (require.main === module) main(process.argv.slice(2));
