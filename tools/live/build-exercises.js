#!/usr/bin/env node
// Writes src/js/live/exercises.js: the course drills' cases and the code that
// compares them, both taken from drills/ as they are, so that the panel in the
// editor and `node drills/check.js` always say the same.
//
//   node tools/live/build-exercises.js            write it
//   node tools/live/build-exercises.js --check    fail when it is out of date, or when it and
//                                                 drills/check.js disagree on a starter or an answer
//   node tools/live/build-exercises.js --check 04 my.txt 10 other.txt ...     the same, on these files too
//
// Each drill also gets `extra`: more checks, from coach/extra-checks.js, that drills/check.js doesn't have.
// They don't count in passed and total. The coach uses them, and steps() says in `more` which one fails.
//
// drills/answers is only read by --check. Nothing from it goes into the file.
'use strict';
const fs = require('fs'), path = require('path');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..', '..'), DRILLS = path.join(ROOT, 'drills'), OUT = path.join(ROOT, 'src/js/live/exercises.js');
const EXTRA = require('./coach/extra-checks.js');
const read = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');

// What someone has written so far: the rules and win conditions, without notes and spacing.
function written(source) {
	const out = [];
	let text = source.replace(/\r\n?/g, '\n').toLowerCase(), before, section = '';
	do { before = text; text = text.replace(/\([^()]*\)/g, ' '); } while (text !== before);
	for (const line of text.split('\n')) {
		const l = line.replace(/\/\/.*$/, '').replace(/\s+/g, '');
		if (/^(tags|objects|legend|sounds|collisionlayers|mappings|rules|winconditions|levels)$/.test(l)) section = l;
		else if (l && !/^=+$/.test(l) && (section === 'rules' || section === 'winconditions')) out.push(section[0] + l);
	}
	return out.join('\n');
}
const titleOf = source => ((/^[ \t]*title[ \t]+(.+)$/im.exec(source) || [])[1] || '').trim().toLowerCase().replace(/\s+/g, ' ');

const asWritten = text => new Function('return `' + text + '`')();   // it stands inside a template string there

function build() {
	const checker = read(path.join(DRILLS, 'check.js'));
	const take = (what, pattern) => { const m = pattern.exec(checker); if (!m) throw new Error('drills/check.js has changed: could not find ' + what); return m[1] === undefined ? m[0] : m[1]; };
	const fn = name => take(name, new RegExp('^function ' + name + '\\([\\s\\S]*?^}$', 'm'));
	const hooks = asWritten(take('the engine hooks', /return loadEngine\(`\n([\s\S]*?)\n\t` \+ extra\);/));
	const drills = fs.readdirSync(DRILLS).filter(d => /^\d\d-/.test(d)).sort().map(d => {
		const starter = read(path.join(DRILLS, d, 'starter.txt'));
		return { id: d.slice(0, 2), title: titleOf(starter), start: written(starter), cases: JSON.parse(read(path.join(DRILLS, d, 'checks.json'))).cases, extra: EXTRA[d.slice(0, 2)] || [] };
	});
	return `// Made by tools/live/build-exercises.js from drills/. Don't edit it here: change the
// drill and run that again. See README.md in this folder.
'use strict';
var LiveExercises = (function () {
	const DRILLS = [
${drills.map(d => '\t\t' + JSON.stringify(d)).join(',\n')}
	];
	// Added to the engine, as drills/check.js does.
	const HOOKS = ${JSON.stringify(hooks)};
	let run = null;

// ---- from drills/check.js ----
${take('KEYS', /^const KEYS = .*$/m)}

${['withLevel', 'render', 'checkCase'].map(fn).join('\n\n')}
// ---- until here ----

${written.toString()}
const titleOf = ${titleOf.toString()};

	// Which drill a game is, going by its title alone, or null.
	function find(source) {
		const title = titleOf(source);
		return DRILLS.find(d => d.title === title) || null;
	}
	// Runs a drill's cases, stopping for breath after each one. engine evaluates code where
	// the engine and HOOKS are. Returns { id, started, passed, total, first: the first case that fails, more }.
	// more: when all of them pass, the first of the extra checks that fails (these are not in drills/check.js).
	function* steps(source, drill, engine) {
		const out = { id: drill.id, started: written(source) !== drill.start, passed: 0, total: drill.cases.length, first: null, more: null };
		for (const c of drill.cases.concat(drill.extra || [])) {
			const extra = !drill.cases.includes(c);
			if (extra && (out.first || out.more)) break;
			let r;
			run = engine;
			try { r = checkCase(source, c); } catch (e) { r = { ok: false, why: 'the checker crashed: ' + e.message }; }
			if (r.ok) { if (!extra) out.passed++; }
			else if (!out.first) out[extra ? 'more' : 'first'] = { name: c.name, map: c.map, keys: c.keys || '', expect: c.expect, why: r.why, shown: r.shown || null };
			yield;
		}
		return out;
	}
	return { find, steps, HOOKS };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = LiveExercises;
`;
}

function check(more) {
	let bad = 0;
	const say = (ok, text) => { if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + text); };
	const now = build();
	say(fs.existsSync(OUT) && read(OUT) === now, 'src/js/live/exercises.js is up to date');
	if (bad) console.log('     run node tools/live/build-exercises.js');
	const { makeEngine } = require('../lib/engine.js');
	const module_ = { exports: {} };
	new Function('module', now)(module_);
	const X = module_.exports, files = [];
	for (const d of fs.readdirSync(DRILLS).filter(x => /^\d\d-/.test(x)).sort()) {
		files.push([d.slice(0, 2), path.join(DRILLS, d, 'starter.txt'), 'starter']);
		files.push([d.slice(0, 2), path.join(DRILLS, 'answers', d + '.txt'), 'answer']);
	}
	for (let i = 0; i + 1 < more.length; i += 2) files.push([more[i], more[i + 1], '']);
	for (const [id, file, kind] of files) {
		const source = fs.readFileSync(file, 'utf8'), drill = X.find(source);
		const said = spawnSync(process.execPath, [path.join(DRILLS, 'check.js'), id, file], { encoding: 'utf8' }).stdout;
		const theirs = (/(\d+)\/(\d+) cases pass/.exec(said) || []).slice(1).join('/'), theirFirst = (/^  FAIL  (.*?): (?:it does|the )/m.exec(said) || [])[1] || null;
		let r = null;
		if (drill) { const s = X.steps(source, drill, makeEngine(X.HOOKS)); let n; do n = s.next(); while (!n.done); r = n.value; }
		const ours = r && r.passed + '/' + r.total;
		say(!!r && drill.id === id && ours === theirs && (r.first ? r.first.name : null) === theirFirst && (kind !== 'starter' || !r.started) && (kind !== 'answer' || r.started && !r.first && !r.more),
			`${id} ${kind || path.relative(process.cwd(), file)}: ${ours}${ours === theirs ? '' : ', but drills/check.js says ' + theirs}`);
	}
	console.log(bad ? bad + ' failed' : 'all good');
	process.exit(bad ? 1 : 0);
}

if (require.main === module) {
	const args = process.argv.slice(2);
	if (args[0] === '--check') check(args.slice(1));
	else { fs.writeFileSync(OUT, build()); console.log('wrote ' + path.relative(process.cwd(), OUT)); }
}
module.exports = { build };
