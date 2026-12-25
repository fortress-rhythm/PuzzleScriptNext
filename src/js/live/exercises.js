// Made by tools/live/build-exercises.js from drills/. Don't edit it here: change the
// drill and run that again. See README.md in this folder.
'use strict';
var LiveExercises = (function () {
	const DRILLS = [
		{"id":"01","title":"drill 01: push","start":"walltargetoncrate","cases":[{"name":"push a crate right","map":["######","#P*..#","######"],"keys":"R","expect":["######","#.P*.#","######"]},{"name":"push a crate up","map":["###","#.#","#*#","#P#","###"],"keys":"U","expect":["###","#*#","#P#","#.#","###"]},{"name":"a crate against a wall does not move","map":["#####","#.P*#","#####"],"keys":"R","expect":["#####","#.P*#","#####"]},{"name":"you cannot push two crates at once","map":["######","#P**.#","######"],"keys":"R","expect":["######","#P**.#","######"]},{"name":"push the crate onto the target to win","map":["#####","#P*O#","#####"],"keys":"R","expect":"win"}]},
		{"id":"02","title":"drill 02: pull","start":"walltargetoncrate","cases":[{"name":"pull a crate left","map":["######","#.P*.#","######"],"keys":"L","expect":["######","#P*..#","######"]},{"name":"pull a crate down","map":["###","#*#","#P#","#.#","###"],"keys":"D","expect":["###","#.#","#*#","#P#","###"]},{"name":"walking into a crate does not push it","map":["#####","#P*.#","#####"],"keys":"R","expect":["#####","#P*.#","#####"]},{"name":"a player against the wall cannot pull","map":["####","#P*#","####"],"keys":"L","expect":["####","#P*#","####"]},{"name":"walking away sideways leaves the crate","map":["####","#*P#","#..#","####"],"keys":"D","expect":["####","#*.#","#.P#","####"]},{"name":"pull the crate onto the target to win","map":["######","#.Q*#","######"],"keys":"L","expect":"win"}]},
		{"id":"03","title":"drill 03: chain push","start":"walltargetoncrate","cases":[{"name":"push a barrel","map":["######","#PB..#","######"],"keys":"R","expect":["######","#.PB.#","######"]},{"name":"push a row of three","map":["#######","#P*B*.#","#######"],"keys":"R","expect":["#######","#.P*B*#","#######"]},{"name":"a row against the wall stays put","map":["######","#P*B*#","######"],"keys":"R","expect":["######","#P*B*#","######"]},{"name":"push a column upwards","map":["###","#.#","#B#","#*#","#P#","###"],"keys":"U","expect":["###","#B#","#*#","#P#","#.#","###"]},{"name":"push the row so a crate lands on the target","map":["#######","#PB*.O#","#######"],"keys":"RR","expect":"win"}]},
		{"id":"04","title":"drill 04: one-way tiles","start":"wallplayerongoal","cases":[{"name":"enter an E tile moving right","map":["#####","#PE.#","#####"],"keys":"R","expect":["#####","#.Q.#","#####"]},{"name":"an E tile blocks you moving left","map":["#####","#EP.#","#####"],"keys":"L","expect":["#####","#EP.#","#####"]},{"name":"an E tile blocks you moving up","map":["###","#E#","#P#","###"],"keys":"U","expect":["###","#E#","#P#","###"]},{"name":"an E tile blocks you moving down","map":["###","#P#","#E#","###"],"keys":"D","expect":["###","#P#","#E#","###"]},{"name":"enter an N tile moving up","map":["###","#G#","#N#","#P#","###"],"keys":"UU","expect":"win"},{"name":"an N tile blocks you moving right","map":["#####","#PN.#","#####"],"keys":"R","expect":["#####","#PN.#","#####"]},{"name":"you can step off an E tile any way","map":["####","#.Q#","#..#","####"],"keys":"LD","expect":["####","#.E#","#P.#","####"]}]},
		{"id":"05","title":"drill 05: holes","start":"r[>player|crate]->[>player|>crate]\nwalltargetoncrate","cases":[{"name":"a crate fills a hole on the same turn","map":["######","#P*H.#","######"],"keys":"R","expect":["######","#.P..#","######"]},{"name":"the player cannot enter a hole","map":["#####","#PH.#","#####"],"keys":"R","expect":["#####","#PH.#","#####"]},{"name":"walk over a filled hole","map":["######","#P*H.#","######"],"keys":"RRR","expect":["######","#...P#","######"]},{"name":"one crate fills one hole","map":["#######","#P*HH.#","#######"],"keys":"RRR","expect":["#######","#..PH.#","#######"]}]},
		{"id":"06","title":"drill 06: coins and gems","start":"r[>player|gem]->[>player|>gem]","cases":[{"name":"walking over a coin collects it","map":["#####","#P$.#","#####"],"keys":"R","expect":["#####","#.P.#","#####"]},{"name":"gem on pedestal but a coin left: not won","map":["########","#$.P*_.#","########"],"keys":"R","expect":"no win"},{"name":"coins gone but gem off its pedestal: not won","map":["#######","#P$*._#","#######"],"keys":"R","expect":"no win"},{"name":"coins gone and gem on pedestal: won","map":["########","#$.P*_.#","########"],"keys":"RLLL","expect":"win"}]},
		{"id":"07","title":"drill 07: keys and doors","start":"wallplayerongoal","cases":[{"name":"pick up a key","map":["#####","#Pk.#","#####"],"keys":"R","expect":["#####","#.Q.#","#####"]},{"name":"the key goes where you go","map":["######","#Pk..#","######"],"keys":"RR","expect":["######","#..Q.#","######"]},{"name":"the key stays with you when you bump a wall","map":["####","#.Q#","####"],"keys":"R","expect":["####","#.Q#","####"]},{"name":"a door blocks you without a key","map":["#####","#PD.#","#####"],"keys":"R","expect":["#####","#PD.#","#####"]},{"name":"a key opens a door and is used up","map":["######","#PkD.#","######"],"keys":"RR","expect":["######","#..P.#","######"]},{"name":"one key opens one door","map":["#######","#PkD.D#","#######"],"keys":"RRRR","expect":["#######","#...PD#","#######"]},{"name":"you carry only one key","map":["#####","#Qk.#","#####"],"keys":"RR","expect":["#####","#.kQ#","#####"]}]},
		{"id":"08","title":"drill 08: gates","start":"r[actionplayer][gateshut]->[actionplayer][gateopen]\nr[actionplayer][gateopen]->[actionplayer][gateshut]","cases":[{"name":"X opens a shut gate","map":["#####","#P.G#","#####"],"keys":"X","expect":["#####","#P.O#","#####"]},{"name":"X shuts an open gate","map":["#####","#P.O#","#####"],"keys":"X","expect":["#####","#P.G#","#####"]},{"name":"X flips both kinds at once","map":["######","#PGO.#","######"],"keys":"X","expect":["######","#POG.#","######"]},{"name":"pressing X twice puts them back","map":["######","#PGO.#","######"],"keys":"XX","expect":["######","#PGO.#","######"]},{"name":"a gate under the player stays open","map":["#####","#Q.O#","#####"],"keys":"X","expect":["#####","#Q.G#","#####"]}]},
		{"id":"09","title":"drill 09: magnets","start":"walltargetoncrate","cases":[{"name":"a crate in line slides one step","map":["#######","#M..*.#","#.....#","#.P...#","#######"],"keys":"R","expect":["#######","#M.*..#","#.....#","#..P..#","#######"]},{"name":"it works vertically","map":["#####","#.M.#","#...#","#...#","#.*.#","#P..#","#####"],"keys":"L","expect":["#####","#.M.#","#...#","#.*.#","#...#","#P..#","#####"]},{"name":"crates not in line stay put","map":["######","#M...#","#...*#","#P...#","######"],"keys":"R","expect":["######","#M...#","#...*#","#.P..#","######"]},{"name":"a crate next to the magnet stays","map":["######","#M*..#","#....#","#P...#","######"],"keys":"R","expect":["######","#M*..#","#....#","#.P..#","######"]},{"name":"every crate in the line moves","map":["#######","#M.*.*#","#.....#","#P....#","#######"],"keys":"R","expect":["#######","#M*.*.#","#.....#","#.P...#","#######"]},{"name":"a crate slides onto the target","map":["######","#M.O*#","#....#","#P...#","######"],"keys":"R","expect":"win"}]},
		{"id":"10","title":"drill 10: falling boulders","start":"rhorizontal[>player|boulder]->[>player|>boulder]","cases":[{"name":"push a boulder off a ledge and it falls","map":["#######","#P*...#","###.###","###.###","#######"],"keys":"R","expect":["#######","#.P...#","###.###","###*###","#######"]},{"name":"step out from under a boulder","map":["#####","#.*.#","#.P.#","#####"],"keys":"R","expect":["#####","#...#","#.*P#","#####"]},{"name":"boulders resting on boulders stay put","map":["#####","#*..#","#*P.#","#####"],"keys":"R","expect":["#####","#*..#","#*.P#","#####"]},{"name":"boulders cannot be pushed up","map":["###","#.#","#*#","#P#","###"],"keys":"U","expect":["###","#.#","#*#","#P#","###"]},{"name":"a stack falls when you step out","map":["####","#*.#","#*.#","#P.#","####"],"keys":"R","expect":["####","#..#","#*.#","#*P#","####"]}]},
		{"id":"11","title":"drill 11: portals","start":"rlate[playerportala][portalb]->[portala][portalbplayer]\nrlate[playerportalb][portala]->[portalb][portalaplayer]","cases":[{"name":"step onto A to reach B","map":["########","#PA..B.#","########"],"keys":"R","expect":["########","#.A..Z.#","########"]},{"name":"step onto B to reach A","map":["########","#.A..BP#","########"],"keys":"L","expect":["########","#.Y..B.#","########"]},{"name":"arrive at B, bump the wall: stay on B","map":["######","#PA.B#","######"],"keys":"RR","expect":["######","#.A.Z#","######"]},{"name":"walk off the far portal normally","map":["########","#PA..B.#","########"],"keys":"RR","expect":["########","#.A..BP#","########"]}]},
		{"id":"12","title":"drill 12: bridges","start":"","cases":[{"name":"push a crate","map":["######","#P*..#","######"],"keys":"R","expect":["######","#.P*.#","######"]},{"name":"no chains","map":["######","#P**.#","######"],"keys":"R","expect":["######","#P**.#","######"]},{"name":"water blocks the player","map":["#####","#PW.#","#####"],"keys":"R","expect":["#####","#PW.#","#####"]},{"name":"a crate in water makes a bridge","map":["######","#P*W.#","######"],"keys":"R","expect":["######","#.P_.#","######"]},{"name":"walk across the bridge","map":["######","#P*W.#","######"],"keys":"RRR","expect":["######","#.._P#","######"]},{"name":"a crate on a bridge stays a crate","map":["######","#P*_.#","######"],"keys":"R","expect":["######","#.P%.#","######"]},{"name":"collect a coin","map":["#####","#P$.#","#####"],"keys":"R","expect":["#####","#.P.#","#####"]},{"name":"the exit with a coin left: not won","map":["######","#$.PX#","######"],"keys":"R","expect":"no win"},{"name":"the full level","map":["#########","#P*.W..X#","#.$.W...#","#########"],"keys":"RRDLURRRRR","expect":"win"}]}
	];
	// Added to the engine, as drills/check.js does.
	const HOOKS = "\t\t// Record a win instead of moving on to the next level.\n\t\tvar __won = false;\n\t\tDoWin = function () { __won = true; againing = false; };\n\t\tfunction __settle() {\n\t\t\tlet n = 0;\n\t\t\twhile (againing && n++ < 500) { againing = false; processInput(-1); }\n\t\t}\n\t\tfunction __load(src) {\n\t\t\tunitTesting = true; errorStrings = []; errorStringsOnly = []; errorCount = 0; __won = false;\n\t\t\tconst ok = compile([\"loadLevel\", 0], src, null);\n\t\t\t__settle();\n\t\t\treturn ok ? true : false;\n\t\t}\n\t\tfunction __cells() {\n\t\t\tconst out = [];\n\t\t\tfor (let y = 0; y < curLevel.height; y++) {\n\t\t\t\tconst row = [];\n\t\t\t\tfor (let x = 0; x < curLevel.width; x++) {\n\t\t\t\t\t// cells are stored column by column\n\t\t\t\t\tconst mask = curLevel.getCell(y + x * curLevel.height);\n\t\t\t\t\tconst objs = [];\n\t\t\t\t\tfor (let bit = 0; bit < 32 * STRIDE_OBJ; ++bit)\n\t\t\t\t\t\tif (mask.get(bit)) objs.push(state.idDict[bit]);\n\t\t\t\t\trow.push(objs.sort().join(' '));\n\t\t\t\t}\n\t\t\t\tout.push(row);\n\t\t\t}\n\t\t\treturn out;\n\t\t}\n\t\tfunction __glyphs() {\n\t\t\tconst out = {};\n\t\t\tfor (const k in state.glyphDict) {\n\t\t\t\tif (k.length !== 1) continue;\n\t\t\t\tout[k] = state.glyphDict[k].filter(id => id >= 0).map(id => state.idDict[id]).sort();\n\t\t\t}\n\t\t\treturn out;\n\t\t}\n\t\tfunction __errors() {\n\t\t\treturn errorStringsOnly.map(s => String(s).replace(/<[^>]*>/g, ''));\n\t\t}";
	let run = null;

// ---- from drills/check.js ----
const KEYS = { U: 0, L: 1, D: 2, R: 3, X: 4 };

function withLevel(src, mapRows) {
	const lines = src.replace(/\r\n?/g, '\n').split('\n');
	const i = lines.findIndex(l => /^\s*levels\s*$/i.test(l));
	if (i < 0) throw new Error('no LEVELS section found');
	let j = i + 1;
	while (j < lines.length && /^\s*=+\s*$/.test(lines[j])) j++;
	return lines.slice(0, j).join('\n') + '\n\n' + mapRows.join('\n') + '\n';
}

function render(cells, glyphs, background, src) {
	// the engine lowercases legend keys; get the author's spelling back
	const spelled = {};
	for (const m of src.matchAll(/^[ \t]*(\S)[ \t]*=/gm)) spelled[m[1].toLowerCase()] = m[1];
	const strip = s => s.split(' ').filter(o => o && o !== background).sort().join(' ');
	const byObjects = {};
	for (const [ch, objs] of Object.entries(glyphs)) {
		const key = strip(objs.join(' '));
		if (!(key in byObjects) || ch === '.') byObjects[key] = ch;
	}
	return cells.map(row => row.map(c => {
		const ch = byObjects[strip(c)];
		return ch === undefined ? '?' : (spelled[ch] ?? ch);
	}).join(''));
}

function checkCase(src, c) {
	if (!run(`__load(${JSON.stringify(withLevel(src, c.map))})`) || run('errorCount') > 0)
		return { ok: false, why: 'it does not compile:\n      ' + run('__errors()').join('\n      ') };
	const glyphs = run('__glyphs()');
	const background = run('state.objects.background ? "background" : ""');
	for (const k of (c.keys || '').toUpperCase()) {
		if (k === ' ') continue;
		if (k === 'Z') run('DoUndo(false, true)');
		else if (k === 'T') run('processInput(-1)');
		else if (k in KEYS) run(`processInput(${KEYS[k]})`);
		else throw new Error(`unknown key '${k}' in checks.json`);
		run('__settle()');
	}
	const won = run('__won');
	const after = run('__cells()');
	const shown = render(after, glyphs, background, src);

	if (c.expect === 'win') return won ? { ok: true } : { ok: false, why: 'the level should be won, and is not', shown };
	if (c.expect === 'no win') return !won ? { ok: true } : { ok: false, why: 'the level should not be won yet, and is', shown };

	// Expected map: draw it through the same game, so legend characters mean the same thing.
	// Objects with no legend character of their own (helper markers you add)
	// are left out, so any working approach passes.
	run(`__load(${JSON.stringify(withLevel(src, c.expect))})`);
	const visible = new Set(Object.values(glyphs).flat());
	const keep = grid => grid.map(row => row.map(cell => cell.split(' ').filter(o => visible.has(o)).join(' ')));
	const want = keep(run('__cells()'));
	const same = JSON.stringify(want) === JSON.stringify(keep(after));
	return same ? { ok: true } : { ok: false, why: 'the map ends up wrong', shown, expected: c.expect };
}
// ---- until here ----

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

	// Which drill a game is, going by its title alone, or null.
	function find(source) {
		const title = titleOf(source);
		return DRILLS.find(d => d.title === title) || null;
	}
	// Runs a drill's cases, stopping for breath after each one. engine evaluates code where
	// the engine and HOOKS are. Returns { id, started, passed, total, first: the first case that fails }.
	function* steps(source, drill, engine) {
		const out = { id: drill.id, started: written(source) !== drill.start, passed: 0, total: drill.cases.length, first: null };
		for (const c of drill.cases) {
			let r;
			run = engine;
			try { r = checkCase(source, c); } catch (e) { r = { ok: false, why: 'the checker crashed: ' + e.message }; }
			if (r.ok) out.passed++;
			else if (!out.first) out.first = { name: c.name, map: c.map, keys: c.keys || '', expect: c.expect, why: r.why, shown: r.shown || null };
			yield;
		}
		return out;
	}
	return { find, steps, HOOKS };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = LiveExercises;
