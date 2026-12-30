// Plain-words explanations of broken games, for people who have never programmed.
//
//   LiveExplain.explain(source, compiled, options)
//   compiled: { errors: [{line, text}], warnings: [{line, text}], state }
//   options (all optional): { budget: ms allowed for playing the levels and trying corrections, default 1000;
//                             all: true to keep the doubtful notes, default true }
//   -> [{ line, kind, title, text, fix, confidence, related }] most likely cause first
//
// How it works. The game text is read a second time here by a forgiving reader
// (readGame) that recovers from mistakes: a misspelt section heading still starts
// that section, a misspelt name still means the object it was meant to be. So one
// mistake gives one finding, not the ten errors the compiler gives. Then:
//   1. findings the compiler also complains about (names, brackets, sections ...)
//   2. findings from what the rules mean (arrows, layers, win conditions ...)
//   3. FastEngine plays the levels (makeSim): it shows what happens when the
//      player walks into each thing, and whether a suggested correction turns a
//      level that can't be won into one that can. Without FastEngine this step is
//      left out. To try corrections it needs options.compile(source), which gives
//      the same as `compiled`.
// Nothing here uses the DOM or any engine global.
var LiveExplain = (function () {
	'use strict';

	// ------------------------------------------------------------------ a clock that counts work

	// The answer may not depend on how fast the computer is. So the time spent is
	// reckoned from the work done (key presses played, versions compiled), in
	// what would be milliseconds on an ordinary laptop. The real clock is only an
	// emergency brake, far beyond that, for a computer many times slower.
	const clock = { work: 0, most: Infinity, end: Infinity, tick: 0, late: false };
	const spend = ms => { clock.work += ms; };
	const over = () => { if (clock.late || clock.work > clock.most) return true; if (Date.now() > clock.end) clock.late = true; return clock.late; };
	const spentSoFar = () => over() ? Infinity : clock.work;
	const workFor = budget => Math.max(60, Math.min(800, budget * 0.6));
	let WORK = 800;
	// what it costs to compile a text and read it, and to play one key
	const sizeOf = state => state && state.rules ? state.rules.concat(state.lateRules || []).reduce((n, g) => n + (g.length || 1), 0) : 0;
	const costOfText = (length, rules) => 1 + length * 0.0012 + rules * 0.08;
	const costOfKey = (cells, rules) => 0.001 + cells * 0.00008 + rules * 0.00003;

	// ------------------------------------------------------------------ words

	const SECTIONS = ['tags', 'objects', 'legend', 'sounds', 'collisionlayers', 'mappings', 'rules', 'winconditions', 'levels'];
	const REQUIRED = ['objects', 'legend', 'collisionlayers', 'rules', 'winconditions', 'levels'];
	const SECTION_ALIASES = {
		object: 'objects', sprites: 'objects', legends: 'legend', key: 'legend', sound: 'sounds',
		collision: 'collisionlayers', collisions: 'collisionlayers', layers: 'collisionlayers', layer: 'collisionlayers', collisionlayer: 'collisionlayers',
		rule: 'rules', wincondition: 'winconditions', win: 'winconditions', wins: 'winconditions', winning: 'winconditions', conditions: 'winconditions',
		winconditons: 'winconditions', level: 'levels', maps: 'levels', map: 'levels',
	};
	const SECTION_ABOUT = {
		objects: 'the list of things in your game and what they look like',
		legend: 'which letter stands for which thing',
		sounds: 'the sound effects',
		collisionlayers: 'which things can share a square',
		rules: 'what happens in the game',
		winconditions: 'how the player wins',
		levels: 'the maps',
	};
	const COLOURS = ['black', 'white', 'darkgray', 'lightgray', 'gray', 'grey', 'darkgrey', 'lightgrey',
		'red', 'darkred', 'lightred', 'brown', 'darkbrown', 'lightbrown', 'orange', 'yellow', 'green', 'darkgreen',
		'lightgreen', 'blue', 'lightblue', 'darkblue', 'purple', 'pink', 'transparent'];
	const PRELUDE = ['allow_undo_level', 'auto_level_titles', 'case_sensitive', 'continue_is_level_select', 'debug', 'enable_pause',
		'level_select', 'level_select_lock', 'mouse_clicks', 'noaction', 'nokeyboard', 'norepeat_action', 'norestart', 'noundo',
		'require_player_movement', 'run_rules_on_level_start', 'runtime_metadata_twiddling', 'runtime_metadata_twiddling_debug', 'scanline',
		'skip_title_screen', 'smoothscreen_debug', 'status_line', 'throttle_movement', 'verbose_logging',
		'title', 'author', 'homepage', 'custom_font', 'text_controls', 'text_message_continue', 'debug_switch', 'export_options',
		'again_interval', 'animate_interval', 'font_size', 'key_repeat_interval', 'level_select_unlocked_ahead', 'level_select_unlocked_rollover',
		'local_radius', 'realtime_interval', 'tween_length', 'tween_snap', 'min_cell_size', 'background_color', 'flickscreen',
		'level_select_solve_symbol', 'keyhint_color', 'message_text_align', 'mouse_drag', 'mouse_left', 'mouse_rdrag', 'mouse_right', 'mouse_rup',
		'mouse_up', 'mouse_obstacle', 'sitelock_hostname_whitelist', 'sitelock_origin_whitelist', 'sprite_size', 'text_color', 'tween_easing', 'zoomscreen',
		'author_color', 'title_color', 'game_uri', 'level_title_style', 'show_level_title_in_menu', 'smoothscreen', 'puzzlescript', 'youtube',
		'load_images', 'color_palette'];
	const PRELUDE_TEXT = ['title', 'author', 'homepage', 'custom_font', 'text_controls', 'text_message_continue', 'debug_switch', 'export_options'];
	const MOVES = ['>', '<', '^', 'v', 'up', 'down', 'left', 'right', 'moving', 'stationary', 'action', 'parallel', 'perpendicular',
		'horizontal', 'vertical', 'orthogonal', 'randomdir', 'lclick', 'rclick'];
	const ARROWS = ['>', '<', '^', 'v'];
	const PREFIXES = ['late', 'rigid', 'random', 'global', 'once', 'up', 'down', 'left', 'right', 'horizontal', 'vertical', 'orthogonal'];
	const COMMANDS = ['again', 'cancel', 'checkpoint', 'restart', 'win', 'message', 'undo', 'nosave', 'quit', 'goto', 'status', 'gosub', 'link', 'log',
		'zoomscreen', 'flickscreen', 'smoothscreen', 'again_interval', 'realtime_interval', 'key_repeat_interval', 'noundo', 'norestart',
		'background_color', 'text_color', 'message_text_align', 'color_palette'];
	const TEXT_COMMANDS = ['message', 'goto', 'status', 'gosub', 'log', 'zoomscreen', 'flickscreen', 'smoothscreen', 'again_interval', 'realtime_interval',
		'key_repeat_interval', 'noundo', 'norestart', 'background_color', 'text_color', 'message_text_align', 'color_palette'];
	const isCommand = w => COMMANDS.includes(w) || /^sfx\d+$/.test(w) || /^afx/.test(w);
	// Words an object can't sensibly be called, because rules use them for something else.
	const RESERVED = new Set([...MOVES, 'no', 'random', ...SECTIONS]);
	// What people nearly always use these letters for.
	const USUAL = { '#': /wall|brick|stone|rock|tree|fence|hedge|bush/, 'p': /player|hero/, '.': /background|floor|grass|ground/, '*': /crate|box|block|boulder|gem|log|barrel/, 'o': /target|goal|spot|hole|flag|exit|plate|button|star|pad/, '@': /and/ };
	const DEADLY = /destroy|kill|dead|death|spike|lava|fire|flame|hole|pit|enemy|monster|ghost|trap|bomb|laser|snake|shark|bear|wolf|spider/;
	const GOAL = /target|goal|exit|flag|spot|hole|pedestal|pad|plate|button|nest|home|finish|mark|socket|basket|pen$|bed$/;
	const WALLISH = /wall|brick|fence|hedge|bush|border|rock|stone|tree|cliff/;

	const esc = s => String(s).replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&');
	const letters = w => w.replace(/[^a-z]/g, '');

	// Spelling distance, counting swapped neighbours as one mistake.
	function distance(a, b) {
		if (Math.abs(a.length - b.length) > 4) return 99;
		const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
		for (let j = 1; j <= b.length; j++) d[0][j] = j;
		for (let i = 1; i <= a.length; i++)
			for (let j = 1; j <= b.length; j++) {
				const c = a[i - 1] === b[j - 1] ? 0 : 1;
				d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
				if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
			}
		return d[a.length][b.length];
	}
	// The closest word in the list, or null when none is close.
	function nearest(word, list, slack = 0) {
		let best = null, bestD = 99;
		for (const w of list) {
			if (w === word) return { word: w, d: 0 };
			if (w.length < 2 || word.length < 2) continue;
			const short = Math.min(w.length, word.length);
			const allow = (short <= 2 ? 0 : short <= 4 ? 1 : short <= 7 ? 2 : 3) + slack;
			let d = distance(word, w);
			if (word + 's' === w || w + 's' === word || word + 'es' === w || w + 'es' === word) d = 0.5;
			else if (short >= 4 && (w.replace(/[_\d]+/g, '') === word.replace(/[_\d]+/g, ''))) d = Math.min(d, 1);
			if (d <= allow && d < bestD) { best = w; bestD = d; }
		}
		return best === null ? null : { word: best, d: bestD };
	}

	const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
	const list = (names, word = 'and') => names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' ' + word + ' ' + names[names.length - 1];
	const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + (/(s|x|ch|sh)$/i.test(one) ? 'es' : 's'));
	const ordinal = n => ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'][n] || 'number ' + n;

	// ------------------------------------------------------------- the reader

	// Reads the whole text into { sections, objects, legend, layers, rules, wins, levels },
	// noting what looked wrong in `problems`.
	function readGame(source) {
		const raw = source.replace(/\r\n?/g, '\n').split('\n');
		const m = {
			raw, prelude: {}, problems: [], sections: [], objects: [], legend: [], layers: [], rules: [], wins: [], levels: [],
			sounds: [], advanced: false, comments: [], spriteSize: 5, commentStyle: null,
		};
		const problem = (kind, line, info = {}) => m.problems.push(Object.assign({ kind, line }, info));
		m.caseSensitive = /^\s*case_sensitive\b/im.test(source);
		const low = m.caseSensitive ? s => s : s => s.toLowerCase();
		m.low = low;

		const lines = stripComments(m, problem);
		m.lines = lines;
		splitSections(m, problem);
		if (m.sections.some(s => (s.name === 'tags' || s.name === 'mappings') && s.lines.some(n => lines[n - 1].trim()))) m.advanced = true;
		if (m.commentStyle === '//' && m.sections.some(s => (s.name === 'objects' || s.name === 'collisionlayers') && s.lines.some(n => /;/.test(lines[n - 1])))) m.advanced = true;
		if (/^\s*[\w$]+:[\w:$]+/m.test(m.sections.filter(s => s.name === 'objects').flatMap(s => s.lines.map(n => lines[n - 1])).filter(l => !/^\s*(canvas|copy|flip|rot|scale|shift|text|translate):/i.test(l)).join('\n'))) m.advanced = true;

		// an object may be called Log or Win, though these are instructions as well
		const own = new Set(m.sections.filter(s => s.name === 'objects').flatMap(s => s.lines.map(n => lines[n - 1].trim().toLowerCase().split(/\s+/)[0])));
		for (const s of m.sections) {
			const rows = s.lines.map(n => ({ line: n, text: lines[n - 1] })).filter(r => !/^\s*={2,}\s*$/.test(r.text));
			if (s.name === '') readPrelude(m, rows, problem);
			else if (s.name === 'objects') readObjects(m, rows, problem);
			else if (s.name === 'legend') readLegend(m, rows, problem);
			else if (s.name === 'sounds') for (const r of rows) { if (r.text.trim()) m.sounds.push({ line: r.line, words: r.text.trim().split(/\s+/) }); }
			else if (s.name === 'collisionlayers') readLayers(m, rows, problem);
			else if (s.name === 'rules') for (const r of rows) { if (r.text.trim()) m.rules.push(readRule(r.text, r.line, own)); }
			else if (s.name === 'winconditions') readWins(m, rows, problem);
			else if (s.name === 'levels') readLevels(m, rows, problem);
		}
		return m;
	}

	// Blanks out comments, the way the compiler reads them. Notes any comment that
	// swallows a section heading: its closing bracket is missing.
	function stripComments(m, problem) {
		const out = [];
		let depth = 0, open = null, section = '';
		const { raw } = m;
		const finish = (endLine) => { if (open) { m.comments.push({ from: open.line, to: endLine }); open = null; } };
		for (let i = 0; i < raw.length; i++) {
			const text = raw[i];
			const t = text.trim().toLowerCase();
			if (depth === 0) {
				if (SECTIONS.includes(t)) { section = t; m.commentStyle = m.commentStyle || '()'; }
				const first = t.split(/\s+/)[0];
				if (section === '' && PRELUDE_TEXT.includes(first)) { out.push(text); continue; }
				if (section === 'levels' && /^(message|section|goto|title|level|link)\b/.test(t)) { out.push(text); continue; }
			}
			let kept = '';
			for (let j = 0; j < text.length; j++) {
				if (depth === 0) {
					const two = text.substr(j, 2);
					if (!m.commentStyle && (two === '//' || text[j] === '(')) m.commentStyle = two === '//' ? '//' : '()';
					if (section === 'rules' && /^message\b/i.test(text.slice(j)) && /->/.test(kept)) { kept += text.slice(j); break; }
					if (m.commentStyle === '//' && two === '//') break;
					if (m.commentStyle !== '//' && text[j] === '(') { depth = 1; open = { line: i + 1 }; continue; }
					kept += text[j];
				} else {
					if (text[j] === '(') { depth++; }
					else if (text[j] === ')') { depth--; if (depth === 0) finish(i + 1); }
				}
			}
			out.push(kept);
		}
		if (open) { m.comments.push({ from: open.line, to: raw.length, open: true }); }
		for (const c of m.comments) {
			if (c.from === c.to) continue;
			// does it hide a heading?
			let hidden = 0;
			for (let n = c.from + 1; n <= c.to; n++)
				if (SECTIONS.includes(raw[n - 1].trim().toLowerCase())) { hidden = n; break; }
			if (!hidden && !c.open) continue;
			problem('comment-open', c.from, { hidden });
			// read on as if it had been closed at the end of its first line, or of its paragraph
			let end = c.from;
			const more = /^\s*\(\s*$/.test(raw[c.from - 1]);
			if (more) while (end < c.to && raw[end].trim() && !SECTIONS.includes(raw[end].trim().toLowerCase()) && !/^\s*=+\s*$/.test(raw[end])) end++;
			const rest = stripComments({ raw: raw.slice(end), commentStyle: m.commentStyle, comments: [] }, () => { });
			for (let n = end; n < raw.length; n++) out[n] = rest[n - end];
			break;
		}
		return out;
	}

	function headingName(text) {
		return letters(text.toLowerCase());
	}

	function splitSections(m, problem) {
		const { lines } = m;
		const rule = n => n >= 0 && n < lines.length && /^\s*={3,}\s*$/.test(lines[n]);
		const heads = [];
		const seen = new Set();
		for (let i = 0; i < lines.length; i++) {
			const t = lines[i].trim();
			if (!t) continue;
			const l = t.toLowerCase();
			if (SECTIONS.includes(l)) { heads.push({ name: l, at: i, ok: true }); seen.add(l); }
		}
		// headings that are nearly right
		for (let i = 0; i < lines.length; i++) {
			const t = lines[i].trim();
			if (!t || heads.some(h => h.at === i) || rule(i)) continue;
			const boxed = rule(i - 1) && rule(i + 1), half = rule(i - 1) || rule(i + 1);
			if (/[\[\]|#*,]|->/.test(t) || t.length > 24) continue;
			if (/=/.test(t) && !/^=*\s*[a-z ]+\s*:?\s*=*$/i.test(t)) continue;
			const word = headingName(t);
			if (word.length < 3) continue;
			let name = SECTIONS.includes(word) ? word : null;
			if (!name) { const near = nearest(word, REQUIRED.concat('sounds')); if (near && (boxed || near.d <= 2)) name = near.word; }
			if (!name && (boxed || half)) name = SECTION_ALIASES[word] || null;
			if (!name && !boxed && !half) continue;
			if (!name) {
				if (!boxed) continue;
				// a boxed heading we can't place: the section that is missing at this point
				const before = heads.filter(h => h.at < i).map(h => h.name), after = heads.filter(h => h.at > i).map(h => h.name);
				const missing = REQUIRED.filter(r => !seen.has(r));
				if (missing.length !== 1 || !after.length && missing[0] !== 'levels' || !before.length && missing[0] !== 'objects') continue;
				name = missing[0];
			}
			// "Rules" with no box could be ordinary text; only believe it when that section is missing
			if (!boxed && !half && (seen.has(name) || !SECTIONS.includes(word) && lines[i - 1] !== undefined && lines[i - 1].trim() && lines[i + 1] && lines[i + 1].trim())) continue;
			if (seen.has(name) && !SECTIONS.includes(word)) continue;
			if (seen.has(name)) continue;
			heads.push({ name, at: i, ok: false });
			seen.add(name);
			problem('section-name', i + 1, { name });
		}
		heads.sort((a, b) => a.at - b.at);

		m.sections = [];
		let current = { name: '', line: 1, lines: [] };
		m.sections.push(current);
		for (let i = 0; i < lines.length; i++) {
			const h = heads.find(h => h.at === i);
			if (h) { current = { name: h.name, line: i + 1, lines: [], ok: h.ok }; m.sections.push(current); }
			else current.lines.push(i + 1);
		}
		splitMissing(m, problem);
		m.sectionLine = {};
		for (const s of m.sections) if (!(s.name in m.sectionLine)) m.sectionLine[s.name] = s.line;
	}

	// A heading that isn't there at all: find where its contents start.
	function splitMissing(m, problem) {
		const has = n => m.sections.some(s => s.name === n);
		const looks = {
			legend: t => /^\S+\s*=\s*[a-z_]\w*(\s+(and|or)\s+\w+)*\s*$/i.test(t),
			collisionlayers: t => /^[a-z_]\w*(\s*,\s*[a-z_]\w*)+\s*,?\s*$/i.test(t) || /^background$/i.test(t),
			rules: t => /^\s*(late|up|down|left|right|horizontal|vertical|\+)?\s*\[.*(->|\])/i.test(t),
			winconditions: t => /^(all|some|no|any)\s+\w+(\s+on\s+\w+)?\s*$/i.test(t),
			levels: t => /^[^\s\w]*#[^\s]{3,}$/.test(t) && !/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(t) || /^message\b/i.test(t),
			objects: null,
		};
		for (const name of REQUIRED) {
			if (has(name)) continue;
			let found = null;
			if (looks[name]) for (const s of m.sections) {
				if (s.name === 'objects' && name === 'collisionlayers' || s.name === '' || s.name === name) continue;
				if (s.name === 'levels' || REQUIRED.indexOf(s.name) > REQUIRED.indexOf(name) && s.name !== 'levels') continue;
				const at = s.lines.findIndex(n => looks[name](m.lines[n - 1].trim()));
				if (at < 0) continue;
				if (name === 'collisionlayers' && s.name === 'legend' && !/,/.test(s.lines.slice(at).map(n => m.lines[n - 1]).join())) continue;
				found = { s, at }; break;
			}
			if (!found && name === 'objects') {
				// objects typed straight after the title lines
				const s = m.sections[0];
				const at = s.lines.findIndex((n, k) => { const t = m.lines[n - 1].trim(), u = (m.lines[n] || '').trim().toLowerCase(); return /^[a-z_]\w*$/i.test(t) && !PRELUDE.includes(t.toLowerCase()) && u && u.split(/\s+/).every(c => COLOURS.includes(c) || /^#[0-9a-f]{3,6}$/.test(c)); });
				if (at >= 0) found = { s, at };
			}
			if (found) {
				const { s, at } = found;
				let from = at;
				while (from > 0 && (/^\s*={3,}\s*$/.test(m.lines[s.lines[from - 1] - 1]) || !m.lines[s.lines[from - 1] - 1].trim())) from--;
				const boxAt = s.lines.slice(from, at).find(n => /^\s*={3,}\s*$/.test(m.lines[n - 1]));
				const line = boxAt || s.lines[at];
				const cut = { name, line, lines: s.lines.slice(from), ok: false, guessed: true };
				s.lines = s.lines.slice(0, from);
				m.sections.splice(m.sections.indexOf(s) + 1, 0, cut);
				problem('section-missing', line, { name, starts: s.lines && m.raw[cut.lines.find(n => m.lines[n - 1].trim() && !/^\s*=+\s*$/.test(m.lines[n - 1])) - 1] });
			} else problem('section-missing', null, { name });
		}
	}

	function readPrelude(m, rows, problem) {
		for (const r of rows) {
			const t = r.text.trim();
			if (!t) continue;
			const word = (t.match(/^[a-z_]+/i) || [''])[0].toLowerCase();
			const rest = t.slice(word.length).trim();
			if (PRELUDE.includes(word) || /^mouse_/.test(word)) {
				m.prelude[word] = rest || true;
				if (word === 'sprite_size') m.spriteSize = parseInt(rest) || 5;
				if (PRELUDE_TEXT.includes(word) && !rest) problem('prelude-empty', r.line, { word });
				continue;
			}
			let near = nearest(word, PRELUDE);
			if (!near && word.includes('_')) { // half of the words are right
				const parts = w => w.split('_'), W = parts(word), alike = PRELUDE.map(w => [w, parts(w).filter(q => W.includes(q)).length / Math.max(parts(w).length, W.length)]).filter(q => q[1] >= 0.5).sort((a, b) => b[1] - a[1]);
				if (alike.length && (alike.length === 1 || alike[0][1] > alike[1][1] || alike[0][0].split('_')[0] === W[0])) near = { word: alike[0][0] };
			}
			problem('prelude', r.line, { word: word || t.split(/\s+/)[0], near: near && near.word, rest });
		}
	}

	const isColour = c => COLOURS.includes(c) || /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(c);
	const looksSprite = t => /^[.0-9]{2,}$/.test(t);

	function readObjects(m, rows, problem) {
		let obj = null, stage = 0, gap = false; // stage 0 wants a name, 1 colours, 2 sprite
		const start = (t, r) => {
			const parts = t.split(/\s+/).filter(p => !/^(copy|scale|flip|rot|shift|translate|canvas|text):/i.test(p));
			const name = parts[0];
			obj = { name, key: m.low(name), aliases: parts.slice(1), line: r.line, colours: [], colourLine: null, sprite: [], spriteLines: [], special: parts.length !== t.split(/\s+/).length };
			m.objects.push(obj);
			stage = 1;
		};
		for (const r of rows) {
			const t = r.text.trim();
			if (!t) { gap = stage > 0; if (stage) stage = stage === 1 ? 1.5 : 2.5; continue; }
			const low = t.toLowerCase();
			const words = low.split(/\s+/);
			if (/^(copy|scale|flip|rot|shift|translate|canvas|text):/.test(low) || /^[{\["]/.test(low)) { if (obj) { obj.special = true; stage = 2; } continue; }
			const colourish = words.filter(w => isColour(w)).length;
			if (stage === 1.5) {
				// a blank line straight after a name
				if (looksSprite(t) || colourish === words.length) { problem('object-gap', r.line - 1, { obj, what: looksSprite(t) ? 'picture' : 'colours', next: r.line }); stage = looksSprite(t) ? 2 : 1; }
				else { problem('no-colour', obj.line, { obj }); obj = null; stage = 0; }
			} else if (stage === 2.5) {
				if (looksSprite(t) && obj && obj.sprite.length < 5 && t.length === (obj.sprite[0] || '.....').length) {
					problem('object-gap', r.line - 1, { obj, what: obj.sprite.length ? 'middle' : 'picture', next: r.line });
					stage = 2;
				} else { obj = null; stage = 0; }
			}
			gap = false;
			if (stage === 1) {
				if (looksSprite(t) && !words.some(isColour)) { problem('no-colour', obj.line, { obj, sprite: true }); stage = 2; }
				else {
					const next = (m.lines[r.line] || '').trim().toLowerCase();
					if (!colourish && words.length <= 2 && /^[a-z_]\w*$/.test(words[0]) && next && next.split(/\s+/).every(isColour)) {
						problem('no-colour', obj.line, { obj }); start(t, r); continue;
					}
					obj.colourLine = r.line;
					obj.colours = words;
					for (const w of t.split(/\s+/)) if (!isColour(w.toLowerCase())) problem('colour', r.line, { obj, word: w });
					stage = 2; continue;
				}
			}
			if (stage === 2) {
				if (/^[.\d]/.test(t) || obj.sprite.length && obj.sprite.length < 5 && /^[.\da-zA-Z]{5}$/.test(t) && !m.legendNames && /[.\d]/.test(t)) {
					const row = t.split(/\s+/)[0];
					obj.sprite.push(row); obj.spriteLines.push(r.line);
					for (const ch of row) {
						if (ch === '.') continue;
						const v = /\d/.test(ch) ? +ch : /[a-z]/i.test(ch) ? 10 + ch.toLowerCase().charCodeAt(0) - 97 : -1;
						if (v < 0 || v >= Math.max(1, obj.colours.length)) { problem('sprite-colour', r.line, { obj, ch, row }); break; }
					}
					continue;
				}
				stage = 0;
			}
			if (stage === 0) {
				if (words.length && colourish === words.length && obj && obj.colours.length && !obj.sprite.length && obj.colourLine === r.line - 1) { problem('colour-extra', r.line, { obj }); continue; }
				if (looksSprite(t) && m.objects.length) { problem('sprite-long', r.line, { obj: m.objects[m.objects.length - 1] }); continue; }
				start(t, r);
			}
		}
		if (stage === 1 || stage === 1.5) problem('no-colour', obj.line, { obj });
	}

	function readLegend(m, rows, problem) {
		for (const r of rows) {
			const t = r.text.trim();
			if (!t) continue;
			const e = { line: r.line, text: t, key: null, op: null, names: [] };
			let mt = t.match(/^(\S+?)\s*=\s*(.*)$/) || t.match(/^(=)\s*=\s*(.*)$/);
			if (!mt) {
				const alt = t.match(/^(\S+)\s*(:|-+>?|->|=>|~|is\b)\s*(.+)$/i) || t.match(/^(\S)\s+()([a-z_]\w*.*)$/i);
				if (alt) { problem('legend-equals', r.line, { key: alt[1], rest: alt[3], used: alt[2] }); mt = [t, alt[1], alt[3]]; }
				else { problem('legend-line', r.line, { text: t }); continue; }
			}
			let rest = mt[2].trim();
			e.shown = mt[1];
			e.key = m.low(mt[1]);
			if (/^=/.test(rest)) { problem('legend-double', r.line, { key: mt[1], rest: rest.replace(/^=+\s*/, '') }); rest = rest.replace(/^=+\s*/, ''); }
			const odd = rest.match(/[,&+\/]/);
			if (odd) { problem('legend-joiner', r.line, { used: odd[0], key: mt[1], rest }); rest = rest.replace(/\s*[,&+\/]\s*/g, m.low(mt[1]).length === 1 || odd[0] !== ',' && odd[0] !== '/' ? ' and ' : ' or '); }
			const words = rest.split(/\s+/).filter(Boolean);
			const ops = new Set();
			let wantName = true;
			for (const w of words) {
				const l = w.toLowerCase();
				if (l === 'and' || l === 'or') {
					if (wantName) problem('legend-joiner', r.line, { used: w, key: mt[1], rest, extra: true });
					ops.add(l); wantName = true; continue;
				}
				if (!wantName) {
					const near = ['adn', 'nad', 'an', 'ad', 'amd', 'andd', 'ro', 'orr', 'of', 'on'].includes(l) ? (/^(ro|orr|of|on)$/.test(l) ? 'or' : 'and') : null;
					problem('legend-joiner', r.line, { used: near ? w : '', near, key: mt[1], rest, between: [e.names[e.names.length - 1], w] });
					if (near) { ops.add(near); wantName = true; continue; }
					ops.add('and');
				}
				e.names.push(w); wantName = false;
			}
			if (wantName && words.length) problem('legend-joiner', r.line, { used: words[words.length - 1], key: mt[1], rest, trailing: true });
			if (!words.length) problem('legend-empty', r.line, { key: mt[1] });
			if (ops.size > 1) problem('legend-mix', r.line, { key: mt[1], rest });
			e.op = ops.has('and') && !ops.has('or') ? 'and' : ops.has('or') ? 'or' : null;
			m.legend.push(e);
		}
	}

	function readLayers(m, rows, problem) {
		for (const r of rows) {
			const t = r.text.trim();
			if (!t || /^--/.test(t)) continue;
			if (/->/.test(t)) { m.advanced = true; continue; }
			const words = t.split(/[\s,]+/).filter(Boolean);
			const names = [];
			for (const w of words) {
				if (/^(and|or)$/i.test(w)) problem('layer-joiner', r.line, { used: w });
				else if (/^[\p{L}\p{N}_$:]+$/u.test(w) || w.length === 1) names.push(w);
				else {
					const parts = w.split(/[^\p{L}\p{N}_$:]+/u).filter(Boolean);
					problem('layer-joiner', r.line, { used: (w.match(/[^\p{L}\p{N}_$:]+/u) || [''])[0] });
					names.push(...parts);
				}
			}
			m.layers.push({ line: r.line, text: t, names });
		}
	}

	function readWins(m, rows, problem) {
		for (const r of rows) {
			const t = r.text.trim();
			if (!t) continue;
			const w = t.split(/\s+/);
			const win = { line: r.line, text: t, kind: null, a: null, b: null };
			let first = w[0].toLowerCase();
			if (!['all', 'some', 'no', 'any'].includes(first)) {
				const near = { every: 'all', each: 'all', none: 'no', not: 'no', one: 'some', al: 'all', alll: 'all', som: 'some', soem: 'some' }[first] || (nearest(first, ['all', 'some', 'any']) || {}).word;
				problem('win-start', r.line, { word: w[0], near, rest: w.slice(1).join(' '), text: t });
				if (near) first = near;
				else if (w.length > 1 && /^on$/i.test(w[1])) { first = 'all'; w.unshift('All'); }
				else continue;
			}
			win.kind = first === 'any' ? 'some' : first;
			win.a = w[1] || null;
			if (!win.a) { problem('win-short', r.line, { text: t }); continue; }
			if (w.length > 2) {
				let k = 2;
				if (w[2].toLowerCase() === 'on') k = 3;
				else {
					const swap = /^(in|onto|at|over|om|onn|no|is|are|and|touching|to|of|one|un)$/i.test(w[2]);
					problem('win-on', r.line, { word: w[2], swap, text: t });
					k = swap ? 3 : 2;
					if (swap && w[3] && w[3].toLowerCase() === 'on') k = 4;
				}
				win.b = w[k] || null;
				if (!win.b) problem('win-short', r.line, { text: t, on: true });
				if (w.length > k + 1) problem('win-extra', r.line, { text: t, extra: w.slice(k + 1).join(' ') });
			}
			m.wins.push(win);
		}
	}

	function readLevels(m, rows, problem) {
		let grid = null;
		const end = () => { grid = null; };
		for (const r of rows) {
			const t = r.text.trim();
			if (!t) { end(); continue; }
			const mt = t.match(/^(goto|level|link|message|section|title|input)/i);
			if (mt) { end(); m.levels.push({ kind: mt[1].toLowerCase(), line: r.line, text: t.slice(mt[0].length).trim() }); continue; }
			// words rather than a map?
			const w = t.split(/\s+/);
			const near = /^[a-z]{4,}$/i.test(w[0]) && nearest(w[0].toLowerCase(), ['message']);
			if (near && (w.length > 1 || near.d <= 1) || w.length >= 3 && /^[a-z',.!?" ]+$/i.test(t) && w.some(x => x.length > 2)) {
				problem('message-word', r.line, { word: w[0], near: !!near, rest: near ? w.slice(1).join(' ') : t });
				end(); m.levels.push({ kind: 'message', line: r.line, text: t }); continue;
			}
			if (!grid) { grid = { kind: 'map', line: r.line, rows: [], lines: [] }; m.levels.push(grid); }
			grid.rows.push(t.replace(/\s+/g, '')); grid.lines.push(r.line);
			if (/\s/.test(t)) problem('level-space', r.line, { text: t });
		}
		let n = 0;
		for (const l of m.levels) if (l.kind === 'map') l.number = ++n;
	}

	// --------------------------------------------------------------- one rule

	// Splits a rule into its parts. Mistakes go in rule.problems, first one first,
	// and the rule is read as it was probably meant.
	function readRule(text, line, own) {
		const rule = { line, text: text.trim(), prefix: [], plus: false, late: false, lhs: [], rhs: [], commands: [], problems: [], names: [] };
		const bad = (kind, info = {}) => rule.problems.push(Object.assign({ kind, line }, info));
		let t = text.trim();
		if (/^(startloop|endloop|subroutine)\b/i.test(t)) { rule.special = true; return rule; }
		const msgAt = t.search(/\bmessage\b/i);
		let tail = '';
		if (msgAt >= 0 && /->/.test(t.slice(0, msgAt))) { tail = t.slice(msgAt); t = t.slice(0, msgAt); }

		if (!/[\[\]{}()]/.test(t)) {
			if (/->/.test(t) || /\|/.test(t)) bad('rule-no-brackets');
			else bad('rule-words');
			rule.special = true;
			return rule;
		}
		if (/[{}]/.test(t)) { bad('rule-curly'); t = t.replace(/\{/g, '[').replace(/\}/g, ']'); }
		if (/[()]/.test(t)) { bad('rule-round'); t = t.replace(/\(/g, '[').replace(/\)/g, ']'); }

		// the arrow in the middle
		if (!/(^|[^-=])->/.test(t) || /-->|=>|- >|→|–>|—>/.test(t)) {
			const odd = t.match(/\]\s*(-->+|=+>|-\s+>|→|–>|—>|<-+>?|~>|>>|=|-+|>|:|<=)\s*(?=\[|[a-z])/i) || t.match(/(-->+|=+>|-\s+>|→|–>|—>)/);
			if (odd) { bad('rule-arrow', { used: odd[1] }); t = t.replace(odd[1] === '>' || odd[1] === '-' || odd[1] === '=' || odd[1] === ':' ? /\]\s*(>|-+|=|:)\s*(?=\[|[a-z])/i : odd[1], odd[0][0] === ']' && /^(>|-|=|:)$/.test(odd[1]) ? '] -> ' : ' -> '); }
			else if (!/->/.test(t)) {
				const groups = t.match(/\[/g) || [];
				bad('rule-no-arrow');
				if (groups.length >= 2 && groups.length % 2 === 0) {
					let seen = 0;
					t = t.replace(/\[/g, x => (++seen === groups.length / 2 + 1 ? '-> [' : x));
				} else { rule.special = true; return rule; }
			}
		}
		if ((t.match(/->/g) || []).length > 1) { bad('rule-two-arrows'); rule.special = true; }

		const tokens = t.replace(/->/g, ' \u0001 ').replace(/([\[\]|])/g, ' $1 ').replace(/(^|\s)\+(?=\S)/g, '$1+ ').replace(/,/g, ' , ')
			.trim().split(/\s+/).map(x => x === '\u0001' ? '->' : x);
		let side = rule.lhs, inRow = false, cells = null, cell = null, dir = '', right = false;
		const closeCell = () => { if (dir) { bad('rule-dir-alone', { dir, cell: cell.map(c => c.name) }); dir = ''; } cells.push(cell); cell = []; };
		const closeRow = () => { closeCell(); side.push(cells); inRow = false; };
		for (let i = 0; i < tokens.length; i++) {
			const tok = tokens[i], l = tok.toLowerCase();
			if (tok === '->') {
				if (inRow) { bad('rule-bracket', { missing: ']', where: 'before the arrow' }); closeRow(); }
				right = true; side = rule.rhs; continue;
			}
			if (tok === '[') {
				if (inRow) { bad('rule-bracket', { missing: ']', where: 'before the next [' }); closeRow(); }
				inRow = true; cells = []; cell = []; continue;
			}
			if (tok === ']') {
				if (!inRow) { bad('rule-bracket', { missing: '[', extra: true, where: right ? 'on the right of the arrow' : 'on the left of the arrow' }); continue; }
				closeRow(); continue;
			}
			if (tok === '|') { if (!inRow) { bad('rule-bar-outside'); inRow = true; cells = []; cell = []; } closeCell(); continue; }
			if (!inRow) {
				if (l === '+' && i === 0) { rule.plus = true; continue; }
				if (!right) {
					if (PREFIXES.includes(l)) { rule.prefix.push(l); if (l === 'late') rule.late = true; continue; }
					if (ARROWS.includes(l) && tokens[i + 1] === '[') { bad('rule-prefix-arrow', { used: tok }); continue; }
					// a forgotten [ ?
					const nextOpen = tokens.indexOf('[', i), nextClose = tokens.indexOf(']', i);
					if (nextClose >= 0 && (nextOpen < 0 || nextClose < nextOpen)) { bad('rule-bracket', { missing: '[', where: rule.lhs.length ? 'before ' + tok : 'at the start' }); inRow = true; cells = []; cell = []; i--; continue; }
					rule.names.push({ name: tok, prefix: true });
					bad('rule-prefix', { word: tok });
					continue;
				}
				if (isCommand(l)) {
					if (TEXT_COMMANDS.includes(l)) { rule.commands.push([l, tokens.slice(i + 1).join(' ')]); break; }
					rule.commands.push([l]); continue;
				}
				const nextOpen = tokens.indexOf('[', i), nextClose = tokens.indexOf(']', i);
				if (nextClose >= 0 && (nextOpen < 0 || nextClose < nextOpen)) { bad('rule-bracket', { missing: '[', where: 'after the arrow' }); inRow = true; cells = []; cell = []; i--; continue; }
				if (PREFIXES.includes(l)) { bad('rule-prefix-right', { word: tok }); if (l === 'late') rule.lateRight = true; continue; }
				bad('rule-command', { word: tok });
				rule.names.push({ name: tok, command: true });
				continue;
			}
			if (tok === '...') { cell.push({ dir: '...', name: '...' }); continue; }
			if (/^\.{2,}$/.test(tok) || tok === '…') { bad('rule-dots', { used: tok }); cell.push({ dir: '...', name: '...' }); continue; }
			if (tok === ',' || l === 'and' || tok === '&' || tok === '+') { bad('rule-comma', { used: tok }); continue; }
			if (/^[\/\\!¦:;]$/.test(tok) || tok === '||') { bad('rule-bar', { used: tok }); closeCell(); continue; }
			if (MOVES.includes(l) || l === 'no' || l === 'random') {
				if (dir) bad('rule-two-dirs', { dirs: [dir, l] });
				// an arrow after its object: [ Player > ]
				dir = l; continue;
			}
			if (isCommand(l) && right && !(own && own.has(l))) { if (!/^sfx\d+$/.test(l)) bad('rule-command-inside', { word: tok }); rule.commands.push([l]); continue; }
			// arrows stuck to names: ">Player" is two things the compiler reads as one
			const stuck = tok.match(/^([<>^])(.+)$/) || tok.match(/^(.+?)([<>^])$/);
			if (stuck) {
				const d = ARROWS.includes(stuck[1]) ? stuck[1] : stuck[2], n = ARROWS.includes(stuck[1]) ? stuck[2] : stuck[1];
				bad('rule-stuck', { tok, dir: d, name: n });
				cell.push({ dir: d, name: n }); rule.names.push({ name: n }); dir = ''; continue;
			}
			if (/^(=>|=|-|<-)$/.test(tok)) { bad('rule-odd', { word: tok }); continue; }
			cell.push({ dir, name: tok }); rule.names.push({ name: tok, dir, side: right ? 'r' : 'l' }); dir = '';
		}
		if (inRow) { bad('rule-bracket', { missing: ']', where: 'at the end' }); closeRow(); }
		if ([...rule.lhs, ...rule.rhs].some(g => g.some(c => c.length > 1 && c.some(x => x.name === '...')))) bad('rule-dots-cell');
		if (tail) rule.commands.push(['message', tail.slice(7).trim()]);
		// "[ Player > | Crate ]": the arrow is after its object, so it looks alone at the end of the cell
		for (const p of rule.problems) if (p.kind === 'rule-dir-alone' && p.cell.length) p.kind = 'rule-dir-after';
		if (!rule.problems.length || !rule.problems.some(p => p.kind === 'rule-bracket')) {
			if (rule.rhs.length && rule.lhs.length !== rule.rhs.length || !rule.rhs.length && !rule.commands.length && !rule.special) bad('rule-groups', { left: rule.lhs.length, right: rule.rhs.length });
			else for (let i = 0; i < rule.rhs.length; i++) if (rule.lhs[i].length !== rule.rhs[i].length) { bad('rule-cells', { left: rule.lhs[i].length, right: rule.rhs[i].length, group: i }); break; }
		}
		return rule;
	}

	function ruleText(rule) {
		const side = rows => rows.map(cells => '[ ' + cells.map(c => c.map(x => x.name === '...' ? '...' : (x.dir ? x.dir + ' ' : '') + x.name).join(' ')).join(' | ') + ' ]').join(' ').replace(/\[  ?\]/g, '[ ]').replace(/\|  \|/g, '| |').replace(/\|  \]/g, '| ]').replace(/\[  \|/g, '[ |');
		const cmds = rule.commands.map(c => c.join(' ')).join(' ');
		return (rule.plus ? '+ ' : '') + rule.prefix.map(p => p + ' ').join('') + side(rule.lhs) + ' -> ' + [side(rule.rhs), cmds].filter(Boolean).join(' ');
	}
	const copyRule = r => Object.assign({}, r, { prefix: r.prefix.slice(), lhs: r.lhs.map(a => a.map(c => c.map(x => Object.assign({}, x)))), rhs: r.rhs.map(a => a.map(c => c.map(x => Object.assign({}, x)))), commands: r.commands.map(c => c.slice()), problems: [] });

	// ------------------------------------------------- what each name stands for

	// Works out what every name means, forgiving misspellings, and lists the names
	// that were never made. Fills m.meaning(name) -> { op: null|'and'|'or', objs: [objects] }.
	function nameThings(m) {
		const { low } = m;
		const objects = new Map(), legend = new Map(), extra = [];
		m.duplicates = [];
		for (const o of m.objects) {
			if (objects.has(o.key)) { m.duplicates.push({ line: o.line, name: o.name, first: objects.get(o.key).line, what: 'object' }); continue; }
			objects.set(o.key, o);
			for (const a of o.aliases) if (!objects.has(low(a))) { legend.set(low(a), { key: low(a), shown: a, names: [o.name], op: null, line: o.line, alias: true }); }
		}
		for (const e of m.legend) {
			// "Player = P" written the wrong way round
			if (e.names.length && e.key.length > 1 && objects.has(e.key) && e.names[0].length === 1 && !objects.has(low(e.names[0])) && !legend.has(low(e.names[0]))) {
				e.reversed = true;
				const was = { key: e.key, name: e.names[0], shown: e.shown };
				e.key = low(was.name); e.shown = was.name; e.names = [was.shown]; e.op = null;
			}
			if (legend.has(e.key) && !legend.get(e.key).alias || objects.has(e.key)) {
				m.duplicates.push({ line: e.line, name: e.shown, first: (legend.get(e.key) || objects.get(e.key)).line, what: 'legend', entry: e, other: legend.get(e.key) });
				continue;
			}
			legend.set(e.key, e);
		}
		const defined = k => objects.has(k) || legend.has(k);
		const uses = [];
		const use = (name, line, where, more) => { if (name && name !== '...') uses.push(Object.assign({ name, key: low(name), line, where }, more)); };
		for (const e of m.legend) for (const n of e.names) use(n, e.line, 'legend', { entry: e });
		for (const l of m.layers) for (const n of l.names) use(n, l.line, 'layers');
		for (const r of m.rules) for (const n of r.names) use(n.name, r.line, 'rules', { prefix: n.prefix, command: n.command, rule: r });
		for (const w of m.wins) { use(w.a, w.line, 'wins'); use(w.b, w.line, 'wins'); }
		const events = /^(titlescreen|startgame|cancel|endgame|startlevel|undo|restart|endlevel|showmessage|closemessage|sfx\d+)$/i;
		for (const s of m.sounds) if (!events.test(s.words[0])) use(s.words[0], s.line, 'sounds');
		m.uses = uses;

		const count = new Map();
		for (const u of uses) count.set(u.key, (count.get(u.key) || 0) + 1);
		const unknown = [...new Set(uses.filter(u => !defined(u.key)).map(u => u.key))];
		const known = [...objects.keys(), ...legend.keys()].filter(k => k.length > 1);
		const same = m.same = new Map(); // misspelt key -> real key
		m.unknown = [];
		// objects that nothing else mentions: often the other half of a renamed or misspelt thing
		const idle = [...objects.values()].filter(o => !count.get(o.key) && !o.aliases.some(a => count.get(low(a))));
		for (const k of unknown) {
			const mine = uses.filter(u => u.key === k);
			const info = { key: k, name: mine[0].name, uses: mine, near: null };
			// an instruction word spelt wrong, not a thing
			if (mine.every(u => u.where === 'rules')) {
				const outside = mine.every(u => u.prefix || u.command);
				const word = nearest(k, mine[0].prefix ? PREFIXES : mine[0].command ? COMMANDS : ['moving', 'stationary', 'action', 'left', 'right', 'down', 'horizontal', 'vertical', 'perpendicular', 'parallel', 'random', 'randomdir']);
				const thing = nearest(k, known);
				if (word && (outside || !thing || thing.d > word.d)) { info.word = word.word; m.unknown.push(info); continue; }
				if (outside && !thing) { info.outside = true; m.unknown.push(info); continue; }
			}
			const near = nearest(k, known);
			const nearIdle = nearest(k, idle.map(o => o.key), 1);
			const digits = near && near.word !== k && near.word.replace(/\d/g, '') === k.replace(/\d/g, '') && mine.length > 1; // Fuse1 next to Fuse2: a thing of its own
			if (digits) { m.unknown.push(info); continue; }
			if (nearIdle && (!near || nearIdle.d <= near.d + 0.5)) { info.near = nearIdle.word; info.defWrong = mine.length > 1 || mine[0].where !== 'legend'; }
			else if (near) {
				info.near = near.word;
				info.defWrong = objects.has(near.word) && mine.length >= 2 && mine.length > (count.get(near.word) || 0);
			} else if (idle.length === 1 && mine.length >= 2 && k !== 'and' && k !== 'or') { info.idle = idle[0]; }
			if (info.near) same.set(k, info.near);
			m.unknown.push(info);
		}
		// things used but never made still take part in what follows
		m.phantoms = [];
		for (const u of m.unknown) if (!u.near && !u.word && !u.outside && u.key.length > 1) {
			if (u.idle) { same.set(u.key, u.idle.key); continue; }
			const o = { name: u.name, key: u.key, aliases: [], line: null, colours: [], sprite: [], phantom: true };
			m.phantoms.push(o); objects.set(u.key, o);
		}

		m.objectMap = objects; m.legendMap = legend;
		const memo = new Map();
		m.meaning = function meaning(name, depth = 0) {
			let k = low(String(name));
			if (same.has(k)) k = same.get(k);
			if (memo.has(k)) return memo.get(k);
			let out = null;
			if (objects.has(k)) out = { op: null, objs: [objects.get(k)] };
			else if (legend.has(k) && depth < 12) {
				const e = legend.get(k);
				const parts = e.names.map(n => meaning(n, depth + 1)).filter(Boolean);
				const objs = [...new Set(parts.flatMap(p => p.objs))];
				const op = parts.length === 1 ? parts[0].op : e.op || (parts.find(p => p.op) || {}).op || null;
				out = objs.length ? { op: objs.length > 1 ? op || 'or' : null, objs } : null;
			}
			if (depth === 0) memo.set(k, out);
			return out;
		};
		m.shown = key => { const o = objects.get(key); return o ? o.name : key; };
		m.count = count;

		// layers
		for (const o of objects.values()) { o.layers = []; }
		m.layers.forEach((l, i) => {
			l.objs = [];
			for (const n of l.names) { const g = m.meaning(n); if (g) for (const o of g.objs) { if (!l.objs.includes(o)) l.objs.push(o); if (!o.layers.includes(i)) o.layers.push(i); } }
		});
		for (const o of objects.values()) o.layer = o.layers.length ? o.layers[o.layers.length - 1] : null;

		// letters
		m.glyph = ch => {
			const k = low(ch);
			const g = m.meaning(k);
			return g && (objects.has(k) || legend.has(k)) ? g : null;
		};
		m.maps = m.levels.filter(l => l.kind === 'map');
	}

	// ------------------------------------------------------------- the findings

	function makeNotebook(m, compiled) {
		const notes = [], quiet = new Set();
		const quote = n => n && m.raw[n - 1] !== undefined ? '"' + m.raw[n - 1].trim() + '"' : '';
		// family 'error': the compiler complains as well. 'silent': it doesn't.
		const add = (family, kind, line, confidence, title, text, more = {}) => {
			if (quiet.has(line) && family === 'error' && kind !== 'comment-style') confidence *= 0.2;
			const note = { line: line || null, kind, title, text, confidence, family };
			if (more.after !== undefined && line) note.fix = { line: more.fixLine || line, before: m.raw[(more.fixLine || line) - 1], after: more.after };
			if (more.related) note.related = more.related;
			if (more.edit) note.edit = more.edit;
			if (more.check) note.check = more.check;
			if (more.noProof) note.noProof = true;
			if (more.intent) note.intent = true;
			if (more.sure) note.sure = true; // seen in the rules or in play, not only in the notes
			notes.push(note);
			return note;
		};
		return { notes, add, quote, quiet };
	}

	const swapWord = (text, from, to) => text.replace(new RegExp('(^|[^\\p{L}\\p{N}_$])' + from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\p{L}\\p{N}_$])', 'giu'), (x, a) => a + to);

	const WHERE = { legend: 'the LEGEND', layers: 'COLLISIONLAYERS', rules: 'RULES', wins: 'WINCONDITIONS', sounds: 'SOUNDS' };

	function errorFindings(m, book, compiled) {
		// Notes written the other way round from the rest of the game. The first note
		// above OBJECTS decides; with none there, only ( ) counts.
		const upset = new Set([...(compiled && compiled.errors || []), ...(compiled && compiled.warnings || [])].map(e => e.line));
		const odd = [], round = m.commentStyle === '()';
		m.raw.forEach((t, i) => {
			if (!upset.has(i + 1) || !m.lines[i].trim() || /^\s*message\b/i.test(t) || m.commentStyle === '//' && /\).*->|->.*\(/.test(t)) return;
			if (round ? /(^|\s)\/\//.test(m.lines[i].replace(/\bmessage\b.*$/i, '')) : m.commentStyle === '//' && /^\s*\(.*\)\s*$/.test(t)) odd.push(i + 1);
		});
		if (odd.length) {
			const all = m.raw.map((t, i) => i + 1).filter(n => round ? /(^|\s)\/\//.test(m.lines[n - 1]) && !/^\s*(message|title|author|homepage)\b/i.test(m.raw[n - 1]) : /^\s*\(.*\)\s*$/.test(m.raw[n - 1]));
			const turn = src => src.map((t, i) => !all.includes(i + 1) ? t : round ? t.replace(/\/\/+\s*(.*?)\s*$/, (x, a) => '( ' + a.replace(/[()]/g, '') + ' )') : t.replace(/\(\s*(.*)\)\s*$/, (x, a) => '// ' + a.trim()));
			const first = m.raw.findIndex(t => round ? /\(/.test(t) : /\/\//.test(t)) + 1, before = first && first < (m.sectionLine && m.sectionLine.objects || m.raw.findIndex(t => /^\s*objects\s*$/i.test(t)) + 1 || 1e9), alone = round && !m.comments.length, more = all.length > 1 ? ' There are ' + all.length + ' such notes.' : '';
			book.add('error', 'comment-style', odd[0], 0.985, alone ? 'Notes with // need one at the very top' : 'Notes in this game are written ' + (round ? '( like this )' : '// like this'),
				alone ? 'The game only knows that // starts a note if there is one before the word OBJECTS. In yours there isn\'t, so it reads the words of this note as part of the game.' + more + ' Put a line like  // my game  at the very top, and all of them are fine.'
					: (before ? 'There are two ways to write a note, and the game goes by the first one it finds. Yours starts with ' + (round ? '( )' : '//') + ' on line ' + first : 'With no note above the word OBJECTS, the game expects them ( like this )') + ', so this line is read as part of the game.' + more + ' Write ' + (all.length > 1 ? 'them ' : 'it ') + (round ? 'inside ( ).' : 'with // in front.'),
				alone ? { edit: src => ['// my game', ...src] } : { edit: turn, related: before ? [{ line: first, text: 'the first note' }] : [] });
			// every word of such a note is complained about: say it once
			for (const n of all) book.quiet.add(n);
		}
		const { add, quote } = book;
		const E = (...a) => add('error', ...a);
		const raw = n => m.raw[n - 1];
		const indent = n => raw(n).match(/^\s*/)[0];

		for (const p of m.problems) switch (p.kind) {
			case 'comment-open': {
				const what = p.hidden ? 'everything after it, including the ' + raw(p.hidden).trim().toUpperCase() + ' section,' : 'everything after it';
				const one = /^\s*\(.*\S/.test(raw(p.line)) && !/\)/.test(raw(p.line));
				E('comment-open', p.line, 0.98, 'A note is never closed',
					'The note that starts here with ( has no ) to end it, so the game treats ' + what + ' as part of the note and ignores it. Add a ) where the note should end.',
					one ? { after: raw(p.line).replace(/\s*$/, ' )') } : {});
				break;
			}
			case 'section-name': {
				const good = p.name.toUpperCase();
				E('section-name', p.line, 0.97, 'The ' + good + ' heading is misspelt',
					'This line says ' + quote(p.line) + '. The heading has to be exactly ' + good + ', as one word. Without it the game can\'t tell where that part starts. Change it to ' + good + '.',
					{ after: good });
				break;
			}
			case 'section-missing': {
				const good = p.name.toUpperCase();
				if (p.line) E('section-missing', p.line, 0.96, 'The ' + good + ' heading is missing',
					'The part that starts with "' + (p.starts || '').trim() + '" belongs in ' + good + ' (' + SECTION_ABOUT[p.name] + '), but there is no ' + good + ' heading above it. Add a line that says ' + good + ' just before it.',
					{ after: good + '\n' + raw(p.line) });
				else {
					const next = m.sections.find(s => REQUIRED.indexOf(s.name) > REQUIRED.indexOf(p.name));
					const conf = p.name === 'winconditions' || p.name === 'rules' ? 0.5 : 0.94;
					(p.name === 'winconditions' || p.name === 'rules' ? (...a) => add('silent', ...a) : E)('section-missing', next ? next.line : m.raw.length, conf, 'There is no ' + good + ' section',
						'Every game needs a ' + good + ' section: ' + SECTION_ABOUT[p.name] + '. This one has none. Add a line that says ' + good + (next ? ' above ' + next.name.toUpperCase() : ' at the end') + ', and put it underneath.');
				}
				break;
			}
			case 'prelude': {
				const nearSection = nearest(p.word, REQUIRED);
				if (p.near) E('prelude', p.line, 0.9, '"' + p.word + '" is misspelt', 'The game doesn\'t know the setting "' + p.word + '". It looks like it should be "' + p.near + '".', { after: swapWord(raw(p.line), p.word, p.near) });
				else if (/^[\/(]/.test(raw(p.line).trim()) || /^\//.test(p.word)) E('comment-slash', p.line, 0.93, 'This line starts with one slash', 'A note needs two slashes, //. This line has only one, so the game tries to read it and can\'t. Either put the second / back, to switch the line off, or delete the / as well, to switch it on.', { after: raw(p.line).replace(/^(\s*)\/\s*/, '$1') });
				else E('prelude', p.line, nearSection ? 0.7 : 0.72, 'The game doesn\'t understand this line', 'The lines above OBJECTS are for the title, the author and settings. ' + quote(p.line) + ' isn\'t one the game knows. ' + (p.word.length ? 'If it is the name of your game, put the word "title" in front of it. ' : '') + 'If it is a note to yourself, put it in ( brackets ).');
				break;
			}
			case 'prelude-empty': add('silent', 'prelude-empty', p.line, 0.35, 'Nothing after "' + p.word + '"', 'The line "' + p.word + '" is empty. Write something after it, or delete the line.'); break;
			case 'colour-extra':
				E('colour-extra', p.line, 0.96, 'An extra line of colours', p.obj.name + ' already has its colours on the line above. The game takes this line for a new object. Put all the colours on one line, or delete this one.', { after: '' });
				break;
			case 'object-gap': {
				const o = p.obj;
				const what = p.what === 'colours' ? 'its colours' : p.what === 'middle' ? 'the rest of its picture' : 'its picture';
				E('object-gap', p.line, 0.95, 'An empty line splits ' + o.name + ' in two',
					'There is an empty line between ' + (p.what === 'middle' ? 'two parts of the picture of ' + o.name : o.name + ' and ' + what) + '. An empty line means "this object is finished", so the game takes ' + quote(p.next) + ' for the name of a new object. Delete the empty line.', { related: [{ line: p.next, text: 'this belongs to ' + o.name }] });
				break;
			}
			case 'no-colour': {
				const o = p.obj;
				E('no-colour', p.line, 0.93, o.name + ' has no colour',
					'Each object needs its name on one line and its colours on the next. After ' + o.name + ' there is no line of colours' + (p.sprite ? ': the picture comes straight away' : '') + '. Add a line under ' + o.name + ' with a colour, like: orange',
					{ after: raw(p.line) + '\n' + 'orange', related: [{ line: p.line + 1, text: 'the colour goes here' }] });
				break;
			}
			case 'colour': {
				const w = p.word, l = w.toLowerCase();
				if (l[0] === '#') { E('colour', p.line, 0.94, '"' + w + '" is not a colour', 'A colour that starts with # needs 3 or 6 more characters, each one 0 to 9 or a to f, like #ff8800. ' + w + ' has ' + (w.length - 1 === 6 || w.length - 1 === 3 ? 'something else in it' : w.length - 1) + '. Fix the number, or use a colour name such as orange.'); break; }
				const COLOUR_LIKE = { darkpurple: 'purple', lightpurple: 'purple', violet: 'purple', lightpink: 'pink', magenta: 'pink', gold: 'yellow', lightyellow: 'yellow', darkyellow: 'yellow', cyan: 'lightblue', teal: 'darkgreen', turquoise: 'lightblue', navy: 'darkblue', tan: 'lightbrown', beige: 'lightbrown', cream: 'white', maroon: 'darkred', silver: 'lightgray', lime: 'lightgreen', darkorange: 'orange', lightorange: 'orange', clear: 'transparent' };
				let near = (nearest(l, COLOURS) || {}).word || (nearest(l.replace(/[^a-z]/g, ''), COLOURS) || {}).word || COLOUR_LIKE[l];
				if (/^(light|dark)$/.test(l)) {
					const nxt = raw(p.line).trim().split(/\s+/)[raw(p.line).trim().split(/\s+/).indexOf(w) + 1];
					if (nxt && COLOURS.includes(l + nxt.toLowerCase())) { E('colour', p.line, 0.95, '"' + w + ' ' + nxt + '" must be one word', 'Colour names are written as one word: ' + l + nxt.toLowerCase() + '. Take out the space.', { after: raw(p.line).replace(new RegExp(w + '\\s+' + nxt, 'i'), w + nxt) }); break; }
				}
				if (p.obj.colours.length > 1 && /^,|,$/.test(w) || /,/.test(w)) { E('colour', p.line, 0.93, 'No commas between colours', 'The colours of ' + p.obj.name + ' are separated by spaces, not commas. Take the commas out.', { after: raw(p.line).replace(/\s*,\s*/g, ' ') }); break; }
				E('colour', p.line, 0.94, '"' + w + '" is not a colour the game knows',
					'The colour of ' + p.obj.name + ' is written "' + w + '". ' + (near ? 'Did you mean ' + near + '?' : 'Use one of the named colours, such as red, orange, yellow, green, blue, purple, pink, brown, gray, black or white. Some have light and dark versions, like lightblue.'),
					near ? { after: swapWord(raw(p.line), w, near) } : {});
				break;
			}
			case 'sprite-colour': {
				const o = p.obj, n = Math.max(0, o.colours.length);
				if (/\d/.test(p.ch)) {
					E('sprite-colour', p.line, 0.93, 'The picture of ' + o.name + ' uses a colour it doesn\'t have',
						'In a picture, 0 is the first colour and 1 the second. ' + o.name + ' has ' + plural(n, 'colour') + (n ? ' (' + o.colours.join(', ') + ')' : '') + ', so its picture can only use ' + (n > 1 ? 'the numbers 0 to ' + (n - 1) : 'the number 0') + ', but this row has a ' + p.ch + '. Add another colour on line ' + (o.colourLine || o.line + 1) + ', or change the ' + p.ch + '.',
						{ related: o.colourLine ? [{ line: o.colourLine, text: 'the colours of ' + o.name }] : [] });
				} else E('sprite-colour', p.line, 0.93, 'There is a "' + p.ch + '" in the picture of ' + o.name, 'A picture is made only of numbers and dots: 0 is the first colour, 1 the second, and a dot is see-through. This row has "' + p.ch + '" in it. ' + (/o/i.test(p.ch) ? 'It looks like the letter O instead of a zero.' : 'Change it to a number or a dot.'), /o/i.test(p.ch) ? { after: raw(p.line).replace(/o/gi, '0') } : {});
				break;
			}
			case 'sprite-long': {
				E('sprite-size', p.line, 0.8, 'A row of numbers on its own', 'This row looks like part of a picture, but the picture of ' + p.obj.name + ' above it is already finished. Delete the row, or the empty line before it.');
				break;
			}
			case 'legend-equals':
				E('legend-equals', p.line, 0.95, 'This LEGEND line needs an =', 'Each line in the LEGEND is a letter, then =, then what it stands for. ' + (p.used ? 'Here there is "' + p.used + '" instead of the =.' : 'Here the = is missing.') + ' Write: ' + p.key + ' = ' + p.rest, { after: indent(p.line) + p.key + ' = ' + p.rest });
				break;
			case 'legend-line':
				if (/^\/(?!\/)/.test(p.text)) E('comment-slash', p.line, 0.93, 'This line starts with one slash', 'A note needs two slashes, //. Put the second / back, or delete the first one too if the line should count.', { after: raw(p.line).replace(/^(\s*)\/\s*/, '$1') });
				else E('legend-line', p.line, 0.85, 'The game can\'t read this LEGEND line', quote(p.line) + ' should look like  P = Player : a letter, then =, then the name of an object.');
				break;
			case 'legend-double': E('legend-double', p.line, 0.93, 'Two = signs', 'A LEGEND line has one = in it. Write: ' + p.key + ' = ' + p.rest, { after: indent(p.line) + p.key + ' = ' + p.rest }); break;
			case 'legend-empty': E('legend-empty', p.line, 0.94, 'Nothing after the =', 'This line doesn\'t say what ' + p.key + ' stands for. Write the name of an object after the =.'); break;
			case 'legend-mix': E('legend-mix', p.line, 0.94, '"and" and "or" on the same line', 'A LEGEND line can use "and" or "or", but not both. "and" means all of these together in one square. "or" means any one of these. Split it into two lines.'); break;
			case 'legend-joiner': {
				const names = p.rest.split(/[\s,&+\/]+/).filter(w => !/^(and|or)$/i.test(w));
				if (p.trailing) { E('legend-joiner', p.line, 0.94, 'The line stops after "' + p.used + '"', quote(p.line) + ' ends with "' + p.used + '", so the game is waiting for another name. Add it, or delete the "' + p.used + '".', { after: raw(p.line).replace(/\s*\b(and|or)\s*$/i, '') }); break; }
				if (p.extra) { E('legend-joiner', p.line, 0.92, 'Too many "' + p.used + '"s', quote(p.line) + ' has "' + p.used + '" where a name should be. Put one "and" or "or" between each pair of names.'); break; }
				const word = p.near || (p.key.length === 1 ? 'and' : 'or');
				const fixed = p.near ? swapWord(raw(p.line), p.used, p.near) : p.used ? indent(p.line) + p.key + ' = ' + names.join(' ' + word + ' ') : raw(p.line).replace(new RegExp('(' + esc(p.between[0]) + ')\\s+(' + esc(p.between[1]) + ')', 'i'), '$1 ' + word + ' $2');
				E('legend-joiner', p.line, p.between && !p.near ? 0.9 : 0.94, 'Names need "and" or "or" between them', (p.used ? '"' + p.used + '" doesn\'t work here. ' : 'There is nothing between ' + p.between[0] + ' and ' + p.between[1] + '. ') + 'In the LEGEND, join names with "and" when they are together in one square, or with "or" when it can be any one of them. Write: ' + fixed.trim(), { after: fixed });
				break;
			}
			case 'layer-joiner': E('layer-joiner', p.line, 0.93, 'Use commas in COLLISIONLAYERS', 'Names on the same layer are separated by commas. This line has "' + p.used + '" instead. ', { after: raw(p.line).replace(/\s*(\b(and|or)\b|[^\p{L}\p{N}_$:,\s]+)\s*/giu, ', ').replace(/(,\s*)+/g, ', ') }); break;
			case 'win-start': {
				const slash = /^\/(?!\/)/.test(p.text);
				if (slash) E('comment-slash', p.line, 0.93, 'This line starts with one slash', 'A note needs two slashes, //. Put the second / back to switch the line off, or delete this one as well to switch it on.', { after: raw(p.line).replace(/^(\s*)\/\s*/, '$1') });
				else E('win-start', p.line, 0.93, 'A win condition starts with All, Some or No', p.near ? quote(p.line) + ' starts with "' + p.word + '". It should be "' + cap(p.near) + '".' : 'The game can\'t read ' + quote(p.line) + '. Write something like  All Target on Crate , Some Player on Exit , or  No Coin .', p.near ? { after: raw(p.line).replace(p.word, cap(p.near)) } : /^\S+\s+on\b/i.test(p.text) ? { after: indent(p.line) + 'All ' + p.text } : {});
				break;
			}
			case 'win-on': if (/^(left|gone|remaining|remain|remains|anymore|more|there|here|exists?)$/i.test(p.word)) { E('win-on', p.line, 0.95, 'Leave out the word "' + p.word + '"', 'The game can\'t read ' + quote(p.line) + '. Only the name goes after the first word.', { after: raw(p.line).replace(new RegExp('\\s+' + p.word + '\\b.*$', 'i'), '') }); break; }
				E('win-on', p.line, 0.94, 'The word "on" is missing', p.swap ? 'This line says "' + p.word + '" where the game only knows "on".' : 'The game needs the word "on" between the two names.', { after: p.swap ? raw(p.line).replace(new RegExp('(\\S+\\s+\\S+\\s+)' + p.word, 'i'), '$1on').replace(/\bon\s+on\b/i, 'on') : raw(p.line).replace(/^(\s*\S+\s+\S+)\s+/, '$1 on ') }); break;
			case 'win-short': E('win-short', p.line, 0.94, 'This win condition isn\'t finished', p.on ? quote(p.line) + ' stops after "on". Say what it has to be on, like  All Target on Crate .' : quote(p.line) + ' doesn\'t say which object. Write something like  No Coin  or  All Target on Crate .'); break;
			case 'win-extra': E('win-extra', p.line, 0.9, 'Too much on this line', 'A win condition is one short line, like  All Target on Crate . The game can\'t read "' + p.extra + '" at the end.' + (/^and\b/i.test(p.extra) ? ' If there are two things to do, write each one on its own line.' : ''), /^and\s+(all|some|no|any)\b/i.test(p.extra) ? { after: raw(p.line).replace(/\s+and\s+(?=(all|some|no|any)\b)/i, '\n') } : {}); break;
			case 'message-word': {
				if (p.near) E('message-word', p.line, 0.95, '"' + p.word + '" is misspelt', 'To show words between levels, the line has to start with "message". Here it says "' + p.word + '", so the game reads the words as a map and complains about the letters.', { after: raw(p.line).replace(p.word, 'message') });
				else E('message-word', p.line, 0.93, 'Words in the middle of the levels', quote(p.line) + ' looks like something to tell the player, but the game thinks it is a map. Put the word "message" in front of it.', { after: indent(p.line) + 'message ' + raw(p.line).trim() });
				break;
			}
		}

		ruleFindings(m, book, E);
		nameFindings(m, book, E);
		levelFindings(m, book, E);

		// the same name twice
		for (const d of m.duplicates) {
			if (d.what === 'object') E('duplicate', d.line, 0.9, 'There are two objects called ' + d.name, 'You already made ' + d.name + ' on line ' + d.first + '. Give this one a different name, or delete one of them.', { related: [{ line: d.first, text: 'the first one' }] });
			else if (d.name.length === 1) {
				const taken = d.entry.names.join(' ');
				const lost = m.maps.flatMap(l => [...l.rows.join('')]).find(ch => !m.glyph(m.low(ch)));
				const free = lost ? lost : taken && !m.legendMap.has(m.low(taken[0])) && !m.objectMap.has(m.low(taken[0])) ? taken[0].toUpperCase() : null;
				E('duplicate', d.line, 0.94, 'The letter ' + d.name + ' is used twice', 'The LEGEND already uses ' + d.name + ' on line ' + d.first + ' (' + quote(d.first) + '). Capital and small letters count as the same. Pick a different letter for ' + taken + ', and use it in your levels too.', Object.assign({ related: [{ line: d.first, text: 'the first one' }] }, free ? { after: raw(d.line).replace(d.name, free) } : {}));
			} else E('duplicate', d.line, 0.92, 'The name ' + d.name + ' is used twice', d.name + ' already exists: it was made on line ' + d.first + '. Choose a different name here.', { related: [{ line: d.first, text: 'the first one' }] });
		}
		for (const e of m.legend) if (e.reversed) E('legend-reversed', e.line, 0.96, 'This line is the wrong way round', 'The letter comes first, then what it stands for. Write: ' + e.shown + ' = ' + e.names[0], { after: indent(e.line) + e.shown + ' = ' + e.names[0] });

		// names the game keeps for itself
		for (const o of m.objects) {
			if (RESERVED.has(o.key) && !m.advanced) E('reserved', o.line, m.rules.some(r => [...r.lhs, ...r.rhs].flat().length && new RegExp('(^|[\\s\\[|])' + esc(o.key) + '($|[\\s\\]|])', 'i').test(r.text)) ? 0.96 : 0.7, '"' + o.name + '" is a word the game keeps for itself', 'You named an object "' + o.name + '", but that word already means something in rules. Choose another name, such as "' + o.name + 'Tile", and change it everywhere you use it.');
			else if (!/^[\p{L}\p{N}_$:]+$/u.test(o.name)) {
				const good = o.name.replace(/[^\p{L}\p{N}_$]+/gu, '');
				E('object-name', o.line, 0.92, 'An object name can only have letters and numbers', '"' + o.name + '" has other characters in it. Use only letters and numbers, with no spaces' + (good ? ', like ' + good : '') + '.', good ? { after: swapWord(raw(o.line).replace(o.name, good), o.name, good) } : {});
			}
		}
		// "Red Crate" as a name
		for (const o of m.objects) if (o.aliases.some(a => a.length > 1) && !m.advanced) {
			const whole = [o.name, ...o.aliases].join(''), used = new RegExp(esc(o.name) + '\\s+' + esc(o.aliases[0]), 'i');
			const elsewhere = m.lines.findIndex((l, i) => i + 1 !== o.line && !/^\s*message\b/i.test(l) && used.test(l) && i + 1 > o.line);
			if (elsewhere >= 0) E('name-space', o.line, 0.96, 'A name can\'t have a space in it', '"' + raw(o.line).trim() + '" is two words, so the game reads it as two names. Write it as one word, ' + whole + ', here and everywhere else you use it (for example on line ' + (elsewhere + 1) + ').', { after: indent(o.line) + whole, related: [{ line: elsewhere + 1, text: 'used here' }] });
		}

		// things on no layer
		const unplaced = [...m.objectMap.values()].filter(o => o.layer === null && !o.phantom);
		if (m.layers.length === 0) { if (m.sections.some(s => s.name === 'collisionlayers')) E('no-layers', m.sectionLine.collisionlayers, 0.96, 'COLLISIONLAYERS is empty', 'Every object has to be on a line in COLLISIONLAYERS. Things on the same line can\'t be in the same square. A good start is one line with Background, one with things you can stand on, and one with ' + list(m.objects.filter(o => o.key !== 'background').map(o => o.name).slice(0, 4)) + '.'); }
		else for (const o of unplaced) {
			const s = suggestLayer(m, o);
			const twin = m.unknown.some(u => u.near === o.key && u.uses.some(x => x.where === 'layers'));
			if (twin) continue;
			E('no-layer', s.line, 0.94, o.name + ' is missing from COLLISIONLAYERS',
				'Every object has to be in COLLISIONLAYERS, and ' + o.name + ' (made on line ' + o.line + ') isn\'t. ' + s.why, Object.assign({ related: [{ line: o.line, text: o.name + ' is made here' }] }, s.after ? { after: s.after } : {}));
		}
	}

	// Where an object that is on no layer most likely belongs.
	function suggestLayer(m, o) {
		const raw = n => m.raw[n - 1];
		const player = m.meaning('player');
		const together = new Set(); // things it shares a square with
		for (const e of m.legendMap.values()) if (e.op === 'and') { const g = m.meaning(e.key); if (g && g.objs.includes(o)) g.objs.forEach(x => x !== o && together.add(x)); }
		readNotes(m);
		let solid = player && player.objs.includes(o) || WALLISH.test(o.key) || /\b(blocks?|blocking|solid|like a (wall|rock)|in the way|can'?t (walk|go|get|move|step))\b/i.test(m.noteFor(o.line));
		for (const r of m.rules) for (const side of [r.lhs, r.rhs]) for (const row of side) for (const cell of row) {
			const here = cell.filter(c => c.dir !== 'no' && c.name !== '...').map(c => ({ c, g: m.meaning(c.name) })).filter(x => x.g);
			const me = here.filter(x => x.g.objs.includes(o));
			if (!me.length) continue;
			if (me.some(x => x.c.dir && x.c.dir !== 'stationary')) solid = true;
			for (const x of here) if (!x.g.objs.includes(o)) x.g.objs.forEach(y => together.add(y));
		}
		const mainLayer = m.layers.findIndex(l => l.objs.some(x => player && player.objs.includes(x) && x !== o));
		const wallLayer = m.layers.findIndex(l => l.objs.some(x => WALLISH.test(x.key) || /crate|box|block|boulder/.test(x.key)));
		if (o.key === 'background') {
			const first = m.layers[0];
			return { line: first.line, why: 'It needs a line of its own, above the others.', after: 'Background\n' + raw(first.line) };
		}
		const at = solid ? (mainLayer >= 0 ? mainLayer : wallLayer) : -1;
		if (at >= 0 && !m.layers[at].objs.some(x => together.has(x))) {
			const l = m.layers[at];
			return { line: l.line, why: 'It should probably be on the same line as ' + list(l.objs.slice(0, 3).map(x => x.name)) + ', because they can\'t be in the same square. Add ' + o.name + ' to that line.', after: raw(l.line).replace(/[\s,]*$/, '') + ', ' + o.name };
		}
		// a floor thing: a line under Background, before the solid things
		const bg = m.layers.findIndex(l => l.objs.some(x => x.key === 'background'));
		const floor = m.layers.findIndex((l, i) => i > bg && i < (mainLayer < 0 ? 99 : mainLayer) && !l.objs.some(x => together.has(x)));
		if (floor >= 0) { const l = m.layers[floor]; return { line: l.line, why: 'Add it to the line with ' + list(l.objs.slice(0, 3).map(x => x.name)) + ', or give it a line of its own.', after: raw(l.line).replace(/[\s,]*$/, '') + ', ' + o.name }; }
		const l = m.layers[Math.max(0, bg)];
		return { line: l.line, why: 'Give it a line of its own under ' + l.text + '.', after: raw(l.line) + '\n' + o.name };
	}

	const quoteLine = t => '"' + t.trim() + '"';

	function nameFindings(m, book, E) {
		const { quote } = book;
		const raw = n => m.raw[n - 1];
		const order = [...m.unknown].sort((a, b) => b.uses.length - a.uses.length);
		for (const u of order) {
			const first = u.uses[0], lines = [...new Set(u.uses.map(x => x.line))];
			if (m.low(u.name) === 'not' && first.where === 'rules') {
				E('word', first.line, 0.96, 'Write "no" instead of "not"', 'To say that something must not be there, the word is "no", as in  no Wall .', { after: raw(first.line).replace(/\bnot\b/gi, 'no') });
				continue;
			}
			if (u.key === 'or' && u.uses.some(x => x.where === 'rules')) {
				const w = u.uses.find(x => x.where === 'rules'), hit = raw(w.line).match(/([^\s\[\]|<>^]+)\s+or\s+([^\s\[\]|]+)/i);
				if (hit) {
					const [, a, b] = hit, has = [...m.legendMap.values()].find(e => e.key.length > 1 && e.op !== 'and' && e.names.length === 2 && [a, b].every(n => e.names.some(z => m.low(z) === m.low(n)))), g = has ? has.shown : ['Pushable', 'Thing', 'Either'].find(n => !m.meaning(n));
					const end = Math.max(0, ...[...m.legendMap.values()].filter(e => !e.alias).map(e => e.line));
					const swap = t => t.replace(new RegExp(esc(a) + '\\s+or\\s+(?:(?:[<>^v]|no|moving|stationary)\\s+)?' + esc(b), 'gi'), g);
					E('word', w.line, 0.97, 'A rule can\'t say "or"', 'The word "or" only works in the LEGEND. ' + (has ? 'You already have a name for either one there: ' + g + '. Use it here.' : 'Make a name for either one there:  ' + g + ' = ' + a + ' or ' + b + ' . Then write ' + g + ' in the rule.'),
						end || has ? { edit: src => { const out = src.map((t, i) => m.rules.some(r => r.line === i + 1) ? swap(t) : t); if (!has) out.splice(end, 0, g + ' = ' + a + ' or ' + b); return out; } } : {});
					continue;
				}
			}
			// "Red Door" in OBJECTS and RedDoor everywhere else
			const apart = m.objects.find(o => o.aliases.length && m.low([o.name, ...o.aliases].join('')) === u.key.replace(/_/g, ''));
			if (apart) {
				E('name', apart.line, 0.96, 'A name has to be one word', quoteLine(raw(apart.line)) + ' is read as two names, ' + list([apart.name, ...apart.aliases]) + ', because of the space. Everywhere else you write ' + u.name + '. Write it like that here too.', { after: raw(apart.line).replace(new RegExp(esc(apart.name) + '\\s+' + apart.aliases.map(esc).join('\\s+'), 'i'), u.name) });
				continue;
			}
			if (/^(the|a|an|is|are|be|every|each|must|then|when|if|of|to)$/i.test(u.name) && u.uses.length === 1) {
				E('name-missing', first.line, 0.94, 'Leave out the word "' + u.name + '"', 'The game only knows the names of your objects and a few words of its own, and "' + u.name + '" isn\'t one of them. Take it out.', { after: raw(first.line).replace(new RegExp('\\s+' + u.name + '(?=\\s|$)', 'i'), '') });
				continue;
			}
			if (m.low(u.name) === 'late' && first.where === 'rules') {
				E('rule-late-place', first.line, 0.95, '"late" goes at the start', 'The word "late" has to come first, before the [ bracket. Move it to the front of the rule.', { after: raw(first.line).replace(/\blate\s+/i, '').replace(/^(\s*)/, '$1late ') });
				continue;
			}
			if (u.word) {
				E('word', first.line, 0.95, '"' + u.name + '" is misspelt', 'The game doesn\'t know the word "' + u.name + '" in this rule. It looks like it should be "' + u.word + '".', { after: swapWord(raw(first.line), u.name, u.word) });
				continue;
			}
			if (/^(reset|retry|die|dead|lose|lost|gameover|win(s|ner)?|won|victory|finish|stop|block)$/i.test(u.name) && first.where === 'rules' && u.outside) {
				const right = /^(win|won|victory|finish)/i.test(u.name) ? 'win' : /^(stop|block)/i.test(u.name) ? 'cancel' : 'restart';
				E('word', first.line, 0.95, 'The game doesn\'t know the word "' + u.name + '"', { restart: 'To start the level again, write restart.', win: 'To win the level, write win.', cancel: 'To stop the step, write cancel.' }[right], { after: swapWord(raw(first.line), u.name, right) });
				continue;
			}
			if (/^(again|cancel|restart|win|checkpoint)$/i.test(u.name) && u.outside && first.where === 'rules' && /->/.test(raw(first.line))) {
				E('rule-command-inside', first.line, 0.95, '"' + u.name + '" goes at the very end', 'Instructions like ' + u.name + ' come last in a rule, after everything else.', { after: raw(first.line).replace(new RegExp('\\b' + u.name + '\\b\\s*', 'i'), '').replace(/\s*$/, ' ' + m.low(u.name)) });
				continue;
			}
			if (/^(x|space|spacebar|press|key|button|xkey|x_key)$/i.test(u.name) && first.where === 'rules' && !u.outside) {
				E('word', first.line, 0.95, 'The X key is called "action"', 'In a rule the word for the X key (or the space bar) is action. Write action where it says ' + u.name + '.', { after: raw(first.line).replace(new RegExp('\\b' + u.name + '\\b', 'gi'), 'action') });
				continue;
			}
			if (u.outside) {
				E('rule-outside', first.line, 0.88, '"' + u.name + '" is outside the brackets', 'In a rule, the names of things go inside [ ]. Here "' + u.name + '" is outside them, and the game doesn\'t know what to do with it.');
				continue;
			}
			if (u.name.length === 1 && !/[a-z0-9]/i.test(u.name)) { if (m.rules.some(r => r.line === first.line && r.problems.length) || m.problems.some(p => p.line === first.line)) continue; }
			if (u.near) {
				const real = m.objectMap.get(u.near) || m.legendMap.get(u.near);
				const realName = real.name || real.shown;
				if (u.defWrong && real.line && m.objectMap.has(u.near)) {
					E('name', real.line, 0.95, 'Is it "' + realName + '" or "' + u.name + '"?', 'Here the object is called "' + realName + '", but ' + (lines.length > 1 ? 'on lines ' + list(lines.slice(0, 4).map(String)) : 'on line ' + lines[0]) + ' you call it "' + u.name + '". They have to be spelt the same. Change this one to ' + u.name + '.',
						{ after: swapWord(raw(real.line), realName, u.name), related: lines.slice(0, 5).map(n => ({ line: n, text: 'called ' + u.name + ' here' })) });
				} else {
					for (const n of lines.slice(0, 3)) E('name', n, 0.95 - 0.01 * lines.indexOf(n), '"' + u.name + '" should be "' + realName + '"', 'There is nothing called "' + u.name + '" in your game. You made "' + realName + '"' + (real.line ? ' on line ' + real.line : '') + ', so this looks like a spelling mistake.', { after: swapWord(raw(n), u.name, realName), related: real.line ? [{ line: real.line, text: realName + ' is made here' }] : [] });
				}
				continue;
			}
			if (u.idle) {
				E('name', u.idle.line, 0.9, 'Is it "' + u.idle.name + '" or "' + u.name + '"?', 'You made an object called "' + u.idle.name + '" here but never use it, and on ' + (lines.length > 1 ? 'lines ' + list(lines.slice(0, 4).map(String)) : 'line ' + lines[0]) + ' you use "' + u.name + '", which was never made. If they are the same thing, call it ' + u.name + ' here too.', { after: swapWord(raw(u.idle.line), u.idle.name, u.name), related: lines.slice(0, 5).map(n => ({ line: n, text: u.name + ' is used here' })) });
				continue;
			}
			if (first.entry && u.uses.length === 1 && m.problems.some(p => p.line === first.line && /legend/.test(p.kind))) continue;
			// used before it is made, later in the legend
			if (u.uses.every(x => x.where === 'sounds')) { E('name', first.line, 0.9, 'Nothing is called "' + u.name + '"', 'This sound is for "' + u.name + '", but there is no object with that name.'); continue; }
			const obj = m.sectionLine.objects;
			const where = [...new Set(u.uses.map(x => WHERE[x.where]))];
			if (u.uses.length === 1) {
				const others = [...m.objectMap.values()].filter(o => !o.phantom).map(o => o.name);
				E('name-missing', first.line, 0.92, 'Nothing is called "' + u.name + '"', quote(first.line) + ' uses "' + u.name + '", but there is no object with that name. Use the name of something you made (' + list(others.slice(0, 7), 'or') + '), or make ' + u.name + ' in OBJECTS.');
			} else E('name-missing', obj || first.line, 0.94, u.name + ' was never made', 'You use ' + u.name + ' in ' + list(where) + ' (first on line ' + first.line + '), but there is no ' + u.name + ' in OBJECTS. Add it there: a line with ' + u.name + ', a line under it with a colour, then an empty line.', { related: lines.slice(0, 5).map(n => ({ line: n, text: u.name + ' is used here' })) });
		}
		// legend lines that use a name made further down
		for (const e of m.legend) for (const n of e.names) {
			const def = m.legendMap.get(m.low(n));
			if (def && !def.alias && def.line > e.line && !m.objectMap.has(m.low(n))) E('legend-order', e.line, 0.94, n + ' is explained further down', 'This line uses ' + n + ', but ' + n + ' is only set up on line ' + def.line + '. The game reads from top to bottom. Move this line below line ' + def.line + '.', { related: [{ line: def.line, text: n + ' is set up here' }] });
		}
		if (!m.meaning('player')) {
			const other = m.objects.find(o => /hero|person|guy|man|girl|boy|cat|dog|me$|character|play/.test(o.key)) || (m.legendMap.get('p') && (m.meaning('p') || { objs: [] }).objs[0]);
			E('no-player', other && other.line || m.sectionLine.objects, 0.93, 'The game needs something called Player', 'One of your objects has to be named Player: that is the one the arrow keys move. ' + (other ? 'If ' + other.name + ' is the one you play, add this line to the LEGEND:  Player = ' + other.name : 'Add an object called Player.'));
		}
		if (!m.meaning('background')) {
			const other = m.objects.find(o => /floor|grass|ground|bg|back|empty|sand|water/.test(o.key));
			E('no-background', other && other.line || m.sectionLine.objects, 0.93, 'The game needs something called Background', 'Every square needs a floor to draw behind everything else, and it has to be named Background. ' + (other ? 'If ' + other.name + ' is your floor, call it Background, here and everywhere you use it.' : 'Add an object called Background to OBJECTS, with a colour, and give it a line of its own at the top of COLLISIONLAYERS.'));
		}
	}

	function ruleFindings(m, book, E) {
		const { quote } = book;
		const raw = n => m.raw[n - 1];
		for (const r of m.rules) {
			const fixed = () => r.special ? {} : { after: raw(r.line).match(/^\s*/)[0] + ruleText(r) };
			const say = (kind, conf, title, text, more) => E(kind, r.line, conf, title, text, more === undefined ? fixed() : more);
			if (/^\/(?!\/)/.test(r.text)) { say('comment-slash', 0.95, 'This line starts with one slash', !/\[|->/.test(r.text) ? 'A note to yourself starts with two slashes, //. With only one, the game tries to read it as a rule. Put the second / in front.' : 'A line that starts with // is switched off. This one has only one /, so the game tries to read it and can\'t. Delete the / to switch the rule on, or put the second one back to switch it off.', { after: raw(r.line).replace(/^(\s*)\/\s*/, /\[|->/.test(r.text) ? '$1' : '$1// ') }); continue; }
			if (/^[()\s]*$/.test(r.text) || !/[\[(]/.test(raw(r.line)) && /\)/.test(raw(r.line))) { say('comment-stray', 0.9, 'A ) with no ( before it', 'Notes go between ( and ). There is an extra ) here and no ( to go with it. Take it out, or put a ( where the note starts.', {}); continue; }
			if (/^->/.test(r.text) && /\(/.test(raw(r.line))) { say('rule-round', 0.95, 'Rules use square brackets', 'Round brackets ( ) are for notes, and the game ignores what is inside them. A rule needs square brackets: [ ].', { after: raw(r.line).replace(/\(/g, '[').replace(/\)/g, ']') }); continue; }
			const p = r.problems[0];
			if (p) switch (p.kind) {
				case 'rule-words': say('rule-words', 0.85, 'This isn\'t a rule', quote(r.line) + ' has no [ ] in it, so the game can\'t read it as a rule. If it is a note to yourself, put it in ( brackets ). If it should be a rule, it needs this shape:  [ > Player | Crate ] -> [ > Player | > Crate ]', { after: '( ' + raw(r.line).trim() + ' )' }); break;
				case 'rule-no-brackets': say('rule-bracket', 0.94, 'The square brackets are missing', 'Each side of a rule goes inside [ and ]. Write it like this:  [ > Player | Crate ] -> [ > Player | > Crate ]', { after: raw(r.line).match(/^\s*/)[0] + r.text.split('->').map(s => '[ ' + s.trim() + ' ]').join(' -> ') }); break;
				case 'rule-curly': say('rule-curly', 0.95, 'Wrong kind of brackets', 'This rule uses { } but the game only knows square brackets, [ ].', { after: raw(r.line).replace(/\{/g, '[').replace(/\}/g, ']') }); break;
				case 'rule-round': say('rule-round', 0.95, 'Rules use square brackets', 'This rule has a round bracket in it. The game only knows square ones, [ ].', { after: raw(r.line).replace(/\(/g, '[').replace(/\)/g, ']') }); break;
				case 'rule-arrow': say('rule-arrow', 0.96, 'The arrow in the middle must be ->', 'Between the two sides of a rule goes a minus sign and a "greater than" sign, with no space: -> . Here it says ' + p.used + ' instead.'); break;
				case 'rule-no-arrow': say('rule-arrow', 0.96, 'This rule has no arrow in the middle', 'A rule says "when you see this -> make it this". The -> between the two sides is missing here.'); break;
				case 'rule-two-arrows': say('rule-arrow', 0.92, 'This rule has two arrows in it', 'A rule can have only one ->. Everything before it is what to look for, everything after it is what it becomes. If these are two rules, put each on its own line.', {}); break;
				case 'rule-bracket': {
					const side = p.missing;
					say('rule-bracket', 0.96, p.extra ? 'There is a ] too many' : 'A ' + side + ' is missing', p.extra ? 'Every [ needs one ] and the other way round. This rule has a ] ' + p.where + ' with no [ before it.' : 'Every [ needs a ] to close it. In this rule a ' + side + ' is missing ' + p.where + '.');
					break;
				}
				case 'rule-bar-outside': say('rule-bracket', 0.92, 'A | is outside the brackets', 'The | separates squares that are next to each other, so it goes inside [ ].', {}); break;
				case 'rule-bar': say('rule-bar', 0.95, 'Use | between squares', 'This rule has "' + p.used + '" where it needs a straight line, | . On most keyboards it is on the same key as the \\, with Shift.'); break;
				case 'rule-comma': say('rule-comma', 0.93, 'No "' + p.used + '" inside a rule', 'Things in the same square are written side by side with just a space. Things in the next square are separated by a | . Take out the "' + p.used + '", or change it to | if you meant the next square.', { after: raw(r.line).replace(/\s*(,|&|\band\b)\s*/gi, () => cellsUneven(r) ? ' | ' : ' ') }); break;
				case 'rule-dots-cell': say('rule-dots', 0.95, 'The three dots need a square of their own', 'Dots mean "any number of squares in between". Put a | before them and a | after them, so nothing else is in their square:  | ... |', { after: raw(p.line).replace(/\s*\|?\s*\.\.\.\s*\|?\s*/g, ' | ... | ') }); break;
				case 'rule-dots': say('rule-dots', 0.93, 'The "any distance" sign is three dots', 'To say "any number of squares in between", write exactly three dots, with a | on each side: | ... |'); break;
				case 'rule-stuck': say('rule-stuck', 0.94, 'Put a space after the ' + p.dir, '"' + p.tok + '" is written as one word, so the game looks for a thing with that name. Put a space between ' + p.dir + ' and ' + p.name + '.', { after: raw(r.line).replace(/([<>^])(?=[\p{L}\p{N}_])/gu, '$1 ').replace(/([\p{L}\p{N}_])([<>^])/gu, '$1 $2') }); break;
				case 'rule-odd': say('rule-arrow', 0.9, 'There is a stray ' + p.word + ' in this rule', 'The game can\'t read the "' + p.word + '" inside the brackets. Use > for "moving this way", and -> only once, between the two sides.', {}); break;
				case 'rule-prefix-arrow': say('rule-prefix-arrow', 0.93, 'The ' + p.used + ' must be inside the brackets', 'The arrow goes in front of the thing that moves, inside the [ ]. At the start of a rule you can only write words such as up, down, left, right or late.', { after: raw(r.line).replace(/^(\s*)[<>^v]\s*\[\s*/, '$1[ ' + p.used + ' ') }); break;
				case 'rule-prefix-right': say('rule-late-place', 0.94, '"' + p.word + '" goes at the start', 'The word "' + p.word + '" has to be the first thing in the rule, before the first [.', { after: raw(r.line).match(/^\s*/)[0] + p.word + ' ' + ruleText(r) }); break;
				case 'rule-dir-after': {
					say('rule-dir-after', 0.95, 'The arrow goes in front of the name', 'In a rule the ' + (ARROWS.includes(p.dir) ? 'arrow' : 'word "' + p.dir + '"') + ' comes before the thing it is about: "' + p.dir + ' ' + p.cell[p.cell.length - 1] + '", not "' + p.cell[p.cell.length - 1] + ' ' + p.dir + '".', { after: raw(r.line).replace(new RegExp('([\\p{L}\\p{N}_$]+)\\s+(' + esc(p.dir) + ')(?=\\s*[|\\]])', 'giu'), '$2 $1') });
					break;
				}
				case 'rule-dir-alone': say('rule-dir-alone', 0.93, 'An arrow with nothing after it', 'The ' + p.dir + ' has to be in front of the name of a thing, like  ' + p.dir + ' Player . Here there is nothing after it.', {}); break;
				case 'rule-two-dirs': {
					const [a, b] = p.dirs;
					say('rule-two-dirs', 0.92, 'Two directions in a row', 'A thing in a rule can only have one arrow or direction word in front of it. This rule has "' + a + ' ' + b + '". Take one of them out.', {}); break;
				}
				case 'rule-command-inside': say('rule-command-inside', 0.92, '"' + p.word + '" goes after the last ]', 'The word "' + p.word + '" is an instruction for the whole rule, so it goes at the very end, outside the brackets.'); break;
				case 'rule-command': case 'rule-prefix': break; // the name findings cover these
				case 'rule-groups': say('rule-groups', 0.93, 'The two sides don\'t match', p.right ? 'There ' + (p.left === 1 ? 'is 1 pair' : 'are ' + p.left + ' pairs') + ' of [ ] before the -> and ' + p.right + ' after it. Both sides need the same number.' : 'Nothing comes after the ->. Say what the squares should become, in [ ] of the same size.', {}); break;
				case 'rule-cells': {
					const which = r.lhs.length > 1 ? ' in the ' + ordinal(p.group + 1) + ' pair of brackets' : '';
					say('rule-cells', 0.95, 'The two sides have different numbers of squares', 'The | separates squares. The left side has ' + plural(p.left, 'square') + which + ' and the right side has ' + p.right + '. They must match.' + (p.right < p.left ? ' For a square that ends up empty, keep the | and leave the space blank: [ > Player | ]' : ''), cellFix(m, r, p));
					break;
				}
			}
			if (r.special || p && !/rule-(command|prefix)/.test(p.kind)) continue;
			// movement in a late rule
			if (r.late) {
				const mv = [...r.lhs, ...r.rhs].flat(2).find(c => c.dir && !['no', 'random', '...', 'randomdir'].includes(c.dir));
				if (mv) {
					const str = side => side.map(g => g.map(c => c.map(x => ((x.dir || '') + ' ' + x.name).trim()).join(' '))), text = ruleText(r), end = text.slice(text.indexOf('->') + 2).replace(/\[[^\[\]]*\]/g, '').trim();
					const way = lateWays(m, str(r.lhs), str(r.rhs), true, m.noteFor ? m.noteFor(r.line) : '')[0], tail = (raw(r.line).match(/\s*(\/\/.*|\([^()]*\)\s*)$/) || [''])[0];
					say('late-movement', 0.95, '"late" rules can\'t use ' + (ARROWS.includes(mv.dir) ? 'arrows' : '"' + mv.dir + '"'), LATE_WHY + ' This rule uses "' + mv.dir + ' ' + mv.name + '". ' + way.say, { after: way.late ? raw(r.line).replace(/\blate\s+/i, '') : raw(r.line).match(/^\s*/)[0] + text.slice(0, text.indexOf('[')) + sides(way.lhs, way.rhs, end) + tail });
					continue;
				}
			}
			overlapFinding(m, r, E, quote);
			// a list name on the right that isn't on the left
			for (let g = 0; g < r.rhs.length; g++) for (let c = 0; c < r.rhs[g].length; c++) for (const x of r.rhs[g][c]) {
				if (x.dir === 'no' || x.dir === 'random' || x.name === '...') continue;
				const mean = m.meaning(x.name);
				if (!mean || mean.op !== 'or') continue;
				const same = r.lhs[g] && r.lhs[g][c] && r.lhs[g][c].some(y => m.low(y.name) === m.low(x.name) && y.dir !== 'no');
				const n = r.lhs.flat(2).filter(y => m.low(y.name) === m.low(x.name) && y.dir !== 'no').length;
				if (same || n === 1) continue;
				say('rule-list-right', 0.9, 'Which ' + x.name + '?', x.name + ' can be ' + list(mean.objs.slice(0, 4).map(o => o.name), 'or') + '. On the right side of this rule the game can\'t tell which one to put there, because ' + (n ? 'there is more than one ' + x.name + ' on the left' : x.name + ' isn\'t on the left side') + '. Write the exact object instead, like ' + mean.objs[0].name + '.', {});
			}
		}
	}
	const cellsUneven = r => r.lhs.some((row, i) => r.rhs[i] && r.rhs[i].length !== row.length);

	// Things written in one square that can never be together.
	function overlapFinding(m, r, E, quote) {
		if (m.leftOver === undefined) m.leftOver = m.wins.filter(w => !w.b && w.kind === 'no').flatMap(w => (m.meaning(w.a) || { objs: [] }).objs).find(o => m.maps.some(l => [...l.rows.join('')].some(ch => { const g = m.glyph(ch); return g && g.op !== 'or' && g.objs.includes(o); })) && !m.rules.some(q => q.lhs.flat(2).some(x => (m.meaning(x.name) || { objs: [] }).objs.includes(o)))) || null;
		const idle = m.leftOver;
		for (const [side, rows] of [['left', r.lhs], ['right', r.rhs]]) for (let g = 0; g < rows.length; g++) for (let c = 0; c < rows[g].length; c++) {
			const here = rows[g][c].filter(x => x.dir !== 'no' && x.dir !== 'random' && x.name !== '...').map(x => ({ x, g: m.meaning(x.name) })).filter(x => x.g && x.g.op !== 'and');
			for (let i = 0; i < here.length; i++) for (let j = i + 1; j < here.length; j++) {
				const a = here[i], b = here[j];
				if (a.x.name.toLowerCase() === b.x.name.toLowerCase()) continue;
				const clash = a.g.objs.every(p => b.g.objs.every(q => p !== q && p.layer !== null && p.layer === q.layer));
				if (!clash) continue;
				const A = a.x.name, B = b.x.name, l = m.layers[a.g.objs[0].layer];
				const cells = rows[g].length, other = (side === 'left' ? r.rhs : r.lhs)[g];
				const bar = other && other.length === cells + 1;
				if (bar) return;
				if (idle) {
					const pl = (m.meaning('player') || { objs: [] }).objs, who = pl.includes(a.g.objs[0]) ? b : a;
					if (!pl.includes(who.g.objs[0])) { E('wrong-object', r.line, 0.95, 'This rule may name the wrong thing', 'It is about ' + who.x.name + ', and ' + A + ' and ' + B + ' can never share a square. Meanwhile no rule removes ' + idle.name + ', and to win every ' + idle.name + ' has to be gone. Change ' + who.x.name + ' to ' + idle.name + '.', { after: swapWord(m.raw[r.line - 1], who.x.name, idle.name) }); return; }
				}
				const dup = [a, b].map(q => q.g.objs[0]).find(o => o.layers && o.layers.length > 1);
				if (dup) { E('two-layers', m.layers[dup.layers[1]].line, 0.96, dup.name + ' is on two lines of COLLISIONLAYERS', 'An object can only be on one line. ' + dup.name + ' is on line ' + m.layers[dup.layers[0]].line + ' and again here. Delete it from one of them.', { related: [{ line: m.layers[dup.layers[0]].line, text: 'the other line' }] }); return; }
				E('overlap', l.line, 0.93, A + ' and ' + B + ' can\'t be in the same square', 'The rule on line ' + r.line + ' has ' + A + ' and ' + B + ' together in one square. But things on one line of COLLISIONLAYERS can never share a square. Move ' + floorier(m, a.g.objs[0], b.g.objs[0]).name + ' to a line of its own. (If you meant two squares side by side, put a | between them in the rule.)',
					Object.assign({ related: [{ line: r.line, text: 'the rule' }], test: 'overlap' }, moveToOwnLayer(m, floorier(m, a.g.objs[0], b.g.objs[0]))));
				return;
			}
		}
	}

	// Of two things, the one more likely to lie on the floor under the other.
	function floorier(m, a, b) {
		const player = m.meaning('player');
		const score = o => (player && player.objs.includes(o) ? 10 : 0) + (WALLISH.test(o.key) ? 6 : 0) + (/crate|box|block|boulder|player|monster|enemy|ghost/.test(o.key) ? 5 : 0) + (m.moved && m.moved.has(o) ? 4 : 0) - (/target|goal|hole|exit|flag|coin|key|gem|spot|plate|button|floor|ice|water|spike|star|switch|pit|lava|trap/.test(o.key) ? 5 : 0);
		return score(a) <= score(b) ? a : b;
	}

	function moveToOwnLayer(m, o) {
		const l = m.layers[o.layer];
		if (!l) return {};
		const rest = l.names.filter(n => m.low(n) !== o.key);
		if (rest.length === l.names.length || !rest.length) return {};
		const bg = l.objs.some(x => x.key === 'background');
		return { after: bg ? rest.join(', ') + '\n' + o.name : o.name + '\n' + rest.join(', '), fixLine: l.line };
	}

	const LATE_WHY = 'A late rule runs after everything has finished moving, so there is no movement left to look at or to give.';
	const sides = (a, b, end) => [a, b].map(q => q.map(g => '[ ' + g.map(c => c + ' ').join('| ') + ']').join(' ').replace(/ {2,}/g, ' ')).join(' -> ') + (end ? (b.length ? ' ' : '') + end : '');
	// The two ways out for a late rule with a movement in it, the likelier one first:
	// take out late, or take out the sign. The squares come as text, "> Crate".
	// pushed: something in the game makes the moving thing move. note: what is said about the rule.
	function lateWays(m, lhs, rhs, pushed, note) {
		const SIGN = /([<>^]|\b(?:v|moving|stationary|up|down|left|right|action|horizontal|vertical|orthogonal|perpendicular|parallel)\b)\s+(?=[\p{L}\p{N}_])/giu;
		const strip = c => c.replace(SIGN, ''), bare = q => q.map(g => g.map(strip)), all = q => q.flat().join(' | ');
		const signs = [...new Set((all(lhs) + ' | ' + all(rhs)).match(SIGN).map(x => x.trim()))], sign = signs.length > 1 ? signs.every(x => /^[<>^]$/.test(x)) ? 'the arrows' : 'the words of movement' : /^[<>^]$/.test(signs[0]) ? 'the ' + signs[0] : 'the word ' + signs[0];
		const things = c => [...c.matchAll(/(?:([<>^]|\b(?:v|moving|up|down|left|right|action|no|stationary)\b)\s+)?([\p{L}\p{N}_]+)/giu)].map(x => ({ dir: (x[1] || '').toLowerCase(), name: x[2], low: m.low(x[2]) }));
		// Without "action" or "moving" the rule would run every turn. Such a word is never the one to go.
		if (signs.some(x => !/^[<>^]$/.test(x))) return [{ late: true, lhs, rhs, say: 'Take out the word late.' }];
		// "> Player": the rule waits for a step, so it needs its arrow as well
		const steps = lhs.some(g => g.some(c => things(c).some(x => /^[<>^]$/.test(x.dir) && isPlayerName(m, x.name))));
		const after = /\b(after|afterwards|late|ends? up|end(ed|ing) up|lands?|has (been )?(moved|pushed)|once (it|the)|is on|are on|lies|sits?|stands?|same (square|cell|place|spot))\b/i.test(note || '') && !/\b(as|while|when|if|because) (you|the player|player|he|she|it|they)\b[^.]*\b(moves?|walks?|steps?|push(es)?|goes)\b/i.test(note || '');
		// does it move something, or only look and replace?
		const sorted = c => things(c).filter(x => x.dir !== 'no').map(x => x.low).sort().join();
		const replaces = !rhs.length || lhs.some((g, i) => g.some((c, j) => sorted(c) !== sorted((rhs[i] || [])[j] || '')));
		const gives = rhs.some((g, i) => g.some((c, j) => things(c).some(x => x.dir && !/^(no|stationary)$/.test(x.dir) && !things((lhs[i] || [])[j] || '').some(y => y.low === x.low && y.dir === x.dir))));
		// "> Crate | Hole": once the move is over the two share a square, if they can
		let to = { lhs: bare(lhs), rhs: bare(rhs) }, met = null, apart = false;
		const objsOf = x => (m.meaning(x) || { objs: [] }).objs;
		lhs.forEach((g, i) => g.forEach((c, j) => {
			const [a, b] = [things(c), things(g[j + 1] || '')], x = a.find(z => z.dir === '>') || b.find(z => z.dir === '<');
			if (met || j + 1 >= g.length || !x) return;
			const from = a.includes(x) ? a : b, into = from === a ? b : a;
			const X = objsOf(x.name), Y = into.filter(z => z.dir !== 'no'), right = rhs[i];
			if (from.length > 1 || !Y.length || Y.some(y => !objsOf(y.name).length || objsOf(y.name).some(o => X.some(p => p.layer === o.layer))) || right && right.length !== g.length) { apart = true; return; }
			const join = q => { const one = [...new Set((strip(q[j]) + ' ' + strip(q[j + 1])).trim().split(/\s+/).filter(Boolean))].join(' '); return [...q.slice(0, j).map(strip), one, ...q.slice(j + 2).map(strip)]; };
			met = [x.name, Y[0].name];
			to = { lhs: to.lhs.map((q, k) => k === i ? join(g) : q), rhs: to.rhs.map((q, k) => k === i ? join(right) : q) };
		}));
		const during = 'take out the word late', keep = 'keep late and take out ' + sign;
		const late = { late: true, lhs, rhs, say: 'Either ' + during + ', so that this happens during the move; or ' + keep + (met ? ' and the |, because once the move is over ' + met[0] + ' is on the same square as ' + met[1] : ', if it should only look at where things ended up') + '.' };
		const still = { lhs: to.lhs, rhs: to.rhs, say: 'Either ' + keep + (!pushed ? ', because nothing here makes anything move' : met ? ' and the |, because once the move is over ' + met[0] + ' is on the same square as ' + met[1] : ', because then it looks at where things ended up') + '; or ' + during + ', if this should happen during the move.' };
		return !pushed && !steps || met && after && !steps && !gives && replaces && !apart ? [still, late] : [late, still];
	}
	function cellFix(m, r, p) {
		if (!r.rhs.length || r.lhs.length > 1 || Math.abs(p.left - p.right) !== 1) return {};
		// a | left out between two things that can't share a square
		const longer = p.left > p.right ? r.lhs[0] : r.rhs[0], shorter = p.left > p.right ? r.rhs[0] : r.lhs[0];
		const want = longer.map(c => c.map(x => m.low(x.name)));
		for (let c = 0; c < shorter.length; c++) if (shorter[c].length >= 2) {
			for (let k = 1; k < shorter[c].length; k++) {
				const trial = [...shorter.slice(0, c), shorter[c].slice(0, k), shorter[c].slice(k), ...shorter.slice(c + 1)];
				if (trial.every((cell, i) => cell.length === want[i].length && cell.every(x => want[i].includes(m.low(x.name))))) {
					const fixed = copyRule(r);
					(p.left > p.right ? fixed.rhs : fixed.lhs)[0] = trial;
					return { after: m.raw[r.line - 1].match(/^\s*/)[0] + ruleText(fixed) };
				}
			}
		}
		const fixed = copyRule(r);
		if (p.right < p.left && r.rhs[0].every((cell, i) => cell.every(x => want[i].includes(m.low(x.name))))) { fixed.rhs[0].push([]); return { after: m.raw[r.line - 1].match(/^\s*/)[0] + ruleText(fixed) }; }
		return {};
	}

	function levelFindings(m, book, E) {
		const { add } = book;
		const S = (...a) => add('silent', ...a);
		const raw = n => m.raw[n - 1];
		// a letter used twice in the LEGEND often leaves another one unexplained
		const twice = m.duplicates.some(d => d.what === 'legend' && d.name.length === 1);
		const E0 = E;
		E = (kind, line, conf, ...rest) => E0(kind, line, twice && kind === 'level-letter' ? 0.9 : conf, ...rest);
		// letters nobody explained
		const missing = new Map();
		for (const l of m.maps) l.rows.forEach((row, i) => { for (const ch of row) { const k = m.low(ch); if (!m.glyph(k)) { if (!missing.has(k)) missing.set(k, []); missing.get(k).push({ ch, line: l.lines[i], level: l }); } } });
		// things the levels can't show because no letter stands for them
		const drawn = new Set();
		for (const e of [...m.legendMap.values()]) if (e.key.length === 1) { const g = m.meaning(e.key); if (g) g.objs.forEach(o => drawn.add(o)); }
		const made = new Set(); // made by a rule
		for (const r of m.rules) r.rhs.forEach((row, g) => row.forEach((cell, c) => cell.forEach(x => { const mean = m.meaning(x.name); if (mean && x.dir !== 'no' && !(r.lhs[g] && r.lhs[g][c] || []).some(y => y.dir !== 'no' && m.low(y.name) === m.low(x.name))) mean.objs.forEach(o => made.add(o)); })));
		m.madeByRules = made; m.drawable = drawn;
		const letterless = [...m.objectMap.values()].filter(o => !drawn.has(o) && !made.has(o) && !o.phantom && o.key.length > 1 && !(m.meaning('background') || { objs: [] }).objs.includes(o));
		const legendEnd = m.legend.length ? m.legend[m.legend.length - 1].line : m.sectionLine.legend;
		for (const [k, where] of missing) {
			const ch = where[0].ch, first = where[0];
			// the letter's own legend line exists but is broken
			const own = m.problems.find(p => /legend/.test(p.kind) && p.key && m.low(p.key) === k);
			if (own) continue;
			// a legend line for a letter that appears in no level: the letter was mistyped there
			const unusedLetters = [...m.legendMap.values()].filter(e => e.key.length === 1 && !m.maps.some(l => l.rows.some(r => [...r].some(c => m.low(c) === e.key))));
			const guess = letterless.find(o => USUAL[k] && USUAL[k].test(o.key)) || letterless.find(o => o.key[0] === k) || (letterless.length === 1 ? letterless[0] : null);
			if (where.length === 1 && !guess || where.length <= 2 && !guess && m.maps.length > 0 && !unusedLetters.length) {
				const near = { '0': 'o', 'o': '0', ',': '.', '+': '*', 'x': '*', '3': '#', '8': '*', '2': '@', "'": '.', ':': '.', ';': '.' }[k];
				const swap = near && m.glyph(near) ? near : null;
				E('level-letter', first.line, 0.95, 'The game doesn\'t know what "' + ch + '" is', 'This row of the level has the letter "' + ch + '", but the LEGEND doesn\'t say what it stands for. ' + (swap ? 'It may be a slip for "' + swap.toUpperCase() + '". ' : '') + 'Change it to a letter from the LEGEND, or add a line to the LEGEND like:  ' + ch + ' = ' + m.shown((m.objects.find(o => o.key !== 'background' && o.key !== 'player') || { key: 'Crate' }).key), swap ? { after: raw(first.line).replace(ch, swap === 'o' ? 'O' : swap) } : {});
			} else {
				const both = !guess && k === '@' ? comboGuess(m) : null;
				const what = guess ? guess.name : both;
				const other = guess ? null : unusedLetters.find(e => what === null && e.names.length === 1);
				if (other) E('level-letter', other.line, 0.9, 'The LEGEND says "' + other.shown + '" but the levels use "' + ch + '"', 'Your levels use the letter "' + ch + '" (first on line ' + first.line + '), which the LEGEND doesn\'t explain. And the LEGEND has "' + other.shown + '" for ' + other.names[0] + ', which no level uses. If they are the same thing, change this line to:  ' + ch + ' = ' + other.names[0], { after: ch + ' = ' + other.names.join(' ' + (other.op || 'and') + ' '), related: [{ line: first.line, text: ch + ' is used here' }] });
				else E('level-letter', first.line, 0.95, 'The LEGEND doesn\'t say what "' + ch + '" is', 'Your levels use the letter "' + ch + '", but the LEGEND has no line for it. Add a line to the LEGEND:  ' + ch + ' = ' + (what || 'the thing it stands for') + (what ? '' : ', for example ' + ch + ' = ' + (m.objects.find(o => o.key !== 'background') || { name: 'Crate' }).name), { related: [{ line: legendEnd, text: 'add the line here' }], after: what ? raw(legendEnd) + '\n' + ch + ' = ' + what : undefined, fixLine: legendEnd });
			}
		}
		// a letter that means "one of these"
		const orSeen = new Set();
		for (const l of m.maps) for (const row of l.rows) for (const ch of row) {
			const k = m.low(ch), g = m.glyph(k);
			if (!g || g.op !== 'or' || g.objs.length < 2 || orSeen.has(k)) continue;
			orSeen.add(k);
			const e = m.legendMap.get(k);
			if (!e) continue;
			E('legend-or', e.line, 0.96, 'Use "and" for things in the same square', 'The levels use "' + ch + '", so the game must know exactly what to put there. "or" means "one of these, I don\'t mind which", so it can\'t. If ' + list(e.names) + ' are both in that square, write "and".', { after: raw(e.line).replace(/\bor\b/gi, 'and') });
		}
		// "and" for two things on the same layer
		for (const e of m.legend) {
			if (e.op !== 'and') continue;
			const g = m.meaning(e.key);
			if (!g) continue;
			let clash = null;
			for (const a of g.objs) for (const b of g.objs) if (!clash && a !== b && a.layer !== null && a.layer === b.layer) clash = [a, b];
			if (!clash) continue;
			const [a, b] = clash;
			if (e.key.length > 1) E('legend-and', e.line, 0.95, 'Use "or" for a list of things', e.shown + ' is a list: any one of ' + list(e.names, 'or') + '. "and" means all of them in the same square at once, which can\'t happen, because they are on the same line of COLLISIONLAYERS. Write "or".', { after: raw(e.line).replace(/\band\b/gi, 'or') });
			else {
				const f = floorier(m, a, b), o = f === a ? b : a, l = m.layers[f.layer];
				E('same-layer', l.line, 0.95, f.name + ' and ' + o.name + ' can\'t share a square', 'The LEGEND says "' + e.shown + '" is ' + a.name + ' and ' + b.name + ' in the same square (line ' + e.line + '). But here they are on the same line of COLLISIONLAYERS, and things on one line can never share a square. Put ' + f.name + ' on a line of its own, above this one.', Object.assign({ related: [{ line: e.line, text: 'the LEGEND line' }] }, moveToOwnLayer(m, f)));
			}
		}
		// empty
		if (!m.maps.length && m.sections.some(s => s.name === 'levels')) E('no-levels', m.sectionLine.levels, 0.93, 'There are no levels yet', 'Draw at least one level under LEVELS, using the letters from the LEGEND.');

		for (const l of m.maps) {
			const name = m.maps.length > 1 ? 'level ' + l.number : 'the level';
			// rows of different lengths
			const len = {};
			l.rows.forEach(r => len[r.length] = (len[r.length] || 0) + 1);
			const kinds = Object.keys(len).map(Number);
			if (kinds.length > 1) {
				const usual = kinds.sort((a, b) => len[b] - len[a] || b - a)[0];
				const odd = l.rows.findIndex(r => r.length !== usual);
				const nOdd = l.rows.filter(r => r.length !== usual).length;
				const spaced = m.problems.some(p => p.kind === 'level-space' && p.line === l.lines[odd]);
				const row = l.rows[odd], diff = usual - row.length;
				const edge = l.rows[(odd + 1) % l.rows.length].slice(-1);
				const often = m.maps.filter(q => q.rows.some(r => r.length !== q.rows[0].length)).length;
				const conf = often > 2 ? 0.4 : nOdd === 1 ? 0.92 : nOdd * 3 <= l.rows.length ? 0.8 : 0.55;
				S('level-ragged', l.lines[odd], conf, 'This row is ' + (diff > 0 ? 'too short' : 'too long'), 'Row ' + (odd + 1) + ' of ' + name + ' is ' + plural(row.length, 'letter') + ' long, but the others are ' + usual + '. ' + (spaced ? 'There is a space in it, and spaces don\'t count: use . for empty floor. ' : '') + 'Every row has to be the same length, or the right-hand side comes out wrong. ' + (diff > 0 ? 'Add ' : 'Take away ') + (Math.abs(diff) === 1 ? 'one letter' : Math.abs(diff) + ' letters') + '.', diff > 0 && row.slice(-1) !== edge && diff === 1 ? { after: raw(l.lines[odd]).replace(/\s*$/, '') + edge } : {});
			} else {
				const sp = m.problems.find(p => p.kind === 'level-space' && l.lines.includes(p.line));
				if (sp && !/\s\(/.test(sp.text)) S('level-space', sp.line, 0.3, 'Spaces in a level don\'t count', 'The game skips spaces in a map. Use . for empty floor.');
			}
		}
	}

	// What "@" usually means here: the pushed thing on the target thing.
	function comboGuess(m) {
		const w = m.wins.find(w => w.b);
		if (!w) return null;
		const a = m.meaning(w.a), b = m.meaning(w.b);
		return a && b && a.objs.length === 1 && b.objs.length === 1 && a.objs[0].key !== 'player' && b.objs[0].key !== 'player' ? floorier(m, b.objs[0], a.objs[0]) === b.objs[0] ? a.objs[0].name + ' and ' + b.objs[0].name : b.objs[0].name + ' and ' + a.objs[0].name : null;
	}

	// The compiler's own words, made plainer, for anything not recognised above.
	const PLAIN = [
		[/no levels found/i, 'There are no levels', 'Draw at least one level under LEVELS.'],
		[/must have at least one colou?r/i, 'This object has no colour', 'Each object needs its name on one line and its colours on the next, with no empty line between them.'],
		[/invalid colou?r in object section: "([^"]*)"/i, '"$1" is not a colour', 'The game was looking for a colour here. Check the spelling, or that the line above is the name of an object.'],
		[/invalid object name in object section: "([^"]*)"/i, 'The game can\'t use "$1" as a name', 'It was looking for the name of an object here. Look for an extra empty line just above.'],
		[/only comments should go after/i, 'Something extra on this line', 'This heading has to be on a line of its own.'],
		[/trying to close a comment/i, 'A ) with no ( before it', 'Notes go between ( and ). This line has the end of a note but not the start. Add a ( where the note begins, or take out the ).'],
		[/wrong type of comment/i, 'Use // for notes in this game', 'This game writes its notes with //, so round brackets don\'t work here. Start the line with // instead.'],
		[/soundverb|sound event|sound seed|sound declaration|direction, instead found/i, 'The game can\'t read this sound', 'A sound line is the name of an object, what it does, and a number, like:  Crate move 36772507 . Use the sound buttons under the game to get a number.'],
		[/late rules cannot be marked as rigid|spooky|mix late/i, 'These words don\'t go together', '"late" can\'t be used in this rule. Take it out.'],
		[/ellips/i, 'The ... is in the wrong place', 'Three dots mean "any number of squares in between". They need a square on each side, and must be on both sides of the ->.'],
		[/joining a rule|"\+"/i, 'The + is in the wrong place', 'A + joins a rule to the one above it, so it goes first on the line, and there must be a rule above.'],
		[/can never overlap|can't overlap/i, 'Two things that can\'t share a square', 'This rule has two things in one square that are on the same line of COLLISIONLAYERS, so it can never happen. Put one of them on a line of its own, or put a | between them.'],
		[/ambiguous movement/i, 'The game can\'t tell which way to move', 'On the right side of this rule something is "moving", but the game doesn\'t know which way, because it isn\'t moving on the left side.'],
		[/property on the right-hand side/i, 'The game can\'t tell which one to make', 'The right side uses a list of things, and the game doesn\'t know which one you mean. Write the exact object.'],
		[/does not exist|not defined anywhere|not found|has not been declared|not a valid object/i, 'The game doesn\'t know a name on this line', 'Check the spelling, and that the thing is in OBJECTS or the LEGEND.'],
		[/not assigned to a layer/i, 'Something is missing from COLLISIONLAYERS', 'Every object has to be on a line in COLLISIONLAYERS.'],
		[/multiple collision layers/i, 'Something is on two layers', 'An object can be on only one line of COLLISIONLAYERS. Delete it from one of them.'],
		[/X no X/i, 'This rule can never happen', 'It asks for something to be there and not be there at the same time.'],
	];
	function translate(m, compiled, book) {
		const strip = s => String(s).replace(/<[^>]*>/g, '').replace(/^\s*line \d+\s*:\s*/, '');
		const all = [...(compiled.errors || []), ...(compiled.warnings || [])];
		for (const e of all.slice(0, 4)) {
			const text = strip(e.text);
			for (const [re, title, plain] of PLAIN) {
				const mt = text.match(re);
				if (mt) { book.add('error', 'compiler', e.line, 0.6 - 0.02 * all.indexOf(e), title.replace('$1', mt[1] || ''), plain); break; }
			}
		}
		if (!book.notes.length && all.length) {
			const e = all[0];
			book.add('error', 'compiler', e.line, 0.5, 'The game can\'t read this line', (e.line ? 'Something on line ' + e.line + ' isn\'t how the game expects it: ' + book.quote(e.line) + '. Compare it with a line that works. ' : '') + 'The game says: ' + strip(e.text));
		}
	}

	// --------------------------------------------------------------- playing it

	// Plays the compiled game with FastEngine. Null when it can't: no engine, no
	// compiled game, or luck, the mouse or the clock is part of it.
	function makeSim(m, state) {
		const fast = typeof FastEngine !== 'undefined' ? FastEngine : typeof module !== 'undefined' && typeof require === 'function' ? require('./fast_engine.js') : null;
		if (!fast || !state || !state.levels || !state.objects || !playersOf(m).length) return null;
		let program;
		try { program = fast.compile(state); } catch (e) { return null; }
		if (program.unsupported || program.usesMouse || program.isRealtime) return null;
		const F = fast.F, S = state.STRIDE_OBJ, STOP = F.CRASH | F.LOOPED;
		const LEAVE = F.RESTART | F.UNDO | F.GOTO | F.LINK | F.QUIT;
		const id = new Map();
		for (const o of new Set(m.objectMap.values())) { const q = state.objects[o.key]; if (q && q.id !== undefined) id.set(o, q.id); }
		const layerOf = i => state.objects[state.idDict[i]].layer;
		const players = playersOf(m).map(o => id.get(o)).filter(i => i !== undefined);
		if (!players.length || !id.size) return null;
		const bg = state.backgroundid;
		const maps = state.levels.filter(l => l.objects);
		let board = null, w = 0, h = 0, start = null;
		const fair = maps.length === m.maps.length;

		function load(width, height, objects) {
			if (over()) throw new Error('stopped');
			spend(0.02 + 0.0005 * state.rules.length);
			w = width; h = height; COST = costOf(w * h);
			board = program.board(w, h);
			let luck = 1; // the same luck every time
			board.setRandom(() => { luck = Math.imul(luck, 48271) >>> 0; return luck / 4294967296; });
			board.load(objects);
			if (program.runsRulesOnLevelStart) board.start();
			start = new Int32Array(board.objects);
		}
		// cells: rows from the top, each cell a list of ids
		function set(width, height, cells) {
			const out = new Int32Array(width * height * S), put = (at, i) => { out[at * S + (i >> 5)] |= 1 << (i & 31); };
			let floor = bg;
			for (const c of cells) for (const i of c) if (layerOf(i) === state.backgroundlayer) floor = i;
			cells.forEach((c, k) => {
				const at = (k % width) * height + Math.floor(k / width), taken = new Set();
				for (const i of c) if (!taken.has(layerOf(i))) { taken.add(layerOf(i)); put(at, i); }
				if (!taken.has(state.backgroundlayer)) put(at, floor);
			});
			load(width, height, out);
		}
		function setLevel(l) {
			const q = maps[m.maps.indexOf(l)];
			if (!fair || !q) throw new Error('levels differ');
			load(q.width, q.height, q.objects);
		}
		const has = (x, y, i) => (board.objects[(x * h + y) * S + (i >> 5)] >>> (i & 31) & 1) === 1;
		const find = i => { const out = []; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (has(x, y, i)) out.push([x, y]); return out; };
		// One key press, with any "again" turns after it.
		// Reckoned from the size of the game; again turns can't be counted from outside.
		const AGAIN = m.rules.some(r => r.commands && r.commands.some(c => c[0] === 'again')) ? 2 : 1, size0 = sizeOf(state);
		const costOf = cells => costOfKey(cells, size0) * AGAIN;
		let COST = costOf(80);
		function press(d) {
			spend(COST);
			const f = board.move(d);
			if (f & STOP) throw new Error('stopped');
			if (f & F.RESTART) board.load(start);
			return { changed: !!(f & F.CHANGED) || !!(f & F.RESTART), win: !!(f & F.WIN), odd: !!(f & (LEAVE & ~F.RESTART)), restart: !!(f & F.RESTART) };
		}
		const won = () => state.winconditions.length > 0 && board.won();

		// Can this level be won? Tries every position, nearest first.
		function solve(l, limit, until) {
			if (typeof l === 'function') l(); else setLevel(l);
			if (won()) return { status: 'already', moves: 0 };
			const keys = program.inputs.filter(d => d <= 4), name = () => String.fromCharCode.apply(null, new Uint16Array(board.objects.buffer, board.objects.byteOffset, board.objects.length * 2));
			if (board.objects.length > 4000) return { status: 'unknown', positions: 0 };
			const seen = new Set([name()]);
			let presses = 0;
			let front = [new Int32Array(board.objects)], depth = 0, sure = !program.usesRandom;
			while (front.length) {
				depth++;
				const next = [];
				for (const pos of front) for (const d of keys) {
					board.load(pos);
					if ((++presses & 63) === 0 && spentSoFar() >= until) return { status: 'unknown', positions: seen.size };
					const r = press(d);
					if (r.win) return { status: 'won', moves: depth, positions: seen.size };
					if (r.odd) { sure = false; continue; }
					if (!r.changed) continue;
					const key = name();
					if (seen.has(key)) continue;
					seen.add(key);
					if (seen.size > limit) return { status: 'unknown', positions: seen.size };
					next.push(new Int32Array(board.objects));
				}
				front = next;
			}
			return { status: sure ? 'impossible' : 'unknown', positions: seen.size };
		}

		// The same pieces in a big empty room: inner walls gone, floor all round. If the
		// game can be won here, the rules work, and a level that can't be won is a
		// matter of how it is drawn.
		function openRoom(l, wall) {
			const cells = l.rows.map(row => [...row].map(ch => { const g = m.glyph(ch); return g ? g.objs.map(o => id.get(o)).filter(i => i !== undefined) : []; }));
			const wid = wall && id.get(wall);
			const inner = cells.map(row => row.map(c => c.filter(i => i !== wid)));
			const bare = c => c.every(i => layerOf(i) === state.backgroundlayer);
			while (inner.length && inner[0].every(bare)) inner.shift();
			while (inner.length && inner[inner.length - 1].every(bare)) inner.pop();
			if (!inner.length) return () => setLevel(l);
			const width = Math.max(...inner.map(r => r.length)) + 4, height = inner.length + 4;
			const out = [];
			for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
				const edge = x === 0 || y === 0 || x === width - 1 || y === height - 1;
				out.push(edge ? (wid !== undefined && wid !== null ? [wid] : []) : ((inner[y - 2] || [])[x - 2] || []));
			}
			return () => set(width, height, out);
		}

		// Puts things in a row from the player rightwards and presses right. A second
		// copy of each stands in the far corner, for rules that need another one.
		// Returns where the first of each is afterwards, counted in squares, and the board.
		function scene(things, spare) {
			const cells = Array.from({ length: 81 }, () => []), ids = things.map(t => t ? id.get(t) : undefined);
			cells[9 * 4 + 1] = [players[0]];
			ids.forEach((i, k) => { if (i !== undefined) cells[9 * 4 + 2 + k] = [i]; });
			if (spare) ids.forEach((i, k) => { if (i !== undefined) cells[9 * 7 + 1 + 2 * k] = [i]; });
			set(9, 9, cells);
			press(3);
			const row = i => { for (let x = 0; x < 9; x++) if (has(x, 4, i)) return x - 1; return null; };
			return { alive: players.some(i => find(i).length), player: row(players[0]), things: ids.map(i => i !== undefined ? row(i) : null), board: board.objects.join() };
		}
		// Every position within reach, up to a limit, wins included.
		function explore(l, limit) {
			if (typeof l === 'function') l(); else setLevel(l);
			const keys = program.inputs.filter(d => d <= 4), out = [{ w, h, pos: new Int32Array(board.objects) }], seen = new Set([board.objects.join()]);
			for (let i = 0; i < out.length && out.length < limit; i++) for (const d of keys) {
				board.load(out[i].pos);
				const r = press(d);
				if (!r.changed || r.odd || r.restart) continue;
				const key = board.objects.join();
				if (seen.has(key)) continue;
				seen.add(key); out.push({ w, h, pos: new Int32Array(board.objects) });
			}
			return out;
		}
		// A level as it looks when it opens, as names.
		function opening(k, all) {
			const q = maps[k];
			if (!q || maps.length !== all) return null;
			load(q.width, q.height, q.objects);
			const cells = [], at = [...id];
			for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) cells.push(at.filter(([o, i]) => has(x, y, i)).map(([o]) => o));
			return { w, h, cells };
		}
		// Plays one key on a scene given by names, and says what is where afterwards.
		function play(s) {
			if (over()) throw new Error('stopped');
			const size = s.w * s.h;
			if (!board || w !== s.w || h !== s.h) { w = s.w; h = s.h; board = program.board(w, h); COST = costOf(size); }
			if (s.key > 3 && !program.inputs.includes(4)) return null;
			spend(COST * 1.3);
			const out = new Int32Array(size * S);
			for (let k = 0; k < size; k++) {
				const at = (k % w) * h + Math.floor(k / w), c = s.cells[k];
				let floor = false;
				for (const o of c) { const i = id.get(o) !== undefined ? id.get(o) : byName(o); if (i === undefined) continue; if (layerOf(i) === state.backgroundlayer) floor = true; out[at * S + (i >> 5)] |= 1 << (i & 31); }
				if (!floor) out[at * S + (bg >> 5)] |= 1 << (bg & 31);
			}
			let luck = 1;
			board.setRandom(() => { luck = Math.imul(luck, 48271) >>> 0; return luck / 4294967296; });
			board.load(out); start = out;
			const f = board.move(s.key);
			if (f & STOP) return null;
			const has = (k, o) => { const i = byName(o); return i !== undefined && (board.objects[((k % w) * h + Math.floor(k / w)) * S + (i >> 5)] >>> (i & 31) & 1) === 1; };
			return { restart: !!(f & F.RESTART), cancel: !!(f & F.CANCEL), win: !!(f & F.WIN), has, count: o => { let n = 0; for (let k = 0; k < size; k++) if (has(k, o)) n++; return n; } };
		}
		const named = new Map();
		for (const [o, i] of id) named.set(o.key, i);
		const byName = o => named.get(o.key);
		// What each key does from one position, as text to compare.
		function look(p) {
			if (!board || w !== p.w || h !== p.h) { w = p.w; h = p.h; board = program.board(w, h); }
			start = p.pos;
			spend(COST * 5);
			return program.inputs.filter(d => d <= 4).map(d => { board.load(p.pos); const f = board.move(d); return board.objects.join() + (f & (F.MESSAGE | F.WIN | LEAVE | F.CHECKPOINT)); });
		}
		// Does anything still move by itself after a key? Says what.
		function hangs(p) {
			if (!board || w !== p.w || h !== p.h) { w = p.w; h = p.h; board = program.board(w, h); }
			for (const d of program.inputs.filter(k => k <= 4)) {
				spend(COST * 2);
				board.load(p.pos); start = p.pos;
				const f = board.move(d);
				if (f & (STOP | LEAVE | F.WIN) || !(f & F.CHANGED)) continue;
				const was = new Int32Array(board.objects), g = board.move(-1);
				if (g & (STOP | LEAVE)) return null;
				for (let i = 0; i < was.length; i++) if (was[i] !== board.objects[i]) {
					const bit = 31 - Math.clz32(was[i] ^ board.objects[i]), name = state.idDict[(i % S) * 32 + bit], o = m.objectMap.get(m.low(name));
					return { name: o ? o.name : name };
				}
			}
			return null;
		}
		// How many of these levels can be won, in a real number of moves?
		function winnable(levels, until) {
			const solver = typeof LiveSolver !== 'undefined' ? LiveSolver : typeof module !== 'undefined' && typeof require === 'function' ? require('./solver.js') : null;
			let n = 0;
			if (solver && fair && !program.usesRandom) for (const l of levels) {
				if (n === 3 || spentSoFar() >= until) break;
				// a search that counts comes first: it gives the same answer every time
				const own = solve(l, 1200, until);
				if (own.status !== 'unknown') { if (own.status === 'won' && own.moves > 3) n++; continue; }
				// The solver shares out its time by the clock. So only "won or not" is taken from it, and it costs the same each time.
				const s = solver.start(program, maps[m.maps.indexOf(l)], { state }), done = () => { const q = s.result(); return q.status === 'won' || q.positions > 40000 || clock.late; };
				spend(60);
				while (!done() && !s.step(3)) { over(); }
				if (s.result().status === 'won') n++;
			}
			return n;
		}
		// Does it go on by itself for ever after some key press?
		function restless(l, until) {
			setLevel(l);
			const first = new Int32Array(board.objects), keys = program.inputs.filter(d => d <= 4);
			for (const e of [null, ...keys]) for (const d of keys) {
				if (spentSoFar() >= until) return false;
				board.load(first);
				if (e !== null) { spend(COST); const f = board.turn(e); if (f & (STOP | LEAVE)) continue; }
				let f = board.turn(d), n = 0;
				while (f & F.AGAIN && !(f & (STOP | LEAVE | F.WIN)) && n++ < 160) { spend(COST); if ((n & 15) === 15 && spentSoFar() >= until) return false; f = board.turn(-1); }
				if (n > 160) return true;
			}
			return false;
		}
		// Is there a position where this thing was with the player and one key press parted them?
		function apart(l, o) {
			const i = id.get(o);
			if (i === undefined || players.includes(i)) return false;
			const mine = () => find(i), body = () => players.flatMap(find).map(String);
			for (const p of explore(l, 250)) {
				board.load(p.pos);
				const at = mine();
				if (at.length !== 1 || !body().includes(String(at[0]))) continue;
				for (const d of program.inputs.filter(k => k < 4)) {
					board.load(p.pos);
					const r = press(d);
					if (r.odd || r.restart || r.win) continue;
					const there = mine(), us = body();
					if (us.length && there.length && !us.includes(String(there[0]))) return true;
				}
			}
			return false;
		}
		return { setLevel, set, press, solve, openRoom, won, scene, id, find, winnable, explore, look, hangs, restless, apart, play, opening };
	}


	// ------------------------------------------- games that run but go wrong

	// Which things can move, which wall the levels in, what winning needs.
	function studyGame(m) {
		const player = m.meaning('player'), players = m.players = new Set(player ? player.objs : []);
		const background = m.meaning('background');
		m.floor = new Set(background ? background.objs : []);
		// what can be moving when each rule is reached
		m.moved = new Set(players);
		m.pushRules = [];
		for (const r of m.rules) {
			if (r.special) continue;
			r.gives = new Set();
			r.rhs.forEach((row, g) => row.forEach((cell, c) => cell.forEach(x => {
				if (!x.dir || ['no', 'stationary', 'random', '...'].includes(x.dir)) return;
				const mean = m.meaning(x.name);
				if (mean) mean.objs.forEach(o => { r.gives.add(o); m.moved.add(o); });
			})));
		}
		// walls: what most of the outer edge of the levels is made of
		const edge = new Map();
		let total = 0;
		for (const l of m.maps) {
			const last = l.rows.length - 1;
			l.rows.forEach((row, y) => [...row].forEach((ch, x) => {
				if (y !== 0 && y !== last && x !== 0 && x !== row.length - 1) return;
				total++;
				const g = m.glyph(ch);
				if (g) for (const o of g.objs) if (!m.floor.has(o)) edge.set(o, (edge.get(o) || 0) + 1);
			}));
		}
		m.wall = null;
		for (const [o, k] of edge) if (k >= total * 0.6 && !players.has(o) && (!m.wall || k > edge.get(m.wall))) m.wall = o;
		m.wallByName = m.wall || [...m.objectMap.values()].find(o => WALLISH.test(o.key) && !m.moved.has(o)) || null;
		// how often each thing is drawn, level by level
		for (const l of m.maps) {
			l.has = new Map();
			for (const row of l.rows) for (const ch of row) { const g = m.glyph(ch); if (g) for (const o of g.objs) l.has.set(o, (l.has.get(o) || 0) + 1); }
			l.count = name => { const g = m.meaning(name); if (!g) return 0; if (g.op !== 'and') return g.objs.reduce((s, o) => s + (l.has.get(o) || 0), 0); let n = 0; for (const row of l.rows) for (const ch of row) { const c = m.glyph(ch); if (c && g.objs.every(o => c.objs.includes(o))) n++; } return n; };
			// squares where a and b are together
			l.together = (a, b) => { const A = m.meaning(a), B = m.meaning(b); if (!A || !B) return 0; let n = 0; for (const row of l.rows) for (const ch of row) { const c = m.glyph(ch); if (c && A.objs.some(o => c.objs.includes(o)) && B.objs.some(o => c.objs.includes(o))) n++; } return n; };
		}
		m.drawnAnywhere = new Set(m.maps.flatMap(l => [...l.has.keys()]));
		// what rules can remove
		m.removed = new Set();
		for (const r of m.rules) if (!r.special) r.lhs.forEach((row, g) => row.forEach((cell, c) => cell.forEach(x => {
			if (x.dir === 'no' || x.name === '...' || !r.rhs[g] || !r.rhs[g][c]) return;
			if (r.rhs[g][c].some(y => m.low(y.name) === m.low(x.name) && y.dir !== 'no')) return;
			const mean = m.meaning(x.name);
			if (mean) mean.objs.forEach(o => m.removed.add(o));
		})));
	}

	// Looks like a place to get to: by its name, and because things can be on it.
	const goalish = (m, o) => GOAL.test(o.key) && !(m.players && [...m.players][0] && o.layer !== null && o.layer === [...m.players][0].layer);
	const playersOf = m => (m.meaning('player') || { objs: [] }).objs;
	const maps = m => m.maps.filter(l => l.rows.length > 1);
	const rules2 = m => m.rules.filter(r => !r.special && r.lhs.length);
	const isPlayerName = (m, name) => { const g = m.meaning(name); return !!g && g.op !== 'and' && g.objs.every(o => m.players ? m.players.has(o) : playersOf(m).includes(o)); };
	const sameObjs = (m, a, b) => { const x = m.meaning(a), y = m.meaning(b); return !!x && !!y && x.objs.length === y.objs.length && x.objs.every(o => y.objs.includes(o)); };

	function silentFindings(m, book) {
		const { add, quote } = book;
		const S = (...a) => add('silent', ...a);
		const raw = n => m.raw[n - 1];
		const rules = m.rules.filter(r => !r.special && r.lhs.length);
		readNotes(m);
		const edited = (r, change) => { const c = copyRule(r); change(c); return { after: raw(r.line).match(/^\s*/)[0] + ruleText(c) }; };
		const hasCommand = r => r.commands.length > 0;
		const winNames = m.wins.flatMap(w => [w.a, w.b]).filter(Boolean);
		const needed = new Set(winNames.flatMap(n => (m.meaning(n) || { objs: [] }).objs));

		// --- rules, one at a time
		for (const r of rules) {
			if (r.problems.length && r.problems.some(p => /cells|groups|bracket|bar/.test(p.kind))) continue;
			const say = (kind, conf, title, text, more = {}) => S(kind, r.line, conf, title, text, more);
			const flatL = r.lhs.flat(2), flatR = r.rhs.flat(2);

			// the right side is exactly the left side
			if (r.rhs.length && !hasCommand(r) && ruleText({ prefix: [], lhs: r.lhs, rhs: [], commands: [] }).toLowerCase() === ruleText({ prefix: [], lhs: r.rhs, rhs: [], commands: [] }).toLowerCase()) {
				const pushed = pushPair(m, r);
				if (pushed && !/door|gate|lock/.test(m.low(pushed.name))) say('no-arrow-right', 0.94, 'This rule doesn\'t push ' + pushed.name, 'The two sides of this rule are the same, so it changes nothing: ' + pushed.name + ' stays where it is and blocks the way. To push it, ' + pushed.name + ' has to be moving on the right side too. Put a > in front of the second ' + pushed.name + '.', edited(r, c => { c.rhs[pushed.g][pushed.c][pushed.k].dir = r.lhs[pushed.g][pushed.pc][pushed.pk].dir; }));
				else say('rule-nothing', 0.93, 'This rule changes nothing', 'The part after the -> is the same as the part before it, so the rule has no effect. Change the right side to show what should be different.');
				continue;
			}

			if (r.rhs.length && !hasCommand(r) && flatL.some(x => x.dir === 'action') && flatR.every(x => !x.dir || x.dir === 'action' || x.dir === 'no')) {
				const plain = rows => rows.map(row => row.map(c => c.map(x => (x.dir === 'no' ? 'no ' : '') + m.low(x.name)).join(' ')).join('|')).join('][');
				if (plain(r.lhs) === plain(r.rhs)) { say('rule-nothing', 0.93, 'This rule changes nothing', 'The things on the right side of the -> are the same as on the left, so pressing the action key does nothing you can see. Change the right side to show what should be different.'); continue; }
			}
			// a push or a pull, with an arrow the wrong way
			const pair = pushPair(m, r, true);
			if (pair && r.rhs[pair.g] && r.rhs[pair.g][pair.pc] && r.rhs[pair.g][pair.c]) {
				const P = r.lhs[pair.g][pair.pc][pair.pk], X = r.lhs[pair.g][pair.c][pair.k];
				const rp = r.rhs[pair.g][pair.pc].find(y => isPlayerName(m, y.name) || m.low(y.name) === m.low(P.name));
				const rx = r.rhs[pair.g][pair.c].find(y => sameObjs(m, y.name, X.name));
				const px = r.rhs[pair.g][pair.c].find(y => isPlayerName(m, y.name) || m.low(y.name) === m.low(P.name));
				const xp = r.rhs[pair.g][pair.pc].find(y => sameObjs(m, y.name, X.name));
				const toward = pair.c > pair.pc ? '>' : '<', away = toward === '>' ? '<' : '>';
				const abs = d => ['up', 'down', 'left', 'right'].includes(d);
				const setBoth = (l, a, b) => edited(r, c => { if (l) c.lhs[pair.g][pair.pc][pair.pk].dir = l; const y = c.rhs[pair.g][pair.pc].find(q => m.low(q.name) === m.low(rp.name)); if (a) y.dir = a; const z = c.rhs[pair.g][pair.c].find(q => m.low(q.name) === m.low(rx.name)); if (b) z.dir = b; });
				const x = X.name, p = P.name;
				if (rp && rx && P.dir && !abs(P.dir) && !r.late) {
					const [a, b, c] = [P.dir, rp.dir, rx.dir];
					if (a === toward && c === away) say('arrow-wrong', 0.93, 'The arrow on ' + x + ' points the wrong way', 'The ' + c + ' in front of ' + x + ' on the right side sends it back towards ' + p + '. They bump into each other and nothing moves. To push ' + x + ' ahead, use ' + a + '.', setBoth(null, null, toward));
					else if (a === toward && b === away) say('arrow-wrong', 0.92, 'The arrow on ' + p + ' points the wrong way', 'On the left side ' + p + ' walks towards ' + x + ' (' + a + '), but on the right side it goes backwards (' + b + '). Use ' + a + ' on both sides.', setBoth(null, toward, null));
					else if (a === away && b === toward && c === toward) say('arrow-wrong', 0.93, 'The first arrow points the wrong way', 'The left side says "' + a + ' ' + p + '": ' + p + ' is walking away from ' + x + '. A push starts with ' + p + ' walking towards it. Change the first ' + a + ' to ' + toward + '.', setBoth(toward, null, null));
					else if (a === away && b === away && c === toward) say('arrow-wrong', 0.9, 'The arrows don\'t agree', 'Here ' + p + ' walks away from ' + x + ' (' + a + ') while ' + x + ' goes the other way (' + c + '). To pull it along behind, write ' + away + ' ' + x + ' on the right side.', setBoth(null, null, away));
					else if (a === away && b === toward) say('arrow-wrong', 0.88, 'The arrows on ' + p + ' don\'t agree', 'On the left ' + p + ' walks away from ' + x + ' (' + a + '), on the right it walks towards it (' + b + '). Use the same arrow in both places.', setBoth(toward, null, null));
					else if (a === toward && (c === '^' || c === 'v')) say('arrow-wrong', 0.8, 'The arrow on ' + x + ' points sideways', c + ' means "to the side of the way ' + p + ' is going", so ' + x + ' slips sideways instead of being pushed ahead. Use ' + toward + '.', setBoth(null, null, toward));
					else if (a === toward && (b === '^' || b === 'v')) say('arrow-wrong', 0.8, 'The arrow on ' + p + ' points sideways', 'On the right side ' + p + ' turns sideways. Use ' + toward + ', the same as on the left.', setBoth(null, toward, null));
					else if ((a === '^' || a === 'v') && (b === toward || c === toward)) say('arrow-wrong', 0.88, 'The first arrow points sideways', 'The ' + a + ' means ' + p + ' is walking past ' + x + ', not into it. Change it to ' + toward + '.', setBoth(toward, null, null));
					else if ((a === '^' || a === 'v') && a === b && a === c) say('arrow-wrong', 0.85, 'These arrows point sideways', 'The ' + a + ' means ' + p + ' is walking past ' + x + ', not into it, so the rule only happens when they are side by side and ' + p + ' walks along. To push, use ' + toward + ' in all three places.', setBoth(toward, toward, toward));
					else if (a === toward && b === toward && !c && !flatR.some(y => y !== rx && y.dir === '')) {
						// changes something else, but the pushed thing stays
						if (!hasCommand(r) && r.lhs[pair.g].length === 2 && r.lhs.length === 1) say('no-arrow-right', 0.5, x + ' isn\'t pushed by this rule', 'On the right side ' + x + ' has no arrow, so it stays where it is.', setBoth(null, null, toward));
					} else if (a === away && b === away && c === away) {
						const story = m.raw.filter((l, i) => /^\s*(title|message)\b|\(|\/\//i.test(l)).join(' ').toLowerCase();
						const wantsPush = /push|shove/.test(story) && !/pull|drag|tow|magnet|rope/.test(story);
						const others = rules.some(o => o !== r && pushPair(m, o, true) && o.lhs.flat(2).some(y => y.dir === '>' && isPlayerName(m, y.name)));
						if (!others) say('pull-not-push', wantsPush ? 0.86 : 0.45, 'This rule pulls instead of pushing', 'The < arrows mean ' + p + ' is walking away from ' + x + ', and ' + x + ' follows: that is a pull. If you want to push it, turn all three arrows round to >.', Object.assign({ test: 'pull' }, setBoth('>', '>', '>')));
					} else if (a === toward && !b && c === toward && r.lhs[pair.g].length === 2) say('player-stays', rules.some(o => o !== r && pushPair(m, o, true) && sameObjs(m, pushPair(m, o, true).name, x)) || rules.length > 6 ? 0.4 : 0.58, p + ' doesn\'t follow', 'On the right side ' + p + ' has no arrow, so it pushes ' + x + ' away but stays where it is.', setBoth(null, toward, null));
				} else if (rp && rx && !P.dir && (rx.dir === toward || rp.dir === toward) && !r.late && !r.prefix.some(q => q !== 'late') && !X.dir && (/\bwalk(s|ing)? into|bump|push|shove/i.test(m.noteFor(r.line)) || !/\b(next to|beside|near|close|stand(ing|s)?|touch(es|ing)?|adjacent|around)\b/i.test(m.noteFor(r.line) + ' ' + m.headTalk))) {
					say('no-arrow-left', 0.88, 'This rule works even when nobody pushes', 'On the left side ' + p + ' has no arrow, so the rule happens whenever ' + p + ' is next to ' + x + ', even walking past or away. Put a ' + toward + ' in front of the first ' + p + '.', setBoth(toward, rp.dir === toward ? null : toward, null));
				}
				// player or crate gone from the right side
				if (!rp && !px && P.dir && !flatR.some(y => y.dir !== 'no' && (m.meaning(y.name) || { objs: [] }).objs.some(o => m.players.has(o)))) say('player-gone', DEADLY.test(m.low(x)) ? 0.35 : 0.93, p + ' disappears in this rule', p + ' is on the left side but not on the right. Whatever isn\'t on the right side is removed, so ' + p + ' vanishes. Write it on the right side too.', edited(r, c => { if (xp && !rx) { c.rhs[pair.g][pair.c] = c.rhs[pair.g][pair.pc]; c.rhs[pair.g][pair.pc] = []; } c.rhs[pair.g][pair.pc].unshift({ dir: P.dir, name: p }); }));
				if (rp && !rx && !xp && P.dir === toward && !hasCommand(r)) {
					const others = flatR.filter(y => y !== rp && y.name !== '...' && y.dir !== 'no');
					const xg = m.meaning(X.name);
					const wanted = xg && xg.objs.some(o => needed.has(o)) && !m.wins.some(w => w.kind === 'no' && !w.b && sameObjs(m, w.a, X.name)) && !xg.objs.some(o => m.madeByRules.has(o));
					const swapTo = r.rhs[pair.g][pair.c].find(y => y.dir && y.dir !== 'no' && !isPlayerName(m, y.name));
					const twice = r.rhs[pair.g][pair.c].find(y => isPlayerName(m, y.name));
					if (twice) say('wrong-object', 0.9, 'The right side has ' + p + ' twice', 'On the left side the second square has ' + x + ', but on the right side it has ' + twice.name + ' again, so ' + x + ' turns into another ' + p + '. Change the second ' + twice.name + ' to ' + x + '.', edited(r, c => { const z = c.rhs[pair.g][pair.c].find(q => isPlayerName(m, q.name)); z.name = x; }));
					else if (swapTo) say('wrong-object', wanted ? 0.95 : 0.86, x + ' turns into ' + swapTo.name, 'The left side has ' + x + ' in the second square, but the right side has ' + swapTo.name + ' there. So pushing ' + x + ' changes it into ' + swapTo.name + '. If you only want it to move, write ' + x + ' on both sides.', edited(r, c => { c.rhs[pair.g][pair.c].find(q => m.low(q.name) === m.low(swapTo.name)).name = x; }));
					else if (wanted) say('thing-gone', rules.some(o => { const q = o !== r && pushPair(m, o, true); return q && xg.objs.some(b => (m.meaning(q.name) || { objs: [] }).objs.includes(b) && o.gives.has(b)); }) ? 0.4 : 0.9, x + ' disappears in this rule', x + ' is on the left side but not on the right. Whatever isn\'t on the right side is removed, so ' + x + ' vanishes when ' + p + ' touches it, and you need it to win (' + quote(m.wins.find(w => [w.a, w.b].some(n => n && (m.meaning(n) || { objs: [] }).objs.some(o => xg.objs.includes(o)))).line) + '). Write  ' + toward + ' ' + x + '  on the right side.', edited(r, c => { c.rhs[pair.g][pair.c].unshift({ dir: toward, name: x }); }));
					else if (xg && !others.length && r.lhs.length === 1 && r.lhs[0].length === 2) say('thing-gone', 0.3, x + ' disappears in this rule', x + ' isn\'t on the right side, so it is removed when ' + p + ' walks into it. That is fine if you want it picked up or broken.', edited(r, c => { c.rhs[pair.g][pair.c].unshift({ dir: toward, name: x }); }));
				}
				if (rp && !rx && !xp && !px && P.dir === away && rp.dir === away && !hasCommand(r) && (m.meaning(x) || { objs: [] }).objs.some(o => needed.has(o) && !m.madeByRules.has(o)))
					say('thing-gone', 0.93, x + ' disappears in this rule', x + ' is on the left side but not on the right. Whatever isn\'t on the right side is removed, so ' + x + ' vanishes when ' + p + ' walks away from it. To pull it along, write  ' + away + ' ' + x + '  on the right side.', edited(r, c => { c.rhs[pair.g][pair.c].unshift({ dir: away, name: x }); }));
				// the thing you need is gone in some other way: next to the player in a late rule, or replaced by the player
				const needIt = (m.meaning(x) || { objs: [] }).objs.some(o => needed.has(o) && !m.madeByRules.has(o) && o.layer === [...m.players][0].layer) && !m.wins.some(w => w.kind === 'no' && !w.b && sameObjs(m, w.a, x));
				if (needIt && !rx && !xp && !hasCommand(r) && (r.late && !P.dir && rp && !px || px && !rp) && !r.rhs[pair.g][pair.c].some(y => y !== px && y.dir !== 'no')) say('thing-gone', 0.95, x + ' disappears in this rule', x + ' is on the left side but not on the right. Whatever isn\'t on the right side is removed, so ' + (px ? p + ' walks into ' + x + ' and it is gone' : x + ' vanishes as soon as ' + p + ' is next to it') + '. But you need it to win. Write ' + x + ' on the right side too.', edited(r, c => { if (px) c.rhs[pair.g][pair.pc].push({ dir: P.dir, name: p }); c.rhs[pair.g][pair.c] = [{ dir: px ? toward : '', name: x }]; }));
				if (px && xp && P.dir) say('swapped', 0.6, p + ' and ' + x + ' swap places', 'On the right side the two things have changed places, so ' + p + ' jumps over ' + x + '. If you want to push, keep them in the same order on both sides.', edited(r, c => { const A = c.rhs[pair.g][pair.pc], B = c.rhs[pair.g][pair.c]; c.rhs[pair.g][pair.pc] = B; c.rhs[pair.g][pair.c] = A; }));
			}

			// the player vanishes in some other rule
			const pl = flatL.filter(x => x.dir !== 'no' && isPlayerName(m, x.name));
			if (pl.length && r.rhs.length && !pair && !r.commands.some(c => ['restart', 'win', 'cancel'].includes(c[0]))) {
				const onRight = flatR.some(x => x.dir !== 'no' && ((m.meaning(x.name) || { objs: [] }).objs.some(o => m.players.has(o)) ));
				const becomes = flatR.find(x => x.dir !== 'no' && x.name !== '...' && !flatL.some(y => m.low(y.name) === m.low(x.name)));
				const enemy = flatL.find(x => x.dir !== 'no' && x.name !== '...' && !isPlayerName(m, x.name) && !(m.meaning(x.name) || { objs: [] }).objs.some(o => m.floor.has(o)));
				const deadly = enemy && DEADLY.test(m.low(enemy.name));
				if (!onRight) {
					const { g, c, x } = findCell(r.lhs, y => y.dir !== 'no' && isPlayerName(m, y.name));
					const odd = flatR.length === 1 && becomes && flatL.length > 1 && !(m.meaning(becomes.name) || { objs: [] }).objs.some(o => m.players.has(o) || o.layer === ((m.meaning(x.name) || { objs: [{}] }).objs[0] || {}).layer && !m.notesAt) && r.rhs[g] && r.rhs[g][c] && r.rhs[g][c].includes(becomes) && !r.commands.length;
					if (odd) say('player-gone', 0.95, x.name + ' disappears in this rule', x.name + ' is on the left side, but on the right side it says ' + becomes.name + ' instead. Whatever isn\'t on the right side is removed, so ' + x.name + ' vanishes and there is ' + (/^[aeiou]/i.test(becomes.name) ? 'an ' : 'a ') + becomes.name + ' in its place. Write ' + x.name + ' there.', edited(r, k => { const y = k.rhs[g][c].find(q => q.name === becomes.name); y.name = x.name; })).check = { gone: true };
					else say('player-gone', becomes && !enemy ? 0.6 : deadly ? 0.35 : enemy ? 0.9 : 0.94, 'The player disappears', x.name + ' is on the left side of this rule but not on the right. Whatever isn\'t on the right side is removed, so ' + (enemy ? 'the player vanishes as soon as it meets ' + enemy.name : 'the player vanishes as soon as this rule happens') + '. Write ' + x.name + ' on the right side as well.', r.rhs[g] && r.rhs[g][c] ? edited(r, k => { k.rhs[g][c].unshift({ dir: x.dir, name: x.name }); }) : {}).check = { gone: enemy && m.meaning(enemy.name) ? m.meaning(enemy.name).objs[0] : true };
				}
			}

			// one thing turned into a second copy of its neighbour
			if (!pair && r.rhs.length === r.lhs.length) for (let g = 0; g < r.lhs.length; g++) for (let c = 0; c < r.lhs[g].length; c++) {
				const x = r.lhs[g][c][0], y = r.lhs[g].length === (r.rhs[g] || []).length && r.lhs[g][c].length === 1 && r.rhs[g][c].length === 1 && r.rhs[g][c][0];
				if (!y || x.dir === 'no' || y.dir === 'no' || x.name === '...' || y.name === '...' || sameObjs(m, x.name, y.name)) continue;
				const gx = m.meaning(x.name);
				if (!gx || !m.wins.some(w => w.b && [w.a, w.b].some(n => sameObjs(m, n, x.name))) || gx.objs.some(o => m.madeByRules.has(o)) || isPlayerName(m, y.name) || flatR.some(z => sameObjs(m, z.name, x.name)) || !r.lhs[g].some((cell, k) => k !== c && cell.some(z => sameObjs(m, z.name, y.name)))) continue;
				say('wrong-object', 0.93, 'The right side has ' + y.name + ' twice', 'On the left side this square has ' + x.name + ', but on the right side it has another ' + y.name + '. So ' + x.name + ' turns into ' + y.name + '. Write ' + x.name + ' there instead.', edited(r, k => { k.rhs[g][c][0].name = x.name; }));
			}

			// things needed to win that a rule removes by the way
			if (r.rhs.length && !pair) for (let g = 0; g < r.lhs.length; g++) for (let c = 0; c < r.lhs[g].length; c++) for (const x of r.lhs[g][c]) {
				if (x.dir === 'no' || x.name === '...' || isPlayerName(m, x.name) || !r.rhs[g] || !r.rhs[g][c]) continue;
				if (flatR.some(y => y.dir !== 'no' && (sameObjs(m, y.name, x.name)))) continue;
				const mean = m.meaning(x.name);
				if (!mean || mean.op === 'and') continue;
				const isGoal = m.wins.find(w => w.b && w.kind !== 'no' && [w.a, w.b].some(n => (m.meaning(n) || { objs: [] }).objs.some(o => mean.objs.includes(o))));
				if (!isGoal || mean.objs.some(o => m.madeByRules.has(o)) || m.wins.some(w => w.kind === 'no' && !w.b && sameObjs(m, w.a, x.name))) continue;
				const partner = r.lhs[g][c].find(y => y !== x && y.dir !== 'no');
				const goalPair = partner && [isGoal.a, isGoal.b].some(n => sameObjs(m, n, partner.name));
				const withPlayer = partner && isPlayerName(m, partner.name);
				if (goalPair || withPlayer) say('thing-gone', goalPair ? 0.85 : 0.6, x.name + ' disappears in this rule', x.name + ' is on the left side but not on the right, so it is removed' + (partner ? ' when it is on the same square as ' + partner.name : '') + '. But winning needs it: ' + quote(isGoal.line) + '. Write ' + x.name + ' on the right side too, or delete this rule.', edited(r, k => { k.rhs[g][c].push({ dir: '', name: x.name }); }));
			}

			// pushing the wall instead of the thing that has to move
			if (pair && r.gives.size) {
				const x = m.meaning(r.lhs[pair.g][pair.c][pair.k].name), wall = m.wallByName;
				const instead = [...m.objectMap.values()].find(o => needed.has(o) && !m.players.has(o) && !m.moved.has(o) && m.drawnAnywhere.has(o) && !/target|goal|exit|flag|spot|hole/.test(o.key))
					|| [...m.objectMap.values()].find(o => needed.has(o) && !m.players.has(o) && m.drawnAnywhere.has(o) && !rules.some(q => q !== r && pushPair(m, q, true) && m.meaning(pushPair(m, q, true).name).objs.includes(o)) && /crate|box|block|rock|stone|boulder|ball|gem|barrel/.test(o.key));
				if (wall && x.objs.length === 1 && x.objs[0] === wall && m.objectMap.has(m.low(r.lhs[pair.g][pair.c][pair.k].name)) && r.gives.has(wall)) say('wall-pushed', 0.93, 'This rule pushes ' + wall.name, 'Here the player pushes ' + wall.name + ', so the walls slide about' + (instead ? ', and ' + instead.name + ' can\'t be moved' : '') + '. ' + (instead ? 'Change ' + wall.name + ' to ' + instead.name + ' on both sides.' : 'Use the name of the thing you want to push.'), instead ? { after: swapWord(raw(r.line), r.lhs[pair.g][pair.c][pair.k].name, instead.name) } : {});
			}
			// pushing a goal or an obstacle while the thing that has to move stays put
			if (pair && r.gives.size && m.objectMap.has(m.low(r.lhs[pair.g][pair.c][pair.k].name))) {
				const x = m.meaning(r.lhs[pair.g][pair.c][pair.k].name).objs[0], solid = [...m.players][0].layer;
				const still = [...m.objectMap.values()].filter(o => o !== x && needed.has(o) && o.layer === solid && !m.players.has(o) && !m.moved.has(o) && o !== m.wall && m.drawnAnywhere.has(o) && !goalish(m, o) && !WALLISH.test(o.key));
				if (still.length === 1 && r.gives.has(x) && (goalish(m, x) || !needed.has(x) || x.layer !== solid)) say('wrong-object', 0.94, 'This rule pushes ' + x.name, 'Here the player pushes ' + x.name + ', but to win it is ' + still[0].name + ' that has to move, and no rule pushes that. Change ' + x.name + ' to ' + still[0].name + ' on both sides.', { after: swapWord(raw(r.line), r.lhs[pair.g][pair.c][pair.k].name, still[0].name) });
			}
			// a rule that stops the player at the very thing to be reached
			if (pair && r.rhs.length && !r.late) {
				const P = r.lhs[pair.g][pair.pc][pair.pk], x = r.lhs[pair.g][pair.c][pair.k], w = m.wins.find(q => q.b && q.kind !== 'no' && [[q.a, q.b], [q.b, q.a]].some(([u, v]) => isPlayerName(m, u) && sameObjs(m, v, x.name)));
				const rp = ((r.rhs[pair.g] || [])[pair.pc] || []).find(y => isPlayerName(m, y.name));
				if (w && P.dir && rp && !rp.dir && (m.meaning(P.name) || { objs: [] }).objs.length >= m.players.size && r.lhs.length === 1 && r.lhs[0].length === 2 && !x.dir && flatR.every(y => !y.dir) && !flatL.some(y => y.dir === 'no')) say('goal-blocked', 0.93, 'This rule keeps the player off the ' + x.name, 'It takes the arrow away from ' + P.name + ' next to ' + x.name + ', so the player stops there and can never step on it. But that is how you win: ' + quote(w.line) + '. Is ' + x.name + ' the thing you meant here? If not, change it to the thing that should stop the player.');
			}
			// taking something from the next square
			if (pair && r.late && r.rhs.length && r.lhs.length === 1 && r.lhs[0].length === 2) {
				const x = r.lhs[pair.g][pair.c][pair.k];
				if (!flatR.some(y => sameObjs(m, y.name, x.name)) && flatR.some(y => isPlayerName(m, y.name))) say('next-to', m.meaning(x.name) && m.meaning(x.name).objs.every(o => o.layer !== [...m.players][0].layer) && m.wins.some(w => !w.b && w.kind === 'no' && sameObjs(m, w.a, x.name)) ? 0.75 : 0.4, 'This happens next to ' + x.name + ', not on it', 'The | means "the square next door". So this rule takes ' + x.name + ' away as soon as ' + r.lhs[pair.g][pair.pc][pair.pk].name + ' is beside it. If ' + r.lhs[pair.g][pair.pc][pair.pk].name + ' should step on it, take out the | on both sides: put both names in one square.', edited(r, k => { k.lhs[0] = [[k.lhs[0][pair.pc][pair.pk], k.lhs[0][pair.c][pair.k]]]; k.rhs[0] = [k.rhs[0].flat()]; }));
			}

			if (r.late && !pair && r.lhs.length === 1 && r.lhs[0].length === 2 && r.rhs.length === 1 && r.rhs[0].length === 2 && !flatR.length && flatL.length === 2 && flatL.every(x => x.dir === '')) {
				const [x, y] = flatL.map(q => m.meaning(q.name));
				if (x && y && x.objs[0].layer !== y.objs[0].layer) say('next-to', 0.62, 'This happens next door, not on the same square', 'The | means "the square next door". So ' + flatL[0].name + ' and ' + flatL[1].name + ' both vanish as soon as they are side by side. If it should happen when one is on top of the other, put both names in one square, with no | between them.', edited(r, k => { k.lhs[0] = [k.lhs[0].flat()]; k.rhs[0] = [[]]; }));
			}

			if (r.late && pl.length && r.rhs.length && flatR.length === 1 && isPlayerName(m, flatR[0].name) && r.lhs.length === 1 && r.lhs[0].length === 1 && flatL.length === 2) {
				const x = flatL.find(q => !isPlayerName(m, q.name)), g = x && x.dir !== 'no' && m.meaning(x.name);
				const w = g && m.wins.find(q => q.b && q.kind !== 'no' && [q.a, q.b].some(n => sameObjs(m, n, x.name)));
				const left = w && m.wins.filter(q => q.kind === 'no' && !q.b).flatMap(q => (m.meaning(q.a) || { objs: [] }).objs).find(o => !m.removed.has(o) && m.drawnAnywhere.has(o));
				const spareThing = !w && g && !m.wins.some(q => q.a && sameObjs(m, q.a, x.name)) && rules.some(o => o !== r && [...o.lhs, ...o.rhs].flat(2).some(q => sameObjs(m, q.name, x.name)))
					&& m.wins.filter(q => q.kind === 'no' && !q.b).flatMap(q => (m.meaning(q.a) || { objs: [] }).objs).find(o => o !== m.wall && !m.removed.has(o) && m.drawnAnywhere.has(o));
				if (spareThing) say('wrong-object', 0.91, 'This rule may take away the wrong thing', 'It removes ' + x.name + ' when the player stands on it. But to win, every ' + spareThing.name + ' has to be gone, and no rule removes that. Change ' + x.name + ' to ' + spareThing.name + '.', { after: swapWord(raw(r.line), x.name, spareThing.name) });
				if (left) say('wrong-object', 0.94, 'This rule takes away the wrong thing', 'It removes ' + x.name + ' when the player stands on it, but you need ' + x.name + ' to win (' + quote(w.line) + '). And no rule removes ' + left.name + ', which has to be gone. Change ' + x.name + ' to ' + left.name + '.', { after: swapWord(raw(r.line), x.name, left.name) });
			}

			// a direction word that limits a push
			const only = r.prefix.filter(p => p !== 'late');
			if (pair && only.length === 1 && ['up', 'down', 'left', 'right', 'horizontal', 'vertical'].includes(only[0])) {
				const x = r.lhs[pair.g][pair.c][pair.k];
				const others = rules.filter(o => o !== r && o.prefix.some(p => p !== 'late') && pushPair(m, o, true) && sameObjs(m, pushPair(m, o, true).name, x.name));
				const rx = (r.rhs[pair.g] || [])[pair.c] && r.rhs[pair.g][pair.c].find(y => sameObjs(m, y.name, x.name));
				const isFree = ['up', 'down', 'left', 'right'].includes(only[0]);
				if (!others.length && rx && ARROWS.includes(rx.dir) && !rules.some(o => o !== r && !o.prefix.length && pushPair(m, o, true) && sameObjs(m, pushPair(m, o, true).name, x.name)))
					say('one-direction', isFree ? 0.62 : rules.length < 5 && !/gravity|fall/i.test(m.raw.join(' ')) && !rules.some(o => o !== r && o.gives && m.meaning(x.name).objs.some(q => o.gives.has(q))) ? 0.56 : 0.48, x.name + ' can only be pushed ' + ({ horizontal: 'left and right', vertical: 'up and down' }[only[0]] || only[0]), 'The word "' + only[0] + '" at the start means this rule only works in ' + (isFree ? 'that direction' : 'those directions') + '. Take it out and the rule works all four ways.', edited(r, k => { k.prefix = k.prefix.filter(p => p === 'late'); }));
			}
		}

		movementFindings(m, book, S, rules, edited);
		m.moves = new Set(m.players); // like m.moved, without the rules that can never happen
		for (const r of rules) if (!r.dead) r.gives.forEach(o => m.moves.add(o));
		listFindings(m, book, S, rules);
		lateFindings(m, book, S, rules, edited);
		undoFindings(m, book, S, rules);
		layerFindings(m, book, S);
		winFindings(m, book, S);
		drawingFindings(m, book, S);
		offFindings(m, book, S, rules);
		intentFindings(m, book);
		trapFindings(m, book);
		gapFindings(m, book);
		turnFindings(m, book);
		scopeFindings(m, book);
	}

	function findCell(rows, test) {
		for (let g = 0; g < rows.length; g++) for (let c = 0; c < rows[g].length; c++) for (let k = 0; k < rows[g][c].length; k++) if (test(rows[g][c][k])) return { g, c, k, x: rows[g][c][k] };
		return null;
	}

	// A rule about the player next to one other thing: where each of them is.
	function pushPair(m, r, loose) {
		for (let g = 0; g < r.lhs.length; g++) {
			const row = r.lhs[g];
			for (let pc = 0; pc < row.length; pc++) for (let pk = 0; pk < row[pc].length; pk++) {
				const p = row[pc][pk];
				if (p.dir === 'no' || !(isPlayerName(m, p.name) || /^push(er|ers|es)$/.test(m.low(p.name)))) continue;
				if (!loose && !(ARROWS.includes(p.dir))) continue;
				for (const c of [pc + 1, pc - 1]) {
					if (!row[c]) continue;
					const k = row[c].findIndex(x => x.dir !== 'no' && x.name !== '...' && m.meaning(x.name) && !isPlayerName(m, x.name) && !m.meaning(x.name).objs.some(o => m.floor.has(o)) );
					if (k >= 0) return { g, pc, pk, c, k, name: row[c][k].name };
				}
			}
		}
		return null;
	}

	// Rules that look for something moving when nothing has made it move yet.
	function movementFindings(m, book, S, rules, edited) {
		for (const late of [false]) {
			const list0 = rules.filter(r => !r.late);
			const can = new Set(m.players);
			for (let i = 0; i < list0.length; i++) {
				const r = list0[i];
				// joined rules (+) run together, so they count as one
				const group = [r];
				while (list0[i + 1] && list0[i + 1].plus) group.push(list0[++i]);
				let grew = true;
				const done = new Set();
				while (grew) {
					grew = false;
					for (const q of group) if (!done.has(q) && !blocked(q, can)) { done.add(q); grew = true; q.gives.forEach(o => can.add(o)); }
				}
				for (const q of group) if (!done.has(q)) {
					const x = blocked(q, can), mean = m.meaning(x.name);
					const later = list0.slice(i + 1).find(o => mean.objs.some(b => o.gives.has(b)) && !blocked(o, can));
					q.dead = true;
					if (later) S('rule-order', q.line, 0.9, 'This rule comes too early', 'It looks for ' + x.name + ' already moving. But the rule that starts ' + x.name + ' moving is further down, on line ' + later.line + '. Rules run from top to bottom, so at this point ' + x.name + ' is still standing still and nothing happens. Move this rule below line ' + later.line + '.', { related: [{ line: later.line, text: 'this one starts ' + x.name + ' moving' }], edit: lines => { const out = lines.slice(); const [t] = out.splice(q.line - 1, 1); out.splice(later.line - 1, 0, t); return out; } });
					else {
						const pl = findCell(q.lhs, y => y.dir !== 'no' && isPlayerName(m, y.name) && !y.dir);
						const swap = pl && findCell(q.lhs, y => y === x);
						S('never-moving', q.line, pl ? 0.9 : 0.72, 'Nothing ever makes ' + x.name + ' move', 'This rule looks for "' + x.dir + ' ' + x.name + '", which means ' + x.name + ' is already moving. ' + (m.players.size ? 'Only the player moves by itself' : 'Nothing moves by itself') + ', and no rule starts ' + x.name + ' moving, so this rule never happens.' + (pl ? ' Did you mean to put the arrow in front of ' + pl.x.name + '?' : ''),
							pl ? edited(q, k => { k.lhs[swap.g][swap.c][swap.k].dir = ''; k.lhs[pl.g][pl.c][pl.k].dir = swap.c > pl.c ? '>' : '<'; }) : {});
					}
				}
			}
		}
		function blocked(r, can) {
			for (const x of r.lhs.flat(2)) {
				if (!x.dir || ['no', 'stationary', 'random', '...'].includes(x.dir)) continue;
				const mean = m.meaning(x.name);
				if (mean && !mean.objs.some(o => can.has(o))) return x;
			}
			return null;
		}
	}

	// Lists from the LEGEND (Pushable = ..., Pushers = ...) with the wrong things in them.
	function listFindings(m, book, S, rules) {
		const lists = [...m.legendMap.values()].filter(e => e.key.length > 1 && !e.alias && m.meaning(e.key));
		if (!lists.length) return;
		const goals = m.wins.filter(w => w.b && !m.wins.some(q => q === w && [w.a, w.b].some(n => (m.meaning(n) || { objs: [] }).objs.some(o => m.moves.has(o) || m.madeByRules.has(o)))));
		const otherMover = [...m.moves].some(o => !m.players.has(o) && m.drawnAnywhere.has(o));
		const need = goals.flatMap(w => [w.a, w.b]).flatMap(n => (m.meaning(n) || { objs: [] }).objs).find(o => m.drawnAnywhere.has(o) && !/target|goal|exit|flag|spot|hole/.test(o.key));
		for (const e of lists) for (const r of rules) {
			const mine = r.lhs.flat(2).filter(x => m.low(x.name) === e.key);
			if (!mine.length) continue;
			const objs = m.meaning(e.key).objs, raw = m.raw[e.line - 1];
			const arrow = mine.find(x => x.dir && x.dir !== 'no' && x.dir !== 'stationary');
			if (arrow && r.dead && !objs.some(o => m.moves.has(o)) && /push|mover|walker/.test(e.key) && [...m.players][0]) {
				S('list-wrong', e.line, 0.92, e.shown + ' leaves out the player', 'The rule on line ' + r.line + ' lets everything on the list ' + e.shown + ' push. The list has only ' + list(e.names) + ', which never starts moving by itself, so nothing gets pushed. Add the player: ' + e.shown + ' = ' + [...m.players][0].name + ' or ' + e.names.join(' or '), { after: raw.replace(/=\s*/, '= ' + [...m.players][0].name + ' or '), related: [{ line: r.line, text: 'the rule that uses the list' }] });
				return;
			}
			if (need && !arrow && !objs.includes(need) && !objs.some(o => m.players.has(o)) && r.gives.size && [...r.gives].some(o => objs.includes(o))) {
				const odd = objs.every(o => !m.drawnAnywhere.has(o)) || objs.includes(m.wall) || objs.every(o => WALLISH.test(o.key));
				S('list-wrong', e.line, !/crate|box|block|ball|boulder|stone|toy|barrel|statue|egg|pig|sheep|cart|sled/.test(need.key) || otherMover && !objs.every(o => WALLISH.test(o.key)) ? 0.6 : odd ? 0.98 : 0.9, need.name + ' isn\'t on the list ' + e.shown, 'The rule on line ' + r.line + ' pushes what is on the list ' + e.shown + ', and the list says ' + list(e.names) + '. ' + need.name + ' isn\'t on it, so ' + need.name + ' can\'t be moved, but you need that to win. Write: ' + e.shown + ' = ' + need.name, { after: raw.replace(/=.*/, '= ' + (odd ? '' : e.names.join(' or ') + ' or ') + need.name), related: [{ line: r.line, text: 'the rule that uses the list' }] });
				return;
			}
		}
	}

	// Rules about where things end up, without the word late.
	function lateFindings(m, book, S, rules, edited) {
		const again = rules.some(r => r.commands.some(c => c[0] === 'again'));
		for (const r of rules) {
			if (r.late || r.plus || m.prelude.realtime_interval) continue;
			const cells = r.lhs.flat(1);
			if (r.lhs.flat(2).some(x => x.dir && x.dir !== 'no') || r.rhs.flat(2).some(x => x.dir && x.dir !== 'no')) continue;
			const meet = cells.find(c => c.filter(x => x.dir !== 'no' && x.name !== '...').length >= 2);
			if (!meet) continue;
			const names = meet.filter(x => x.dir !== 'no');
			const mover = names.find(x => (m.meaning(x.name) || { objs: [] }).objs.some(o => m.moved.has(o)));
			const other = names.find(x => x !== mover);
			if (!mover || !other) continue;
			const sameThings = rules.some(o => o !== r && o.late);
			S('late-missing', r.line, again ? 0.45 : r.rhs.length || r.commands.length ? 0.74 : 0.6, 'This rule needs the word "late"', 'It checks whether ' + mover.name + ' and ' + other.name + ' are on the same square. But rules normally run before things move, so it only notices one key press too late. Put "late" in front, and it runs after everything has moved.', edited(r, k => { k.prefix.unshift('late'); })).check = m.players.has(m.meaning(mover.name).objs[0]) && m.meaning(other.name) ? { late: m.meaning(other.name).objs[0] } : null;
		}
	}

	// Two rules where the second puts back what the first one changed.
	function undoFindings(m, book, S, rules) {
		const change = r => {
			// one square where exactly one thing turns into another
			const out = [];
			r.rhs.forEach((row, g) => row.forEach((cell, c) => {
				const l = (r.lhs[g] && r.lhs[g][c] || []).filter(x => x.dir !== 'no'), rr = cell.filter(x => x.dir !== 'no');
				const gone = l.filter(x => !rr.some(y => sameObjs(m, y.name, x.name))), come = rr.filter(x => !l.some(y => sameObjs(m, y.name, x.name)));
				if (gone.length === 1 && come.length === 1) out.push({ from: gone[0].name, to: come[0].name, no: (r.lhs[g][c] || []).filter(x => x.dir === 'no').map(x => m.low(x.name)), here: rr.map(x => m.low(x.name)), cell: r.lhs[g][c] });
			}));
			return out;
		};
		// one rule is the other one backwards
		const sideOf = rows => rows.map(row => row.map(cell => cell.filter(x => x.dir !== 'no').map(x => x.dir + ' ' + m.low(x.name)).sort().join('+')).join('|')).sort().join('/');
		for (let i = 0; i < rules.length; i++) for (let j = i + 1; j < rules.length; j++) {
			const a = rules[i], b = rules[j];
			if (a.late !== b.late || !a.rhs.length || !b.rhs.length || a.prefix.join() !== b.prefix.join()) continue;
			if ([a, b].some(r => [...r.lhs, ...r.rhs].flat(2).some(x => x.dir))) continue;
			if (sideOf(a.lhs) === sideOf(b.rhs) && sideOf(a.rhs) === sideOf(b.lhs) && sideOf(a.lhs) !== sideOf(a.rhs)) {
				const who = b.lhs.flat(2).find(x => isPlayerName(m, x.name)) || b.lhs.flat(2)[0];
				S('undo-each-other', b.line, 0.88, 'These two rules undo each other', 'They run one after the other in the same turn. Line ' + a.line + ' does its job, and then this rule straight away does the opposite, so you end up where you started. ' + (isPlayerName(m, who.name) ? 'Make them happen only when ' + who.name + ' walks there, with an arrow: > ' + who.name + '.' : 'Make sure that only one of them can happen in a turn.'), { related: [{ line: a.line, text: 'the rule it undoes' }] });
				return;
			}
		}
		const info = rules.map(r => ({ r, ch: change(r) }));
		const cond = r => r.lhs.flat(2).filter(x => x.dir === 'action' || x.dir === '>' || x.dir === '<').map(x => x.dir + m.low(x.name)).sort().join();
		for (let i = 0; i < info.length; i++) for (let j = i + 1; j < info.length; j++) {
			const a = info[i], b = info[j];
			if (a.r.late !== b.r.late) continue;
			for (const x of a.ch) for (const y of b.ch) if (sameObjs(m, x.from, y.to) && sameObjs(m, x.to, y.from) && cond(a.r) === cond(b.r) && !y.no.some(q => x.here.includes(q))) {
				// is there anything in the second rule that the first one's result doesn't have?
				const extraB = b.r.lhs.flat(2).filter(z => !['no', '...'].includes(z.dir) && !sameObjs(m, z.name, y.from) && !a.r.rhs.flat(2).some(q => sameObjs(m, q.name, z.name)));
				if (extraB.length) continue;
				const all = [...a.r.lhs, ...a.r.rhs].flat(2).filter(q => q.dir !== 'no');
				if (b.r.lhs.flat(2).some(z => z.dir === 'no' && !y.cell.includes(z) && all.some(q => sameObjs(m, q.name, z.name)))) continue;
				if (a.r.lhs.flat(2).some(z => z.dir === 'no' && b.r.lhs.flat(2).some(q => q.dir !== 'no' && !sameObjs(m, q.name, y.from) && sameObjs(m, q.name, z.name)))) continue;
				if (b.r.lhs.flat(2).some(z => z.dir && !['no', '...', 'stationary'].includes(z.dir) && !a.r.rhs.flat(2).some(q => q.dir === z.dir && sameObjs(m, q.name, z.name)))) continue;
				if (a.r.prefix.filter(p => p !== 'late').join() !== b.r.prefix.filter(p => p !== 'late').join()) continue;
				S('undo-each-other', b.r.line, 0.86, 'These two rules undo each other', 'Rules run from top to bottom in the same turn. Line ' + a.r.line + ' turns ' + x.from + ' into ' + x.to + ', and then this rule straight away turns every ' + y.from + ' back into ' + y.to + '. Use a third object in between: let the first rule make "' + x.to + 'Soon", and add a rule after both that turns ' + x.to + 'Soon into ' + x.to + '.', { related: [{ line: a.r.line, text: 'the rule it undoes' }] });
				return;
			}
		}
	}

	function layerFindings(m, book, S) {
		const { quote } = book;
		const raw = n => m.raw[n - 1];
		if (!m.layers.length) return;
		const lineOf = o => m.layers[o.layer].line;
		const player = [...m.players].find(o => o.layer !== null);
		const joinLayer = (o, l) => ({ after: raw(l.line).replace(/[\s,]*$/, '') + ', ' + o.name, edit: lines => { const out = lines.slice(); const from = m.layers[o.layer]; const rest = from.names.filter(n => m.low(n) !== o.key); out[l.line - 1] = raw(l.line).replace(/[\s,]*$/, '') + ', ' + o.name; if (from !== l) out[from.line - 1] = rest.join(', '); return out; } });
		const stops = (who, what) => m.rules.some(r => !r.special && r.lhs.flat(2).some(x => x.dir && x.dir !== 'no' && (m.meaning(x.name) || { objs: [] }).objs.includes(who)) && r.lhs.flat(2).some(x => (m.meaning(x.name) || { objs: [] }).objs.includes(what)));

		// Background sharing a layer, or drawn on top
		for (const l of m.layers) {
			const bg = l.objs.find(o => m.floor.has(o)), others = l.objs.filter(o => !m.floor.has(o));
			if (bg && others.length) S('background-shared', l.line, 0.95, 'Background needs a line of its own', 'Things on the same line of COLLISIONLAYERS can\'t share a square. Background is under everything, so nothing else can be on its line: ' + list(others.slice(0, 3).map(o => o.name)) + ' would rub it out. Put ' + list(others.slice(0, 3).map(o => o.name)) + ' on the next line.', { after: 'Background\n' + l.names.filter(n => !(m.meaning(n) || { objs: [] }).objs.some(o => m.floor.has(o))).join(', ') });
		}
		const bg = [...m.floor].find(o => o.layer !== null);
		if (bg && bg.layer > 0 && !m.layers[bg.layer].objs.some(o => !m.floor.has(o))) {
			const under = m.layers.slice(0, bg.layer).flatMap(l => l.objs).filter(o => m.drawnAnywhere.has(o));
			const winBits = new Set(m.wins.flatMap(w => [w.a, w.b]).filter(Boolean).flatMap(n => (m.meaning(n) || { objs: [] }).objs));
			if (under.some(o => m.players.has(o) || winBits.has(o))) S('background-top', m.layers[bg.layer].line, 0.95, 'Background covers everything else', 'COLLISIONLAYERS also decides what is drawn on top: the first line is at the bottom, the last line on top. Background is ' + (bg.layer === m.layers.length - 1 ? 'last' : 'below ' + list(under.slice(0, 3).map(o => o.name))) + ', so it hides ' + list(under.slice(0, 3).map(o => o.name)) + '. Move Background to the first line.', { fixLine: m.layers[bg.layer].line, edit: lines => { const out = lines.slice(); const [t] = out.splice(m.layers[bg.layer].line - 1, 1); out.splice(m.layers[0].line - 1, 0, t); return out; } });
		}

		// walls that don't stop anybody
		const wall = m.wallByName;
		if (wall && player && wall.layer !== null && wall.layer !== player.layer && !stops(player, wall) && !m.floor.has(wall)) {
			const target = m.layers[player.layer];
			const lonely = target.objs.every(o => m.players.has(o)) && m.layers[wall.layer].objs.length > 1; // it is the player who is on the wrong line
			if (lonely) S('wall-layer', lineOf(wall), 0.94, 'The player can walk through ' + wall.name, 'Things only bump into each other when they are on the same line of COLLISIONLAYERS. ' + list(m.layers[wall.layer].objs.slice(0, 4).map(o => o.name)) + ' are on this line, but ' + player.name + ' is alone on line ' + target.line + ', so ' + player.name + ' walks straight through. Put ' + target.names.join(', ') + ' on this line too.', { related: [{ line: target.line, text: player.name + ' is here' }], check: { walk: wall }, edit: lines => { const out = lines.slice(); out[lineOf(wall) - 1] = target.names.join(', ') + ', ' + raw(lineOf(wall)).trim(); out[target.line - 1] = ''; return out; } });
			else S('wall-layer', lineOf(wall), m.wall || !m.layers[player.layer].objs.some(o => WALLISH.test(o.key)) ? 0.94 : 0.4, 'The player can walk through ' + wall.name, 'Things only bump into each other when they are on the same line of COLLISIONLAYERS. ' + wall.name + ' is on this line, and ' + player.name + ' is on line ' + target.line + ', so ' + player.name + ' walks straight through. Put them on the same line: ' + (raw(target.line).trim().replace(/[\s,]*$/, '') + ', ' + wall.name) + '.', Object.assign({ fixLine: target.line, related: [{ line: target.line, text: player.name + ' is here' }], check: { walk: wall } }, joinLayer(wall, target)));
		}
		// doors that don't stop anybody
		const halts = (who, what) => m.rules.some(r => !r.special && r.lhs.flat(2).some(x => x.dir && x.dir !== 'no' && (m.meaning(x.name) || { objs: [] }).objs.includes(who)) && r.lhs.flat(2).some(x => (m.meaning(x.name) || { objs: [] }).objs.includes(what))
			&& (r.commands.some(c => c[0] === 'cancel') || r.rhs.flat(2).some(x => !x.dir && (m.meaning(x.name) || { objs: [] }).objs.includes(who)) && r.rhs.flat(2).some(x => (m.meaning(x.name) || { objs: [] }).objs.includes(what))));
		const inWin = o => m.wins.some(w => [w.a, w.b].some(n => n && (m.meaning(n) || { objs: [] }).objs.includes(o)));
		if (player) for (const o of m.objectMap.values()) {
			if (o === wall || o.layer === null || o.layer === player.layer || !/door|gate|shutter|lock|barrier|fence|curtain/.test(o.key) || /open|unlock|key|block/.test(o.key) || !m.drawnAnywhere.has(o) || inWin(o) || halts(player, o) || /outdoor|indoor|background|floor/.test(o.key)) continue;
			if (!wall || wall.layer !== player.layer) break;
			const target = m.layers[player.layer];
			S('wall-layer', lineOf(o), 0.85, 'The player can walk through ' + o.name, 'Things only bump into each other when they are on the same line of COLLISIONLAYERS. ' + o.name + ' is on this line, and ' + player.name + ' is on line ' + target.line + ', so ' + o.name + ' doesn\'t stop anyone. Move it to the line with ' + player.name + '.', Object.assign({ fixLine: target.line, related: [{ line: target.line, text: player.name + ' is here' }], check: { walk: o } }, joinLayer(o, target)));
			break;
		}
		// pushed things that go through walls or let the player on top
		const pushed = new Set();
		for (const r of m.rules) if (!r.special) { const p = pushPair(m, r, true); if (p) for (const o of m.meaning(p.name).objs) if (r.gives && r.gives.has(o)) pushed.add(o); }
		const alone = o => m.maps.some(l => l.rows.some(row => [...row].some(ch => { const g = m.glyph(ch); return g && g.op !== 'or' && g.objs.includes(o) && !g.objs.some(q => q !== o && pushed.has(q)); })));
		for (const o of pushed) {
			if (!alone(o)) continue;
			if (o.layer === null || m.players.has(o) || !m.drawnAnywhere.has(o)) continue;
			if (wall && player && wall.layer === player.layer && o.layer !== wall.layer && !stops(o, wall)) {
				const target = m.layers[wall.layer];
				S('crate-layer', lineOf(o), 0.92, o.name + ' can be pushed through ' + wall.name, 'Things only bump into each other when they are on the same line of COLLISIONLAYERS. ' + o.name + ' is on this line, but ' + wall.name + ' is on line ' + target.line + ', so ' + o.name + ' slides into the wall, and ' + player.name + ' can walk on top of it. Move ' + o.name + ' to the line with ' + player.name + ' and ' + wall.name + '.', Object.assign({ fixLine: target.line, related: [{ line: target.line, text: wall.name + ' is here' }], check: { push: o, wall } }, joinLayer(o, target)));
				break;
			} else if (wall && player && wall.layer !== player.layer && o.layer === wall.layer) { /* the wall finding covers it */ }
		}
		// a pulled thing that doesn't stop the player
		if (wall && player && wall.layer === player.layer) for (const r of m.rules) {
			const p = !r.special && r.gives && r.gives.size && pushPair(m, r, true), g = p && m.meaning(p.name);
			if (!g || g.objs.length !== 1 || pushed.has(g.objs[0]) && book.notes.some(n => n.kind === 'crate-layer' && n.confidence > 0.6 && !n.check)) continue;
			const o = g.objs[0], target = m.layers[player.layer], arrow = r.lhs[p.g][p.pc][p.pk].dir;
			if (!['<', '>'].includes(arrow) || (arrow === '<') !== (p.c > p.pc) || o.layer === null || o.layer === player.layer || !alone(o) || !/crate|box|block|boulder|toy|ball|barrel|chest|sled|cart|statue|stone|rock/.test(o.key)) continue;
			S('crate-layer', lineOf(o), 0.85, 'The player can walk over ' + o.name, 'Things only bump into each other when they are on the same line of COLLISIONLAYERS. ' + o.name + ' is on this line, and ' + player.name + ' and ' + wall.name + ' are on line ' + target.line + ', so ' + player.name + ' steps right over ' + o.name + '. Move ' + o.name + ' to line ' + target.line + '.', Object.assign({ fixLine: target.line, related: [{ line: target.line, text: player.name + ' is here' }], check: { walk: o } }, joinLayer(o, target)));
			break;
		}
		// a goal and the thing that has to be on it
		for (const w of m.wins) {
			if (!w.b || w.kind === 'no') continue;
			const a = m.meaning(w.a), b = m.meaning(w.b);
			if (!a || !b || a.op === 'and' || b.op === 'and') continue;
			const A = a.objs.filter(o => o.layer !== null), B = b.objs.filter(o => o.layer !== null);
			if (!A.length || !B.length || A.some(o => B.includes(o))) continue;
			if (!A.every(x => B.every(y => x.layer === y.layer))) continue;
			if (![...A, ...B].some(o => m.moved.has(o))) continue; // then the names are wrong, not the layers
			const talked = new Set([...m.wins.flatMap(q => [q.a, q.b]), ...m.rules.filter(r => !r.special).flatMap(r => [...r.lhs, ...r.rhs].flat(2).map(x => x.name))].filter(Boolean).flatMap(n => (m.meaning(n) || { objs: [] }).objs));
			const spare = [...m.drawnAnywhere].filter(o => !talked.has(o) && o !== wall && !m.floor.has(o) && !WALLISH.test(o.key) && !/floor|ground|grass/.test(o.key) && o.layer !== null && !m.players.has(o));
			const onPlayer = [w.a, w.b].find(n => isPlayerName(m, n)), rest = onPlayer === w.a ? w.b : w.a;
			if (spare.length === 1 && onPlayer && spare[0].layer !== player.layer && ![...A, ...B].includes(wall)) {
				// the thing nobody mentions is what was meant, in place of one of the two names
				const o = A.concat(B).find(q => !m.players.has(q)), n = m.moved.has(o) && !m.madeByRules.has(o) ? onPlayer : rest;
				S('win-wrong-thing', w.line, 0.96, 'Nothing uses ' + spare[0].name, 'You drew ' + spare[0].name + ' in your levels, but no rule and no win condition mentions it. And ' + quote(w.line) + ' can\'t come true, because ' + w.a + ' and ' + w.b + ' bump into each other. Did you mean ' + spare[0].name + ' instead of ' + n + '?', { after: swapWord(raw(w.line), n, spare[0].name) });
				continue;
			}
			if (wall && [...A, ...B].includes(wall)) {
				const n = A.includes(wall) ? w.a : w.b, goal = [...m.drawnAnywhere].find(o => (GOAL.test(o.key) || spare.length === 1 && spare[0] === o) && !m.wins.some(q => [q.a, q.b].some(z => z && (m.meaning(z) || { objs: [] }).objs.includes(o))));
				if (goal) { S('win-wrong-thing', w.line, 0.96, 'Nothing can stand on ' + n, quote(w.line) + ' needs something on the same square as ' + n + ', and walls keep everything out. Did you mean ' + goal.name + '?', { after: swapWord(raw(w.line), n, goal.name) }); continue; }
			}
			const f = floorier(m, A[0], B[0]), o = f === A[0] ? B[0] : A[0], l = m.layers[f.layer];
			S('same-layer', l.line, 0.95, o.name + ' can never be on top of ' + f.name, 'To win, ' + quote(w.line) + ' has to come true, so ' + o.name + ' and ' + f.name + ' must share a square. But they are on the same line of COLLISIONLAYERS, and things on one line can\'t share a square: ' + f.name + ' blocks ' + o.name + ' like a wall. Put ' + f.name + ' on a line of its own, above this one.', Object.assign({ related: [{ line: w.line, text: 'the win condition' }] }, moveToOwnLayer(m, f)));
			break;
		}
		// two layers for one thing
		for (const o of m.objectMap.values()) if (o.layers.length > 1) S('two-layers', m.layers[o.layers[1]].line, 0.86, o.name + ' is on two lines of COLLISIONLAYERS', 'An object can only be on one line. ' + o.name + ' is on line ' + m.layers[o.layers[0]].line + ' and again here. Delete it from one of them.', { related: [{ line: m.layers[o.layers[0]].line, text: 'the first place' }] });
		// something solid-looking drawn over the player
		const solid = o => !o.phantom && !o.special && o.colours.length && !o.colours.includes('transparent') && (!o.sprite.length || o.sprite.every(r => !r.includes('.')));
		if (player) for (const o of m.objectMap.values()) if (o.layer !== null && o.layer > player.layer && solid(o) && !m.floor.has(o) && !m.players.has(o) && m.drawnAnywhere.has(o) && !WALLISH.test(o.key) && needsMeeting(m, o, player)) {
			S('drawn-over', lineOf(o), 0.6, o.name + ' hides the player', 'Lines further down in COLLISIONLAYERS are drawn on top. ' + o.name + ' is below ' + player.name + ' in the list and has no see-through parts, so ' + player.name + ' disappears behind it. Move the line with ' + o.name + ' above the line with ' + player.name + '.');
			break;
		}
	}
	function needsMeeting(m, a, b) {
		const both = (x, y) => (m.meaning(x) || { objs: [] }).objs.includes(a) && (m.meaning(y) || { objs: [] }).objs.includes(b);
		return m.wins.some(w => w.b && (both(w.a, w.b) || both(w.b, w.a)));
	}

	function winFindings(m, book, S) {
		const { quote } = book;
		const raw = n => m.raw[n - 1];
		const winSection = m.sectionLine.winconditions;
		const byRule = m.rules.some(r => r.commands.some(c => c[0] === 'win'));
		if (!m.wins.length) {
			const empty = /write your|your win|\(.*win/i.test(m.raw.slice((winSection || 1) - 1, m.sectionLine.levels || m.raw.length).join('\n'));
			if (!winSection && !byRule && m.maps.length && !m.levels.some(l => l.kind === 'goto')) S('section-missing', m.sectionLine.levels, 0.88, 'There is no WINCONDITIONS section', 'So a level never ends. Above LEVELS, add a line that says WINCONDITIONS, and under it how the player wins, such as  All Target on Crate , Some Player on Exit , or  No Coin .');
			if (winSection && !byRule && m.maps.length && !m.levels.some(l => l.kind === 'goto')) S('no-win', winSection, empty ? 0.3 : 0.45, 'There is no way to win', 'WINCONDITIONS is empty, so a level never ends. Add a line such as  All Target on Crate , Some Player on Exit , or  No Coin .');
			return;
		}
		const present = o => m.drawnAnywhere.has(o) || m.madeByRules.has(o);
		const mentioned = new Set([...m.wins.flatMap(w => [w.a, w.b]), ...m.rules.filter(r => !r.special).flatMap(r => [...r.lhs, ...r.rhs].flat(2).map(x => x.name))].filter(Boolean).flatMap(n => (m.meaning(n) || { objs: [] }).objs));
		const idleGoal = m.maps.length && [...m.objectMap.values()].find(o => !mentioned.has(o) && /target|goal|exit|flag|portal|finish|stairs|home|house|basket|trophy|treasure|nest/.test(o.key) && m.maps.filter(l => l.rows.length > 1).every(l => l.has.has(o)));
		if (idleGoal && !byRule) {
			const w = m.wins.find(q => !q.b && q.kind !== 'no' && isPlayerName(m, q.a)) || m.wins.find(q => q.b) || m.wins[0];
			const odd = [w.b, w.a].find(n => n && !isPlayerName(m, n) && m.meaning(n) && !m.meaning(n).objs.some(o => m.moved.has(o))) || w.b;
			if (odd && w.b) S('win-wrong-thing', w.line, 0.9, 'Nothing uses ' + idleGoal.name, 'Every level has a ' + idleGoal.name + ', but no rule and no win condition mentions it, so it does nothing. Did you mean it here, instead of ' + odd + '?', { after: swapWord(raw(w.line), odd, idleGoal.name) });
		}
		for (const w of m.wins) {
			const a = m.meaning(w.a), b = w.b ? m.meaning(w.b) : null;
			if (!a || w.b && !b) continue;
			const A = a.objs, B = b ? b.objs : [];
			const text = quote(w.line);
			if (b && sameObjs(m, w.a, w.b)) { S('win-same', w.line, 0.94, 'This win condition has the same thing twice', text + ' is always true, because every ' + w.a + ' is on itself. Say what ' + w.a + ' has to be on.'); continue; }
			const flat = o => m.floor.has(o);
			if (b && (A.every(flat) || B.every(flat))) { S('win-wrong-thing', w.line, 0.92, 'Background can\'t be part of winning', text + ' talks about Background, which is on every square. Use the thing that marks the goal, such as Target or Exit.', {}); continue; }
			// things that aren't in any level
			const none = [w.a, w.b].filter(Boolean).find(n => !m.meaning(n).objs.some(present));
			const levels = m.maps.filter(l => l.rows.length > 1);
			if (none && levels.length && !(w.kind === 'no')) {
				const alt = [...m.drawnAnywhere].filter(o => !flat(o) && !m.players.has(o) && o !== m.wall && !m.moved.has(o) && !m.wins.some(q => [q.a, q.b].some(n => n && m.meaning(n) && m.meaning(n).objs.includes(o))));
				const letter = [...m.legendMap.values()].find(e => e.key.length === 1 && m.meaning(e.key) && m.meaning(e.key).objs.some(o => m.meaning(none).objs.includes(o)));
				const every = w.kind === 'all' && none === w.a;
				if (letter && (!alt.length || GOAL.test(m.low(none)) && !alt.some(o => GOAL.test(o.key))) && !every && (GOAL.test(m.low(none)) || m.moved.has(m.meaning(none).objs[0]))) {
					S('level-count', levels[0].line, 0.9, 'There is no ' + none + ' in ' + (levels.length > 1 ? 'any level' : 'the level'), 'To win, ' + text + ' has to come true. But there is no ' + none + ' here, so it can\'t. Put a ' + letter.shown + ' somewhere in the level: that is the letter for ' + none + '.', { related: [{ line: w.line, text: 'the win condition' }] });
					continue;
				}
				S('win-absent', w.line, every && m.wins.length > 1 ? 0.45 : 0.9, 'There is no ' + none + ' in any level', text + ' is about ' + none + ', but none of your levels has one' + (letter ? ' (its letter is ' + letter.shown + ')' : ', and the LEGEND has no letter for it') + '. ' + (every ? 'With no ' + none + ' left to check, the game says you have won straight away. ' : 'So this can never come true. ') + (alt.length === 1 ? 'Did you mean ' + alt[0].name + '?' : 'Draw a ' + none + ' in the level, or change this line.'), alt.length === 1 ? { after: swapWord(raw(w.line), none, alt[0].name) } : {});
				continue;
			}
			if (!b) {
				if (w.kind === 'no' && A.every(o => !m.removed.has(o)) && A.some(o => m.drawnAnywhere.has(o))) {
					S('win-never', w.line, book.notes.some(n => n.confidence > 0.5 && /player-gone|rule-nothing|next-to|wrong-object/.test(n.kind) && m.rules.some(r => r.line === n.line && r.lhs.flat(2).some(x => m.meaning(x.name) && m.meaning(x.name).objs.some(o => A.includes(o))))) ? 0.6 : A.includes(m.wall) ? 0.95 : 0.88, 'Nothing ever removes ' + w.a, text + ' means you win when every ' + w.a + ' is gone. But no rule takes ' + w.a + ' away, so you can never win. ' + (m.players.has(A[0]) || A.includes(m.wall) ? 'Is ' + w.a + ' the thing you meant?' : 'Add a rule that removes it, like:  late [ Player ' + w.a + ' ] -> [ Player ]'));
				}
				if (w.kind === 'some' && A.every(o => m.removed.has(o) && !m.players.has(o)) && levels.every(l => l.count(w.a) > 0)) S('win-already', w.line, 0.88, '"Some" should probably be "No"', text + ' means there has to be at least one ' + w.a + ' left. But your rules take ' + w.a + ' away, so it looks as if you win by removing all of them. That is written  No ' + w.a + ' .', { after: raw(w.line).replace(/\bsome\b/i, 'No') });
				else if (w.kind === 'some' && levels.every(l => l.count(w.a) > 0)) S('win-already', w.line, m.wins.length === 1 ? 0.85 : 0.55, 'This is true from the start', text + ' means "at least one ' + w.a + ' is in the level", and there is one from the start, so you win at once. Say where it has to be, like  Some Player on ' + (A.some(o => m.players.has(o)) ? 'Exit' : w.a) + ' , or use "No" if it has to be gone.');
				if (w.kind === 'all') S('win-short', w.line, 0.93, 'All ' + w.a + ' ... where?', text + ' doesn\'t say what every ' + w.a + ' has to be on, so it is always true. ' + (A.every(o => m.removed.has(o)) ? 'Your rules take ' + w.a + ' away, so you probably want:  No ' + w.a : 'Write something like  All ' + w.a + ' on ' + (m.objects.find(o => goalish(m, o)) || [...m.objectMap.values()].find(o => !o.phantom && !m.floor.has(o) && !A.includes(o) && m.drawnAnywhere.has(o) && ![...m.players].some(p => p.layer === o.layer) && !m.removed.has(o)) || { name: 'Target' }).name + '.'), A.every(o => m.removed.has(o)) ? { after: raw(w.line).replace(/\S.*$/, 'No ' + w.a) } : {});
				continue;
			}
			// can either of them ever move or change?
			const alive = o => m.moved.has(o) || m.madeByRules.has(o) || m.removed.has(o);
			const stuck = !A.some(alive) && !B.some(o => m.moved.has(o) || m.madeByRules.has(o));
			const met = levels.length && levels.every(l => w.kind === 'all' ? l.count(w.a) === l.together(w.a, w.b) : l.together(w.a, w.b) > 0);
			if (stuck && w.kind !== 'no' && !met) {
				// which half is wrong? A moving thing nobody mentions is what was meant.
				const mover = [...m.moved].filter(o => !m.players.has(o) && m.drawnAnywhere.has(o));
				const pick = mover[0] || [...m.players][0];
				const wrong = A.includes(m.wall) ? w.a : B.includes(m.wall) ? w.b : [w.a, w.b].find(n => !/target|goal|exit|flag|spot|hole/.test(m.low(n))) || w.b;
				const isGoal = n => /target|goal|exit|flag|spot|pad|plate|button|hole|star/.test(m.low(n));
				const both = !isGoal(w.a) && !isGoal(w.b);
				S('win-wrong-thing', w.line, mover.length ? 0.92 : [w.a, w.b].some(n => /crate|box|block|gem|ball|boulder|stone/.test(m.low(n))) ? 0.4 : 0.82, 'Neither ' + w.a + ' nor ' + w.b + ' ever moves', text + ' needs ' + w.a + ' and ' + w.b + ' on the same square, but no rule moves either of them, so it can never come true. ' + (pick ? 'Did you mean ' + pick.name + ' instead of ' + wrong + '?' : ''), pick && !both ? Object.assign({ noProof: !mover.length }, { after: swapWord(raw(w.line), wrong, pick.name) }) : {});
				continue;
			}
			const pushedOnes = [...m.moves].filter(o => !m.players.has(o) && m.drawnAnywhere.has(o) && o.layer === [...m.players][0].layer);
			const still = n => (m.meaning(n) || { objs: [] }).objs.every(o => !m.moved.has(o) && !m.madeByRules.has(o));
			if (isPlayerName(m, w.b) && still(w.a) && !m.removed.has(A[0]) && w.kind !== 'no' && pushedOnes.length === 1 && !m.wins.some(q => [q.a, q.b].some(n => n && (m.meaning(n) || { objs: [] }).objs.includes(pushedOnes[0]))) && !rules2(m).some(r => !pushPair(m, r, true) && [...r.lhs, ...r.rhs].flat(2).some(x => (m.meaning(x.name) || { objs: [] }).objs.includes(pushedOnes[0]))))
				S('win-wrong-thing', w.line, 0.7, pushedOnes[0].name + ' doesn\'t matter for winning', 'Your rules let the player push ' + pushedOnes[0].name + ', but ' + text + ' only needs the player to get there. Did you mean ' + pushedOnes[0].name + ' instead of ' + w.b + '?', { after: swapWord(raw(w.line), w.b, pushedOnes[0].name) });
			if (w.kind === 'no' && b && pushedOnes.length === 1 && [w.a, w.b].some(n => sameObjs(m, n, pushedOnes[0].name)) && [w.a, w.b].some(still) && levels.length && levels.every(l => !l.together(w.a, w.b)) && !m.wins.some(q => q !== w && q.b))
				S('win-already', w.line, 0.8, '"No" should probably be "All"', text + ' is true from the start, because no ' + w.a + ' is on ' + w.b + ' yet. If you win by bringing them together, write:  ' + raw(w.line).trim().replace(/^no\b/i, 'All'), { after: raw(w.line).replace(/\bno\b/i, 'All') });
			if (w.kind === 'no') {
				const goal = isPlayerName(m, w.a) ? w.b : isPlayerName(m, w.b) ? w.a : null;
				if (goal && GOAL.test(m.low(goal)) && levels.every(l => l.count(goal) && !l.together(w.a, w.b))) S('win-already', w.line, 0.8, 'This is true from the start', text + ' means the player must not be on ' + goal + ', and that is so from the first moment. If you have to reach it, write:  Some Player on ' + goal, { after: raw(w.line).replace(/\bno\b/i, 'Some') });
				continue;
			}
			const lacking = levels.find(l => (w.kind === 'some' && !l.count(w.a) || !l.count(w.b) && (w.kind === 'some' || l.count(w.a))) && ![...A, ...B].some(o => m.madeByRules.has(o)));
			if (lacking && !(A.every(o => m.players.has(o)) && !lacking.count(w.a))) {
				const gone = lacking.count(w.b) ? w.a : w.b, letter = [...m.legendMap.values()].find(e => e.key.length === 1 && !e.op && m.meaning(e.key) && m.meaning(e.key).objs.some(o => m.meaning(gone).objs.includes(o)));
				S('level-count', lacking.line, 0.92, (m.maps.length > 1 ? 'Level ' + lacking.number : 'The level') + ' has no ' + gone, 'To win, ' + text + ' has to come true. But there is no ' + gone + ' in ' + (m.maps.length > 1 ? 'this level' : 'the level') + ', so it can\'t be won.' + (letter ? ' Put a ' + letter.shown + ' somewhere in it.' : ''), { related: [{ line: w.line, text: 'the win condition' }] });
				continue;
			}
			// one level without the thing that has to be covered: that part is won at once
			if (w.kind === 'all' && !A.some(o => m.madeByRules.has(o) || m.players.has(o))) {
				const bare = levels.find(l => !l.count(w.a) && l.count(w.b));
				const letter = bare && [...m.legendMap.values()].find(e => e.key.length === 1 && !e.op && m.meaning(e.key) && sameObjs(m, e.key, w.a));
				if (bare && letter && levels.some(l => l.count(w.a))) S('level-count', bare.line, 0.85, 'Level ' + bare.number + ' has no ' + w.a, text + ' is one of the things needed to win. There is no ' + w.a + ' in this level, so that is true from the start and ' + w.b + ' has nowhere to go. Put a ' + letter.shown + ' somewhere in it.', { related: [{ line: w.line, text: 'the win condition' }] });
			}
			// the player is not what has to be there
			if (w.kind === 'all' && B.every(o => m.players.has(o) && !m.madeByRules.has(o)) && !A.some(o => m.players.has(o)) && levels.some(l => l.count(w.a) > l.count(w.b))) {
				const gone = A.every(o => m.removed.has(o) && !m.madeByRules.has(o));
				const mover = [...m.moves].find(o => !m.players.has(o) && !A.includes(o) && m.drawnAnywhere.has(o));
				if (gone || mover || !A.some(o => m.moved.has(o))) {
					S('win-wrong-thing', w.line, 0.95, 'The player can\'t be on every ' + w.a, text + ' means the player has to stand on every ' + w.a + ' at once, and there are more of them than players. ' + (gone ? 'Your rules take ' + w.a + ' away, so you probably want:  No ' + w.a : /exit|door|home|way|stair|ladder|finish|goal|flag/i.test(w.a) || A.length > 1 ? 'One is enough:  Some ' + w.b + ' on ' + w.a : mover ? 'Did you mean ' + mover.name + ' instead of ' + w.b + '?' : 'Say what else has to be there.'), { after: gone ? raw(w.line).replace(/\S.*$/, 'No ' + w.a) : /exit|door|home|way|stair|ladder|finish|goal|flag/i.test(w.a) || A.length > 1 ? raw(w.line).replace(/\S.*$/, 'Some ' + w.b + ' on ' + w.a) : mover ? swapWord(raw(w.line), w.b, mover.name) : raw(w.line) });
					continue;
				}
			}
			// more of one than of the other
			if (w.kind === 'all') {
				const fixedCount = o => !m.madeByRules.has(o) && !m.removed.has(o);
				const lack = levels.filter(l => l.count(w.a) > l.count(w.b));
				const roomy = B.every(o => B.every(q => q.layer === o.layer));
				if (lack.length && roomy && A.every(fixedCount) && B.every(fixedCount)) {
					const l = lack[0], na = l.count(w.a), nb = l.count(w.b);
					const all = lack.length === levels.length;
					const swapHelps = levels.every(q => q.count(w.b) <= q.count(w.a));
					const flip = swapHelps ? { after: raw(w.line).replace(new RegExp('(\\s)' + esc(w.a) + '(\\s+on\\s+)' + esc(w.b), 'i'), '$1' + w.b + '$2' + w.a) } : {};
					const where = m.maps.length > 1 ? 'Level ' + l.number : 'The level';
					if (A.every(o => m.players.has(o)) && na > 1) continue; // two players: said elsewhere
					if (all && swapHelps) S('win-reversed', w.line, 0.93, A.some(o => m.moved.has(o)) || levels.length > 1 ? 'The win condition is the wrong way round' : 'There are more ' + w.a + ' than ' + w.b, text + ' means every ' + w.a + ' needs a ' + w.b + '. ' + where + ' has ' + plural(na, w.a) + ' but only ' + plural(nb, w.b) + ', so there is always one left over and you can\'t win. Either turn it round: ' + (flip.after || '').trim() + ', or draw the same number of each.', Object.assign({ related: [{ line: l.line, text: 'the level' }] }, flip));
					else S('level-count', l.line, 0.92, 'This level can\'t be won: not enough ' + w.b, text + ' means every ' + w.a + ' needs a ' + w.b + '. ' + where + ' has ' + plural(na, w.a) + ' but only ' + plural(nb, w.b) + '. Draw ' + (na - nb === 1 ? 'one more ' + w.b : (na - nb) + ' more of ' + w.b) + ', or take away ' + (na - nb === 1 ? 'a ' + w.a : (na - nb) + ' of ' + w.a) + '.', { related: [{ line: w.line, text: 'the win condition' }] });
				}
			}
		}
	}

	// What the letters mean and where things are drawn.
	function drawingFindings(m, book, S) {
		const { quote } = book;
		const raw = n => m.raw[n - 1];
		if (!m.maps.length) return;
		const needed = new Set(m.wins.flatMap(w => [w.a, w.b]).filter(Boolean).flatMap(n => (m.meaning(n) || { objs: [] }).objs));
		const flat = o => m.floor.has(o);
		const real = m.maps.filter(l => l.rows.length > 1 || m.maps.length === 1);
		const entry = k => { const e = m.legendMap.get(k); return e && !e.alias ? e : null; };
		const usual = [];
		// letters that nearly always mean one thing, meaning another
		for (const k of ['#', 'p', '.', '*', 'o']) {
			const e = entry(k), g = e && m.meaning(k);
			if (!g || g.objs.some(o => USUAL[k].test(o.key)) || k === 'p' && g.objs.some(o => m.players.has(o)) || k === '.' && g.objs.some(flat)) continue;
			const meant = k === 'p' ? [...m.players][0] : k === '.' ? [...m.floor][0] : [...m.objectMap.values()].find(o => USUAL[k].test(o.key) && !o.phantom);
			if (!meant) continue;
			const has = [...m.legendMap.values()].filter(q => q.key.length === 1 && !q.op && m.meaning(q.key) && m.meaning(q.key).objs.includes(meant));
			usual.push({ k, e, g, meant, has });
		}
		// letters that are each other's first letter: P = Rock, R = Player
		const singles = [...m.legendMap.values()].filter(e => e.key.length === 1 && !e.op && !e.alias && /[a-z]/.test(e.key) && m.meaning(e.key) && m.meaning(e.key).objs.length === 1);
		for (const x of singles) for (const y of singles) {
			const X = m.meaning(x.key).objs[0], Y = m.meaning(y.key).objs[0];
			if (x.line < y.line && X !== Y && x.key !== X.key[0] && y.key !== Y.key[0] && x.key === Y.key[0] && y.key === X.key[0] && !usual.some(u => u.e === x || u.e === y))
				usual.push({ k: x.key, e: x, g: m.meaning(x.key), meant: Y, has: [y] }, { k: y.key, e: y, g: m.meaning(y.key), meant: X, has: [x] });
			else if (x.line < y.line && X !== Y && x.key === Y.key[0] && y.key === X.key[0] && x.key !== X.key[0])
				for (const [e, o] of [[x, Y], [y, X]]) if (!usual.some(u => u.e === e)) usual.push({ k: e.key, e, g: m.meaning(e.key), meant: o, has: [e === x ? y : x] });
		}
		// two letters swapped over
		const swapped = usual.find(u => usual.some(v => v !== u && v.g.objs[0] === u.meant && u.g.objs[0] === v.meant));
		if (swapped) {
			const other = usual.find(v => v !== swapped && v.g.objs[0] === swapped.meant);
			const [x, y] = [swapped, other].sort((p, q) => p.e.line - q.e.line);
			S('legend-swapped', x.e.line, x.k === x.meant.key[0] && y.k === y.meant.key[0] ? 0.95 : 0.72, 'These two letters look swapped', 'The LEGEND says ' + x.e.shown + ' is ' + x.g.objs[0].name + ' and ' + y.e.shown + ' is ' + y.g.objs[0].name + '. In your levels it looks as if it should be the other way round: ' + x.e.shown + ' = ' + y.g.objs[0].name + ' and ' + y.e.shown + ' = ' + x.g.objs[0].name + '.', { after: swapWord(raw(x.e.line), x.e.names[0], y.e.names[0]), related: [{ line: y.e.line, text: 'the other letter' }], test: 'legend', edit: lines => { const out = lines.slice(); out[x.e.line - 1] = swapWord(raw(x.e.line), x.e.names[0], y.e.names[0]); out[y.e.line - 1] = swapWord(raw(y.e.line), y.e.names[0], x.e.names[0]); return out; } });
		} else for (const u of usual) if (!u.has.length && !m.drawnAnywhere.has(u.meant)) {
			const twin = [...m.legendMap.values()].find(q => q.key.length === 1 && q.key !== u.k && !q.op && m.meaning(q.key) && m.meaning(q.key).objs[0] === u.g.objs[0]);
			S('legend-wrong', u.e.line, twin || u.k === 'p' ? 0.95 : u.k === '.' ? (u.g.objs[0] === m.wall || WALLISH.test(u.g.objs[0].key) ? 0.85 : 0.4) : m.wins.some(w => [w.a, w.b].some(n => n && m.meaning(n) && m.meaning(n).objs.includes(u.meant))) || u.k === '#' && WALLISH.test(u.meant.key) && !WALLISH.test(u.g.objs[0].key) ? 0.8 : 0.4, 'The letter ' + u.e.shown + ' stands for the wrong thing', 'This line says ' + u.e.shown + ' is ' + u.g.objs[0].name + (twin ? ', but ' + twin.shown + ' already is' : '') + '. No letter stands for ' + u.meant.name + ', so no level has one. It should probably be:  ' + u.e.shown + ' = ' + u.meant.name, { after: swapWord(raw(u.e.line), u.e.names[0], u.meant.name) });
		}
		// two letters for one thing, while something winning needs has no letter
		const wanted = [...m.wins.flatMap(w => [w.a, w.b]), ...m.rules.filter(r => !r.special).flatMap(r => r.lhs.flat(2).filter(x => x.dir !== 'no' && x.name !== '...').map(x => x.name))].filter(Boolean);
		const ground = o => m.floor.has(o) || /floor|ground|grass|sand|dirt|carpet/.test(o.key) && !m.moved.has(o);
		const core = e => { const g = m.meaning(e.key), c = g && g.op !== 'or' ? g.objs.filter(o => !ground(o)) : []; return c.length === 1 ? c[0] : null; };
		// a goal drawn inside a wall
		if (m.wallByName) for (const e of m.legend) {
			const g = e.key.length === 1 && m.meaning(e.key);
			if (!g || g.op !== 'and' || !g.objs.includes(m.wallByName) || e.names.length !== 2) continue;
			const o = g.objs.find(q => q !== m.wallByName);
			if (!o || o.layer === null || !(GOAL.test(o.key) || needed.has(o)) || [...m.legendMap.values()].some(q => q !== e && q.key.length === 1 && core(q) === o)) continue;
			S('legend-wrong', e.line, 0.86, 'Every ' + o.name + ' is inside a wall', 'This line says ' + e.shown + ' is ' + o.name + ' and ' + m.wallByName.name + ' on the same square. So nothing can ever get onto ' + o.name + '. Take ' + m.wallByName.name + ' out of this line.', { after: raw(e.line).replace(/=.*/, '= ' + o.name) });
		}
		const loose = m.objects.filter(o => !o.phantom && o.layer !== null && !m.madeByRules.has(o) && !m.drawnAnywhere.has(o) && !m.drawable.has(o));
		if (loose.length === 1 && m.rules.length < 12 && !wanted.some(n => m.low(n) === loose[0].key)) wanted.push(loose[0].name);
		if (!swapped) for (const n of new Set(wanted)) {
			const g = n && m.meaning(n);
			if (!g || g.op || m.drawnAnywhere.has(g.objs[0]) || m.madeByRules.has(g.objs[0])) continue;
			const single = [...m.legendMap.values()].filter(e => e.key.length === 1 && core(e));
			if (single.some(e => core(e) === g.objs[0])) continue;
			const twins = single.filter(e => single.some(q => q !== e && core(q) === core(e)));
			const odd = single.find(e => e.key === m.low(n)[0] && core(e).key[0] !== e.key && core(e) !== m.wallByName);
			if (!twins.length && odd && !book.notes.some(x => x.kind === 'legend-wrong')) {
				S('legend-wrong', odd.line, 0.9, 'The letter ' + odd.shown + ' stands for the wrong thing', 'This line says ' + odd.shown + ' is ' + core(odd).name + '. No letter stands for ' + n + ', so no level has one, and the rules and the win condition need it. It should probably be:  ' + odd.shown + ' = ' + n, { after: swapWord(raw(odd.line), core(odd).name, n) });
				continue;
			}
			const initial = e => e.key === core(e).key[0];
			if (n === (loose[0] || {}).name && !twins.some(e => /[a-z#]/.test(e.key))) continue;
			const bad = twins.find(e => e.key === m.low(n)[0]) || twins.find(e => !initial(e) && twins.some(q => initial(q) && core(q) === core(e))) || twins[twins.length - 1];
			if (!bad || book.notes.some(x => x.kind === 'legend-wrong')) continue;
			const other = twins.find(e => e !== bad && core(e) === core(bad));
			S('legend-wrong', bad.line, 0.94, 'The letter ' + bad.shown + ' stands for the wrong thing', 'This line says ' + bad.shown + ' is ' + core(bad).name + ', but ' + other.shown + ' already is. No letter stands for ' + n + ', so no level has one. It should probably be:  ' + bad.shown + ' = ' + n, { after: swapWord(raw(bad.line), core(bad).name, n) });
		}
		// a combined letter that leaves something out: "@ = Crate and Crate", "@ = Crate and Wall"
		for (const e of m.legend) {
			if (e.key.length !== 1 || e.names.length < 2) continue;
			if (new Set(e.names.map(m.low)).size < e.names.length) S('legend-twice', e.line, 0.85, 'The same thing twice', quote(e.line) + ' has ' + e.names[0] + ' twice. Change one of them to the other thing in that square.');
		}
		// an object with no letter that winning or a rule needs
		const winObjs = m.wins.flatMap(w => [w.a, w.b]).filter(Boolean);
		void winObjs;

		// players
		const lost = real.filter(l => ![...m.players].some(o => l.has.has(o)));
		const crowds = real.filter(l => [...m.players].reduce((s, o) => s + (l.has.get(o) || 0), 0) > 1);
		if (lost.length && m.players.size && ![...m.players].some(o => m.madeByRules.has(o))) {
			const letter = [...m.legendMap.values()].find(e => e.key.length === 1 && m.meaning(e.key) && m.meaning(e.key).objs.some(o => m.players.has(o)));
			// a level cut in two by an empty line
			let split = null;
			for (const l of lost) {
				const i = m.levels.indexOf(l);
				for (const o of [m.levels[i - 1], m.levels[i + 1]]) if (o && o.kind === 'map' && Math.abs(o.rows[0].length - l.rows[0].length) <= 0 && !split) {
					const [a, b] = m.levels.indexOf(o) < i ? [o, l] : [l, o];
					const between = m.lines.slice(a.lines[a.lines.length - 1], b.line - 1);
					if (between.every(t => !t.trim()) && !(closed(m, a, 'bottom') && closed(m, b, 'top'))) split = { a, b, at: a.lines[a.lines.length - 1] + 1 };
				}
			}
			const legendP = usual.some(u => u.k === 'p');
			if (split) S('level-split', split.at, 0.95, 'An empty line cuts this level in two', 'An empty line means "the level ends here". So the game sees two small levels instead of one, and one of them has no player. Delete the empty line.', { edit: lines => { const out = lines.slice(); out.splice(split.at - 1, 1); return out; } });
			else if (!legendP) {
				const l = lost[0];
				const stray = [...l.rows.join('')].find(ch => { const g = m.glyph(ch); return !g; });
				if (!stray) S('level-no-player', l.line, lost.every(q => [...q.has.keys()].every(flat)) ? 0.4 : lost.length === real.length ? 0.93 : 0.88, 'There is no player in ' + (m.maps.length > 1 ? 'level ' + l.number : 'the level'), 'Nothing here is the player, so the arrow keys do nothing. ' + (letter ? 'Put a ' + letter.shown + ' where the player should start.' : 'No letter in the LEGEND stands for the player. Add a line like  P = ' + ([...m.players][0] || { name: 'Player' }).name + ' and put a P in the level.'));
			}
		}
		if (crowds.length) {
			for (const l of crowds) {
				const joined = l.lines.find((n, i) => i > 0 && i < l.rows.length - 2 && closedRow(m, l.rows[i]) && closedRow(m, l.rows[i + 1]));
				if (joined) { S('level-joined', joined, 0.9, 'Two levels are stuck together', 'There has to be an empty line between levels. Without it the game reads both maps as one tall level with two players. Add an empty line after this row.', { after: raw(joined) + '\n' }); return; }
			}
			const l = crowds[0], n = [...m.players].reduce((s, o) => s + (l.has.get(o) || 0), 0);
			const single = [...m.players].filter(o => l.has.get(o)).length === 1;
			const P = [...m.players].find(o => l.has.get(o));
			const rows = l.rows.map((r, i) => [...r].some(ch => (m.glyph(ch) || { objs: [] }).objs.some(o => m.players.has(o))) ? l.lines[i] : 0).filter(Boolean);
			const usualOne = real.length > crowds.length;
			if (single && P) S('two-players', rows[1] || rows[0], m.wins.some(w => w.kind === 'all' && w.b && isPlayerName(m, w.a) && l.count(w.a) > l.count(w.b)) ? 0.9 : n > 3 ? 0.3 : usualOne && crowds.length === 1 ? 0.72 : real.length === 1 ? 0.6 : 0.3, 'There are ' + n + ' players in ' + (m.maps.length > 1 ? 'level ' + l.number : 'the level'), 'The player is drawn ' + (n === 2 ? 'twice' : n + ' times') + ' in this level, and all of them move at once when you press a key. If you want only one, change the others to floor.', { related: [{ line: rows[0], text: 'the first one' }], test: 'players' });
		}
	}
	const closedRow = (m, row) => [...row].every(ch => { const g = m.glyph(ch); return g && m.wallByName && g.objs.includes(m.wallByName); });
	const closed = (m, l, side) => closedRow(m, l.rows[side === 'top' ? 0 : l.rows.length - 1]);

	// Rules that are switched off by being a note.
	function offFindings(m, book, S, rules) {
		const from = m.sectionLine.rules, next = m.sections.find(s => s.line > from);
		if (!from) return;
		const end = next ? next.line : m.raw.length;
		const pushes = rules.some(r => { const p = pushPair(m, r, true); return p && r.gives && [...r.gives].some(o => !m.players.has(o)); });
		const need = m.wins.filter(w => w.b).flatMap(w => [w.a, w.b]).flatMap(n => (m.meaning(n) || { objs: [] }).objs).filter(o => !m.players.has(o) && !m.moves.has(o) && !m.madeByRules.has(o));
		const goalMoves = m.wins.filter(w => w.b).every(w => [w.a, w.b].some(n => (m.meaning(n) || { objs: [] }).objs.some(o => m.moves.has(o))));
		for (let n = from + 1; n < end; n++) {
			const t = m.raw[n - 1];
			if (m.lines[n - 1].trim() || !/\[.*\].*->|->.*\]/.test(t)) continue;
			const uncovered = !goalMoves && need.length && /[<>]/.test(t);
			if (uncovered && !/SWITCH/i.test(m.raw[n - 2] || '')) S('rule-off', n, !pushes ? 0.93 : 0.4, 'This rule is switched off', 'This rule is written as a note, ' + (/^\s*\/\//.test(t) ? 'because the line starts with //' : 'because it is inside ( )') + ', so the game ignores it. ' + 'That is why ' + need[0].name + ' can\'t be moved. ' + (/^\s*\/\//.test(t) ? 'Delete the // to switch it on.' : 'Take away the round brackets to switch it on.'), { after: t.replace(/^(\s*)\/\/\s*/, '$1').replace(/^(\s*)\(\s*(.*\S)\s*\)\s*$/, '$1$2') });
		}
		if (!goalMoves && need.length && !book.notes.some(x => /rule-off|arrow|no-arrow|win-wrong|never-moving|rule-order|thing-gone|wrong-object/.test(x.kind) && x.confidence > 0.6)) {
			const thing = need.find(o => /crate|box|block|gem|ball|boulder/.test(o.key)) || need.find(o => !/target|goal|exit|flag|spot|hole/.test(o.key));
			const placeholder = /write your/i.test(m.raw.slice(from - 1, end).join('\n'));
			const w = m.wins.find(q => q.b && [q.a, q.b].every(n => (m.meaning(n) || { objs: [] }).objs.every(o => !m.moves.has(o))));
			if (thing && w && !rules.some(r => r.line && r.gives && r.gives.size && [...r.gives].includes(thing))) S('no-push-rule', rules.length ? rules[0].line : from, placeholder ? 0.3 : 0.86, 'No rule moves ' + thing.name, 'To win, ' + book.quote(w.line) + ' has to come true, but no rule ever moves ' + thing.name + ', so it stays where it is. Add this rule:  [ > Player | ' + thing.name + ' ] -> [ > Player | > ' + thing.name + ' ]', { after: (rules.length ? m.raw[rules[0].line - 1] + '\n' : m.raw[from - 1] + '\n') + '[ > Player | ' + thing.name + ' ] -> [ > Player | > ' + thing.name + ' ]' });
		}
	}

	// --------------------------------------------- what the maker says they want

	// People write next to a rule what it is for. Where the note and the rule
	// disagree, the note is usually what they meant.

	// The comments, line by line; the ones above a rule, and beside it, are its own.
	function readNotes(m) {
		if (m.notesAt) return;
		const kept = stripComments({ raw: m.raw, commentStyle: m.commentStyle, comments: [] }, () => { });
		const at = m.notesAt = m.raw.map((t, i) => {
			const k = kept[i] || '';
			if (k === t) return '';
			let out = '', p = 0;
			for (const ch of t) { if (p < k.length && k[p] === ch) p++; else out += ch; }
			return out.replace(/^\s*\/\/+/, '').replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
		});
		const bare = i => !(kept[i] || '').trim() || /^\s*=+\s*$/.test(kept[i]);
		m.noteFor = line => {
			const own = at[line - 1] || '', above = [];
			let i = line - 2, gap = 0;
			while (i >= 0 && bare(i) && !/^\s*=+\s*$/.test(m.raw[i])) {
				if (at[i]) { above.unshift(at[i]); gap = 0; } else if (!m.raw[i].trim()) { if (above.length || ++gap > 1) break; } else if (++gap > 2) break;
				i--;
			}
			return [above.join(' '), own].filter(Boolean).join(' . ');
		};
		m.levelTalk = m.levels.filter(l => l.kind === 'message').map(l => ({ line: l.line, text: (m.raw[l.line - 1] || '').replace(/^\s*message\s*/i, '') }));
		const first = m.sectionLine.objects || m.raw.length;
		m.headTalk = [m.prelude.title || '', ...at.slice(0, first)].flat().filter(x => typeof x === 'string' && x).join(' . ');
	}
	// a name the way people write it in a sentence: LockedDoor, "locked doors"
	const ODD = { mouse: 'mouse|mice', man: 'man|men', child: 'child|children', person: 'person|people', goose: 'goose|geese', foot: 'foot|feet', fairy: 'fairy|fairies' };
	function spoken(name) {
		const words = String(name).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\-]+/g, ' ').replace(/\d+/g, ' ').trim().toLowerCase().split(/\s+/).filter(Boolean);
		if (!words.length || words.join('').length < 2) return null;
		const last = words.pop();
		if (ODD[last]) return words.map(esc).concat('(?:' + ODD[last] + ')').join('[\\s-]*');
		const end = esc(last.replace(/(y|ies)$/, '')) + (/y$|ies$/.test(last) ? '(?:y|ies|ys)' : /f$/.test(last) ? '' : '(?:s|es)?');
		return words.map(esc).concat(/f$/.test(last) ? '(?:' + esc(last) + 's?|' + esc(last.slice(0, -1)) + 'ves)' : /s$/.test(last) && last.length > 3 ? esc(last.slice(0, -1)) + '(?:s|es)?' : end).join('[\\s-]*');
	}
	const saysName = (text, name) => { const s = spoken(name); return !!s && new RegExp('(?<![a-z])' + s + '(?![a-z])', 'i').test(text); };
	const NUMBERS = { one: 1, two: 2, both: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
	const SAYS = {
		restart: /\b(back (to|at) (the )?(very )?(start|beginning)|(start|begin)(s|ing)? (all )?(over|again|from the (start|beginning))|(level|room|game) (starts?|begins?|restarts?|resets?|goes back)|(re)?starts? (the|this) (level|room) (again|over)?|restarts?|resets? the (level|room)|try (it |the level )?again|goes back to how it was)\b/,
		blocked: /\b(can'?t|cannot|can not|not allowed|don'?t let|won'?t let|isn'?t allowed|no way through|stops? (me|you|the player)|blocks? (me|you|the player)|bump(s)? into|too heavy|stay(s)? (put|where))\b/,
		on: /\b(keeps? (on )?(\w+ing)|carr(y|ies) on|until (it|they|he|she|you|i|something|there)\b|all the way|(by|on) (itself|themselves|its own|their own|it'?s own|my own|your own)|without (me|you|the player|anyone|waiting)|slides? (on|until|along)|non-?stop|in one go)\b/,
		once: /\b(one|a single) (square|step|space|tile|cell|place|spot) (at a time|per|each|every|for every|when)\b/,
		fall: /\b(falls?|falling|fell|drops? (down|to)?|dropping|sinks? down|gravity|tumbles?|comes? down)\b/,
		rise: /\b(rises?|floats? up|flies up|goes up|up to the (top|ceiling)|upwards?)\b/,
		sideways: /\b(sideways|side to side|left (or|and|&) right|right (or|and|&) left|left\/right|not up (or|and) down|only .{0,12}horizontal(ly)?)\b/,
		updown: /\b(up (or|and|&) down|up\/down|only .{0,12}vertical(ly)?|not (left|sideways))\b/,
		anyway: /\b((all|any|every|each) (four |4 )?(direction|way|side)s?|from any(where)?( side)?|whichever way)\b/,
		push: /\b(push(es|ing|ed)?|shov(e|es|ing|ed)|roll(s|ing)?|nudg(e|es|ing)|kick(s|ing)?|knock(s|ing)?)\b/,
		pull: /\b(pull(s|ing|ed)?|drag(s|ging|ged)?|tow(s|ing|ed)?|follow(s|ing)?( (me|you|behind|along))?|comes? (along|with)|behind (me|you))\b/,
		swap: /\b(swap(s|ping|ped)?|(change|trade|switch)(s|es)? places|squeeze past|past each other)\b/,
		walkin: /\b(walk(s|ing|ed)? (in)?to|walk(s|ing)? against|bump(s|ing|ed)?|run(s|ning)? into|push(es|ing)? (against|into)|step(s|ping)? (on|in)to|touch(es|ing)?|by walking|when (i|you|the player) (move|walk|step|push)s?)\b/,
		button: /(\bpress(es|ing)? (the )?(x|space|action|button|key)\b|\b(action|x|space) ?(key|button|bar)\b|\b(hit|hits|tap|with|use) (the )?space\b|\bspace ?bar\b|\bhit(ting)? x\b|\bwith x\b|\bx (is|to|does|makes|for)\b|\bpress x\b|\bwhen (i|you) press\b)/,
		cond: /\b(only (if|when|with|while|works?|opens?)|but only|unless|as long|needs? (a|the|to)|must (have|be|hold)|have to have|carry(ing)?|holding|if (i|you|he|she|it|they|the player)('ve|'m| have| has| am| is| are| got|'re)|(have|has|have got|has got|with) (the|a|my|your))\b/,
		spent: /\b((one|1) \w+ ?[=,:] ?(one|1) \w+|used up|uses? (it|the \w+) up|only (opens?|works?|lasts?|good for) (once|one)|(works|opens) (once|one)|one (door|gate|lock|use|go|time) (each|only|per)|per (door|key|lock)|any ?more|no longer|(has|have|had|have got|has got) ?n[o']t( got)?|snaps?|loses? (it|the|my|your)|gives? (it|the \w+) (up|away|to)|hands? (it|over|the)|drops? (it|the)|needs? another|gone (now|after)|empty ?-?handed|is spent|costs?)\b/,
		away: /\b(gone|go away|goes away|disappears?|vanish(es)?|(is|are|gets?|get) (eaten|taken|collected|picked up|removed|destroyed|broken|smashed|crushed|burned|burnt|killed|cleared|used up|swept|squashed|popped)|eats?|collects?|picks? (it|them|up|the)|remov(e|es|ing)|destroys?|breaks?|smash(es)?|crush(es)?|melts?|burns? (up|away|down|the|it)|dies|die|kills?|explodes?|pops?|cleans?|clears?|sweeps?|takes?|falls? in|sinks?|fills?|filled)\b/,
		lost: /\b(dies?|dead|killed?|kills?|caught|catch(es)?|lose|loses|lost|disappear(s)?|eaten|eats? (me|you|the player)|drown(s|ed)?|vanish(es)?|gone|get(s)? (me|you)|game over|press r)\b/,
		become: /\b(turns? (in)?to|becomes?|chang(e|es|ing) (in)?to|makes?|leaves?|left (there|behind)|instead|replaced|there('s| is| are)( now)?|now (a|there)|grows?|hatch(es)?|appears?|puts? (a|down)|builds?|comes? out|get(s)? a|lights? up|opens?|is (now )?an?)\b/,
		stays: /\b((it|which|that|they) (also )?stays?|stays? (there|behind|where it)|still there|remains?|doesn'?t (go away|disappear|break|vanish|move)|not (be )?(removed|destroyed|used up)|keeps? (it|the|its)|is kept|over and over)\b/,
		many: /\b(however many|no matter how many|as many as|the whole (row|line|lot|stack|train|chain)|(any|every) number|(a|the) (row|line|chain|train|stack) of|all (get |be )?push(ed)?|all of them|several|more than one|lots (of|at)|a whole)\b/,
		seen: /\b((can'?t|cannot|not|doesn'?t|don'?t|won'?t) (see|shoot|go|get|pass|reach|look|shine|fire|come|spot|zap|fly|hit)[^.]{0,25}(through|past|behind)|block(s|ed|ing)? (the|its|his|her|their|my)? ?(view|sight|line|light|beam|way|shot|laser|arrow|ray)|(hides?|safe|hiding) behind|stopped by)\b/,
		everywhere: /\b((all|every|each) (of )?(the )?\w+( \w+)? ?(in the (level|room|world|house)|everywhere|at once|at the same time|together)|anywhere|everywhere|wherever|far away|the other side|across the (room|level)|no matter where|from a distance)\b/,
		random: /\b(random(ly)?|wander(s|ing)?|by chance|unpredictabl[ey]|you never know)\b/,
	};

	// "Only sideways" sets a limit. "When you go left, so do they" gives an example, and says nothing against going right.
	const LIMIT = /\b(only|just|never|always|except|nothing else|no other|not|cannot|can not|\w+n'?t|won'?t|strictly|must)\b/i;
	const WAYS = '(up|down|left|right|north|south|east|west|sideways)(wards?)?\\b(?! (the|a|your) (stairs|ladder))';
	const OWNWAY = new RegExp('\\b(you|i|we|player|he|she|they)( can| could| will| want to| try to)? (go|goes|walk|walks|move|moves|step|steps|press|presses|push|pushes|head|heads|run|runs)\\b[^.!?,;]{0,25}\\b' + WAYS, 'i');
	const PUSHED = new RegExp('\\b(push|shove|nudge|kick|press|hit|walk|step)\\b[^.!?,;]{0,25}\\b' + WAYS, 'i');
	const isExample = (t, pushed) => (OWNWAY.test(t) || pushed && PUSHED.test(t)) && !LIMIT.test(t);

	function intentFindings(m, book) {
		readNotes(m);
		const S = (kind, line, conf, title, text, more) => book.add('silent', kind, line, conf, title, text, Object.assign({ intent: true }, more));
		const rules = rules2(m), raw = n => m.raw[n - 1];
		const edited = (r, change) => { const c = copyRule(r); change(c); const tail = (raw(r.line).match(/\s*(\/\/.*|\([^()]*\))\s*$/) || [''])[0]; return { after: raw(r.line).match(/^\s*/)[0] + ruleText(c) + (/->/.test(tail) ? '' : tail) }; };
		const things = [...m.objectMap.values()].filter(o => !o.phantom && !m.floor.has(o));
		const names = [...things.map(o => o.name), ...[...m.legendMap.values()].filter(e => e.key.length > 1 && !e.alias).map(e => e.shown)];
		const objsOf = n => (m.meaning(n) || { objs: [] }).objs;
		const onlyBetween = (r, w) => r.prefix.filter(p => p !== 'late' && p !== 'rigid' && p !== 'random').join() === w;
		const talk = [m.headTalk, ...m.levelTalk.map(l => l.text)].join(' . ').toLowerCase();
		const allNotes = m.notesAt.join(' ').toLowerCase();
		const quoteNote = t => { const c = t.split(/(?<=[.!?;])\s+| \. /).map(x => x.trim()).filter(Boolean); return c; };
		// the few words of a note that matter, to show we read it
		const said = (t, re) => { const c = quoteNote(t).find(x => re.test(x.toLowerCase())) || t; const w = c.replace(/^[\s.\d]+/, '').split(/\s+/); if (w.length <= 14) return '"' + c.replace(/^[\s.\d]+|[\s.]+$/g, '') + '"'; const i = Math.max(0, c.toLowerCase().search(re)), k = c.slice(0, i).split(/\s+/).length - 1, a = Math.max(0, Math.min(k - 4, w.length - 12)); return '"' + (a ? '...' : '') + w.slice(a, a + 12).join(' ').replace(/[\s.,]+$/, '') + '..."'; };

		// variants of the player: one with the key, one without
		const variants = (() => { const g = m.meaning('player'); return g && g.op !== 'and' && g.objs.length > 1 ? g.objs : []; })();
		const plain = variants.find(v => !variants.some(o => o !== v && v.key.length > o.key.length && v.key.includes(o.key)) && m.drawnAnywhere.has(v)) || variants.find(v => m.drawnAnywhere.has(v));

		let shared = null;
		rules.forEach((r, n) => {
			let note = m.noteFor(r.line);
			const own = !!note;
			if (!note && shared && rules[n - 1] && r.line - rules[n - 1].line === 1) note = shared; else shared = note;
			if (!note) return;
			const t = note.toLowerCase(), alone = !(rules[n + 1] && rules[n + 1].line === r.line + 1 && !m.noteFor(rules[n + 1].line)) && own;
			const k = alone ? 1 : 0.72;   // a note over several rules says less about each
			const cells = [];
			for (const side of ['lhs', 'rhs']) r[side].forEach((row, g) => row.forEach((cell, c) => cell.forEach((x, i) => { if (x.name !== '...') cells.push({ side, g, c, i, x, objs: objsOf(x.name) }); })));
			const L = cells.filter(q => q.side === 'lhs' && q.x.dir !== 'no'), R = cells.filter(q => q.side === 'rhs' && q.x.dir !== 'no');
			const twin = q => (q.side === 'lhs' ? R : L).find(z => z.g === q.g && z.c === q.c && m.low(z.x.name) === m.low(q.x.name));
			const elsewhere = q => (q.side === 'lhs' ? R : L).some(z => z.objs.some(o => q.objs.includes(o)));
			const isMe = q => isPlayerName(m, q.x.name);
			const me = L.find(isMe), others = L.filter(q => !isMe(q));
			const cmds = r.commands.map(c => c[0]), has = c => cmds.includes(c);
			const inRule = o => cells.some(q => q.objs.includes(o));
			const named = things.filter(o => saysName(t, o.name));
			const moves = cells.filter(q => q.x.dir && !['no', 'stationary'].includes(q.x.dir));
			const row = r.lhs.length === 1 ? r.lhs[0] : null, far = r.lhs.some(z => z.some(c => c.some(x => x.name === '...')));
			const swapCommand = (a, b) => ({ after: raw(r.line).replace(new RegExp('\\b' + a + '\\b(?!.*\\b' + a + '\\b)', 'i'), b) });

			// ---- commands
			if (has('cancel') && SAYS.restart.test(t)) S('command-wrong', r.line, 0.93, '"cancel" only stops the move', 'Your note says ' + said(note, SAYS.restart) + '. But cancel just takes back this one step, so it works like a wall. To begin the level again, write restart.', swapCommand('cancel', 'restart'));
			else if (has('restart') && !SAYS.restart.test(t) && SAYS.blocked.test(t) && !SAYS.lost.test(t)) S('command-wrong', r.line, 0.88, '"restart" begins the whole level again', 'Your note says ' + said(note, SAYS.blocked) + '. But restart puts everything back to the start of the level. To only stop the step, write cancel.', swapCommand('restart', 'cancel'));
			else if (has('win') && SAYS.restart.test(t)) S('command-wrong', r.line, 0.9, 'This rule wins the level', 'Your note says ' + said(note, SAYS.restart) + ', but the rule ends with win. Write restart there.', swapCommand('win', 'restart'));
			else if ((has('restart') || has('cancel')) && /\b(you('ve)? w[io]n|next level|level (is )?(done|finished|complete)|w[io]ns? the level)\b/.test(t)) { const c = has('restart') ? 'restart' : 'cancel'; S('command-wrong', r.line, 0.88, '"' + c + '" doesn\'t win the level', 'Your note says ' + said(note, /w[io]n|next level|done|finish|complete/) + ', but the rule ends with ' + c + '. Write win there.', swapCommand(c, 'win')); }
			else if (!cmds.length && own && SAYS.restart.test(t) && !rules.some(q => q.commands.some(c => c[0] === 'restart')) && !/press|\br\b/.test(t)) S('command-missing', r.line, 0.82 * k, 'Nothing starts the level again', 'Your note says ' + said(note, SAYS.restart) + ', but this rule doesn\'t do that. Put the word restart at the end of it.', { after: raw(r.line).replace(/\s*(\/\/.*)?$/, x => ' restart' + x) });
			const allWay = r.lhs.length === 1 && r.lhs[0].length === 2 && r.lhs[0][0].some(x => x.dir === '>' && ((r.rhs[0] || [])[1] || []).some(y => y.dir === '>' && m.low(y.name) === m.low(x.name)));
			// one note over two rules, the push and what comes after it: it is the second that goes on
			const next = q => q && Math.abs(q.line - r.line) === 1 && !q.lhs.flat(2).some(x => isPlayerName(m, x.name));
			if (!has('again') && !allWay && !(me && !alone && (next(rules[n + 1]) && !m.noteFor(rules[n + 1].line) || next(rules[n - 1]) && !own)) && !/\b(i|you) (can )?(just )?keeps? (on )?(walking|going|moving|running)\b/.test(t) && !has('restart') && R.some(q => q.x.dir && !['no', 'stationary'].includes(q.x.dir) || !twin(q)) && SAYS.on.test(t) && !(/\b(each|every|per) (step|move|turn|time|key)\b|\bone (step|square|space) (each|every|per|at a time)\b/.test(t) && !/\bkeeps? (on )?(fall|slid|go|roll)ing\b.*\buntil\b/.test(t)) && !(moves.some(q => q.side === 'lhs') && !SAYS.fall.test(t) && !/slid|fl(y|ies)|roll|keeps? (on )?(mov|go|roll|slid|fly|fall|grow|spread|walk|runn)/.test(t)) && !rules.some(q => q.commands.some(c => c[0] === 'again') && !(/\bkeeps? (on )?fall/.test(t) && q.lhs.flat(2).some(y => isPlayerName(m, y.name) && y.dir && y.dir !== 'no'))) && !Object.keys(m.prelude).includes('realtime_interval'))
				S('again-missing', r.line, 0.86 * k, 'This happens only once for each key press', 'Your note says ' + said(note, SAYS.on) + '. A rule runs once per key press, so it goes one step and waits for the next key. Put the word again at the end, and the game carries on by itself.', { after: raw(r.line).replace(/\s*(\/\/.*)?$/, x => ' again' + x) });
			else if (has('again') && SAYS.once.test(t) && !SAYS.on.test(t)) S('again-extra', r.line, 0.8 * k, '"again" makes it keep going', 'Your note says ' + said(note, SAYS.once) + '. The word again at the end makes the rule go on by itself without a key press. Take it out.', { after: raw(r.line).replace(/\s*\bagain\b/i, '') });

			// ---- which way
			const onlyOne = ['up', 'down', 'left', 'right'].filter(d => new RegExp('\\b' + d + '(wards?)?\\b').test(t));
			const dirWords = [...r.prefix, ...moves.map(q => q.x.dir)].filter(d => ['up', 'down', 'left', 'right', 'horizontal', 'vertical'].includes(d));
			const want = SAYS.fall.test(t) ? 'down' : SAYS.rise.test(t) && !SAYS.push.test(t) ? 'up' : onlyOne.length === 1 && !/right (away|after|before|now|next|on|in|at|there|behind)|turn(s)? up|pick(s|ing|ed)? \w* ?up|used? up|up to|left (over|behind|there|in|to)|(is|are|be) left|the right|step(s)? up|locked? up|end(s)? up|open(s)? up|down there|no \w+ left|closes? up|fill(s|ed)? up|light(s)? up|blow(s)? up|clean(s)? up|break(s)? down|slow(s)? down|shut(s)? down|put(s)? down/.test(t) ? onlyOne[0] : null;
			if (want && !me && L.length && !/walk|climb/.test(t) && !isExample(t, !SAYS.fall.test(t) && !SAYS.rise.test(t))) {
				const aim = R.filter(q => q.x.dir && q.x.dir !== 'stationary');
				const real = (() => { // which way things go, whatever the arrows look like
					const pre = r.prefix.find(p => ['up', 'down', 'left', 'right'].includes(p));
					const TURN = { up: ['up', 'down', 'left', 'right'], down: ['down', 'up', 'right', 'left'], left: ['left', 'right', 'down', 'up'], right: ['right', 'left', 'up', 'down'] };
					return aim.map(q => ['up', 'down', 'left', 'right'].includes(q.x.dir) ? q.x.dir : pre && ARROWS.includes(q.x.dir) ? TURN[pre][['>', '<', '^', 'v'].indexOf(q.x.dir)] : null);
				})();
				const pre = r.prefix.find(p => ['up', 'down', 'left', 'right', 'horizontal', 'vertical'].includes(p));
				if (aim.length && real.some(d => d !== want)) {
					const q = aim[real.findIndex(d => d !== want)], wrong = real.find(d => d && d !== want);
					S('direction-wrong', r.line, 0.93, q.x.name + ' doesn\'t go ' + want, 'Your note says ' + said(note, SAYS[want === 'down' ? 'fall' : 'rise'].test(t) ? SAYS[want === 'down' ? 'fall' : 'rise'] : new RegExp('\\b' + want)) + '. ' + (ARROWS.includes(q.x.dir) ? 'The arrows < > ^ v don\'t mean left, right, up and down on the screen; they turn with the direction the rule is looking in' + (wrong ? ', so here ' + q.x.dir + ' means ' + wrong : '') + '. Write the word ' + want + ' in front of ' + q.x.name + ' instead.' : 'But the rule sends it ' + q.x.dir + '. Write ' + want + ' in front of ' + q.x.name + '.'),
						edited(r, c => { c.rhs[q.g][q.c][q.i].dir = want; if (row && row.length > 1 && pre !== want) { c.prefix = c.prefix.filter(p => p !== pre); c.prefix.push(want); } }));
				} else if (!aim.length && row && row.length === 2 && pre !== want && (pre || SAYS.fall.test(t)) && !dirWords.includes(want) && R.some(q => { const z = L.find(y => m.low(y.x.name) === m.low(q.x.name)); return z && z.c !== q.c; }))
					S('direction-wrong', r.line, 0.86, 'This rule works in ' + (pre ? 'the wrong direction' : 'every direction'), 'Your note is about going ' + want + '. ' + (pre ? 'The word ' + pre + ' in front makes the rule look ' + pre + '.' : 'Without a direction in front, a rule works up, down, left and right.') + ' Put ' + want + ' in front of the rule.', edited(r, c => { c.prefix = c.prefix.filter(p => p !== pre); c.prefix.push(want); }));
			}
			if (me && moves.length) {
				const pre = r.prefix.find(p => ['up', 'down', 'left', 'right', 'horizontal', 'vertical'].includes(p));
				const need = SAYS.sideways.test(t) && !/not (sideways|left)/.test(t) ? 'horizontal' : SAYS.updown.test(t) && !/not up/.test(t) ? 'vertical' : null;
				if (need && pre !== need && !dirWords.length && !SAYS.anyway.test(t) && (pre ? !isExample(t) : LIMIT.test(t))) S('direction-wrong', r.line, 0.88 * k, pre ? 'This rule works in the wrong direction' : 'This rule works in every direction', 'Your note says ' + said(note, need === 'horizontal' ? SAYS.sideways : SAYS.updown) + '. ' + (pre ? 'The word ' + pre + ' in front does something else.' : 'Without a direction in front, a rule works all four ways.') + ' Put the word ' + need + ' in front of it.', edited(r, c => { c.prefix = c.prefix.filter(p => p !== pre); c.prefix.push(need); }));
				if (pre && SAYS.anyway.test(t)) S('one-direction', r.line, 0.9 * k, 'This rule only works ' + ({ horizontal: 'left and right', vertical: 'up and down' }[pre] || pre), 'Your note says ' + said(note, SAYS.anyway) + '. The word ' + pre + ' in front limits it. Take that word out and the rule works all four ways.', edited(r, c => { c.prefix = c.prefix.filter(p => p !== pre); }));
			}

			// ---- how it starts: a key, or walking
			if (me) {
				const press = L.find(q => isMe(q) && q.x.dir === 'action'), walk = L.find(q => isMe(q) && ARROWS.includes(q.x.dir));
				if (press && !SAYS.button.test(t) && !SAYS.button.test(talk) && SAYS.walkin.test(t)) S('action-word', r.line, 0.93, '"action" means the X key', 'Your note says ' + said(note, SAYS.walkin) + '. But "action ' + press.x.name + '" waits for the X key, so walking there does nothing. Write "> ' + press.x.name + '", which means the player is walking that way.',
					edited(r, c => { c.lhs[press.g][press.c][press.i].dir = '>'; c.rhs.flat(2).forEach(x => { if (x.dir === 'action') x.dir = '>'; }); }));
				if (walk && !press && SAYS.button.test(t) && (!SAYS.walkin.test(t) || SAYS.button.test(talk) && !/walk(s|ing)? (in)?to\b|bump|runn?(ing|s)? into/.test(t)) && !rules.some(q => q !== r && q.lhs.flat(2).some(x => x.dir === 'action'))) S('action-word', r.line, 0.88 * k, 'This rule doesn\'t wait for the X key', 'Your note says ' + said(note, SAYS.button) + '. But "' + walk.x.dir + ' ' + walk.x.name + '" means walking. For the X key write "action ' + walk.x.name + '".',
					edited(r, c => { for (const x of [...c.lhs, ...c.rhs].flat(2)) if (isPlayerName(m, x.name) && ARROWS.includes(x.dir)) x.dir = 'action'; }));
				if (!walk && !press && !me.x.dir && SAYS.button.test(t) && !/again|restart|undo/.test(t)) S('action-word', r.line, 0.86 * k, 'This rule doesn\'t wait for the X key', 'Your note says ' + said(note, SAYS.button) + '. But nothing in the rule asks for a key, so it happens by itself. Write "action ' + me.x.name + '" on the left side' + (r.late ? ', and take out the word late' : '') + '.',
					edited(r, c => { c.lhs[me.g][me.c][me.i].dir = 'action'; if (r.late) { c.late = false; c.prefix = c.prefix.filter(p => p !== 'late'); } }));
				// push, pull, swap
				const pal = walk && row && row.length === 2 && others.find(q => Math.abs(q.c - walk.c) === 1);
				if (pal && !far) {
					const ahead = (walk.x.dir === '>') === (pal.c > walk.c) && ['>', '<'].includes(walk.x.dir), p = R.find(q => isMe(q)), o = R.find(q => m.low(q.x.name) === m.low(pal.x.name));
					const moving = o && o.c === pal.c && ['>', '<'].includes(o.x.dir), swaps = o && p && o.c === walk.c && p.c === pal.c;
					const w = walk.x.name, z = pal.x.name;
					if (SAYS.swap.test(t) && !/n'?t swap|cannot swap|not swap/.test(t) && !swaps && !SAYS.push.test(t)) S('swapped', r.line, 0.9 * k, 'This rule doesn\'t make them swap places', 'Your note says ' + said(note, SAYS.swap) + '. For that, the right side needs the two names the other way round, without arrows.', edited(r, c => { c.rhs = [[0, 1].map(i => r.lhs[0][1 - i].map(x => ({ dir: '', name: x.name })))]; }));
					else if (SAYS.pull.test(t) && !SAYS.push.test(t) && ahead && (moving || !o) && !r.commands.some(c => c[0] === 'cancel')) S('push-not-pull', r.line, 0.92 * k, 'This rule pushes ' + z, 'Your note says ' + said(note, SAYS.pull) + '. The arrow > means ' + w + ' walks towards ' + z + '. To pull it, ' + w + ' has to walk away: use < in front of both.', edited(r, c => { const a = walk.c < pal.c ? '<' : '>'; c.lhs[0][walk.c][walk.i].dir = a; c.rhs = [r.lhs[0].map((cell, i) => cell.map(x => ({ dir: i === walk.c || i === pal.c ? a : '', name: x.name })))]; }));
					else if (SAYS.push.test(t) && !SAYS.pull.test(t) && !ahead && moving) S('pull-not-push', r.line, 0.92 * k, 'This rule pulls ' + z, 'Your note says ' + said(note, SAYS.push) + '. The arrow ' + walk.x.dir + ' means ' + w + ' walks away from ' + z + ', so ' + z + ' is dragged along. To push it, use ' + (walk.c < pal.c ? '>' : '<') + ' in front of both.', edited(r, c => { const a = walk.c < pal.c ? '>' : '<'; for (const x of [...c.lhs, ...c.rhs].flat(2)) if (['<', '>'].includes(x.dir)) x.dir = a; }));
				}
			}

			// ---- only when ...
			if (variants.length && own) {
				const loose = L.find(q => isMe(q) && q.objs.length === variants.length && variants.length > 1), mine = R.find(isMe);
				const other = variants.filter(v => v !== plain), carry = other.find(v => things.some(o => !variants.includes(o) && v.key.includes(o.key) && saysName(t, o.name))) || other.find(v => saysName(t, v.name)) || (other.length === 1 ? other[0] : null);
				if (loose && carry && SAYS.cond.test(t) && !/without|not (carry|hold)|both|either/.test(t)) S('condition-missing', r.line, 0.93, 'This rule works for every ' + loose.x.name, 'Your note says ' + said(note, SAYS.cond) + '. But ' + loose.x.name + ' means ' + list(variants.map(v => v.name), 'or') + ', so the rule never checks. Write ' + carry.name + ' instead of ' + loose.x.name + '.', edited(r, c => { for (const x of [...c.lhs, ...c.rhs].flat(2)) if (m.low(x.name) === m.low(loose.x.name)) x.name = carry.name; }));
				const held = L.find(q => q.objs.length === 1 && variants.includes(q.objs[0]) && q.objs[0] !== plain);
				if (held && plain && mine && mine.objs[0] === held.objs[0] && SAYS.spent.test(t) && !SAYS.stays.test(t)) S('variant-kept', r.line, 0.93, held.x.name + ' stays ' + held.x.name, 'Your note says ' + said(note, SAYS.spent) + '. But the right side still says ' + mine.x.name + ', so nothing is used up and it works again and again. Write ' + plain.name + ' on the right side.', edited(r, c => { c.rhs[mine.g][mine.c][mine.i].name = plain.name; }));
				const bare = L.find(q => q.objs.length === 1 && q.objs[0] === plain);
				if (bare && mine && mine.objs[0] === plain && carry && /\b(pick|get|take|grab|now (i|you)|collect|put on|wear)/.test(t) && others.some(q => !elsewhere(q))) S('variant-kept', r.line, 0.88, plain.name + ' stays ' + plain.name, 'Your note says ' + said(note, /pick|get|take|grab|now|collect|put on|wear/) + '. But the right side still says ' + plain.name + ', so it is as if nothing was picked up. Write ' + carry.name + ' on the right side.', edited(r, c => { c.rhs[mine.g][mine.c][mine.i].name = carry.name; }));
			}
			const spentHere = SAYS.spent.test(t) || /\b(one|1) (key|coin|ticket|token|card|pass)[^.]{0,8}(one|1) \w+/.test(talk);
			if (spentHere && r.rhs.length && !SAYS.stays.test(t)) {
				const mark = L.find(q => !isMe(q) && q.objs.length && twin(q) && L.some(z => isMe(z) && z.g === q.g && z.c === q.c) && q.objs.every(o => ![...m.players].some(p => p.layer === o.layer))), lost = L.find(q => !isMe(q) && !elsewhere(q));
				if (mark && lost && rules.some(q => q !== r && q.rhs.flat(2).some(x => m.low(x.name) === m.low(mark.x.name)))) { const z = twin(mark); S('variant-kept', r.line, 0.93, mark.x.name + ' is never used up', 'You write ' + said(SAYS.spent.test(t) ? note : m.levelTalk.map(l => l.text).find(x => /\b(one|1)\b/i.test(x)) || note, /used up|(one|1)\b|any ?more|no longer|snap|lose|give|hand|drop|another|gone|spent|cost/) + '. But ' + mark.x.name + ' is on the right side too, and whatever is on the right side stays. Take it out there.', edited(r, c => { c.rhs[z.g][z.c].splice(z.i, 1); })); }
			}
			if (own && /\b(only (if|when|while)|but only|unless|as long as)\b/.test(t) && !book.notes.some(q => q.line === r.line && q.intent && q.confidence > 0.7)) {
				const part = t.slice(t.search(/\b(only (if|when|while)|but only|unless|as long as)\b/)).split(/[.;!]/)[0];
				const lost = things.find(o => saysName(part, o.name) && !m.players.has(o) && !inRule(o) && !cells.some(q => q.objs.some(z => z.key.includes(o.key) || o.key.includes(z.key))) && (m.drawnAnywhere.has(o) || m.madeByRules.has(o)) && !things.some(z => z !== o && inRule(z) && saysName(part, z.name) && z.key.includes(o.key)));
				// another rule looks at it, and puts back what this one changes
				const undone = lost && rules.some(q => q !== r && q.lhs.flat(2).some(x => objsOf(x.name).includes(lost)) && (r.lhs.flat(2).some(x => x.dir !== 'no' && !isPlayerName(m, x.name) && q.rhs.flat(2).some(y => y.dir !== 'no' && m.low(y.name) === m.low(x.name)) && !q.lhs.flat(2).some(y => m.low(y.name) === m.low(x.name))) || r.rhs.flat(2).some(x => x.dir !== 'no' && !isPlayerName(m, x.name) && q.lhs.flat(2).some(y => m.low(y.name) === m.low(x.name)) && !q.rhs.flat(2).some(y => m.low(y.name) === m.low(x.name)))));
				if (lost && !undone) S('condition-missing', r.line, 0.8, 'This rule never checks for ' + lost.name, 'Your note says ' + said(note, /only|unless|as long as/) + '. But ' + lost.name + ' isn\'t in the rule, so it happens every time. ' + (/unless|\bno\b|without|isn'?t|not /.test(part) ? 'Add  no ' + lost.name + '  on the left side, in the square where it matters.' : 'Add ' + lost.name + ' on the left side and on the right.'));
			}

			// ---- what is left afterwards
			if (r.rhs.length && !has('cancel') && !has('restart')) {
				// something the note says should be there, that nothing ever makes
				const promised = named.find(o => !inRule(o) && !m.players.has(o) && !m.drawnAnywhere.has(o) && !m.madeByRules.has(o));
				if (promised && SAYS.become.test(t)) {
					const spot = L.find(q => !isMe(q) && (m.low(q.x.name), SAYS.away.test(t) || true) && R.some(z => z.g === q.g && z.c === q.c)) || L.find(q => !isMe(q)), left = spot && (r.rhs[spot.g] || [])[spot.c];
					const stay = left ? left.filter(x => isPlayerName(m, x.name)) : [];
					if (spot) S('thing-not-made', r.line, 0.92, 'Nothing ever makes ' + promised.name, 'Your note says ' + said(note, new RegExp(spoken(promised.name), 'i')) + '. But ' + promised.name + ' isn\'t in this rule or in any other, so it never appears. Write ' + promised.name + ' on the right side, in place of ' + (left && left.length ? list(left.filter(x => !stay.includes(x)).map(x => x.name)) || 'nothing' : 'nothing') + '.', edited(r, c => { c.rhs[spot.g][spot.c] = [...stay, { dir: '', name: promised.name }]; }));
				}
				const parts = quoteNote(t.replace(/\b(and|so|then|but)\b/g, x => x));
				for (const q of others) {
					const tw = twin(q);
					if (!q.objs.length) continue;
					const mineSaid = parts.filter(z => saysName(z, q.x.name) || others.length === 1 && /\b(it|them|they)\b/.test(z));
					if (tw && !moves.some(z => z.side === 'rhs' && z.x === tw.x) && mineSaid.some(z => goesAway(z, q.x.name, others.length === 1 || new RegExp('^\\W*\\S*\\s*').test(''))) && !SAYS.stays.test(t) && !(promised && SAYS.become.test(t)))
						S('thing-left', r.line, 0.88 * k, q.x.name + ' is still there afterwards', 'Your note says ' + said(note, SAYS.away) + '. But ' + q.x.name + ' is on the right side too, and whatever is on the right side stays. Take ' + q.x.name + ' out of the right side.', edited(r, c => { c.rhs[tw.g][tw.c].splice(tw.i, 1); }));
					if (!tw && !elsewhere(q) && !r.lhs[q.g][q.c].some(x => x.dir === 'no') && !((r.rhs[q.g] || [])[q.c] || []).some(x => x.dir !== 'no' && !r.lhs[q.g][q.c].some(y => m.low(y.name) === m.low(x.name))) && parts.some(z => saysName(z, q.x.name) && new RegExp(spoken(q.x.name) + '(?:(?!\\b(?:i|you|me|player|gone|disappears?)\\b)[^,.;]){0,18}\\b(stays?|remains?|is still|isn\'?t (used|gone)|is kept|doesn\'?t (go|dis|break|vanish))', 'i').test(z))) S('thing-gone', r.line, 0.88 * k, q.x.name + ' disappears', 'Your note says ' + said(note, SAYS.stays) + '. But ' + q.x.name + ' is missing from the right side, and whatever is missing there is removed. Write it on the right side too.', edited(r, c => { if (c.rhs[q.g] && c.rhs[q.g][q.c]) c.rhs[q.g][q.c].push({ dir: '', name: q.x.name }); }));
				}
			}

			// ---- three dots look through walls
			if (far && SAYS.seen.test(t + ' . ' + talk) && !L.some(q => q.objs.includes(m.wallByName))) {
				const a = L[0], b = L[L.length - 1];
				S('sees-through', r.line, 0.93, 'The three dots go through walls', 'You write ' + said(SAYS.seen.test(t) ? note : [...m.levelTalk.map(l => l.text)].find(x => SAYS.seen.test(x.toLowerCase())) || note, SAYS.seen) + '. But ... means "any squares in between, whatever is on them", walls as well. So this happens straight through a wall. Let ' + a.x.name + ' send something out one square at a time instead, that stops where a wall is.', {});
			}
			// ---- a whole row
			if (SAYS.many.test(t) && !rules.some(q => q.lhs.length === 1 && q.lhs[0].length === 2 && q.lhs[0].every(c => c.length === 1) && m.low(q.lhs[0][0][0].name) === m.low(q.lhs[0][1][0].name) || q.lhs.flat(2).some(x => x.dir && x.dir !== 'no' && !isPlayerName(m, x.name) && objsOf(x.name).length > 1)) && me && moves.some(q => q.side === 'rhs' && !isMe(q))) {
				const x = others.filter(q => q.c === others[others.length - 1].c)[0].x.name, count = others.filter(q => m.low(q.x.name) === m.low(x)).length;
				const line = '[ > ' + x + ' | ' + x + ' ] -> [ > ' + x + ' | > ' + x + ' ]';
				S('chain-short', r.line, 0.93 * k, 'This only moves ' + (count > 1 ? 'exactly ' + Object.keys(NUMBERS).filter(w => w !== 'both')[count - 1] : 'one') + ' ' + x, 'Your note says ' + said(note, SAYS.many) + '. This rule moves ' + (count > 1 ? count + ' in a row and no more' : 'the first one only') + ', so a longer row is stuck. Let a moving ' + x + ' push the next one:  ' + line, { after: count > 1 ? line : raw(r.line) + '\n' + line });
			}
			// ---- somewhere else in the level
			if (row && row.length === 2 && !far && SAYS.everywhere.test(t) && !me && L.length === 2 && !moves.length) S('next-to', r.line, 0.75 * k, 'This only works when they touch', 'Your note says ' + said(note, SAYS.everywhere) + '. The | means "the square next door". For things anywhere in the level, give each its own brackets.', edited(r, c => { c.lhs = r.lhs[0].map(z => [z]); c.rhs = (r.rhs[0] || []).map(z => [z]); }));
			// ---- by chance
			if (SAYS.random.test(t) && !/random/i.test(r.text)) {
				const q = R.find(z => z.x.dir && z.x.dir !== 'stationary' && !isMe(z));
				if (q) S('random-missing', r.line, 0.85 * k, 'Nothing here is random', 'Your note says ' + said(note, SAYS.random) + '. But "' + q.x.dir + ' ' + q.x.name + '" goes the same way every time. Write "randomdir ' + q.x.name + '".', edited(r, c => { c.rhs[q.g][q.c][q.i].dir = 'randomdir'; }));
			}
			// a rule that is meant to take the player away
			if (SAYS.lost.test(t)) for (const q of book.notes) if (q.line === r.line && q.kind === 'player-gone') q.confidence *= 0.35;
		});

		function goesAway(z, name) {
			const s = spoken(name);
			if (!s) return false;
			const gone = '(gone|go(es)? away|disappears?|vanish(es)?|(is|are|gets?|get) (both )?(eaten|taken|collected|picked up|removed|destroyed|broken|smashed|crushed|burned|burnt|killed|cleared|used up|swept|squashed|popped|gone)|(breaks?|melts?|burns? (up|away|down)|dies|explodes?|pops?|sinks?)(?=\\s*([.,;:!?)]|$|(when|if|and|as|into|under|in|on|at|once|after|up|down|away|by|with|to|then|so)\\b)))';
			const take = '(eats?|collects?|picks?( up)?|pick(ing)? up|remov(e|es|ing)|destroys?|breaks?|smash(es)?|crush(es)?|melts?|burns?|kills?|pops?|clears?|sweeps?|takes?|grabs?)';
			return new RegExp('(?<![a-z])' + s + '(?![a-z])(?:(?!\\b(?:you|i|me|we|he|she|player)\\b)[^.;]){0,40}\\b' + gone + '\\b', 'i').test(z) && !/n'?t (be )?(gone|disappear|break|vanish|melt|burn|sink)|not (gone|removed|destroyed)/.test(z) || new RegExp('\\b' + take + '\\b( up)? (the|a|an|it|any|every|all|my|your|one|this|that|each)?( the)? ?' + s + '(?![a-z])', 'i').test(z);
		}

		// ---- switches at the top against the rules
		const pre = m.prelude, on = k => Object.prototype.hasOwnProperty.call(pre, k), lineOf = k => m.raw.findIndex(t => new RegExp('^\\s*' + k + '\\b', 'i').test(t)) + 1;
		const act = rules.find(r => r.lhs.flat(2).some(x => x.dir === 'action'));
		if (on('require_player_movement')) {
			const r = rules.find(q => q.lhs.flat(2).some(x => x.dir === 'action') && !q.rhs.flat(2).some(x => isPlayerName(m, x.name) && x.dir && !['no', 'stationary', 'action'].includes(x.dir)));
			if (r) S('switch-action', lineOf('require_player_movement'), 0.95, 'This line stops the X key from working', 'require_player_movement means: a turn only counts if the player moves. The rule on line ' + r.line + ' waits for the X key, and the player stands still then, so the game throws it away. Delete this line.', { edit: lines => lines.filter((t, i) => i !== lineOf('require_player_movement') - 1), related: [{ line: r.line, text: 'the rule that uses the X key' }] });
		}
		if (on('noaction') && act) S('switch-action', lineOf('noaction'), 0.95, 'This line switches the X key off', 'noaction turns off the X key, but the rule on line ' + act.line + ' waits for it ("action"), so it never happens. Delete this line.', { edit: lines => lines.filter((t, i) => i !== lineOf('noaction') - 1), related: [{ line: act.line, text: 'the rule that uses the X key' }] });
		if (on('norestart') && /\b(press|hit|use|push|tap)( the)? r\b|\br (to|for|key|if)\b/i.test(talk + allNotes)) S('switch-restart', lineOf('norestart'), 0.92, 'This line switches the R key off', 'You tell the player to press R to start again, but norestart turns that key off. Delete this line.', { edit: lines => lines.filter((t, i) => i !== lineOf('norestart') - 1) });
		if (on('noundo') && /\bundo\b|\bpress z\b|\bz (to|for|key)\b/i.test(m.levelTalk.map(l => l.text).join(' ') + allNotes)) S('switch-undo', lineOf('noundo'), 0.9, 'This line switches the Z key off', 'You talk about undoing a move, but noundo turns that off. Delete this line.', { edit: lines => lines.filter((t, i) => i !== lineOf('noundo') - 1) });
		const auto = m.notesAt.map((t, i) => [t, i + 1]).find(([t]) => /\b(by (itself|themselves)|on (its|their) own|all the time|even (if|when) (you|i|nobody|the player)[^.]{0,20}(still|nothing|wait|stand)|real ?-?time|without (pressing|a key)|every (half )?second)\b/i.test(t));
		if (auto && !on('realtime_interval')) { const r = rules.find(q => m.noteFor(q.line).includes(auto[0]) && !q.lhs.flat(2).some(x => isPlayerName(m, x.name)) && /every (half )?second|all the time|real ?-?time|even (if|when)/i.test(auto[0])); if (r) S('switch-realtime', r.line, 0.8, 'Nothing happens until a key is pressed', 'Your note says ' + said(auto[0], /itself|themselves|own|time|even|without|second/) + '. Normally the game only moves on when a key is pressed. Add a line at the top, under the title:  realtime_interval 0.5'); }

		// ---- letters
		const letters = [...m.legendMap.values()].filter(e => e.key.length === 1 && !e.alias);
		const usedLetters = new Set(m.maps.flatMap(l => l.rows.flatMap(row => [...m.low(row)])));
		for (const e of letters) {
			if (!usedLetters.has(e.key)) continue;
			readNotes(m);
			const note = m.noteFor(e.line), mine = objsOf(e.key);
			const twinE = letters.find(q => q !== e && usedLetters.has(q.key) && !q.op === !e.op && objsOf(q.key).length === mine.length && mine.every(o => objsOf(q.key).includes(o)));
			const also = note && things.find(o => !mine.includes(o) && saysName(note, o.name) && mine.some(x => new RegExp('(' + spoken(x.name) + '|player|me)[^,;]{0,40}\\b(on|and|in|over|with|inside|under)\\b[^,;]{0,16}' + spoken(o.name), 'i').test(note)) && !letters.some(q => q !== e && q.line - e.line === 1 && objsOf(q.key).includes(o) && !objsOf(q.key).some(x => mine.includes(x))));
			if (also && mine.length === 1) S('legend-half', e.line, twinE ? 0.95 : 0.82, 'The letter ' + e.shown + ' leaves out ' + also.name, 'Your note says ' + said(note, new RegExp(spoken(also.name), 'i')) + '. But ' + e.shown + ' is only ' + mine[0].name + ', so there is no ' + also.name + ' under it in the level. Write:  ' + e.shown + ' = ' + e.names[0] + ' and ' + also.name, { after: raw(e.line).replace(/(=\s*\S+)/, '$1 and ' + also.name) });
			else if (twinE && e.line > twinE.line) S('legend-half', e.line, 0.42, 'The letters ' + twinE.shown + ' and ' + e.shown + ' mean the same', 'Both are ' + list(mine.map(o => o.name)) + '. Should ' + e.shown + ' have something under it too, like  ' + e.shown + ' = ' + mine[0].name + ' and ' + ((things.find(o => goalish(m, o) && !mine.includes(o)) || { name: 'Target' }).name) + ' ?');
		}

		// ---- numbers in the messages, against the drawing that follows
		const floorColours = new Set([...m.floor].flatMap(o => o.colours || []).map(c => m.low(c)));
		m.levels.forEach((l, i) => {
			if (l.kind !== 'message') return;
			const text = (m.raw[l.line - 1] || '').replace(/^\s*message\s*/i, ''), next = m.levels.slice(i + 1).find(q => q.kind !== 'message');
			if (!next || next.kind !== 'map' || !next.count) return;
			const wants = [];
			for (const o of things) {
				if (m.madeByRules.has(o) || m.players.has(o)) continue;
				const s = spoken(o.name);
				const hit = s && text.match(new RegExp('\\b(' + Object.keys(NUMBERS).join('|') + '|[2-9])\\s+(?:\\w+\\s+)?' + s + '(?![a-z])', 'i'));
				if (hit) { const want = NUMBERS[hit[1].toLowerCase()] || +hit[1]; if (want > 1 || /\bonly one\b/i.test(text)) wants.push({ o, want, got: next.count(o.name), words: hit[0] }); }
			}
			if (/\b(at a time|more|left|per|each)\b/i.test(text)) return;
			for (const w of wants) if (w.want !== w.got && w.got > 0) {
				const others = m.maps.filter(q => q !== next).some(q => q.count(w.o.name) === w.want), letter = letters.find(e => !e.op && objsOf(e.key).length === 1 && objsOf(e.key)[0] === w.o);
				const legendSays = book.notes.some(q => q.kind === 'legend-half' && q.confidence > 0.8);
				S('level-count', next.line, (legendSays ? 0.6 : others ? 0.7 : 0.95), (m.maps.length > 1 ? 'Level ' + next.number : 'The level') + ' has ' + plural(w.got, w.o.name) + ', not ' + w.want, 'Your message says "' + w.words + '", but there ' + (w.got === 1 ? 'is' : 'are') + ' only '.replace('only ', w.got < w.want ? 'only ' : '') + w.got + ' in the drawing.' + (letter ? (w.got < w.want ? ' Put ' + (w.want - w.got === 1 ? 'one more ' : (w.want - w.got) + ' more of ') + letter.shown + ' in the level.' : ' Take ' + (w.got - w.want) + ' of the letter ' + letter.shown + ' out, or change the message.') : ''), { related: [{ line: l.line, text: 'the message' }] });
				for (const q of book.notes) if (/^(win-reversed|level-count)$/.test(q.kind) && !q.intentLevel && !/not \d+$/.test(q.title) && wants.some(z => z.want === w.want && z !== w || true) && w.got < w.want) q.confidence *= 0.8;
			}
		});

		// ---- win conditions
		for (const w of m.wins) {
			const note = m.noteFor(w.line), t = (note + ' . ' + talk).toLowerCase(), a = w.a, b = w.b;
			if (!m.meaning(a)) continue;
			const say = book.quote(w.line), sp = spoken(a);
			const gone = objsOf(a).every(o => m.removed.has(o));
			if (w.kind === 'no' && b && gone && m.wins.length === 1 && isPlayerName(m, b)) { S('win-wrong-word', w.line, 0.96, 'This is true almost all the time', say + ' only means that nobody is standing on a ' + a + ' right now, so you win at once. Your rules take ' + a + ' away, and you want them all gone. That is:  No ' + a, { after: raw(w.line).replace(/^(\s*no\s+\S+).*$/i, '$1') }); continue; }
			if (w.kind === 'some' && b && sp && m.maps.some(l => l.count(a) > 1) && m.maps.every(l => l.count(a) <= l.count(b) || l.count(b) > 1)) {
				const need = [a, b].find(n => !isPlayerName(m, n) && new RegExp('\\b(all|every|each|both|three|four|five|two)( of)?( the| my| your| those)?( \\w+)? ' + spoken(n) + '(?![a-z])', 'i').test(t));
				const crowd = isPlayerName(m, a) && m.maps.some(l => l.count(a) > 1) && /\b(every(one|body)|all (of )?(them|you|us)|both|together)\b/.test(t);
				const it = new RegExp('\\b(some|any|one|a single|at least one)( of)?( the)? ' + sp, 'i').test(t);
				if ((need && !isPlayerName(m, a) || crowd) && !it) { const first = m.maps.some(l => l.count(a) > l.count(b)) ? b : m.maps.some(l => l.count(b) > l.count(a)) ? a : need || a, second = first === a ? b : a; S('win-wrong-word', w.line, 0.92, '"Some" means one is enough', 'You talk about all of them, but ' + say + ' is true as soon as a single ' + a + ' is on ' + b + '. Write  All ' + first + ' on ' + second + '  if every one counts.', { after: raw(w.line).replace(/^(\s*)some\s+\S+\s+on\s+\S+/i, '$1All ' + first + ' on ' + second) }); }
			}
			if (w.kind === 'all' && b && note && /\b(any (one|of)|at least one|just one|only one|one of|a single|one is enough)\b/i.test(note)) S('win-wrong-word', w.line, 0.9, '"All" means every one of them', 'Your note says ' + said(note, /any|one|single/) + ', but ' + say + ' needs every ' + a + '. Write "Some" instead of "All".', { after: raw(w.line).replace(/\ball\b/i, 'Some') });
			if (note && b && w.kind !== 'no') {
				const real = things.find(o => saysName(note, o.name) && ![...objsOf(a), ...objsOf(b)].includes(o) && !m.players.has(o)), miss = [a, b].filter(n => !isPlayerName(m, n) && !saysName(note, n));
				if (real && miss.length === 1 && m.drawnAnywhere.has(real)) S('win-wrong-thing', w.line, 0.86, 'The win condition doesn\'t match your note', 'Your note says ' + said(note, new RegExp(spoken(real.name), 'i')) + ', but ' + say + ' doesn\'t mention ' + real.name + '. Did you mean ' + real.name + ' instead of ' + miss[0] + '?', { after: swapWord(raw(w.line), miss[0], real.name) });
			}
		}

		// ---- pictures nobody can see
		const floor = [...m.floor][0];
		if (floor && floor.colours && floor.colours.length) for (const o of things) {
			if (!m.drawnAnywhere.has(o) && !m.madeByRules.has(o) || !o.colours || !o.colours.length) continue;
			const pic = q => q.sprite && q.sprite.length ? new Set(q.sprite.join('').replace(/[.\s]/g, '')) : new Set(['0']);
			const cols = new Set([...pic(o)].map(d => m.low(String(o.colours[+d] || '')))), back = [...pic(floor)].map(d => m.low(String(floor.colours[+d] || '')));
			const clear = o.sprite && o.sprite.length && !pic(o).size || [...cols].every(c => c === 'transparent');
			const hiddenOk = /hidden|invisible|secret|can'?t see|unseen|trap/i.test(m.noteFor(o.line) + ' ' + o.name + ' ' + (m.notesAt[o.line - 1] || '')) || new RegExp('(hidden|invisible|secret)[^.]{0,20}' + spoken(o.name), 'i').test(talk + allNotes);
			if (hiddenOk || clear) continue;
			if ([...cols].every(c => back.length === 1 && back[0] === c)) {
				const where = o.line + 1, note = (m.notesAt[o.line - 1] || '') + ' . ' + talk;
				const colour = (note.match(new RegExp('\\b(black|white|red|green|blue|yellow|orange|pink|purple|brown|gr[ae]y|darkblue|darkgreen)\\b(?=[^.]{0,20}' + spoken(o.name) + ')', 'i')) || (m.notesAt[o.line - 1] || '').match(/\b(black|white|red|green|blue|yellow|orange|pink|purple|brown|gr[ae]y)\b/i) || [])[1];
				S('invisible', where, 0.92, o.name + ' can\'t be seen', o.name + ' has the same colour as ' + floor.name + ', so nobody can see it in the level. Give it another colour here' + (colour ? ', like ' + colour[0].toUpperCase() + colour.slice(1).toLowerCase() : '') + '.', colour ? { after: raw(where).replace(/\S.*/, colour[0].toUpperCase() + colour.slice(1).toLowerCase()) } : {});
			}
		}

		// ---- something the maker talks about that does nothing
		if (m.maps.length) for (const o of things) {
			if (!m.drawnAnywhere.has(o) || m.players.has(o) || o === m.wall || o === m.wallByName) continue;
			if (rules.some(r => [...r.lhs, ...r.rhs].flat(2).some(x => objsOf(x.name).includes(o))) || m.wins.some(w => [w.a, w.b].some(n => n && objsOf(n).includes(o)))) continue;
			const solid = [...m.players].some(p => p.layer === o.layer), sp = spoken(o.name);
			if (!sp) continue;
			const src = [...m.levelTalk.map(l => ({ text: l.text })), ...m.notesAt.map(t => ({ text: t }))].filter(q => q.text && saysName(q.text, o.name));
			const doing = '(careful of|avoid|touch|step(ping)? (on|in(to)?)|walk(ing)? (on|in)(to)?|fall(ing)? in(to)?|watch out for|look out for|mind|stay (away|off)( from)?|collect|pick(ing)? up|grab|eat|gather|slip on|slide on|open|unlock|push|pull)', danger = src.find(q => new RegExp('\\b' + doing + '\\s+(?:(?!through|round|around|past|between|over|on)\\w+\\s+){0,2}' + sp + '(?![a-z])|(?<![a-z])' + sp + '\\b[^.,;]{0,20}\\b(kills?|hurts?|burns?|deadly|dangerous|slippery|poison\\w*)\\b', 'i').test(q.text));
			if (danger && !(solid && !/collect|pick|grab|eat|gather|open|unlock|push|pull/i.test(danger.text))) S('thing-idle', m.sectionLine.rules || o.line, 0.72, 'No rule mentions ' + o.name, 'You write ' + said(danger.text, new RegExp(sp, 'i')) + '. But there is no rule about ' + o.name + ', so ' + (solid ? 'it is just like a wall' : 'the player can walk over it and nothing happens') + '. Add a rule that says what it does.');
		}
	}


	// Traps in the way rules work, that people who know other kinds of
	// programming (or none) walk into. No note needed, but one makes it surer.
	function trapFindings(m, book) {
		readNotes(m);
		const S = (kind, line, conf, title, text, more) => book.add('silent', kind, line, conf, title, text, Object.assign({ intent: true }, more));
		const rules = rules2(m), raw = n => m.raw[n - 1], low = m.low;
		const edited = (r, change) => { const c = copyRule(r); change(c); const tail = (raw(r.line).match(/\s*(\/\/.*|\([^()]*\))\s*$/) || [''])[0]; return { after: raw(r.line).match(/^\s*/)[0] + ruleText(c) + (/->/.test(tail) ? '' : tail) }; };
		const objsOf = n => (m.meaning(n) || { objs: [] }).objs, me = n => isPlayerName(m, n);
		const things = [...m.objectMap.values()].filter(o => !o.phantom && !m.floor.has(o));
		const talk = [m.headTalk, ...m.levelTalk.map(l => l.text)].join(' . ').toLowerCase(), all = (m.notesAt.join(' . ') + ' . ' + talk).toLowerCase();
		const cellText = c => c.map(x => x.dir + ' ' + low(x.name)).sort().join(','), groupText = g => g.map(cellText).join('|');
		const about = o => m.notesAt.concat(m.levelTalk.map(l => l.text)).filter(t => t && saysName(t, o.name));
		const yes = c => c.filter(x => x.dir !== 'no');
		const maps = m.maps.filter(l => l.rows.length > 1);

		rules.forEach((r, n) => {
			const note = m.noteFor(r.line).toLowerCase(), t = note + ' . ' + talk;
			// ---- the same brackets several times over: counting
			const seen = new Map();
			r.lhs.forEach(g => { const k = groupText(g); if (k.trim()) seen.set(k, (seen.get(k) || 0) + 1); });
			const twice = [...seen].find(([, c]) => c > 1);
			if (twice) {
				const g = r.lhs.find(q => groupText(q) === twice[0]), txt = '[ ' + g.map(c => c.map(x => (x.dir ? x.dir + ' ' : '') + x.name).join(' ')).join(' | ') + ' ]', c = twice[1];
				S('count-brackets', r.line, 0.95, 'Writing it ' + (c === 2 ? 'twice' : c + ' times') + ' doesn\'t count to ' + c, 'Each ' + txt + ' looks through the level by itself, and all of them may find the very same one. So one is enough to set this off. Check for what is missing instead: let the rule work only when there is no ' + (yes(g[0])[0] || { name: 'place' }).name + ' left without ' + ((yes(g[0])[1] || {}).name || 'one') + '.');
			}
			// ---- one bracket for the player, another for the thing: anywhere at all
			if (r.lhs.length === 2 && r.lhs.every(g => g.length === 1) && r.rhs.length === 2) {
				const p = r.lhs.findIndex(g => yes(g[0]).length === 1 && g[0].length === 1 && me(g[0][0].name) && !g[0][0].dir), q = 1 - p;
				if (p >= 0 && groupText(r.lhs[p]) === groupText(r.rhs[p]) && !r.lhs[q][0].some(z => z.dir === 'no') && !(SAYS.everywhere.test(note) || SAYS.button.test(note))) {
					const x = yes(r.lhs[q][0])[0];
					if (x && !me(x.name) && !x.dir && groupText(r.lhs[q]) !== groupText(r.rhs[q])) S('two-brackets', r.line, 0.94, 'This happens wherever the player is', 'Two pairs of brackets mean "a ' + r.lhs[p][0][0].name + ' somewhere, and a ' + x.name + ' somewhere". So it happens at once, however far apart they are. For the same square, put both names in one pair of brackets.',
						edited(r, c => { c.lhs = [[[...r.lhs[p][0], ...r.lhs[q][0]].map(z => ({ ...z }))]]; c.rhs = [[[...r.rhs[p][0], ...r.rhs[q][0]].map(z => ({ ...z }))]]; if (!c.late && !c.lhs.flat(2).some(z => z.dir && z.dir !== 'no')) { c.late = true; c.prefix.unshift('late'); } }));
				}
			}
			// ---- "no A B" is: no A, and there is a B
			for (const side of [r.lhs]) for (const [g, row] of side.entries()) for (const [c, cell] of row.entries()) for (let i = 0; i + 1 < cell.length; i++) {
				const a = cell[i], b = cell[i + 1];
				if (a.dir !== 'no' || b.dir || me(b.name) || b.name === '...') continue;
				const A = objsOf(a.name), B = objsOf(b.name);
				if (!A.length || !B.length || !A.every(o => B.every(z => z.layer === o.layer && z !== o))) continue;
				const both = saysName(note, a.name) && saysName(note, b.name) || new RegExp('\\b(or|nor)\\b').test(note);
				S('no-one-word', r.line, both ? 0.96 : 0.86, '"no" only counts for the next word', '"no ' + a.name + ' ' + b.name + '" means: no ' + a.name + ', but there has to be a ' + b.name + '. If neither may be there, write  no ' + a.name + ' no ' + b.name + ' .', edited(r, q => { q.lhs[g][c][i + 1].dir = 'no'; }));
			}
			// ---- one of these goes, and then the next, and the next, all in one turn
			if (r.rhs.length === r.lhs.length && r.lhs.length > 1 && !r.prefix.includes('random') && !r.prefix.includes('once')) {
				const eaten = r.lhs.findIndex((g, i) => g.length === 1 && yes(g[0]).length === 1 && !g[0][0].dir && !me(g[0][0].name) && groupText(g) !== groupText(r.rhs[i]));
				if (eaten >= 0 && r.lhs.every((g, i) => i === eaten || groupText(g) === groupText(r.rhs[i])) && !r.lhs.some((g, i) => i !== eaten && !g.flat().length)) {
					const x = yes(r.lhs[eaten][0])[0], sp = spoken(x.name);
					const one = new RegExp('-\\s*1\\b|\\b(one|1|a|an|another) (?:\\w+ )?' + sp + '(?![a-z])|\\b(costs?|loses?|takes?)( you| me)?( away)? (one|1|a)\\b|\\bonly one\\b|\\bone (at a time|each|per)\\b', 'i');
					if (sp && maps.some(l => l.count(x.name) > 1) && one.test(note + ' . ' + talk) && !SAYS.everywhere.test(note)) S('all-at-once', r.line, 0.94, 'This takes every ' + x.name + ', not just one', 'A rule goes on until there is nothing left for it to do. After taking one ' + x.name + ' it finds the next, and the next, all in the same turn. Put the word random in front and it happens only once per turn.',
						edited(r, c => { c.prefix.push('random'); }));
				}
			}
			// ---- the player comes out twice
			const count = rows => rows.flat(2).filter(x => x.dir !== 'no' && me(x.name)).length;
			if (r.rhs.length && count(r.lhs) === 1 && count(r.rhs) === 2 && !/cop(y|ies)|clone|twin|split|second|double|two (of )?(you|me)/.test(t)) {
				let spot = null;
				r.lhs.forEach((g, i) => g.forEach((c, k) => { if (yes(c).some(x => me(x.name)) && r.rhs[i] && r.rhs[i][k] && yes(r.rhs[i][k]).some(x => me(x.name))) spot = [i, k]; }));
				if (spot) S('player-twice', r.line, r.lhs.flat(2).some(x => x.dir !== 'no' && !me(x.name) && !r.rhs.flat(2).some(y => low(y.name) === low(x.name))) && r.lhs.length === 1 ? 0.7 : 0.95, 'Now there are two of ' + r.lhs.flat(2).find(x => me(x.name)).name, 'The right side has the player in two places: where it was, and where it is going. So a copy stays behind. Take the player out of the first place.', edited(r, c => { const q = c.rhs[spot[0]][spot[1]]; q.splice(q.findIndex(x => me(x.name)), 1); }));
			}
			// ---- an earlier rule has already dealt with it
			for (const a of rules.slice(0, n)) {
				if (a.late !== r.late || a.plus || r.plus) continue;
				const stops = a.commands.some(c => c[0] === 'cancel' || c[0] === 'restart');
				if (a.prefix.filter(p => p !== 'late').join() !== r.prefix.filter(p => p !== 'late').join() && a.prefix.some(p => p !== 'late')) continue;
				const spots = covers(a, r);
				if (!spots) continue;
				const same = r.lhs.flat(2).length === a.lhs.flat(2).length;
				if (stops) {
					if (r.commands.some(c => c[0] === 'cancel') && !r.rhs.length) continue;
					S('rule-order', r.line, same ? 0.88 : 0.95, 'The rule on line ' + a.line + ' gets there first', 'Rules run from top to bottom. Line ' + a.line + ' already matches here and ends with ' + a.commands[0][0] + ', so this rule never gets its turn. Move this rule above line ' + a.line + '.', { edit: moveTo(r.line, a.line), related: [{ line: a.line, text: 'this one comes first' }] });
					break;
				}
				// does the first one take away something the second one looks for?
				const eaten = a.lhs.flatMap((g, i) => g.flatMap((c, k) => yes(c).filter(x => !yes((a.rhs[i] || [])[k] || []).some(y => low(y.name) === low(x.name))))).find(x => !x.dir && r.lhs.flat(2).some(y => y.dir !== 'no' && low(y.name) === low(x.name)));
				if (!a.rhs.length || same || eaten && rules.slice(0, n).some(q => q !== a && q.line > a.line && q.rhs.flat(2).some(y => y.dir !== 'no' && low(y.name) === low(eaten.name)))) continue;
				if (eaten) { S('rule-order', r.line, 0.94, 'The ' + eaten.name + ' is already gone here', 'Rules run from top to bottom. Line ' + a.line + ' takes the ' + eaten.name + ' away first, so when this rule looks for it there is none. Move this rule above line ' + a.line + '.', { edit: moveTo(r.line, a.line), related: [{ line: a.line, text: 'this one takes it away' }] }); break; }
			}
			// ---- 3 becomes 2 becomes 1, in one turn
			// Background, or anything else that every square has: it can't come and go
			const everywhere = x => { const O = objsOf(x); return !!O.length && (O.some(o => m.floor.has(o)) || maps.length > 0 && maps.every(l => l.rows.every(t => [...t].every(z => { const e = m.meaning(z); return e && O.some(o => e.objs.includes(o)); })))); };
			const change = q => { const out = []; q.rhs.forEach((g, i) => g.forEach((c, k) => { const L = yes((q.lhs[i] || [])[k] || []), R = yes(c), gone = L.filter(x => !R.some(y => low(y.name) === low(x.name))), come = R.filter(x => !L.some(y => low(y.name) === low(x.name))); if (gone.length === 1 && come.length <= 1) out.push({ from: gone[0].name, to: come[0] && come[0].name, rest: [...q.lhs.flat(2)].filter(x => x !== gone[0]).map(x => x.dir + ' ' + low(x.name)).sort().join() }); })); return out; };
			const next = rules[n + 1];
			if (next && next.late === r.late && !next.plus && r.prefix.join() === next.prefix.join() && r.lhs.length === next.lhs.length) for (const x of change(r)) {
				const left = next.lhs.flat(2), y = x.to && (change(next).find(z => low(z.from) === low(x.to) && z.rest === x.rest) || !next.rhs.length && next.commands.length && left.some(z => low(z.name) === low(x.to)) && left.filter(z => low(z.name) !== low(x.to)).map(z => z.dir + ' ' + low(z.name)).sort().join() === x.rest && { to: null, cmd: next.commands[0][0] });
				if (!y || y.to && low(y.to) === low(x.from) || me(x.from)) continue;
				if (rules[n - 1] && change(rules[n - 1]).some(z => z.to && low(z.to) === low(x.from))) continue; // said at the first one
				// the whole ladder, turned upside down
				let end = n + 1;
				while (rules[end + 1] && change(rules[end]).some(p => p.to && (change(rules[end + 1]).some(z => low(z.from) === low(p.to) && z.rest === p.rest) || !rules[end + 1].rhs.length && rules[end + 1].lhs.flat(2).some(z => low(z.name) === low(p.to))))) end++;
				const lines = rules.slice(n, end + 1).map(q => q.line);
				S('cascade', r.line, 0.93, 'These rules run one into the other', 'Rules run from top to bottom in one turn. This one turns ' + x.from + ' into ' + x.to + ', and then line ' + next.line + ' finds that ' + x.to + ' and ' + (y.to ? 'turns it into ' + y.to : y.cmd ? 'does ' + y.cmd : 'takes it away') + ' straight away. Put them the other way round: the last step at the top, this one at the bottom.',
					{ edit: src => { const out = src.slice(), texts = lines.map(l => src[l - 1]).reverse(); lines.forEach((l, i) => { out[l - 1] = texts[i]; }); return out; }, related: [{ line: next.line, text: 'this one carries straight on' }] });
			}
			// ---- a line copied from the one above, and only half changed
			const prev = rules[n - 1];
			if (prev && r.line - prev.line <= 2) {
				const words = q => (q.text.match(/[A-Za-z][A-Za-z0-9_]*|[^\sA-Za-z]+/g) || []).map(w => w.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase().split(' '));
				const A = words(prev), B = words(r), TW = { left: 'right', right: 'left', up: 'down', down: 'up', l: 'r', r: 'l', u: 'd', d: 'u' };
				if (A.length === B.length && A.every((w, i) => w.length === B[i].length)) {
					const map = new Map(); let ok = true, diff = 0;
					A.forEach((w, i) => w.forEach((x, k) => { const y = B[i][k]; if (x !== y) { diff++; if (map.has(x) && map.get(x) !== y) ok = false; map.set(x, y); } }));
					for (const [x, y] of [...map]) for (const [p, q] of [['l', 'left'], ['r', 'right'], ['u', 'up'], ['d', 'down']]) if (x === p && TW[p] === y && !map.has(q)) map.set(q, TW[q]);
					const names = r.text.match(/[A-Za-z][A-Za-z0-9_]*|[^\sA-Za-z]+/g) || [];
					if (ok && diff && map.size <= 3) {
						let at = -1, better = null;
						B.forEach((w, i) => { if (at >= 0) return; if (A[i].join() !== w.join() || w.length < 2 && !TW[w[0]]) return;
							if (!TW[w[0]] && A.some((z, q) => z.join() === w.join() && B[q].join() !== z.join())) return; const k = w.findIndex(x => map.has(x) && !['>', '<', '|'].includes(x)); if (k < 0) return; const nw = w.map(x => map.get(x) || x).join(''); const real = MOVES.includes(nw) ? { name: nw } : things.find(o => o.key.replace(/_/g, '') === nw); if (real) { at = i; better = real.name; } });
						if (at >= 0 && m.meaning(names[at]) || at >= 0 && MOVES.includes(low(names[at]))) {
							let c = -1;
							const after = raw(r.line).replace(/[A-Za-z][A-Za-z0-9_]*|[^\sA-Za-z]+/g, w => (++c === at ? better : w));
							const twinned = !rules.some(q => q !== r && low(q.text) === low(after.trim()));
							if (twinned) S('copy-half', r.line, 0.93, 'This still says ' + names[at], 'This line looks like a copy of line ' + prev.line + ' with some words changed. But ' + names[at] + ' is still the same as there. Did you mean ' + better + '?', { after, related: [{ line: prev.line, text: 'the line it was copied from' }] });
						}
					}
				}
			}
			// ---- a thing put on the player's square, that then stays behind
			if (r.rhs.length) r.rhs.forEach((g, i) => g.forEach((c, k) => {
				const p = yes(c).find(x => me(x.name)), L = yes((r.lhs[i] || [])[k] || []);
				if (!p || !L.some(x => me(x.name))) return;
				for (const x of yes(c)) {
					const X = objsOf(x.name);
					if (me(x.name) || L.some(y => low(y.name) === low(x.name)) || !X.length || X.some(o => m.floor.has(o))) continue;
					const uses = rules.find(q => q !== r && q.lhs.flat(1).some(z => yes(z).some(y => me(y.name)) && yes(z).some(y => objsOf(y.name).some(o => X.includes(o)))) && !(q.late && !q.rhs.flat(2).length && !q.commands.length));
					if (!uses || X.some(o => m.moved.has(o)) || !/carr|hold|has|have|with|got|bag|hat|worn|wear|pocket|hand|inventory/i.test(x.name + ' ' + note)) continue;
					if (rules.some(q => q.lhs.flat(1).some(z => yes(z).some(y => objsOf(y.name).some(o => X.includes(o))) && !yes(z).some(y => me(y.name))))) continue; // it is fetched some other way
					const nm = p.name, line = '[ > ' + nm + ' ' + x.name + ' ] -> [ > ' + nm + ' > ' + x.name + ' ]', first = rules[0];
					S('stays-behind', r.line, 0.95, x.name + ' doesn\'t come along with the player', 'This puts ' + x.name + ' on the player\'s square, and there it stays when the player walks on. So line ' + uses.line + ' never finds the two together. Add a rule that takes it along:  ' + line, { edit: src => { const out = src.slice(); const L0 = rules.filter(q => !q.late).pop(); if (L0 && (L0 !== uses || true)) out.splice(L0.line, 0, line); else out.splice(first.line - 1, 0, line); return out; }, related: [{ line: uses.line, text: 'this one needs it' }] });
				}
			}));
			// ---- works like a switch that never goes back
			if (/\b(only (open|on|while|when)[^.]{0,30}while|while\b|as long as|otherwise|closes? (again|when|if)|shuts? (again|when|if)|goes? back|(open|on) (only )?(while|when)|when (nothing|no one|nobody)|un(press|cover))/.test(t)) for (const x of change(r)) {
				if (!x.to || [...r.lhs, ...r.rhs].flat(2).some(y => y.dir !== 'no' && everywhere(y.name)) || me(x.from) || me(x.to) || r.lhs.some(g => g.some(c => yes(c).some(y => me(y.name)) && c.some(y => low(y.name) === low(x.from)))) || r.lhs.flat(2).some(y => me(y.name) && y.dir)) continue;
				const other = objsOf(x.from), made = q => q !== r && change(q).some(z => z.to && objsOf(z.to).some(o => other.includes(o)));
				if (rules.some(made) || !other.some(o => maps.some(l => l.has.has(o)))) continue;
				if (![x.from, x.to].some(q => { const w = q.replace(/([a-z])([A-Z])/g, '$1 $2').split(/[\s_]/)[0]; return new RegExp('\\b' + esc(w.toLowerCase())).test(t); })) continue;
				// not while someone stands in it: the two can't share a square
				const O = objsOf(x.from)[0], N = objsOf(x.to)[0], busy = O && N && O.layer !== N.layer ? [...new Set([...m.players, ...m.moved])].filter(o => o.layer === O.layer) : [];
				const group = busy.length > 1 && [...m.legendMap.values()].find(e => e.key.length > 1 && !e.alias && e.op !== 'and' && busy.every(o => objsOf(e.key).includes(o)) && objsOf(e.key).length === busy.length);
				const back = (r.late ? 'late ' : '') + '[ ' + x.to + (group ? ' no ' + group.shown : busy.map(o => ' no ' + (m.players.has(o) && m.players.size === 1 ? 'Player' : o.name)).join('')) + ' ] -> [ ' + x.from + ' ]';
				S('no-way-back', r.line, 0.94, 'Nothing ever turns ' + x.to + ' back', 'This rule makes ' + x.to + ', and that is for good: a rule doesn\'t undo itself when things change. You need a second rule that turns ' + x.to + ' back into ' + x.from + '. The easiest way is to put, above this one:  ' + back, { edit: src => { const out = src.slice(); out.splice(r.line - 1, 0, back); return out; } });
			}
			// ---- the other way
			if (/\b(opposite|mirror(s|ed)?|reverse[ds]?|backwards?|other way|wrong way)\b/.test(note + ' . ' + m.headTalk.toLowerCase() + ' . ' + talk)) {
				const p = r.lhs.flat(2).find(x => me(x.name) && x.dir === '>'), i = r.rhs.findIndex(g => g.flat().some(x => !me(x.name) && x.dir === '>'));
				if (p && r.lhs.length === 2 && i >= 0 && r.lhs[i].length === 1 && !r.lhs[i].flat().some(x => me(x.name)) && !rules.some(q => q !== r && q.rhs.flat(2).some(x => x.dir === '<'))) { const x = r.rhs[i].flat().find(z => z.dir === '>'); S('arrow-wrong', r.line, 0.92, x.name + ' goes the same way as ' + p.name, 'Both have the arrow > on the right side, so they walk the same way. You write about going the opposite way: that is < ' + x.name + '.', edited(r, c => { c.rhs[i].flat().find(z => z.dir === '>').dir = '<'; })); }
			}
			// ---- a one-way square, the wrong way round
			const pre = r.prefix.find(p => ['up', 'down', 'left', 'right'].includes(p));
			if (pre && r.lhs.length === 1) {
				const mover = r.lhs[0].flat().find(x => x.dir === '>'), other = r.lhs[0].flat().find(x => x !== mover && x.dir !== 'no');
				const stops = r.commands.some(c => c[0] === 'cancel') || mover && r.rhs.length && r.rhs.flat(2).some(x => low(x.name) === low(mover.name) && !x.dir);
				if (mover && other && stops) {
					const say = [m.noteFor(r.line), ...about({ name: other.name })].map(x => x.toLowerCase()).find(x => /\b(never|not|can'?t|cannot|won'?t|don'?t|no way)\b[^.,;]{0,24}\b(up|down|left|right)(wards)?\b/.test(x));
					const no = say && say.match(/\b(?:never|not|can'?t|cannot|won'?t|don'?t|no way)\b[^.,;]{0,24}\b(up|down|left|right)(?:wards)?\b/)[1];
					if (no && no !== pre) S('direction-wrong', r.line, 0.95, 'This rule stops the wrong direction', 'You write "' + say.replace(/^\W+|\W+$/g, '').slice(0, 90) + '". But this rule stops ' + mover.name + ' going ' + pre + '. Write ' + no + ' in front of it instead.', { after: raw(r.line).replace(new RegExp('\\b' + pre + '\\b', 'i'), no) });
				}
			}
			// ---- next door, or on top
			if (r.late && r.lhs.length === 1 && r.lhs[0].length === 2 && r.lhs[0].every(c => yes(c).length === 1 && c.length === 1) && (r.commands.some(c => ['restart', 'win'].includes(c[0])) || r.rhs.length === 1 && groupText(r.rhs[0]) !== groupText(r.lhs[0]))) {
				const [a, b] = r.lhs[0].map(c => c[0]), P = [a, b].find(x => me(x.name)), Q = P === a ? b : a;
				const apart = P && !me(Q.name) && objsOf(P.name).every(o => objsOf(Q.name).every(z => z.layer !== o.layer));
				if (apart && !/\b(next to|beside|near|adjacent|close|neighbou?r|around|touching the side|next door)\b/.test(t) && r.commands.length && new RegExp('\\b(got|gets?|catch(es)?|caught|on|onto|into|same|touch(es)?|reach|bump|hits?|eats?|eaten)\\b').test(note)) S('next-to', r.line, 0.9, 'This already happens next to ' + Q.name, 'The | means "the square next door". So it happens as soon as ' + Q.name + ' is beside ' + P.name + ', and not when they are on the same square. Put both names in one square, without the |.', edited(r, c => { c.lhs = [[c.lhs[0].flat()]]; if (c.rhs.length) c.rhs = [[c.rhs[0].flat()]]; }));
			}
			// ---- from far away
			if (r.lhs.length === 1 && r.lhs[0].length === 2 && !r.late && /\b(anywhere|any distance|no matter how far|however far|far away|from far|from across|across the|in (a|the same) (straight )(line|row|column)|in the same (row|column|line)|as far as|sees? (me|you|the player)|from a distance)\b/.test(note + (rules.filter(q => q.lhs.flat(2).some(x => x.dir === 'action')).length && !rules.some(q => q.lhs.flat(2).some(x => x.name === '...')) && r === rules.find(q => q.lhs.length === 1 && q.lhs[0].length === 2 && q.rhs.flat(2).some(x => /[<>]/.test(x.dir || ''))) ? ' ' + (m.headTalk || '').toLowerCase().split(/[.!?]/).filter(z => /\b(any distance|far away|from far|no matter how far)\b/.test(z)).join(' ') : ''))) {
				S('far-missing', r.line, 0.93, 'This only works right next to each other', 'The | means "the square next door", so it does nothing from further away. For "somewhere in a straight line", put three dots in a square of their own, on both sides of the rule.', edited(r, c => { c.lhs[0].splice(1, 0, [{ dir: '...', name: '...' }]); if (c.rhs.length) c.rhs[0].splice(1, 0, [{ dir: '...', name: '...' }]); }));
			}
		});

		// Is everything the first rule asks for also there whenever the second one matches?
		function covers(a, b) {
			const used = new Set();
			for (const g of a.lhs) {
				const at = b.lhs.findIndex((h, i) => !used.has(i) && h.length === g.length && g.every((c, k) => c.every(x => {
					const X = objsOf(x.name);
					if (x.name === '...') return h[k].some(y => y.name === '...');
					if (x.dir === 'no') return h[k].some(y => y.dir === 'no' && X.every(o => objsOf(y.name).includes(o)));
					return h[k].some(y => y.dir !== 'no' && y.dir === x.dir && objsOf(y.name).length && objsOf(y.name).every(o => X.includes(o)));
				})));
				if (at < 0) return null;
				used.add(at);
			}
			return used;
		}
		function moveTo(from, to) { return lines => { const out = lines.slice(), [t] = out.splice(from - 1, 1); out.splice(to - 1, 0, t); return out; }; }

		// ---- a new thing that was never added to the list
		const groups = [...m.legendMap.values()].filter(e => e.key.length > 1 && !e.alias && e.op !== 'and' && (e.names.length > 1 || e.key !== 'player' && objsOf(e.key).length === 1));
		const inRules = n => rules.some(r => r.names.some(x => low(x.name) === low(n)));
		for (const g of groups) {
			const G = objsOf(g.key);
			if (!inRules(g.key) || G.some(o => m.players.has(o)) || !G.length) continue;
			for (const o of things) {
				if (G.includes(o) || goalish(m, o) || !m.drawnAnywhere.has(o) || m.players.has(o) || o === m.wall || !G.every(q => q.layer === o.layer)) continue;
				const wider = groups.some(h => h !== g && objsOf(h.key).includes(o) && G.every(q => objsOf(h.key).includes(q)) && !objsOf(h.key).some(q => m.players.has(q) || q === m.wall));
				const lone = !rules.some(r => [...r.lhs, ...r.rhs].flat(2).some(x => objsOf(x.name).includes(o))) && !m.wins.some(w => [w.a, w.b].some(n => n && objsOf(n).includes(o)));
				if (!wider && !lone || WALLISH.test(o.key) && !wider) continue;
				if (rules.some(r => r.names.some(x => low(x.name) === o.key))) continue;
				const src = about(o).join(' . ').toLowerCase();
				if (/\b(but|except|not|n't|too heavy|too big|stuck|never|only)\b|n't\b/.test(src)) continue;
				if (things.some(z => z !== o && !G.includes(z) && z.layer === o.layer && about(z).length && !about(o).length)) continue;
				const told = about(o).length > 0 || new RegExp('\\b(all|any|every|each)( of the| the)? ' + spoken(g.shown), 'i').test(all);
				S('list-short', g.line, told ? 0.94 : 0.45, o.name + ' is not in the list ' + g.shown, 'Your rules are about ' + g.shown + ', which means ' + list(G.map(q => q.name), 'or') + '. ' + o.name + ' isn\'t in that list, so those rules do nothing with it. Add it:  ' + raw(g.line).trim() + ' or ' + o.name, { after: raw(g.line).replace(/\s*(\(.*\)|\/\/.*)?\s*$/, x => ' or ' + o.name + x.replace(/\s+$/, '')) });
			}
		}
		// ---- two of a kind, and rules for only one of them
		const wordsOf = o => o.name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[\s_]+/);
		const alone = o => m.drawnAnywhere.has(o) && !rules.some(r => [...r.lhs, ...r.rhs].flat(2).some(x => objsOf(x.name).includes(o))) && !m.wins.some(w => [w.a, w.b].some(n => n && objsOf(n).includes(o)));
		if (rules.length) for (const o of things) {
			if (m.players.has(o) || o === m.wall || WALLISH.test(o.key) || !alone(o)) continue;
			const W = wordsOf(o);
			if (W.length < 2) continue;
			const pal = things.find(q => q !== o && q.layer === o.layer && !alone(q) && wordsOf(q).length === W.length && wordsOf(q).filter((w, i) => w === W[i]).length === W.length - 1 && rules.some(r => r.names.some(x => low(x.name) === q.key)));
			const model = pal && rules.filter(r => r.names.some(x => low(x.name) === pal.key));
			if (model && model.length === 1 && !book.notes.some(q => q.kind === 'list-short' && q.confidence > 0.5)) {
				// the same rule with the other word in all its names
				const at = W.findIndex((w, i) => w !== wordsOf(pal)[i]), A = wordsOf(pal)[at], B = W[at], r = model[0];
				let fits = true;
				const text = raw(r.line).replace(/[\p{L}\p{N}_$]+/gu, n => { const q = m.objectMap.get(low(n)); if (!q || !wordsOf(q).includes(A)) return n; const z = things.find(y => wordsOf(y).join(' ') === wordsOf(q).map(w => w === A ? B : w).join(' ')); if (!z) fits = false; return z ? z.name : n; });
				if (fits && text !== raw(r.line)) S('thing-idle', r.line, 0.95, 'There is no rule for ' + o.name, 'This rule is only about ' + pal.name + '. ' + o.name + ' is in your levels too, but no rule says what happens with it. Add the same rule for ' + o.name + ' under this one:  ' + text.trim(), { after: raw(r.line) + '\n' + text });
			}
			if (pal && !book.notes.some(q => q.kind === 'list-short' && q.confidence > 0.5 || q.kind === 'thing-idle' && q.confidence > 0.9)) S('thing-idle', m.sectionLine.rules, about(o).length ? 0.9 : 0.8, 'There is no rule for ' + o.name, 'You have a rule for ' + pal.name + ' (line ' + rules.find(r => r.names.some(x => low(x.name) === pal.key)).line + '), but none for ' + o.name + ', which is in your level too. So the player can walk over it any way they like and nothing happens. Write the same kind of rule for ' + o.name + '.');
		}
		// ---- drawn on top of the player
		const pl = Math.min(...[...m.players].map(o => o.layer === null ? 99 : o.layer));
		for (const o of things) {
			if (!m.drawnAnywhere.has(o) || o.layer === null || o.layer <= pl || m.players.has(o) || m.moved.has(o) || m.madeByRules.has(o) && !goalish(m, o)) continue;
			const full = !o.sprite || !o.sprite.length || o.sprite.every(row => !/\./.test(row));
			if (!full || (o.colours || []).some(c => low(c) === 'transparent')) continue;
			const src = about(o).join(' ').toLowerCase() + (/\b(fake|vanish|secret|disappear|hidden|hide|invisible)\b/.test(all) ? ' hidden' : '');
			if (/\b(hidden|under|underneath|hid(e|es|den|ing)|behind|cover(s|ed)?|roof|tunnel|inside|can'?t see|invisible|secret|dark|fog)\b/.test(src) || /dark|fog|shadow|cover|roof|cloud|mist|smoke|curtain|tunnel|canopy|ceiling|secret|hidden|passage/.test(o.key)) continue;
			const l = m.layers[o.layer], front = [...m.players][0];
			// a wall-like thing nobody can stand on doesn't matter
			if (rules.some(r => !r.late && r.lhs.length === 1 && r.lhs[0].length === 2 && r.lhs.flat(2).some(x => x.dir === '>' && me(x.name)) && r.lhs.flat(2).some(x => x.dir !== 'no' && x.dir !== '>' && objsOf(x.name).includes(o)) && (r.commands.some(c => c[0] === 'cancel') || r.rhs.flat(2).some(x => me(x.name) && !x.dir)))) continue;
			const first = m.layers[Math.max(0, pl)];
			S('drawn-over', l.line, book.notes.some(q => /^(wall-layer|door-layer|two-layers)$/.test(q.kind) && q.confidence >= 0.6) ? 0.7 : src.trim() || goalish(m, o) || rules.some(r => r.names.some(x => objsOf(x.name).includes(o))) || m.wins.some(w => [w.a, w.b].some(n => n && objsOf(n).includes(o))) ? 0.93 : 0.45, o.name + ' covers up the player', 'COLLISIONLAYERS also says what is drawn on top: later lines cover earlier ones. ' + o.name + ' is below ' + front.name + ' in this list and fills its whole square, so whatever stands on it can\'t be seen. Move ' + o.name + ' up, to just after Background.',
				{ edit: lines => { const out = lines.slice(), rest = l.names.filter(n => !objsOf(n).includes(o)); if (rest.length) out[l.line - 1] = rest.join(', '); else out.splice(l.line - 1, 1); out.splice(first.line - 1, 0, o.name); return out; } });
			break;
		}
		// ---- one way out, or the other
		if (m.wins.length > 1) {
			const W = m.wins.filter(w => w.b && w.kind !== 'no');
			for (const w of W) for (const v of W) {
				if (v.line <= w.line || low(v.a) !== low(w.a) || low(v.b) === low(w.b) || !maps.length) continue;
				const lone = maps.every(l => l.count(w.a) === 1) && !objsOf(w.a).some(o => m.madeByRules.has(o) && !m.players.has(o));
				const B = [w.b, v.b].flatMap(objsOf), apart = B[0] !== B[1] && !maps.some(l => l.together(w.b, v.b));
				if (!apart || !(lone && !B.some(o => m.moved.has(o)))) continue;
				const g = groups.find(e => B.every(o => objsOf(e.key).includes(o)));
				S('win-both', w.line, 0.95, 'All of these have to be true at once', 'Every line under WINCONDITIONS must be true at the same moment. But ' + w.a + ' can\'t be on ' + w.b + ' and on ' + v.b + ' together. If either one is enough, ' + (g ? 'use your list ' + g.shown : 'make a list in the LEGEND, like  AnyExit = ' + w.b + ' or ' + v.b) + ', and write one line:  ' + (w.kind === 'all' ? 'All ' : 'Some ') + w.a + ' on ' + (g ? g.shown : 'AnyExit'),
					g ? { edit: lines => { const out = lines.slice(); out[w.line - 1] = swapWord(raw(w.line), w.b, g.shown); out.splice(v.line - 1, 1); return out; } } : { edit: lines => { const out = lines.slice(); out[w.line - 1] = swapWord(raw(w.line), w.b, 'AnyExit'); out.splice(v.line - 1, 1); out.splice(m.layers.length ? Math.max(...[...m.legendMap.values()].filter(e => !e.alias).map(e => e.line)) : w.line, 0, 'AnyExit = ' + w.b + ' or ' + v.b); return out; } });
				return;
			}
		}
		// ---- the clock
		const auto = [...m.levelTalk, ...m.notesAt.map((t, i) => ({ line: i + 1, text: t }))].find(q => /\b(even (if|when|while) (you|i|nobody|the player)[^.]{0,24}(still|nothing|wait|stop|stand|sit)|keeps? (running|moving|going|walking|flying|coming|swimming)[^.]{0,30}(all the time|by (itself|themselves)|on (its|their) own)|all the time|real ?-?time|every (half )?(a )?second|never stops?|without (pressing|a key|you moving))\b/i.test(q.text || ''));
		if (auto && !Object.keys(m.prelude).some(k => k === 'realtime_interval')) {
			const r = rules.find(q => !q.lhs.flat(2).some(x => me(x.name)) && q.rhs.flat(2).some(x => x.dir && !['no', 'stationary'].includes(x.dir)) && !q.lhs.flat(2).some(x => x.dir && x.dir !== 'no'));
			if (r) S('switch-realtime', Math.max(1, m.raw.findIndex(t => /^\s*(author|title)\b/i.test(t)) + 1), 0.92, 'The game only moves on when a key is pressed', 'You write "' + auto.text.replace(/\s+/g, ' ').trim().slice(0, 80) + '". But all rules, line ' + r.line + ' too, wait for a key press. Add this line at the top to let the game run by itself:  realtime_interval 0.5', { edit: lines => { const out = lines.slice(), at = m.raw.findIndex(t => /^\s*author\b/i.test(t)) + 1 || m.raw.findIndex(t => /^\s*title\b/i.test(t)) + 1; out.splice(at, 0, 'realtime_interval 0.5'); return out; }, related: [{ line: r.line, text: 'this rule should go on by itself' }] });
		}
		// ---- made at the start, but only after the first key
		if (!Object.keys(m.prelude).includes('run_rules_on_level_start') && maps.length) {
			const r = rules.find(q => q.late && q.rhs.length && !q.lhs.flat(2).some(x => me(x.name) || x.dir && x.dir !== 'no') && q.rhs.flat(2).some(x => x.dir !== 'no' && objsOf(x.name).length && !q.lhs.flat(2).some(y => low(y.name) === low(x.name) && y.dir !== 'no') && objsOf(x.name).every(o => !m.drawnAnywhere.has(o))) && maps.some(l => q.lhs.flat(2).filter(y => y.dir !== 'no').every(y => l.count(y.name) || objsOf(y.name).some(o => m.floor.has(o)))));
			if (r) {
				const x = r.rhs.flat(2).find(q => q.dir !== 'no' && objsOf(q.name).length && objsOf(q.name).every(o => !m.drawnAnywhere.has(o)));
				const told = new RegExp('(from the (start|beginning)|at the start|right away|straight away|everywhere|the rest)').test(all);
				S('switch-start', Math.max(1, m.raw.findIndex(t => /^\s*(author|title)\b/i.test(t)) + 1), told ? 0.92 : 0.2, 'There is no ' + x.name + ' until the first key press', 'Line ' + r.line + ' makes ' + x.name + ', but rules only run after a key is pressed. So when a level opens, there is none yet. Add this line at the top:  run_rules_on_level_start', { edit: lines => { const out = lines.slice(), at = m.raw.findIndex(t => /^\s*author\b/i.test(t)) + 1 || m.raw.findIndex(t => /^\s*title\b/i.test(t)) + 1; out.splice(at, 0, 'run_rules_on_level_start'); return out; }, related: [{ line: r.line, text: 'the rule that makes it' }] });
			}
		}
		m.emptyWin = m.wins.some(w => w.kind === 'no' && !w.b && me(w.a));
		// what else the notes explain
		const meant = /\b(two|both|twins?|pair|each other|together|cop(y|ies)|clones?|same time|of (me|you)|friends?|cousins?|brothers?|sisters?|three|every(one|body)|all (of )?(the|them))\b/.test(all);
		for (const q of book.notes) {
			if (q.kind === 'two-players' && (meant || m.players.size > 1)) q.confidence *= 0.4;
			if (q.kind === 'player-gone' && m.emptyWin) { q.confidence *= 0.3; delete q.check; }
		}
	}


	// What the parts of a game say about each other: a thing the rules need that
	// is never there, a rule that forgets the player, a win that uses the wrong name.
	function gapFindings(m, book) {
		const S = (kind, line, conf, title, text, more) => book.add('silent', kind, line, conf, title, text, Object.assign({ intent: true }, more));
		const rules = rules2(m), raw = n => m.raw[n - 1], low = m.low, me = n => isPlayerName(m, n);
		const objsOf = n => (m.meaning(n) || { objs: [] }).objs, yes = c => c.filter(x => x.dir !== 'no' && x.name !== '...');
		const edited = (r, change) => { const c = copyRule(r); change(c); const tail = (raw(r.line).match(/\s*(\/\/.*|\([^()]*\))\s*$/) || [''])[0]; return { after: raw(r.line).match(/^\s*/)[0] + ruleText(c) + (/->/.test(tail) ? '' : tail) }; };
		const things = [...m.objectMap.values()].filter(o => !o.phantom && !m.floor.has(o));
		const talk = [m.headTalk, ...m.levelTalk.map(l => l.text)].join(' . ').toLowerCase(), all = (m.notesAt.join(' . ') + ' . ' + talk).toLowerCase();
		const maps = m.maps.filter(l => l.rows.length > 1);
		if (!maps.length) return;
		const there = o => m.drawnAnywhere.has(o) || m.madeByRules.has(o);
		const inWins = o => m.wins.some(w => [w.a, w.b].some(n => n && objsOf(n).includes(o))), namedInWins = o => m.wins.some(w => [w.a, w.b].some(n => n && low(n) === o.key));
		const inRules = o => rules.some(r => [...r.lhs, ...r.rhs].flat(2).some(x => objsOf(x.name).includes(o)));
		const lines = (m.legend || []).filter(e => e.key.length === 1 && !e.op);
		const variants = [...m.players];
		const cut = t => '"' + t.replace(/\s+/g, ' ').trim().slice(0, 90) + '"';

		for (const r of rules) {
			const note = m.noteFor(r.line), t = note.toLowerCase();
			const L = r.lhs.flat(2).filter(x => x.dir !== 'no' && x.name !== '...'), R = r.rhs.flat(2).filter(x => x.dir !== 'no' && x.name !== '...');
			const cmds = r.commands.map(c => c[0]);
			// ---- needs something that is never there
			const never = L.find(x => objsOf(x.name).length && !(m.legendMap.has(low(x.name)) && !m.objectMap.has(low(x.name))) && !/^(nothing|none|nobody|empty)/i.test(x.name) && objsOf(x.name).every(o => !there(o) && !m.floor.has(o)));
			if (never && !book.notes.some(q => q.line === r.line && q.confidence >= 0.8)) {
				const v = objsOf(never.name)[0], here = variants.includes(v) && variants.find(o => m.drawnAnywhere.has(o)), e = here && lines.find(q => objsOf(q.key).length === 1 && objsOf(q.key)[0] === here);
				const src = rules.find(q => q !== r && q.rhs.flat(2).some(x => x.dir !== 'no') && saysName(m.noteFor(q.line), v.name));
				if (e) S('legend-wrong', e.line, 0.92, 'The game starts with ' + here.name, 'The letter ' + e.shown + ' puts ' + here.name + ' in the level. But the rule on line ' + r.line + ' waits for ' + v.name + ', and there never is one, so it does nothing. Write  ' + e.shown + ' = ' + v.name, { after: swapWord(raw(e.line), e.names[0], v.name), related: [{ line: r.line, text: 'waits for ' + v.name }] });
				else S('never-there', r.line, lines.some(q => objsOf(q.key).includes(v)) || cmds.includes('cancel') ? 0.45 : src ? 0.7 : 0.8, 'There is never a ' + never.name, 'This rule waits for ' + never.name + '. But none of your levels has one, and no rule makes one, so it never happens. Draw it in a level, or let another rule make it.');
			}
			{
				// ---- the player goes and the thing stays: the wrong one of the two
				r.rhs.forEach((g, i) => g.forEach((c, k) => {
					const was = yes((r.lhs[i] || [])[k] || []), now = yes(c), p = was.find(x => me(x.name)), x = was.find(q => !me(q.name));
					if (p && x && was.length === 2 && now.length === 1 && low(now[0].name) === low(x.name) && !m.emptyWin && !/\b(die|dies|dead|lose|caught|i disappear|killed|drown|sink|gone for good|disappear and)\b/.test(t || all)) for (const q of book.notes) if (q.line === r.line && /^(player-gone|thing-left)$/.test(q.kind)) {
						q.kind = 'player-gone'; q.confidence = 0.97; q.title = 'The wrong one disappears'; q.text = 'Only what is on the right side of a rule stays. Here that is ' + x.name + ', so ' + p.name + ' vanishes and ' + x.name + ' is left. Write ' + p.name + ' there instead of ' + x.name + '.';
						const c2 = copyRule(r); c2.rhs[i][k] = [Object.assign({}, now[0], { name: p.name })];
						q.fix = { line: r.line, before: raw(r.line), after: raw(r.line).match(/^\s*/)[0] + ruleText(c2) };
						delete q.edit; delete q.check;
					}
				}));
				// ---- should leave it alone
				const lost = r.rhs.length && L.find(x => !me(x.name) && !R.some(y => low(y.name) === low(x.name)));
				if (lost && L.some(x => me(x.name)) && /\b(leave (it|them|\w+) alone|just stop|don'?t (touch|take|pick|eat|break|hurt)|do(es)? ?n'?t (go away|disappear)|must ?n'?t|not allowed|blocks? (me|you)|can'?t (go|walk|get|pass)|solid)\b/.test(t) && !/unless|if|only|until/.test(t)) {
					const p = r.lhs.flat(2).find(x => me(x.name));
					S('thing-gone', r.line, 0.92, 'This rule removes ' + lost.name, 'Your note says ' + cut(note) + '. But ' + lost.name + ' is missing from the right side, and whatever is missing there is removed. To only stop the player, write ' + lost.name + ' there too, and ' + p.name + ' without an arrow.', edited(r, c => { c.rhs = c.lhs.map(g => g.map(q => q.filter(x => x.dir !== 'no').map(x => ({ dir: '', name: x.name })))); }));
				}
				// ---- stops nothing
				const same = r.lhs.length === 1 && r.rhs.length === 1 && ruleText(Object.assign({}, r, { commands: [] })).split(' -> ')[0].replace(/^.*?\[/, '[') === ruleText(Object.assign({}, r, { commands: [] })).split(' -> ')[1];
				const go = r.lhs.flat(2).find(x => me(x.name) && x.dir && x.dir !== 'action');
				const about = things.filter(o => L.some(x => objsOf(x.name).includes(o))).flatMap(o => m.notesAt.filter(q => q && saysName(q, o.name))).join(' . ').toLowerCase();
				if (same && go && go.dir !== '<' && !cmds.length && /\b(never|can'?t|cannot|not|won'?t|stops?|blocks?|no)\b/.test(t + ' . ' + about)) {
					for (const q of book.notes) if (q.line === r.line && /^(no-arrow-right|rule-nothing)$/.test(q.kind)) q.confidence *= 0.5;
					S('arrow-extra', r.line, 0.95, 'This rule doesn\'t stop ' + go.name, 'Both sides are the same, so ' + go.name + ' just walks on. To stop it, write ' + go.name + ' on the right side without the ' + go.dir + ' .', edited(r, c => { c.rhs.flat(2).forEach(x => { if (me(x.name)) x.dir = ''; }); }));
				}
				// ---- caught, and yet only "cancel"
				if (cmds.includes('cancel') && r.late && SAYS.lost.test(t.replace(/\bgot\b/, 'caught')) && !SAYS.blocked.test(t) && !book.notes.some(q => q.line === r.line && q.kind === 'command-wrong')) S('command-wrong', r.line, 0.92, '"cancel" only takes back the step', 'Your note says ' + cut(note) + '. With cancel nothing bad happens: the last step is taken back, as if there was a wall. To start the level again, write restart.', { after: raw(r.line).replace(/\bcancel\b/i, 'restart') });
				if (cmds.includes('restart') && L.some(x => x.dir === '>') && /\b(refuse|too (scary|hot|cold|high|steep|deep|wide)|won'?t go|no entry|keep(s)? out|stay(s)? out|just stop|doesn'?t want)\b/.test(t) && !SAYS.restart.test(t) && !SAYS.lost.test(t)) S('command-wrong', r.line, 0.88, '"restart" begins the whole level again', 'Your note says ' + cut(note) + '. But restart puts everything back to the start of the level. To only stop the step, write cancel.', { after: raw(r.line).replace(/\brestart\b/i, 'cancel') });
				// ---- the player is not in it
				if (!L.some(x => me(x.name)) && !L.some(x => x.dir) && r.lhs.length === 1 && r.lhs[0].length === 1 && L.length === 1 && !r.commands.length && r.rhs.length && !R.length && saysName(t, L[0].name) && L[0].name.toLowerCase() !== 'background' && /\b(i|you|me|player|walk|step|touch|pick|eat|collect|bump|over)\b/.test(t) && !SAYS.fall.test(t) && !/every (turn|step|move)|each (turn|step|move)|all the time|clear|wipe/.test(t) && objsOf(L[0].name).some(o => m.drawnAnywhere.has(o)) && ruleText(r).split('->')[0].replace('late', '').trim() !== ruleText(r).split('->')[1].trim())
					S('player-missing', r.line, 0.93, 'This rule doesn\'t look where the player is', 'It only says ' + L[0].name + ', so it happens to every ' + L[0].name + ' in the level at the first key press. Your note says ' + cut(note) + '. Put Player on the left side and on the right side too.', edited(r, c => { c.lhs[0][0].unshift({ dir: '', name: 'Player' }); c.rhs[0][0].unshift({ dir: '', name: 'Player' }); if (!c.late) { c.late = true; c.prefix.unshift('late'); } }));
				// ---- the wrong version of the player
				if (variants.length > 1) {
					const used = L.find(x => objsOf(x.name).length === 1 && variants.includes(objsOf(x.name)[0])), other = used && variants.find(v => v !== objsOf(used.name)[0] && m.madeByRules.has(v) && !rules.some(q => q.lhs.flat(2).some(x => x.dir !== 'no' && objsOf(x.name).length === 1 && objsOf(x.name)[0] === v)) && !namedInWins(v));
					const goes = L.some(x => !me(x.name) && !R.some(y => low(y.name) === low(x.name)));
					if (other && goes && !R.some(x => objsOf(x.name).includes(other)) && (SAYS.cond.test(t) || SAYS.spent.test(t))) S('wrong-object', r.line, 0.93, other.name + ' is never used', 'Another rule turns the player into ' + other.name + ', but no rule asks for it. This one works for ' + used.name + ', the player without anything. Write ' + other.name + ' on the left side.', edited(r, c => { c.lhs.flat(2).forEach(x => { if (low(x.name) === low(used.name)) x.name = other.name; }); }));
				}
				// ---- side by side, though it says on or in
				if (r.late && r.lhs.length === 1 && r.lhs[0].length === 2 && r.lhs[0].every(c => c.length === 1 && c[0].dir !== 'no' && c[0].name !== '...' && !c[0].dir) && r.rhs.length === 1) {
					const [a, b] = r.lhs[0].map(c => c[0]), A = objsOf(a.name), B = objsOf(b.name);
					if (A.length && B.length && !me(a.name) && !me(b.name) && A.every(o => B.every(z => z.layer !== o.layer)) && /\b(in|into|on|onto|over|inside|falls?|lands?|same|reach(es)?|fills?|hits?)\b/.test(t) && !/\b(next to|beside|near|adjacent|close|neighbou?r|around|touch(es|ing)?|side)\b/.test(t))
						S('next-to', r.line, 0.9, 'This happens next to ' + b.name + ', not on it', 'The | means "the square next door". So it happens as soon as ' + a.name + ' and ' + b.name + ' are side by side. For the same square, write both names together without the |.', edited(r, c => { c.lhs = [[c.lhs[0].flat()]]; c.rhs = [[c.rhs[0].flat()]]; }));
				}
				// ---- a square that stops one way of walking, told the other way round
				const p = r.lhs.length === 1 && r.lhs[0].length === 1 && r.lhs[0][0].find(x => me(x.name) && ['horizontal', 'vertical', 'up', 'down', 'left', 'right'].includes(x.dir));
				if (p && R.some(x => me(x.name) && !x.dir)) {
					const no = (t.match(/\b(?:never|not|can'?t|cannot|won'?t|don'?t|no)\b[^.,;]{0,20}?\b(up (?:and|or|&) down|sideways|left (?:and|or|&) right|vertical(?:ly)?|horizontal(?:ly)?)\b/) || [])[1];
					const want = no && (/up|vert/.test(no) ? 'vertical' : 'horizontal');
					if (want && ['horizontal', 'vertical'].includes(p.dir) && want !== p.dir) S('direction-wrong', r.line, 0.94, 'This rule stops the wrong direction', 'Your note says ' + cut(note) + '. But this rule stops ' + p.name + ' walking ' + (p.dir === 'vertical' ? 'up and down' : 'left and right') + '. Write ' + want + ' instead of ' + p.dir + '.', { after: swapWord(raw(r.line), p.dir, want) });
				}
				// ---- "no Pad" where it should be "nothing in the way"
				r.lhs.forEach((g, i) => g.forEach((c, k) => {
					if (c.length !== 1 || c[0].dir !== 'no' || !r.rhs[i]) return;
					const mover = r.rhs[i].flat().find(x => x.dir === '>' || x.dir === 'down');
					if (!mover || !/\b(empty|space|nothing|free|room|lands?|something|anything|stops?|until)\b/.test(t)) return;
					const M = objsOf(mover.name), X = objsOf(c[0].name);
					if (!M.length || !X.length || X.some(o => M.some(q => q.layer === o.layer) || o === m.wall || WALLISH.test(o.key) || [...m.players].some(p => p.layer === o.layer))) return;
					const g2 = [...m.legendMap.values()].find(e => e.key.length > 1 && e.op === 'or' && e.names.length > 1 && M.every(o => objsOf(e.key).includes(o)));
					S('wrong-object', r.line, 0.9, '"no ' + c[0].name + '" is not the same as empty', c[0].name + ' lies flat on the floor, so it was never in the way of ' + mover.name + '. This rule stops above every ' + c[0].name + ' instead. ' + (g2 ? 'Write no ' + g2.shown + ' .' : 'Name the things that are really in the way, like  no ' + (m.wall ? m.wall.name : 'Wall') + ' .'), g2 ? edited(r, q => { q.lhs[i][k][0].name = g2.shown; }) : {});
				}));
				if (SAYS.sideways.test(t) || SAYS.updown.test(t)) for (const q of book.notes) if (q.line === r.line && q.kind === 'one-direction') q.confidence *= 0.1;
			}
		}

		// ---- a rule should make something that nothing ever makes
		for (const o of things) {
			if (there(o) || inRules(o) || m.players.has(o)) continue;
			const src = [...m.notesAt, ...m.levelTalk.map(l => l.text)].find(q => q && saysName(q, o.name) && SAYS.become.test(q.toLowerCase()));
			if (!src || book.notes.some(q => q.kind === 'thing-not-made' && q.confidence > 0.5)) continue;
			const r = rules.find(q => q.rhs.length && q.lhs.flat(2).some(x => x.dir !== 'no' && !me(x.name) && saysName(src, x.name) && !q.rhs.flat(2).some(y => low(y.name) === low(x.name))));
			if (!r) continue;
			let at = null;
			r.lhs.forEach((g, i) => g.forEach((c, k) => { if (yes(c).some(x => !me(x.name) && saysName(src, x.name)) && r.rhs[i] && r.rhs[i][k]) at = [i, k]; }));
			if (at) S('thing-not-made', r.line, 0.93, 'Nothing ever makes ' + o.name, 'You write ' + cut(src) + '. But ' + o.name + ' isn\'t in this rule or in any other, so it never appears. Write ' + o.name + ' in that square on the right side.', edited(r, c => { c.rhs[at[0]][at[1]].push({ dir: '', name: o.name }); }));
		}

		// ---- the win condition is about the wrong thing
		for (const w of m.wins) {
			if (!m.meaning(w.a) || w.b && !m.meaning(w.b)) continue;
			const A = objsOf(w.a), used = things.filter(o => m.removed.has(o) && !m.players.has(o) && !A.includes(o) && maps.every(l => l.has.has(o)) && !inWins(o));
			if (w.kind === 'no' && !w.b && (A.every(o => !m.drawnAnywhere.has(o)) || A.every(o => m.madeByRules.has(o)) && maps.some(l => !l.count(w.a))) && used.length === 1) {
				S('win-wrong-thing', w.line, 0.95, 'This is true before you start', 'There is no ' + w.a + ' when ' + (A.some(o => m.drawnAnywhere.has(o)) ? 'level ' + maps.find(l => !l.count(w.a)).number : 'the level') + ' begins, so ' + cut(raw(w.line)) + ' is true at once and you win. What your rules use up is ' + used[0].name + '. Did you mean  No ' + used[0].name + ' ?', { after: swapWord(raw(w.line), w.a, used[0].name) });
				for (const q of book.notes) if (/^(win-absent|win-already)$/.test(q.kind) && q.line === w.line) q.confidence *= 0.7;
			}
			// a rule that ought to take it away leaves it
			if (w.kind === 'no' && !w.b && A.every(o => !m.removed.has(o))) {
				const r = rules.find(q => q.lhs.flat(2).some(x => me(x.name)) && q.lhs.some((g, i) => g.some((c, k) => yes(c).some(x => low(x.name) === low(w.a) || objsOf(x.name).every(o => A.includes(o))) && q.rhs[i] && yes(q.rhs[i][k] || []).some(x => !x.dir && objsOf(x.name).every(o => A.includes(o))))) && !q.commands.length);
				if (r && !A.every(o => m.players.has(o)) && (!r.rhs.length || r.rhs.flat(2).some(x => me(x.name))) && !book.notes.some(q => q.line === r.line && /^(player-gone|two-brackets)$/.test(q.kind) && q.confidence > 0.9)) S('thing-left', r.line, 0.95, w.a + ' stays where it is', 'You win when every ' + w.a + ' is gone. But this rule has ' + w.a + ' on the right side too, and whatever is on the right side stays. Take it out there.', Object.assign(edited(r, c => { c.rhs = c.rhs.map(g => g.map(q => q.filter(x => !objsOf(x.name).length || !objsOf(x.name).every(o => A.includes(o))))); }), { related: [{ line: w.line, text: 'the win condition' }] }));
			}
			// one thing in every level that nothing uses, and the player should end up on something
			const lone = things.filter(o => !inWins(o) && !inRules(o) && o !== m.wall && !WALLISH.test(o.key) && !m.players.has(o) && [...m.players].every(p => p.layer !== o.layer) && maps.every(l => l.has.get(o) === 1));
			if (lone.length === 1 && w.b && (me(w.a) || me(w.b)) && !book.notes.some(q => q.line === w.line && q.confidence >= 0.8)) {
				const odd = me(w.a) ? w.b : w.a;
				if (objsOf(odd).some(o => m.removed.has(o) || inRules(o))) {
					S('win-wrong-thing', w.line, 0.95, 'Nothing uses ' + lone[0].name, 'Every level has one ' + lone[0].name + ', but no rule and no win condition mentions it. Did you mean ' + lone[0].name + ' here, instead of ' + odd + '?', { after: swapWord(raw(w.line), odd, lone[0].name) });
					for (const q of book.notes) if (q.kind === 'thing-gone') q.confidence *= 0.8;
				}
			}
		}

		// ---------------------------------------------------- one rule at a time
		const single = x => objsOf(x.name).length === 1 ? objsOf(x.name)[0] : null;
		const solidWith = o => [...m.players].some(p => p.layer === o.layer);
		for (const r of rules) {
			const t = m.noteFor(r.line).toLowerCase(), sure = book.notes.some(q => q.line === r.line && q.confidence >= 0.85);
			const words = r.prefix.filter(p => p !== 'late' && p !== 'rigid' && p !== 'random');
			const cells = r.lhs.length === 1 ? r.lhs[0] : [], first = cells[0] || [], next = cells[1] || [];
			const me0 = first.find(x => me(x.name) && x.dir !== 'no');
			const blocks = r.commands.some(c => c[0] === 'cancel') || r.rhs.length === 1 && !!me0 && !!me0.dir && r.rhs.flat(2).some(x => me(x.name) && !x.dir);
			// ---- "only on X", "unless X": the rule that stops you must say  no X
			if (blocks && me0) {
				const yesX = r.lhs.flat(2).find(x => !me(x.name) && x.dir !== 'no' && single(x) && !solidWith(single(x))), negX = r.lhs.flat(2).find(x => x.dir === 'no' && single(x));
				const X = yesX && single(yesX), told = X && m.notesAt.concat(m.levelTalk.map(l => l.text)).find(q => q && saysName(q, X.name) && new RegExp('\\b(only|unless|except|apart from|need(s)?|without)\\b[^.!?;]{0,40}' + spoken(X.name), 'i').test(q) && !new RegExp('\\b(not|never|n\'t|no)\\b[^.!?;]{0,12}' + spoken(X.name), 'i').test(q));
				if (told && !negX) S('condition-missing', r.line, 0.95, 'This rule needs the word "no"', 'You write ' + cut(told) + '. But this rule stops ' + me0.name + ' where there is a ' + X.name + ', and lets it go everywhere else. It should be the other way round: write  no ' + X.name + ' .', edited(r, c => { c.lhs.flat(2).forEach(x => { if (single(x) === X && !x.dir) x.dir = 'no'; }); }));
				// ---- the direction in front is the other one of the two
				const near = t || (rules.length < 4 ? m.headTalk.toLowerCase() : '');
				const no = (near.match(/\b(?:never|not|can'?t|cannot|cant|won'?t|don'?t|no)\b[^.,;]{0,20}?\b(up (?:and|or|&) down|sideways|left (?:and|or|&) right)\b/) || [])[1];
				const want = no && (/up/.test(no) ? 'vertical' : 'horizontal');
				if (want && words.length === 1 && ['horizontal', 'vertical'].includes(words[0]) && words[0] !== want) S('direction-wrong', r.line, 0.96, 'This rule stops the wrong direction', 'You write ' + cut(t ? m.noteFor(r.line) : m.headTalk) + '. But this rule is about walking ' + (want === 'vertical' ? 'left and right' : 'up and down') + '. Write ' + want + ' instead of ' + words[0] + '.', { after: swapWord(raw(r.line), words[0], want) });
			}
			// ---- goes on "until it hits": the arrow must be there on the right side as well
			if (cells.length === 2 && first.length === 1 && first[0].dir === '>' && !me(first[0].name) && r.rhs.length === 1 && r.rhs[0].length === 2 && !r.rhs[0][0].length && r.rhs[0][1].some(x => x.name === first[0].name && !x.dir) && !r.commands.length && (SAYS.on.test(t || all) || /\b(forever|all the way|slid|until|till|flies|fly)/.test(t || all)))
				S('arrow-missing', r.line, 0.94, first[0].name + ' stops after one square', (t ? 'Your note says ' + cut(t) + '. But' : 'It should keep going. But') + ' on the right side ' + first[0].name + ' has no arrow, so it has stopped there. Write  > ' + first[0].name + ' .', edited(r, c => { c.rhs[0][1].forEach(x => { if (x.name === first[0].name) x.dir = '>'; }); }));
			// ---- an empty square in a rule means "whatever is there"
			if (!r.late && cells.length === 2 && first.length === 1 && !me(first[0].name) && !next.length && r.rhs.length === 1 && r.rhs[0].length === 2 && !r.rhs[0][0].length && r.rhs[0][1].some(x => x.name === first[0].name) && single(first[0])) {
				const o = single(first[0]), way = things.filter(q => q !== o && q.layer === o.layer && m.drawnAnywhere.has(q));
				if (way.length) S('condition-missing', r.line, 0.93, 'An empty square means "whatever is there"', 'So this rule puts ' + o.name + ' in the next square even when ' + list(way.slice(0, 2).map(q => q.name), 'or') + ' is there, and wipes that out. Say what must not be there:  ' + [...way, o].slice(0, 4).map(q => 'no ' + q.name).join(' '), edited(r, c => { c.lhs[0][1] = [...way, o].map(q => ({ dir: 'no', name: q.name })); }));
			}
			// ---- eats everything next to it before the player has taken a step
			if (!r.late && !words.length && cells.length === 2 && me0 && first.length === 1 && !me0.dir && next.length === 1 && !next[0].dir && single(next[0]) && solidWith(single(next[0])) && r.rhs.length === 1 && r.rhs[0].length === 2 && r.rhs[0][0].length === 1 && !r.rhs[0][1].length && !r.commands.length && !/\b(next to|beside|near|touch|around|close)\b/.test(t + ' ' + all) && !sure)
				S('no-arrow-left', r.line, 0.86, 'This happens without walking into ' + next[0].name, 'There is no arrow, so every ' + next[0].name + ' beside ' + me0.name + ' goes at any key press, on all four sides. For walking into it, write  > ' + me0.name + '  on both sides.', edited(r, c => { c.lhs[0][0][0].dir = '>'; c.rhs[0][0][0].dir = '>'; }));
			// ---- digs through the outside wall, and nothing is about the thing inside it
			if (me0 && next.length === 1 && next[0].dir !== 'no' && single(next[0]) && single(next[0]) === m.wall && r.rhs.length === 1 && r.rhs[0][1] && !r.rhs[0][1].length) {
				const other = things.filter(o => o !== m.wall && solidWith(o) && !m.players.has(o) && m.drawnAnywhere.has(o) && !inRules(o) && !inWins(o));
				if (other.length === 1 && !saysName(t, next[0].name)) S('wrong-object', r.line, 0.93, 'This takes away ' + next[0].name + ', not ' + other[0].name, next[0].name + ' is what goes all the way round your level. No rule mentions ' + other[0].name + ', so that one just blocks the way. Did you mean ' + other[0].name + ' here?', edited(r, c => { c.lhs[0][1][0].name = other[0].name; }));
			}
			// ---- it wants the thing on the ground, and that is gone once it is picked up
			if (!r.late && me0) {
				const K = first.find(x => !me(x.name) && !x.dir && single(x)), up = K && rules.find(q => q !== r && q.late && q.lhs.length === 1 && q.lhs[0].length === 1 && q.lhs[0][0].some(x => me(x.name)) && q.lhs[0][0].some(x => x.dir !== 'no' && single(x) === single(K)) && !q.rhs.flat(2).some(x => single(x) === single(K)));
				const made = up && up.rhs.flat(2).find(x => !me(x.name) && single(x) && !up.lhs.flat(2).some(y => y.dir !== 'no' && single(y) === single(x)));
				if (made) S('wrong-object', r.line, 0.95, 'By then it is a ' + made.name, 'When the player picks up ' + K.name + ', line ' + up.line + ' turns it into ' + made.name + '. So there is never a ' + K.name + ' with the player when this rule looks. Write ' + made.name + ' here.', Object.assign(edited(r, c => { c.lhs.concat(c.rhs).flat(2).forEach(x => { if (low(x.name) === low(K.name)) x.name = made.name; }); }), { related: [{ line: up.line, text: 'picks it up' }] }));
			}
			// ---- the same rule twice: the word in front was not changed
			const twin = rules.find(q => q.line < r.line && words.length === 1 && ['up', 'down', 'left', 'right'].includes(words[0]) && q.prefix.join() === r.prefix.join() && ruleText(Object.assign({}, q, { prefix: [] })).split('->')[0] === ruleText(Object.assign({}, r, { prefix: [] })).split('->')[0] && ruleText(q) !== ruleText(r));
			const against = { up: 'down', down: 'up', left: 'right', right: 'left' }[words[0]];
			if (twin && !rules.some(q => q.prefix.includes(against))) S('copy-half', r.line, 0.95, 'This still says ' + words[0], 'Line ' + twin.line + ' begins with ' + words[0] + ' as well and waits for the same thing. Did you mean ' + against + ' here?', { after: swapWord(raw(r.line), words[0], against), related: [{ line: twin.line, text: 'the other one' }] });
		}
		// ---- a letter that forgets the ground, where the ground matters
		for (const r of rules) {
			const f = r.lhs.length === 1 && r.commands.some(c => c[0] === 'cancel') && r.lhs[0].length === 2 && r.lhs[0][1].length === 1 && r.lhs[0][1][0].dir === 'no' && single(r.lhs[0][1][0]);
			if (!f || !r.lhs[0][0].some(x => me(x.name))) continue;
			for (const e of lines) {
				const O = e.names.map(n => objsOf(n)[0]).filter(Boolean);
				if (O.length !== 1 || O[0] === f || m.floor.has(O[0]) || m.players.has(O[0]) || O[0].layer === f.layer || solidWith(O[0]) || !m.drawnAnywhere.has(O[0])) continue;
				if ((m.legend || []).some(q => q !== e && q.key.length === 1 && q.names.length > 1 && q.names.some(n => objsOf(n)[0] === f))) S('legend-half', e.line, 0.95, 'There is no ' + f.name + ' under ' + O[0].name, 'The letter ' + e.shown + ' is only ' + O[0].name + '. Line ' + r.line + ' stops the player wherever there is no ' + f.name + ', so nobody can get to it. Write  ' + e.shown + ' = ' + e.names[0] + ' and ' + f.name, { after: raw(e.line).replace(/(=\s*\S+)/, '$1 and ' + f.name), related: [{ line: r.line, text: 'stops the player' }] });
			}
		}
		// ---- "No X" about something that nothing takes away, or X that has to go somewhere but only ever goes away
		for (const w of m.wins) {
			const A = objsOf(w.a), gone = things.filter(o => m.removed.has(o) && !solidWith(o) && !m.players.has(o) && !A.includes(o) && maps.every(l => l.has.has(o)) && !inWins(o));
			if (w.kind === 'no' && !w.b && A.length && A.every(o => !m.removed.has(o) && m.drawnAnywhere.has(o)) && rules.some(r => r.names.some(x => objsOf(x.name).some(o => A.includes(o)))) && gone.length === 1 && !rules.some(r => r.lhs.flat(2).some(x => x.dir !== 'no' && me(x.name)) && r.lhs.flat(2).some(x => x.dir !== 'no' && low(x.name) === low(w.a)) && r.rhs.flat(2).some(x => low(x.name) === low(w.a))))
				S('win-never', w.line, 0.95, 'Nothing ever removes ' + w.a, 'So ' + cut(raw(w.line)) + ' can never be true. What your rules take away is ' + gone[0].name + '. Did you mean  No ' + gone[0].name + ' ?', { after: swapWord(raw(w.line), w.a, gone[0].name) });
			if (w.kind === 'all' && w.b && A.length && A.every(o => m.removed.has(o) && !m.moved.has(o) && !m.madeByRules.has(o)) && solidWith(A[0]) && !rules.some(r => r.lhs.flat(2).some(x => x.dir === '>' && me(x.name)) && r.lhs.flat(2).some(x => x.dir !== 'no' && objsOf(x.name).some(o => A.includes(o)))) && !objsOf(w.b).some(o => m.moved.has(o) || m.madeByRules.has(o)))
				S('win-wrong-thing', w.line, 0.95, w.a + ' never gets there', 'Your rules make ' + w.a + ' disappear, but none of them moves it. So it can\'t be on ' + w.b + '. To win when they are all gone, write  No ' + w.a + ' .', { after: raw(w.line).replace(/\ball\b.*?\bon\s+\S+/i, 'No ' + w.a) });
		}

		// ---- a picture with one row that is too short or too long
		for (const o of things) {
			const rows = o.sprite || [], wide = rows.map(q => q.length), usual = wide.slice().sort((a, b) => wide.filter(q => q === b).length - wide.filter(q => q === a).length)[0];
			const odd = wide.map((w, i) => i).filter(i => wide[i] !== usual);
			if (rows.length >= 4 && odd.length === 1 && o.spriteLines) S('sprite-size', o.spriteLines[odd[0]], 0.58, 'One row of the picture of ' + o.name + ' has a different length', 'This row has ' + wide[odd[0]] + ' numbers or dots, and the others have ' + usual + '. So the picture comes out a little wrong. Make them the same.');
		}

		// ---- a setting that needs a number
		for (const k of ['again_interval', 'realtime_interval', 'key_repeat_interval', 'animate_interval', 'zoomscreen', 'flickscreen']) {
			const v = m.prelude[k], at = m.raw.findIndex(q => new RegExp('^\\s*' + k + '\\b', 'i').test(q)) + 1;
			if (v === undefined || !at) continue;
			const screen = /screen/.test(k), ok = screen ? /^\s*\d+\s*[x×,\s]\s*\d+/i.test(String(v)) : /^\s*\d*\.?\d+/.test(String(v));
			if (!screen && /^\s*\d+,\d+/.test(String(v))) S('prelude-value', at, 0.93, 'Write the number with a point', 'The game can\'t read a comma in a number. Write  ' + k + ' ' + String(v).trim().replace(',', '.') + ' .', { after: raw(at).replace(',', '.') });
			else if (!ok) S('prelude-value', at, 0.93, k + ' needs ' + (screen ? 'a size' : 'a number'), 'This line has to say how ' + (screen ? 'many squares wide and high, like' : 'many seconds, like') + '  ' + k + ' ' + (screen ? '9x7' : k === 'realtime_interval' ? '0.5' : '0.1') + ' .', { after: (raw(at).match(/^\s*/)[0]) + k + ' ' + (screen ? '9x7' : k === 'realtime_interval' ? '0.5' : '0.1') });
			else if (!screen && parseFloat(v) > 10) S('prelude-value', at, 0.85, k + ' is in seconds', parseFloat(v) + ' means the game waits ' + parseFloat(v) + ' seconds each time. Try a small number, like 0.1 .', { after: raw(at).replace(/[\d.]+/, k === 'realtime_interval' ? '0.5' : '0.1') });
		}
	}

	// Games whose turns go wrong: rules that never stop, stop too soon, feed
	// themselves, reach too far or not far enough. Most of these read the shape of a
	// rule first and only then ask the notes; where it can be seen in play it is played.
	// ---- the right idea about too little, too much, or the wrong thing: what a rule, a list
	// or a win condition covers, held against the notes and against the rules next to it
	function scopeFindings(m, book) {
		const S = (kind, line, conf, title, text, more) => book.add('silent', kind, line, conf, title, text, Object.assign({ intent: true }, more));
		const rules = rules2(m), raw = n => m.raw[n - 1], low = m.low, me = n => isPlayerName(m, n);
		const objsOf = n => (m.meaning(n) || { objs: [] }).objs, yes = c => c.filter(x => x.dir !== 'no' && x.name !== '...');
		const edited = (r, change) => { const c = copyRule(r); change(c); const tail = (raw(r.line).match(/\s*(\/\/.*|\([^()]*\))\s*$/) || [''])[0]; return { after: raw(r.line).match(/^\s*/)[0] + ruleText(c) + (/->/.test(tail) ? '' : tail) }; };
		const damp = (line, kinds, k) => { for (const q of book.notes) if ((line === null || q.line === line) && kinds.test(q.kind)) q.confidence *= k; };
		const said = [...m.notesAt, m.headTalk, ...m.levelTalk.map(l => l.text)].filter(Boolean);
		const clauses = said.flatMap(t => t.split(/(?<=[.!?;])\s+|\s+but\s+|,\s+(?=but|and)/i)).filter(Boolean);
		const cut = t => { t = t.replace(/\s+/g, ' ').trim(); return '"' + (t.length > 80 ? t.slice(0, 77) + '...' : t) + '"'; };
		const wordsOf = n => String(n).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[\s_\d]+/).filter(w => w.length > 2);
		// "The guard" for GuardRight, "keys" for KeyInPocket
		const speaks = (q, n) => saysName(q, n) || wordsOf(n).filter(w => !/^(left|right|down|open|shut|closed|off|the|with|red|blue|green|full|in)$/.test(w)).some(w => new RegExp('\\b' + esc(w) + '(e?s)?\\b', 'i').test(q));
		const has = (r, k) => r.commands.some(c => c[0] === k);
		const drawn = [...m.objectMap.values()].filter(o => !o.phantom && m.drawnAnywhere.has(o) && !m.floor.has(o) && o !== m.wall);
		const lists = [...m.legendMap.values()].filter(e => e.key.length > 1 && !e.alias && e.op !== 'and' && objsOf(e.key).length > 1 && e.line);
		const covers = (r, o) => [...r.lhs, ...r.rhs].flat(2).some(x => x.dir !== 'no' && objsOf(x.name).includes(o));
		const inWins = o => m.wins.some(w => [w.a, w.b].some(n => n && objsOf(n).includes(o)));
		const joinPlayer = o => src => {
			const from = m.layers[o.layer], to = m.layers[[...m.players][0].layer], left = from.names.filter(n => low(n) !== o.key);
			return src.flatMap((t, i) => i === from.line - 1 ? (left.length ? [left.join(', ')] : []) : i === to.line - 1 ? [t.replace(/[\s,]*$/, '') + ', ' + o.name] : [t]);
		};
		const addRule = text => ({ edit: src => { const out = src.slice(); out.splice(rules[rules.length - 1].line, 0, text); return out; } });
		if (!rules.length || rules.length > 22) return;
		const last = rules[rules.length - 1];

		const FAR = /\b(no matter how far|how(ever)? far|any distance|from (far|a distance|across)|in (a |one |the same )?(straight )?line with|line of sight|all the way across|across the (room|pit|gap|screen|board)|flies|long range)\b/i;
		const SLOW = /\b(one (square|step|tile|space|cell) (at a time|every|each|per)|(takes?|moves?|goes|walks?) one (step|square|tile|space)|each (step|turn|move|time)|every (step|turn|move|time) )\b/i;
		const dots = rules.some(r => r.lhs.flat(2).some(x => x.name === '...'));

		for (const r of rules) {
			const note = m.noteFor(r.line), t = note.toLowerCase(), L = r.lhs.flat(2).filter(x => x.dir !== 'no' && x.name !== '...'), R = r.rhs.flat(2).filter(x => x.dir !== 'no' && x.name !== '...');
			const cells = r.lhs.length === 1 ? r.lhs[0] : [];
			// ---- "no matter how far away", and the rule only looks next door
			if (!dots && cells.length === 2 && yes(cells[0]).length && yes(cells[1]).length && !has(r, 'cancel') && !r.lhs.flat(2).some(x => x.dir === '>' || x.dir === '<')) {
				const other = L.filter(x => !me(x.name)), shoots = L.some(x => x.dir === 'action' && me(x.name));
				const q = clauses.find(q => FAR.test(q) && (other.some(x => speaks(q, x.name)) || shoots && /\b(shoot|arrow|throw|laser|fire|press|beam|grab|hook)/i.test(said.join(' '))));
				if (q && L.some(x => me(x.name))) { damp(null, /^level-stuck$/, 0.5); S('far-missing', r.line, 0.93, 'This only works right next to each other', 'You write ' + cut(q) + '. But the | means "the square next door". For any distance, put three dots in a square of their own, on both sides of the rule.', edited(r, c => { c.lhs[0].splice(1, 0, [{ dir: '...', name: '...' }]); if (c.rhs.length) c.rhs[0].splice(1, 0, [{ dir: '...', name: '...' }]); })); }
			}
			// ---- carried along, but only once per key press
			if (!r.late && cells.length === 1 && L.some(x => me(x.name) && x.dir === 'stationary') && R.some(x => me(x.name) && x.dir) && L.length > 1 && !rules.some(q => has(q, 'again'))) {
				const on = L.find(x => !me(x.name)).name;
				damp(r.line, /^rule-idle$/, 0.3);
				S('again-missing', r.line, 0.92, 'This happens only once', 'The rules run when a key is pressed. So ' + on + ' moves the player one square at most, and then everything waits for the next key. Write again at the end, and it goes on by itself until nothing moves any more.', { after: raw(r.line).replace(/\s*(\(.*\)|\/\/.*)?\s*$/, x => ' again' + x.replace(/\s+$/, '')) });
			}
			// ---- one step a turn, and the rule keeps going
			if (has(r, 'again') && !L.some(x => me(x.name))) {
				const mover = R.find(x => x.dir && x.dir !== 'stationary'), q = mover && clauses.find(q => SLOW.test(q) && speaks(q, mover.name) && !/\buntil|keeps? (going|moving|sliding)\b/i.test(q));
				if (q) S('again-extra', r.line, 0.94, '"again" makes it keep going', 'You write ' + cut(q) + '. The word again asks for another turn straight away, so ' + mover.name + ' goes on and on after one key press. Take it out.', { after: raw(r.line).replace(/\s*\bagain\b/i, '') });
			}
			// ---- the pocket is not emptied, the berry is not taken
			const same = L.filter(x => !me(x.name) && !x.dir && R.some(y => low(y.name) === low(x.name) && !y.dir));
			if (r.rhs.length === r.lhs.length && !has(r, 'cancel')) {
				const USED = /\b(us(es?|ed|ing) up|used|spends?|costs?|only (works|good) (once|for one)|goes away|is gone|(one|a) \w+ (for|per) (each|every)|(one|each|every) \w+ (only )?(opens|unlocks) (only )?one)\b/i;
				for (const x of same) {
					const g = r.lhs.findIndex(row => row.some(c => c.includes(x))), changed = L.some(y => y !== x && !me(y.name) && !R.some(z => low(z.name) === low(y.name)));
					if (!changed) continue;
					if (USED.test(t) && speaks(t, x.name) && r.lhs[g].length === 1) { S('thing-left', r.line, 0.94, x.name + ' is not used up', 'Your note says ' + cut(note) + '. But ' + x.name + ' is on the right side too, and whatever is on the right side stays. Take it out there.', edited(r, c => { c.rhs = c.rhs.map(row => row.map(cell => cell.filter(y => low(y.name) !== low(x.name)))); })); break; }
					const withMe = r.lhs[g][0].some(y => me(y.name)) && r.lhs[g].length === 1 && r.lhs.length > 1;
					if (withMe && /\b(pick|eat|collect|take|grab|gather|get|catch|fills?)/.test(t) && speaks(t, x.name)) { damp(null, /^(all-at-once|thing-gone)$/, 0.4); S('thing-left', r.line, 0.95, x.name + ' is never taken away', x.name + ' is on both sides of the arrow, so it stays where it is. Then the rule finds the same ' + x.name + ' again, and again, until nothing is left to change. Take ' + x.name + ' out of the right side.', edited(r, c => { c.rhs = c.rhs.map(row => row.map(cell => cell.filter(y => low(y.name) !== low(x.name)))); })); break; }
				}
			}
			// ---- a rule for one, though there is a list of all of them
			for (const x of L) {
				const o = m.objectMap.has(low(x.name)) && objsOf(x.name)[0];
				if (!o || L.filter(y => objsOf(y.name).includes(o)).length > 1 || !m.objectMap.has(low(x.name))) continue;
				const g = lists.find(e => objsOf(e.key).includes(o)), G = g ? objsOf(g.key) : [];
				if (!g || (m.wins.concat().some(w => [w.a, w.b].some(n => n && low(n) === g.key)) || rules.some(q => q.names.some(y => low(y.name) === g.key))) && !m.players.has(o)) continue;
				const left = G.filter(y => y !== o && m.drawnAnywhere.has(y) && !rules.some(q => covers(q, y)));
				if (!left.length || left.length !== G.length - 1 || G.includes(m.wall) || G.some(y => WALLISH.test(y.key))) continue;
				if (m.players.has(o) && !left.every(y => maps(m).some(l => l.has.has(y) && l.has.has(o)))) continue; // two shapes of one player
				const near = t.split(/[.;!?]/).some(q => saysName(q, o.name) && /\bonly\b/.test(q));
				if (near) continue;
				damp(null, /^thing-idle$/, 0.4);
				S('wrong-object', r.line, 0.93, 'This only works for ' + o.name, 'You have a list called ' + g.shown + ', which means ' + list(G.map(q => q.name), 'or') + '. This rule names only ' + o.name + ', so nothing happens with ' + list(left.map(q => q.name), 'or') + '. Write ' + g.shown + ' here.', { after: swapWord(raw(r.line), x.name, g.shown) });
				break;
			}
			// ---- a list, where the rule next to it names the one: AnyKey for RedDoor, BlueKey for BlueDoor
			for (const x of L) {
				const G = objsOf(x.name);
				if (G.length < 2 || m.objectMap.has(low(x.name)) || me(x.name)) continue;
				for (const y of L) if (y !== x && objsOf(y.name).length === 1 && !me(y.name)) {
					const w = wordsOf(y.name), fit = G.filter(o => wordsOf(o.name).some(k => w.includes(k)));
					if (fit.length !== 1) continue;
					const like = rules.find(q => q !== r && G.some(o => o !== fit[0] && q.lhs.flat(2).some(z => low(z.name) === o.key) && q.lhs.flat(2).some(z => low(z.name) !== o.key && low(z.name) !== low(y.name) && wordsOf(z.name).some(k => wordsOf(o.name).includes(k)))));
					if (!like) continue;
					damp(null, /^rule-order$/, 0.4);
					S('wrong-object', r.line, 0.95, x.name + ' is too many things here', x.name + ' means ' + list(G.map(o => o.name), 'or') + '. So every one of them works for ' + y.name + '. The rule on line ' + like.line + ' names just one, and this one should too: write ' + fit[0].name + '.', { after: swapWord(raw(r.line), x.name, fit[0].name), related: [{ line: like.line, text: 'names just one' }] });
				}
			}
			// ---- the two sides don't add up: something comes from nowhere, or was moving on one side only
			if (r.rhs.length === r.lhs.length && r.rhs.every((g, i) => g.length === r.lhs[i].length) && !r.prefix.includes('random') && !book.notes.some(q => q.line === r.line && q.confidence >= 0.7)) {
				const onLeft = n => objsOf(n).some(o => L.some(y => objsOf(y.name).includes(o))), actor = L.find(x => me(x.name)), after = R.find(x => me(x.name));
				let gi = -1, ci = -1;
				const spot = x => { r.rhs.forEach((g, i) => g.forEach((c, j) => { if (c.includes(x)) { gi = i; ci = j; } })); return r.lhs[gi][ci]; };
				const put = (x, dir) => edited(r, c => { c.lhs[gi][ci].unshift({ dir, name: x.name }); });
				if (after && !actor && L.length && !L.some(x => rules.some(q => q !== r && q.lhs.flat(2).some(y => me(y.name)) && q.rhs.flat(2).some(y => y.dir !== 'no' && low(y.name) === low(x.name)))) && [...m.players].some(p => m.drawnAnywhere.has(p)) && !has(r, 'restart')) {
					spot(after);
					const what = L[0].name, d = r.late ? '' : after.dir && !['no', 'stationary'].includes(after.dir) ? after.dir : r.lhs[gi].length === 2 ? '>' : '';
					S('no-player-left', r.line, 0.95, after.name + ' is missing on the left side', 'The left side only looks for ' + what + '. So for every ' + what + ' in the level this makes a new ' + after.name + ', wherever the player is. Write ' + (d ? d + ' ' : '') + after.name + ' on the left side too.', put(after, d));
				} else if (actor && !r.late) {
					const born = R.find(x => !me(x.name) && ['>', '<', '^', 'v'].includes(x.dir) && !onLeft(x.name) && !spot(x).length);
					if (born && (actor.dir !== 'action' || dots && born.dir === '<') && gi >= 0) { spot(born); S('no-thing-left', r.line, 0.95, born.name + ' comes from nowhere', 'The left side has an empty square there, and that means "whatever is there". So this puts a new ' + born.name + ' in the next square, even when there was none. Write ' + born.name + ' in that square on the left side.', put(born, '')); }
					else if (after && !actor.dir && ['>', '<'].includes(after.dir) && cells.length === 2 && yes(cells[1]).length + yes(cells[0]).length > 2 - (yes(cells[1]).length ? 1 : 0) && yes(cells.find(c => !c.includes(actor))).length)
						S('no-arrow-left', r.line, 0.94, actor.name + ' needs an arrow on the left', 'Without it, this happens as soon as ' + actor.name + ' is next to ' + yes(cells.find(c => !c.includes(actor)))[0].name + ', whichever way the player goes. Write ' + after.dir + ' ' + actor.name + ' on the left side, for walking ' + (after.dir === '>' ? 'towards' : 'away from') + ' it.', edited(r, c => { c.lhs[0].flat().find(y => low(y.name) === low(actor.name)).dir = after.dir; }));
					else if (cells.length === 2 && ['^', 'v'].includes(actor.dir) && yes(cells.find(c => !c.includes(actor))).length && !/\b(past|beside|along|sideways|next to)\b/.test(t) && !(after && after.dir === actor.dir))
						S('arrow-wrong', r.line, 0.93, 'The arrow on ' + actor.name + ' points sideways', 'The ' + actor.dir + ' means ' + actor.name + ' is walking past ' + yes(cells.find(c => !c.includes(actor)))[0].name + ', not into it. Write > there.', edited(r, c => { c.lhs[0].flat().find(y => low(y.name) === low(actor.name)).dir = '>'; }));
				} else if (!actor && !r.late && cells.length === 2 && L.length === 1 && L[0].dir === '>' && cells[1].length === 0 && R.length === 2 && R.every(x => x.dir === '>') && yes(r.rhs[0][1]).length === 1) {
					const born = yes(r.rhs[0][1])[0];
					S('no-thing-left', r.line, 0.95, born.name + ' comes from nowhere', 'The left side has an empty square there, and that means "whatever is there". So this puts a new ' + born.name + ' in the next square, even when there was none. Write ' + born.name + ' in that square on the left side.', edited(r, c => { c.lhs[0][1].push({ dir: '', name: born.name }); }));
				} else if (!actor && !r.late && cells.length === 2 && r.rhs[0].length === 2 && yes(cells[0]).length === 1 && yes(cells[1]).length === 1 && low(yes(cells[0])[0].name) === low(yes(cells[1])[0].name) && yes(cells[0])[0].dir === '>' && R.length === 1 && low(R[0].name) === low(yes(cells[0])[0].name)) {
					const X = R[0].name, i = yes(r.rhs[0][0]).length ? 1 : 0;
					S('thing-gone', r.line, 0.94, 'One ' + X + ' disappears', 'There are two of them on the left side and only one on the right. So when one ' + X + ' is pushed against another, one is gone. Write > ' + X + ' in both squares on the right.', edited(r, c => { c.rhs[0][i] = [{ dir: '>', name: X }]; }));
				}
			}
			// ---- the player sets off one way and the right side turns it round
			const go = L.find(x => me(x.name) && ['>', '<'].includes(x.dir)), gone = go && R.find(x => me(x.name) && ['>', '<', '^', 'v'].includes(x.dir) && x.dir !== go.dir);
			if (gone && r.lhs.length === 1 && !clauses.some(q => /\b(bounc|back|knock|turn|ice|slip|wind|opposite|mirror|sideways|reverse|confus|drunk)/i.test(q)) && !book.notes.some(q => q.line === r.line && q.confidence >= 0.7))
				S('arrow-wrong', r.line, 0.92, 'The arrow on ' + gone.name + ' changes', 'On the left side it is ' + go.dir + ' and on the right side ' + gone.dir + ', so ' + gone.name + (gone.dir === '>' || gone.dir === '<' ? ' goes the other way instead of the way you walk.' : ' slips off to the side.') + ' Use ' + go.dir + ' on both sides.', edited(r, c => { c.rhs.flat(2).forEach(x => { if (low(x.name) === low(gone.name)) x.dir = go.dir; }); }));
			const bent = go && !gone && r.lhs.length === 1 && R.find(x => !me(x.name) && ['^', 'v'].includes(x.dir));
			if (bent && go.dir === '<' && R.some(x => me(x.name) && x.dir === '<') && !book.notes.some(q => q.line === r.line && q.confidence >= 0.7))
				S('arrow-wrong', r.line, 0.9, 'The arrow on ' + bent.name + ' points sideways', 'The ' + bent.dir + ' means "to the side of the way the player is going". To pull ' + bent.name + ' along, use < like on the player.', edited(r, c => { c.rhs.flat(2).forEach(x => { if (low(x.name) === low(bent.name)) x.dir = '<'; }); }));
			// ---- the player only stands next to it
			if (!r.late && cells.length === 2 && L.length === 2 && L.some(x => me(x.name)) && !cells.flat().some(x => x.dir === 'no') && !m.exercise) {
				const P = L.find(x => me(x.name)), Q = L.find(x => !me(x.name)), stop = has(r, 'cancel') && !r.rhs.flat(2).length, same2 = !r.commands.length && R.length === 2 && R.every(x => !x.dir) && [0, 1].every(i => r.rhs[0] && r.rhs[0][i] && low((yes(r.rhs[0][i])[0] || { name: '' }).name) === low((yes(cells[i])[0] || { name: '-' }).name));
				const apart = Q && [...m.players].every(p => objsOf(Q.name).every(o => o.layer !== p.layer));
				if (P && Q && !Q.dir && (!P.dir && (stop || same2 && apart) || P.dir === '<' && stop) && !/\b(next to|beside|near|close|away|leave|stuck|hold)\b/.test(t)) {
					damp(r.line, /^(rule-nothing|rule-idle)$/, 0.4);
					S('no-arrow-left', r.line, 0.93, P.dir ? 'The < means walking away' : P.name + ' needs an arrow on the left', (P.dir ? 'So this stops ' + P.name + ' from leaving ' + Q.name + ', not from walking into it.' : stop ? 'Without it, this is about just standing next to ' + Q.name + '. Then every step is taken back and ' + P.name + ' is stuck there.' : 'Nothing is moving in this rule, so it stops nobody. ' + P.name + ' walks onto ' + Q.name + ' all the same.') + ' Write > ' + P.name + ' on the left side, for walking into it.', edited(r, c => { c.lhs[0].flat().find(y => low(y.name) === low(P.name)).dir = '>'; }));
				}
			}
			// ---- it is there from the start, so this happens at once
			if (r.late && cells.length === 1 && L.length === 1 && !cells.flat().some(x => x.dir === 'no') && !me(L[0].name) && r.commands.some(c => ['restart', 'win', 'cancel'].includes(c[0])) && !objsOf(L[0].name).some(o => m.madeByRules.has(o) && !m.moved.has(o)) && maps(m).length && maps(m).every(l => objsOf(L[0].name).some(o => l.has.has(o))))
				S('no-player-left', r.line, 0.95, 'This happens at every step', 'The rule only looks for ' + L[0].name + ', and there is one in the level all the time. So it happens at every key press, wherever the player is. If you mean the player touching it, write Player in the same square:  late [ Player ' + L[0].name + ' ]', edited(r, c => { c.lhs[0][0].unshift({ dir: '', name: 'Player' }); }));
			if (r.late && r.lhs.length === 1 && cells.length === 1 && L.length === 1 && me(L[0].name) && !cells.flat().some(x => x.dir === 'no') && r.commands.some(c => ['restart', 'cancel'].includes(c[0])))
				S('no-thing-left', r.line, 0.95, 'This happens at every step', 'The rule only looks for ' + L[0].name + ', and the player is always there. So the game goes back after every key press. Write what the player has to touch in the same square, next to ' + L[0].name + '.');
			// ---- "again" where something should happen
			if (r.commands.length === 1 && has(r, 'again') && !r.rhs.flat(2).length && L.length && !(L.some(x => me(x.name)) && rules.some(q => q !== r && [...q.lhs, ...q.rhs].flat(2).some(x => x.dir && x.dir !== 'no') && L.some(x => !me(x.name) && q.lhs.flat(2).some(y => low(y.name) === low(x.name)))))) {
				const words = [note, m.headTalk, ...m.levelTalk.map(l => l.text)].join(' . ').toLowerCase(), other = L.filter(x => !me(x.name)).map(x => x.name), stop = AVOID.test(words) ? false : SAYS.blocked.test(note.toLowerCase()) || NOTDO.test(note.toLowerCase());
				const lose = !stop && (SAYS.restart.test(words) || SAYS.lost.test(words) || AVOID.test(words) || other.some(n => DEADLY.test(low(n)))), want = stop ? 'cancel' : lose ? 'restart' : null;
				S('rule-nothing', r.line, 0.93, 'The word "again" does nothing here', (L.length > 1 ? 'When ' + list(L.map(x => x.name), 'and') + ' meet, ' : 'When there is a ' + L[0].name + ', ') + 'this rule only asks for another turn: that is all the word again does. ' + (want ? 'To ' + (stop ? 'stop the move' : 'begin the level again') + ', write ' + want + ' there.' : 'If the player should lose there, write restart. If it should stop the player, write cancel.'), Object.assign({ sure: true }, want ? edited(r, c => { c.commands = [[want]]; }) : {})).only = true;
			}
			// ---- pushes on by itself: nothing on the left is moving
			if (!r.late && cells.length === 2 && !L.some(x => x.dir || me(x.name)) && yes(cells[0]).length === 1 && yes(cells[1]).length === 1 && r.rhs.length === 1 && r.rhs[0].length === 2 && !r.prefix.some(p => /^(up|down|left|right|random)$/.test(p)) && !r.commands.length) {
				const a = yes(r.rhs[0][0]), b = yes(r.rhs[0][1]), p = yes(cells[0])[0], q = yes(cells[1])[0];
				if (a.length === 1 && b.length === 1 && a[0].dir === '>' && b[0].dir === '>' && low(a[0].name) === low(p.name) && low(b[0].name) === low(q.name))
					S('no-arrow-left', r.line, 0.94, 'Nobody has to push here', 'On the left side nothing is moving. So as soon as ' + (low(p.name) === low(q.name) ? 'one ' + p.name + ' and another are' : p.name + ' and ' + q.name + ' are') + ' side by side, they set off by themselves at every key press. Write > in front of the first ' + p.name + ', and it only happens when that one is pushed.', edited(r, c => { yes(c.lhs[0][0])[0].dir = '>'; }));
			}
			// ---- the pot goes away together with the first carrot
			if (cells.length === 1 && L.length === 2 && !L.some(x => me(x.name) || x.dir) && !R.length && r.rhs.length === 1 && !r.commands.length) for (const [A, B] of [L, L.slice().reverse()]) {
				const X = objsOf(A.name), Y = objsOf(B.name);
				if (!m.wins.some(w => w.kind === 'no' && !w.b && low(w.a) === low(A.name)) || rules.some(q => q !== r && (q.lhs.flat(2).some(x => x.dir !== 'no' && objsOf(x.name).some(o => X.includes(o))) && !q.rhs.flat(2).some(x => objsOf(x.name).some(o => X.includes(o)))))) continue;
				const n = (l, O) => O.reduce((k, o) => k + (l.has.get(o) || 0), 0), few = maps(m).find(l => n(l, Y) && n(l, Y) < n(l, X));
				if (!few || Y.some(o => m.madeByRules.has(o))) continue;
				damp(r.line, /^thing-(gone|left)$/, 0.4);
				S('thing-gone', r.line, 0.95, B.name + ' goes away too', 'Nothing is left on the right side, so ' + B.name + ' disappears together with the first ' + A.name + '. Then there is no place for the others, and to win every ' + A.name + ' has to go. Write ' + B.name + ' on the right side.', edited(r, c => { c.rhs = [[[{ dir: '', name: B.name }]]]; }));
			}
			// ---- steps onto a square and wipes out what stands there
			if (r.lhs.length === 1 && r.rhs.length === 1 && cells.length === r.rhs[0].length && cells.length > 1) cells.forEach((cell, i) => {
				for (const x of yes(r.rhs[0][i])) {
					const X = objsOf(x.name), here = yes(cell);
					if (X.length !== 1 || !here.length || here.some(y => objsOf(y.name).some(o => o.layer === X[0].layer)) || !yes(cells.flat()).some(y => low(y.name) === low(x.name))) continue;
					const no = cell.filter(y => y.dir === 'no').flatMap(y => objsOf(y.name)), base = objsOf(here[0].name);
					const hit = drawn.concat(m.wall || []).filter(o => o !== X[0] && o.layer === X[0].layer && !m.players.has(o) && !no.includes(o) && !rules.some(q => has(q, 'cancel') && covers(q, o))).filter(o => maps(m).some(l => l.rows.some(row => [...row].some(ch => { const g = m.glyph(ch); return g && g.op !== 'or' && g.objs.includes(o) && base.some(z => g.objs.includes(z)); }))));
					if (!hit.length || book.notes.some(q => q.kind === 'condition-missing' && q.line === r.line)) continue;
					S('condition-missing', r.line, 0.94, hit[0].name + ' is wiped out here', 'This puts ' + x.name + ' into the next square even when ' + hit[0].name + ' is there. Only one of them can be in a square, so ' + hit[0].name + ' disappears. Write  no ' + hit[0].name + '  in that square on the left side.', edited(r, c => { c.lhs[0][i].push({ dir: 'no', name: hit[0].name }); }));
				}
			});
			// ---- two rules that feed each other and are not joined
			const up = rules[rules.indexOf(r) - 1];
			if (up && !r.plus && up.late === r.late && r.lhs.length === 1 && up.lhs.length === 1 && r.rhs.length === 1 && up.rhs.length === 1) {
				const fresh = q => q.rhs.flat(2).filter(x => x.dir !== 'no' && !q.lhs.flat(2).some(y => y.dir !== 'no' && low(y.name) === low(x.name))).map(x => low(x.name)), keeps = q => q.lhs.flat(2).filter(x => x.dir !== 'no' && q.rhs.flat(2).some(y => low(y.name) === low(x.name))).map(x => low(x.name));
				const a = fresh(up), b = fresh(r);
				if (a.length === 1 && b.length === 1 && a[0] !== b[0] && keeps(r).includes(a[0]) && keeps(up).includes(b[0])) {
					const q = clauses.find(q => /\b(every|all|along|whole|everything|until|connected|spreads?|touch)\b/i.test(q) && !SLOW.test(q) && (wordsOf(a[0]).concat(wordsOf(b[0]), wordsOf(r.lhs[0][0][0] && r.lhs[0][0][0].name)).some(w => q.toLowerCase().includes(w.replace(/^lit/, '')))));
					damp(null, /^rule-idle$/, 0.5);
					S('plus-missing', r.line, q ? 0.94 : 0.6, 'These two rules have to work together', 'The rule above is finished before this one begins. What this one makes would set the other one off again, but its turn is over, so it stops part of the way. Put a + in front of this rule. Then the two are repeated together until nothing changes.', { after: raw(r.line).replace(/^(\s*)/, '$1+ '), related: [{ line: up.line, text: 'the rule it belongs to' }] });
				}
			}
		}

		// ---- the edge of the levels is drawn with something that is no wall
		const letters = m.legend.filter(e => e.key.length === 1 && e.names.length === 1 && e.line && objsOf(e.names[0]).length === 1), edge = new Map(), count = new Map();
		for (const l of maps(m)) l.rows.forEach((row, y) => [...low(row)].forEach((ch, x) => { count.set(ch, (count.get(ch) || 0) + 1); if (!y || !x || y === l.rows.length - 1 || x === row.length - 1) edge.set(ch, (edge.get(ch) || 0) + 1); }));
		const around = [...edge.values()].reduce((a, b) => a + b, 0), E1 = letters.find(e => (edge.get(low(e.key)) || 0) > around * 0.85), E2 = E1 && !WALLISH.test(low(E1.names[0])) && letters.filter(e => e !== E1 && WALLISH.test(low(e.names[0])));
		if (E2 && E2.length === 1 && (count.get(low(E2[0].key)) || 0) < count.get(low(E1.key)) / 3 && !(edge.get(low(E2[0].key)) > 0) && (rules.some(r => r.names.some(x => low(x.name) === low(E1.names[0]))) || inWins(objsOf(E1.names[0])[0])) && !/water|sea|river|lava|pit|void|space|hole|tree|forest/i.test(E1.names[0]))
			S('legend-swapped', E1.line, 0.94, 'These two letters look swapped', 'Your levels have ' + E1.shown + ' all around the edge, where walls go. But ' + E1.shown + ' stands for ' + E1.names[0] + ', and ' + E2[0].names[0] + ' is ' + E2[0].shown + '. Swap the two names.', { edit: src => src.map((t, i) => i === E1.line - 1 ? swapWord(t, E1.names[0], E2[0].names[0]) : i === E2[0].line - 1 ? swapWord(t, E2[0].names[0], E1.names[0]) : t), related: [{ line: E2[0].line, text: 'the other letter' }] });

		// ---- several + in a row: all of them have to go
		for (const n of book.notes.filter(q => q.kind === 'plus-extra')) {
			const i = rules.findIndex(r => r.line === n.line), run = [];
			for (let k = i; k < rules.length && rules[k].plus; k++) run.push(rules[k]);
			for (let k = i - 1; k >= 0 && rules[k].plus; k--) run.unshift(rules[k]);
			const all = run.length > 1 && run.every(r => book.notes.some(q => q.kind === 'plus-extra' && q.line === r.line));
			if (!all) continue;
			if (n.line === run[0].line) { delete n.fix; n.edit = src => src.map((t, k) => run.some(r => r.line === k + 1) ? t.replace(/^(\s*)\+\s*/, '$1') : t); n.title = 'The + makes these rules go round and round'; n.text = n.text.replace('Take out the +.', 'Take out the + on lines ' + list(run.map(r => String(r.line))) + '.'); }
			else n.confidence *= 0.9;
		}

		// ---- moves, but the walls don't stop it
		if (m.wall && [...m.players].some(p => p.layer === m.wall.layer)) for (const o of drawn) {
			if (o.layer === null || o.layer === m.wall.layer || m.players.has(o) || (m.drawnOn && m.drawnOn.has(o))) continue;
			const by = rules.filter(r => !r.late && r.rhs.flat(2).some(x => x.dir && !['no', 'stationary', 'action'].includes(x.dir) && objsOf(x.name).includes(o)));
			if (!by.length || by.some(r => r.lhs.flat(2).some(x => x.dir === 'no') || r.rhs.flat(1).some(c => c.some(x => me(x.name)) && c.some(x => objsOf(x.name).includes(o)))) || rules.some(r => has(r, 'cancel') && covers(r, o) || r.lhs.flat(2).some(x => objsOf(x.name).includes(m.wall)) && covers(r, o))) continue;
			const q = clauses.find(q => /\b(walls?|bump|blocks?|blocked|stops?|solid|against)\b/i.test(q) && speaks(q, o.name) || new RegExp('\\b' + spoken(m.wall.name) + 's?\\b', 'i').test(q) && /\b(they|them|it|bump)\b/i.test(q));
			if (clauses.some(q => /\b(through|fly|flies|float|over)\b/i.test(q) && speaks(q, o.name)) || !q) continue;
			const target = m.layers[m.wall.layer];
			S('crate-layer', m.layers[o.layer].line, 0.94, o.name + ' goes straight through ' + m.wall.name, 'You write ' + cut(q) + '. But things only bump into each other when they are on the same line of COLLISIONLAYERS, and ' + o.name + ' is not on the line with ' + m.wall.name + '. Move it to line ' + target.line + '.', { edit: joinPlayer(o), related: [{ line: target.line, text: m.wall.name + ' is here' }] });
		}

		// ---- the notes say it is dangerous, and touching it does nothing
		const DANGER = /\b(bites?|bitten|hurts?|kills?|deadly|dead|dies?|poison(ous)?|dangerous|don'?t (touch|step|let|get|bump)|start (again|over)|eats? you|catch(es)? you|careful|avoid|watch out|never touch|keep away|stay away)\b/i;
		if (m.wins.length) for (const o of drawn) {
			if (m.players.has(o) || inWins(o) || [...m.players].some(p => p.layer === o.layer) || rules.some(r => covers(r, o) && (r.lhs.flat(1).some(c => yes(c).some(x => me(x.name)) && yes(c).some(x => objsOf(x.name).includes(o))) || has(r, 'restart') || has(r, 'cancel') || r.lhs.some(g => g.length > 1 && g.some(c => yes(c).some(x => me(x.name))) && g.some(c => yes(c).some(x => objsOf(x.name).includes(o))))))) continue;
			const q = said.find(q => DANGER.test(q) && saysName(q, o.name) && !new RegExp('\\b(before|on|the|onto|into) (the )?' + spoken(o.name) + '\\b.*\\b(careful)', 'i').test(q));
			if (!q || drawn.some(z => z !== o && saysName(q, z.name) && rules.some(r => has(r, 'restart') && covers(r, z)))) continue;
			damp(null, /^thing-idle$/, 0.5);
			const text = 'late [ ' + ([...m.players].length > 1 || m.meaning('player') ? 'Player' : [...m.players][0].name) + ' ' + o.name + ' ] -> restart';
			S('rule-missing', last.line, 0.92, 'Nothing happens when you touch ' + o.name, 'You write ' + cut(q) + '. But no rule says what happens when the player and ' + o.name + ' are in the same square. Add this rule:  ' + text, addRule(text));
		}

		// ---- one shape turns into the other, and never back
		for (const r of rules) {
			if (r.lhs.length !== 1 || r.lhs[0].length !== 1 || r.rhs.length !== 1 || r.rhs[0].length !== 1) continue;
			const A = yes(r.lhs[0][0]), B = yes(r.rhs[0][0]), a = A.find(x => me(x.name)), b = B.find(x => me(x.name)), by = A.find(x => !me(x.name));
			if (A.length !== 2 || !a || !b || !by || low(a.name) === low(b.name) || objsOf(b.name).length !== 1 || objsOf(a.name).length !== 1) continue;
			if (rules.some(q => q !== r && q.rhs.flat(2).some(x => x.dir !== 'no' && low(x.name) === low(a.name)) && q.lhs.flat(2).some(x => x.dir !== 'no' && objsOf(x.name).includes(objsOf(b.name)[0])))) continue;
			const back = drawn.filter(o => o !== objsOf(by.name)[0] && !inWins(o) && !m.players.has(o) && !rules.some(q => covers(q, o)) && !WALLISH.test(o.key) && clauses.concat(said).some(q => saysName(q, o.name)));
			if (back.length !== 1) continue;
			const text = (r.late ? 'late ' : '') + '[ ' + b.name + ' ' + back[0].name + ' ] -> [ ' + a.name + ' ' + back[0].name + ' ]', q = clauses.find(q => saysName(q, back[0].name)) || said.find(q => saysName(q, back[0].name));
			damp(null, /^thing-idle$/, 0.5);
			S('rule-missing', r.line, 0.94, 'No rule turns ' + b.name + ' back into ' + a.name, 'This rule makes ' + b.name + ' out of ' + a.name + '. You write ' + cut(q) + ', but there is no rule about ' + back[0].name + '. Add it under this one:  ' + text, { edit: src => { const out = src.slice(); out.splice(r.line, 0, text); return out; } });
		}

		for (const w of m.wins) {
			// ---- "No Key", when it is the eggs that have to be collected
			const taken = rules.filter(r => r.lhs.length === 1 && r.lhs[0].length === 1 && r.rhs.length === 1 && yes(r.lhs[0][0]).length === 2 && r.lhs[0][0].some(x => me(x.name)) && !r.rhs.flat(2).some(x => !me(x.name)));
			if (w.kind === 'no' && !w.b && !me(w.a)) {
				const tool = rules.some(r => r.lhs.length > 1 && r.lhs.flat(2).some(x => low(x.name) === low(w.a)) && r.lhs.flat(2).some(x => !me(x.name) && low(x.name) !== low(w.a) && !r.rhs.flat(2).some(y => low(y.name) === low(x.name))));
				const free = taken.map(r => yes(r.lhs[0][0]).find(x => !me(x.name)).name).filter(n => !m.wins.some(q => [q.a, q.b].some(z => z && low(z) === low(n))) && low(n) !== low(w.a));
				const q = free.length === 1 && clauses.find(q => /\b(every|all|collect|each)\b/i.test(q) && saysName(q, free[0]));
				if (tool && q) S('win-wrong-thing', w.line, 0.95, 'You can win without ' + free[0], 'You write ' + cut(q) + '. But the win condition asks for ' + w.a + ', and nothing asks for ' + free[0] + '. Write  No ' + free[0] + ' .', { after: swapWord(raw(w.line), w.a, free[0]) });
			}
			// ---- "Some" for something the player does square by square
			if (w.kind === 'some' && w.b && !me(w.a) && !me(w.b)) for (const [x, y] of [[w.a, w.b], [w.b, w.a]]) {
				if (!objsOf(y).some(o => m.madeByRules.has(o) && !m.moved.has(o) && !m.drawnAnywhere.has(o)) || !objsOf(x).some(o => m.drawnAnywhere.has(o))) continue;
				const q = clauses.find(q => /\b(every|all|each|whole|everything)\b/i.test(q) && (speaks(q, x) || speaks(q, y)));
				damp(null, /^no-push-rule$/, 0.4);
				if (q) { S('win-some', w.line, 0.95, 'One ' + x + ' is enough to win', 'Some means "at least one". So the level is won as soon as a single ' + x + ' has ' + y + ' on it. You write ' + cut(q) + ', and for that the word is All.', { after: 'All ' + x + ' on ' + y }); break; }
			}
			// ---- the player has two shapes, and only one of them may win
			for (const n of [w.a, w.b]) {
				if (!n || !w.b || !me(n) || objsOf(n).length < 2) continue;
				const other = n === w.a ? w.b : w.a, P = objsOf(n), q = clauses.find(q => /\bonly\b/i.test(q) && P.filter(o => new RegExp('\\bonly (the |a |an |as (a |the )?)?' + spoken(o.name) + '\\b', 'i').test(q)).length === 1);
				if (!q || !(speaks(q, other) || /\b(win|finish|enter|leave|exit|sit|go home)\b/i.test(q))) continue;
				const only = P.find(o => new RegExp('\\bonly (the |a |an |as (a |the )?)?' + spoken(o.name) + '\\b', 'i').test(q));
				S('win-wrong-thing', w.line, 0.95, 'Any ' + n + ' can win here', n + ' means ' + list(P.map(o => o.name), 'or') + ', so each of them wins on ' + other + '. You write ' + cut(q) + '. Write ' + only.name + ' in place of ' + n + '.', { after: swapWord(raw(w.line), n, only.name) });
			}
		}
	}

	function turnFindings(m, book) {
		const S = (kind, line, conf, title, text, more) => book.add('silent', kind, line, conf, title, text, Object.assign({ intent: true }, more));
		const rules = rules2(m), raw = n => m.raw[n - 1], low = m.low, me = n => isPlayerName(m, n);
		const objsOf = n => (m.meaning(n) || { objs: [] }).objs, yes = c => c.filter(x => x.dir !== 'no' && x.name !== '...');
		const edited = (r, change) => { const c = copyRule(r); change(c); const tail = (raw(r.line).match(/\s*(\/\/.*|\([^()]*\))\s*$/) || [''])[0]; return { after: raw(r.line).match(/^\s*/)[0] + ruleText(c) + (/->/.test(tail) ? '' : tail) }; };
		const things = [...m.objectMap.values()].filter(o => !o.phantom && !m.floor.has(o));
		const said = [...m.notesAt, ...m.levelTalk.map(l => l.text)].filter(Boolean);
		const clauses = said.flatMap(t => t.split(/(?<=[.!?;])\s+|\s+but\s+|,\s+(?=but|and)/i)), talk = [m.headTalk, ...m.levelTalk.map(l => l.text)].join(' . ').toLowerCase();
		const maps = m.maps.filter(l => l.rows.length > 1);
		const cut = t => { t = t.replace(/\s+/g, ' ').trim(); return '"' + (t.length > 80 ? t.slice(0, 77) + '...' : t) + '"'; };
		const side = q => ruleText(Object.assign({}, q, { prefix: [], commands: [], plus: false })).toLowerCase().split(' -> ');
		const has = (r, k) => r.commands.some(c => c[0] === k);
		const damp = (line, kinds, k) => { for (const q of book.notes) if ((line === null || q.line === line) && kinds.test(q.kind)) q.confidence *= k; };
		const FAR = /\b(how far|far (away|off)|any distance|distance|straight line|in (a |one )?line|line of sight|along the (row|line)|all the way across|anywhere in the (row|line)|across the room|shoots?|laser|beam|long range)\b/;
		const TOUCH = /\b(touch(es|ing)?|next to|right in front|in front of|beside|adjacent|bump(s|ing)? into|walks? into|close to)\b/;
		const SLOW = /\b(one (square|step|tile|tree|space|cell|more) at a time|one (square|step|tile|tree|space|cell|more) (every|each|per|to|over|at)|one \w+ (every|each|per) (step|turn|move|time)|each (step|turn|move)|every (step|turn|move|time)|per (step|turn|move)|slowly|bit by bit)\b/;
		const inWins = o => m.wins.some(w => [w.a, w.b].some(n => n && objsOf(n).includes(o)));
		const inRules = o => rules.some(r => [...r.lhs, ...r.rhs].flat(2).some(x => objsOf(x.name).includes(o)));
		const solid = o => [...m.players].some(p => p.layer === o.layer);

		for (const r of rules) {
			const t = m.noteFor(r.line).toLowerCase(), L = r.lhs.flat(2).filter(x => x.name !== '...'), R = r.rhs.flat(2).filter(x => x.name !== '...');
			const words = r.prefix.filter(p => p !== 'late' && p !== 'rigid' && p !== 'random');
			const cells = r.lhs.length === 1 ? r.lhs[0] : [], out = r.rhs.length === 1 ? r.rhs[0] : [];
			// ---- the two sides are the same: the usual way to ask for one more turn
			if (r.rhs.length && !r.commands.length && L.length && side(r)[0] === side(r)[1]) {
				const more = m.prelude.again_interval !== undefined || SAYS.on.test(t) || /\b(until|till|keeps?|slid|all the way)\b/.test(talk);
				const pushy = cells.length === 2 && L.some(x => me(x.name) && x.dir);
				if (more && !pushy && !rules.some(q => q !== r && has(q, 'again') && side(q)[0] === side(r)[0])) {
					damp(r.line, /^rule-nothing$/, 0.3); damp(null, /^again-missing$/, 0.6);
					S('again-missing', r.line, 0.95, 'This rule needs the word "again"', 'Both sides are the same, so by itself it changes nothing. Such a rule is there to ask for one more turn, so that things keep going without a key press. Put again at the end.', { after: raw(r.line).replace(/\s*(\/\/.*|\([^()]*\))?\s*$/, x => ' again' + x.replace(/\s+$/, '')), sure: true });
				}
			}
			// ---- a square with only "no X" in brackets of its own
			r.lhs.forEach((g, i) => {
				if (r.lhs.length < 2 || g.length !== 1 || !g[0].length || g[0].some(x => x.dir !== 'no')) return;
				const X = g[0][0], O = objsOf(X.name);
				if (!O.length || O.some(o => m.floor.has(o)) || r.rhs[i] && r.rhs[i].flat().some(x => x.dir !== 'no')) return;
				const j = r.lhs.length === 2 ? 1 - i : -1, a = j >= 0 && r.lhs[j].length === 1 && r.lhs[j][0], b = a && r.rhs[j] && r.rhs[j].length === 1 && r.rhs[j][0];
				const turn = a && b && a.length === 1 && b.length === 1 && !a[0].dir && !b[0].dir && low(a[0].name) !== low(b[0].name) && !r.commands.length;
				if (r.lhs.length === 2) damp(r.line, /./, 0.5);
				S('no-alone', r.line, r.lhs.length === 2 ? 0.94 : 0.45, '[ no ' + X.name + ' ] is nearly always true', 'It means "there is a square without ' + X.name + '", and there always is one. It doesn\'t mean that all of them are gone.' + (turn ? ' Let ' + a[0].name + ' turn into ' + b[0].name + ' first, and put it back while there is still a ' + X.name + '.' : ''),
					turn ? { after: 'late [ ' + a[0].name + ' ] -> [ ' + b[0].name + ' ]\nlate [ ' + X.name + ' ] [ ' + b[0].name + ' ] -> [ ' + X.name + ' ] [ ' + a[0].name + ' ]', sure: true } : { sure: true });
			});
			// ---- "| |" is one square, "..." is any number
			for (const g of r.lhs) {
				const k = g.findIndex((c, i) => i > 0 && i < g.length - 1 && !c.length);
				if (k > 0 && g.length === 3 && yes(g[0]).length && yes(g[2]).length && FAR.test(t)) S('far-missing', r.line, 0.93, 'This only works with exactly one square in between', 'An empty square between the two | is one square, no more and no less. For any distance write three dots there:  | ... |', { after: raw(r.line).replace(/\|\s*\|/g, '| ... |') });
				const d = g.findIndex(c => c.length === 1 && c[0].name === '...');
				const pushes = d > 0 && g.length === 3 && g[0].some(x => me(x.name) && x.dir === '>') && g[2].length === 1 && !g[2][0].dir && out.length === 3 && out[2].some(x => x.dir === '>' && x.name === g[2][0].name);
				const near = TOUCH.test(t) || !t && d > 0 && yes(g[0]).some(x => clauses.some(q => saysName(q, x.name) && TOUCH.test(q.toLowerCase()) && !FAR.test(q.toLowerCase())));
				if (d > 0 && (near && !FAR.test(t) && !/\b(see|sees|shine|shoot|zap|fire)/.test(t) || pushes && !FAR.test(t + talk) && !/magnet|wind|blow|force|magic|telekin|laser|shoot|ghost/.test(talk)))
					S('far-extra', r.line, near ? 0.94 : 0.8, 'This works from any distance', 'The three dots mean "any number of squares in between", with anything on them. So a ' + yes(g[g.length - 1]).map(x => x.name).join(' ') + ' far away is meant as well. For things side by side, take out the dots and one | on both sides.', { after: raw(r.line).replace(/\.\.\.\s*\|\s*/g, '') });
			}
			// ---- what it makes sets it off again, all in one turn
			if (!has(r, 'again') && r.lhs.length === r.rhs.length && !r.plus) r.lhs.forEach((g, i) => {
				if (g.length !== 2 || !r.rhs[i] || r.rhs[i].length !== 2) return;
				for (const [a, b] of [[0, 1], [1, 0]]) {
					const F = yes(g[a]), T = yes(g[b]), F2 = yes(r.rhs[i][a]), T2 = yes(r.rhs[i][b]);
					if (F.length !== 1 || F[0].dir || me(F[0].name) || F2.length !== 1 || low(F2[0].name) !== low(F[0].name) || T2.length !== 1 || low(T2[0].name) !== low(F[0].name) || T2[0].dir) continue;
					if (T.length && low(T[0].name) === low(F[0].name)) continue;
					const told = SLOW.test(t) || clauses.some(q => SLOW.test(q.toLowerCase()) && /\b(spread|grow|burn|creep|crawl|flood|catch|jump|move|go)/i.test(q) && !/\b(beam|ray|laser|light)s?\b/i.test(q) && (saysName(q, F[0].name) || /\bspread/i.test(q)));
					if (yes(g[b]).length + g[b].length && R.some(x => !x.dir && L.some(y => y.dir === 'no' && low(y.name) === low(x.name)) && low(x.name) !== low(F[0].name))) continue; // it leaves a mark and looks for it
					// a thing with a rule that turns it into this one, and nothing that makes it
					const spare = rules.find(q => { const x = q !== r && q.lhs.length === 1 && q.lhs[0].length === 1 && q.lhs[0][0].length === 1 && q.rhs.length === 1 && q.rhs[0].length === 1 && q.rhs[0][0].length === 1 && low(q.rhs[0][0][0].name) === low(F[0].name) && objsOf(q.lhs[0][0][0].name); return x && x.length === 1 && !m.madeByRules.has(x[0]) && !m.drawnAnywhere.has(x[0]); });
					// or one that turns both of them into this one: [ Tree NewFire ] -> [ Fire ]
					const pair = !spare && T.length === 1 && rules.find(q => { const c = q !== r && q.lhs.length === 1 && q.lhs[0].length === 1 && yes(q.lhs[0][0]), z = c && c.length === 2 && q.rhs.length === 1 && q.rhs[0].length === 1 && c.find(y => low(y.name) !== low(T[0].name)), o = z && objsOf(z.name); return z && c.some(y => low(y.name) === low(T[0].name)) && q.rhs[0][0].some(y => low(y.name) === low(F[0].name)) && o.length === 1 && !m.madeByRules.has(o[0]) && !m.drawnAnywhere.has(o[0]); });
					if (pair) {
						const N = yes(pair.lhs[0][0]).find(y => low(y.name) !== low(T[0].name)).name;
						damp(pair.line, /^never-there$/, 0.3); damp(r.line, /^(thing-left|thing-gone)$/, 0.5);
						S('feeds-itself', r.line, 0.96, 'This rule goes on and on in one turn', 'A rule is repeated until it can do nothing more. The new ' + F[0].name + ' sets it off again, so ' + F[0].name + ' spreads as far as it can at once. Let it only leave the mark ' + N + ' and keep ' + T[0].name + '. Line ' + pair.line + ' then turns the two into ' + F[0].name + '.', edited(r, c => { c.rhs[i][b] = [{ dir: '', name: T[0].name }, { dir: '', name: N }]; }));
						break;
					}
					const S2 = spare && spare.lhs[0][0][0].name;
					if (!told && !spare) continue;
					if (spare) damp(spare.line, /^never-there$/, 0.3);
					damp(r.line, /^(thing-left|thing-gone)$/, 0.5);
					S('feeds-itself', r.line, 0.95, 'This rule goes on and on in one turn', 'A rule is repeated until it can do nothing more. The new ' + F[0].name + ' it makes sets it off again, so ' + F[0].name + ' spreads as far as it can at once. ' + (S2 ? 'Let it make ' + S2 + ' there, which the rule on line ' + spare.line + ' turns into ' + F[0].name + ' afterwards.' : 'Let it make another object there, and turn that into ' + F[0].name + ' in a rule after this one.'),
						S2 ? edited(r, c => { c.rhs[i][b].forEach(x => { if (low(x.name) === low(F[0].name)) x.name = S2; }); }) : {});
					break;
				}
			});
			// a thing that puts itself in the next square finds itself there, and goes on
			if (!has(r, 'again') && !r.commands.length && !r.late && cells.length === 2 && out.length === 2 && cells[0].length === 1 && !cells[0][0].dir && !me(cells[0][0].name) && !yes(cells[1]).length && !out[0].length && out[1].length === 1 && low(out[1][0].name) === low(cells[0][0].name) && !out[1][0].dir && SLOW.test(t) && !SAYS.on.test(t.replace(/\bkeeps?\b/g, '')))
				S('feeds-itself', r.line, 0.94, cells[0][0].name + ' goes all the way in one turn', 'This rule puts ' + cells[0][0].name + ' in the next square, finds it there and does it again, until something is in the way. For one square a turn, let it only start moving:  > ' + cells[0][0].name, edited(r, c => { c.lhs = [[c.lhs[0][0]]]; c.rhs = [[[{ dir: '>', name: cells[0][0].name }]]]; }));
			// a mark that says "done", which the rule itself doesn't look at
			for (const x of r.late ? [] : R) {
				const K = !x.dir && objsOf(x.name), k = K && K.length === 1 && K[0];
				if (!k || m.drawnAnywhere.has(k) || L.some(y => objsOf(y.name).includes(k)) || r.rhs.length < 2) continue;
				const users = rules.filter(q => q !== r && [...q.lhs, ...q.rhs].flat(2).some(y => objsOf(y.name).includes(k)));
				if (users.length !== 1 || users[0].rhs.flat(2).length || users[0].commands.length || users[0].lhs.flat(2).length !== 1) continue;
				const g = r.rhs.findIndex(q => q.some(c => c.includes(x))), c = r.rhs[g].findIndex(q => q.includes(x));
				S('feeds-itself', r.line, 0.95, 'This rule happens again and again in one turn', 'It puts down ' + x.name + ' to show that it is done, but it never looks at it. So it goes on until it can do nothing more. Write  no ' + x.name + '  in that square on the left side.', edited(r, q => { q.lhs[g][c].push({ dir: 'no', name: x.name }); }));
			}
			// ---- + joins a rule to the one above
			const up = rules[rules.indexOf(r) - 1];
			if (r.plus && up) {
				const fresh = (q, x) => x.dir !== 'no' && x.name !== '...' && !q.lhs.flat(2).some(y => y.dir !== 'no' && low(y.name) === low(x.name));
				const back = r.rhs.flat(2).find(x => fresh(r, x) && up.lhs.flat(2).some(y => y.dir !== 'no' && low(y.name) === low(x.name)));
				if (back) { damp(null, /^(rule-order|undo-each-other|rule-idle)$/, 0.4); S('plus-extra', r.line, /\b(every|all|along|everything|whole|spreads?|touching|connected|flows?|as far as)\b/.test(t + ' ' + m.noteFor(up.line).toLowerCase()) && !SLOW.test(t) ? 0.42 : 0.95, 'The + makes these two rules go round and round', 'A + at the start doesn\'t mean "and then". It joins this rule to the one above, and the two are repeated until nothing changes. This one makes ' + back.name + ', and that sets the other one off again in the same turn. Take out the +.', { after: raw(r.line).replace(/\+\s*/, ''), related: [{ line: up.line, text: 'the rule it is joined to' }] }); }
			}
			if (!r.plus && up && !r.late && !up.late && cells.length === 2 && up.lhs.length === 1 && up.lhs[0].length === 2) {
				const pass = q => { const a = q.lhs[0][0], b = q.lhs[0][1], z = q.rhs.length === 1 && q.rhs[0][1]; return a.length === 1 && b.length === 1 && a[0].dir === '>' && !b[0].dir && !me(a[0].name) && z && z.length === 1 && z[0].dir === '>' && low(z[0].name) === low(b[0].name) ? [low(a[0].name), low(b[0].name)] : null; };
				const p = pass(up), q = pass(r);
				if (p && q && p[0] === q[1] && p[1] === q[0] && p[0] !== p[1]) S('plus-missing', r.line, /\b(however|row|line|chain|train|many|each other|together|whole|long|and .* push)\b/.test(t + ' ' + m.noteFor(up.line).toLowerCase()) || clauses.some(z => /\b(however|in a row|a row of|chain|train|as many|whole)\b/i.test(z) && /push/i.test(z)) ? 0.94 : 0.45, 'These two rules have to work together', 'The first rule is finished before this one begins, so a push that goes from one kind to the other and back stops half way. Put a + in front of this rule. Then the two are repeated together until nothing changes.', { after: raw(r.line).replace(/^(\s*)/, '$1+ '), related: [{ line: up.line, text: 'the rule it belongs with' }] });
			}
			// ---- a command inside the words of a message
			const say = r.commands.find(c => c[0] === 'message'), hid = say && String(say[1] || '').match(/(?:^|[.!?,;]|\s)\s*(restart|again|cancel|win|checkpoint)\s*$/i);
			if (hid && !(/^win$/i.test(hid[1]) && !/[.!?,]\s*win$/i.test(say[1])) && !(/^again$/i.test(hid[1]) && !/[.!?]\s*again$/i.test(say[1])) && !/\b(to|r|and|press|please|you)\s+restart$/i.test(say[1]) && !has(r, hid[1].toLowerCase())) {
				const w = hid[1].toLowerCase();
				S('command-in-message', r.line, 0.96, '"' + hid[1] + '" is only shown as words', 'Everything after message is text for the player to read, so ' + w + ' does nothing here. Put ' + w + ' before message.', { after: raw(r.line).replace(new RegExp('\\s*\\b' + hid[1] + '\\s*$', 'i'), '').replace(/\bmessage\b/i, w + ' message') });
			}
			// ---- the player stops, though the rule lets it go on
			const one = !r.late && cells[0] && cells[0].find(x => me(x.name) && x.dir === '>'), after = one && out[0] && out[0].find(x => me(x.name));
			if (one && after && !after.dir && !r.commands.length && cells.length === 2 && cells[1].length && cells[1].every(x => x.dir === 'no') && !out[1].length && out[0].some(x => x.dir !== 'no' && !cells[0].some(y => low(y.name) === low(x.name))) && !/\b(can'?t|cannot|stop|not|never)\b/.test(t))
				S('player-stays', r.line, 0.95, one.name + ' stops here', 'On the right side ' + one.name + ' has lost its >, and that takes the step back. Write > ' + one.name + ' there too.', edited(r, c => { c.rhs[0][0].forEach(x => { if (low(x.name) === low(after.name)) x.dir = '>'; }); }));
			if (one && after && !after.dir && !r.commands.length && r.lhs.length === 1 && cells.length === 1 && out.length === 1 && cells[0].some(x => !me(x.name) && x.dir !== 'no' && !out[0].some(y => low(y.name) === low(x.name))) && !/\b(can'?t|cannot|stops?|stuck|sticky|slow|not|never|stays?|first|dig|instead)\b/.test(t))
				S('player-stays', r.line, 0.9, one.name + ' stops here', 'On the right side ' + one.name + ' has lost its >, and that takes the step back. Write > ' + one.name + ' there too.', edited(r, c => { c.rhs[0][0].forEach(x => { if (low(x.name) === low(after.name)) x.dir = '>'; }); }));
			// ---- "moving" for "walking into it"
			const any = cells.length === 2 && cells[0].length === 1 && me(cells[0][0].name) && cells[0][0].dir === 'moving' && cells[1].length === 1 && !cells[1][0].dir && out.length === 2 && out[1].find(x => low(x.name) === low(cells[1][0].name) && x.dir);
			if (any && !/\b(past|next to|beside|near|close)\b/.test(t)) S('no-arrow-left', r.line, 0.92, '"moving" means any direction', 'So this happens whenever ' + cells[0][0].name + ' walks next to ' + any.name + ', even past it or away from it. For walking into it, write > in place of moving, everywhere in this rule.', { after: raw(r.line).replace(/\bmoving\b/gi, '>') });
			// ---- the word in front names the wrong pair of directions
			if (words.length === 1 && ['horizontal', 'vertical'].includes(words[0]) && !has(r, 'cancel') && R.some(x => x.dir && x.dir !== 'no')) {
				const axis = q => { const h = /\b(left (and|or|&) right|sideways|side to side)\b/.test(q), v = /\bup (and|or|&) down\b/.test(q); return h === v || /\b(not|never|can'?t|cannot|no) (go |be |move |pushed |walk |slide )*(left|sideways|up|side)/.test(q) ? null : h ? 'horizontal' : 'vertical'; };
				const X = R.find(x => x.dir && x.dir !== 'no' && !me(x.name)), named = X && clauses.map(q => saysName(q, X.name) ? axis(q.toLowerCase()) : null).filter(Boolean);
				const want = named && named.length ? (new Set(named).size === 1 ? named[0] : null) : axis(t);
				if (want && want !== words[0]) {
					damp(null, /^one-direction$/, 0.2);
					S('direction-wrong', r.line, 0.95, '"' + words[0] + '" is the other way', words[0] + ' means ' + (words[0] === 'vertical' ? 'up and down' : 'left and right') + '. Your note says ' + (want === 'vertical' ? 'up and down' : 'left and right') + (X ? ' for ' + X.name : '') + ', and the word for that is ' + want + '.', { after: swapWord(raw(r.line), words[0], want) });
				}
				if (want) damp(r.line, /^one-direction$/, 0.2);
			}
			// ---- one thing turned into another, and the first is still there
			if (cells.length === 1 && out.length === 1 && !r.commands.length) {
				const A = yes(cells[0]), B = yes(out[0]), made = B.find(x => !A.some(y => low(y.name) === low(x.name))), kept = B.filter(x => A.some(y => low(y.name) === low(x.name)) && !me(x.name));
				if (A.length === 2 && B.length === 2 && made && kept.length === 1 && !A.some(x => me(x.name))) {
					const K = kept[0].name, k = spoken(K), text = said.join(' . ');
					const gone = new RegExp('\\b' + k + '\\b[^.,;]{0,30}\\b(is|are|gets?|goes?|both)\\s+(both\\s+)?(gone|away|used up|removed|destroyed|vanish|disappear)|\\b' + k + '\\b[^.,;]{0,25}\\b(vanish|disappear|sink)(s|es)?\\b|\\b(both|two) (are )?(gone|vanish|disappear)', 'i');
					if (gone.test(text) && objsOf(K).some(solid)) S('thing-left', r.line, 0.95, K + ' is still there afterwards', K + ' is on the right side too, and whatever is on the right side stays. So it still stands in the way on top of the ' + made.name + '. Take ' + K + ' out of the right side.', edited(r, c => { c.rhs[0][0] = c.rhs[0][0].filter(x => low(x.name) !== low(K)); }));
				}
			}
			// ---- a list where the notes speak of one of them
			for (const x of L) {
				if (x.dir === 'no') continue;
				const G = objsOf(x.name);
				if (G.length < 2 || G.length > 4 || m.objectMap.has(low(x.name))) continue;
				const near = t.split(/(?<=[.!?;])\s+|\s+but\s+/), own = near.filter(q => G.some(o => saysName(q, o.name)));
				const only = G.filter(o => near.some(q => new RegExp('\\bonly (the |a )?' + spoken(o.name), 'i').test(q)));
				const not = G.filter(o => own.some(q => saysName(q, o.name) && /\b(don'?t|doesn'?t|do not|not|never|can'?t|cannot)\b/.test(q))), yep = G.filter(o => own.some(q => saysName(q, o.name) && !/\b(don'?t|doesn'?t|do not|not|never|can'?t|cannot)\b/.test(q)));
				const O = only.length === 1 && G.length - 1 > 0 ? only[0] : yep.length === 1 && not.length && !not.includes(yep[0]) && not.length + 1 === G.length ? yep[0] : null;
				if (!O || L.some(y => objsOf(y.name).length === 1 && objsOf(y.name)[0] === O)) continue;
				damp(r.line, /^(thing-left|thing-gone)$/, 0.4);
				S('wrong-object', r.line, 0.95, x.name + ' means the others as well', x.name + ' stands for ' + list(G.map(o => o.name), 'or') + ', so this rule works for all of them. Your note is only about ' + O.name + '. Write ' + O.name + ' in place of ' + x.name + '.', edited(r, c => { [...c.lhs, ...c.rhs].flat(2).forEach(y => { if (low(y.name) === low(x.name)) y.name = O.name; }); }));
			}
			// ---- a rule for one, and a list with the others next to it
			const pr = cells.length === 2 && cells[0].some(x => me(x.name) && x.dir === '>') && cells[1].length === 1 && !cells[1][0].dir && out.length === 2 && out[1].some(x => x.dir === '>' && low(x.name) === low(cells[1][0].name)) && objsOf(cells[1][0].name);
			if (pr && pr.length === 1) {
				const G = [...m.legendMap.values()].find(e => e.key.length > 1 && !e.alias && e.op !== 'and' && objsOf(e.key).includes(pr[0]) && objsOf(e.key).length > 1 && m.wins.some(w => [w.a, w.b].some(n => n && low(n) === e.key)) && objsOf(e.key).every(o => o === pr[0] || solid(o) && m.drawnAnywhere.has(o) && !inRules(o)));
				if (G) S('wrong-object', r.line, 0.95, 'Only ' + pr[0].name + ' can be pushed', list(objsOf(G.key).filter(o => o !== pr[0]).map(o => o.name)) + ' just block the way, and to win you need them as well. You have a name for all of them: write ' + G.shown + ' in place of ' + cells[1][0].name + '.', edited(r, c => { [...c.lhs, ...c.rhs].flat(2).forEach(y => { if (low(y.name) === low(cells[1][0].name)) y.name = G.shown; }); }));
				const X = cells[1][0].name, row = clauses.find(q => /\b(whole|entire|long|any) (row|line|stack|train)|\b(row|line|train) of|however many|as many as|several (at once|in a row)|no matter how many/i.test(q) && (saysName(q, X) || /\bpush|shove/i.test(q)));
				if (row && !/\b(can'?t|cannot|not|never|only one)\b/i.test(row) && !rules.some(q => q.lhs.some(g => g.length > 1 && g.filter(c => c.some(x => x.dir !== 'no' && objsOf(x.name).includes(pr[0]))).length > 1)))
					S('chain-missing', r.line, 0.94, 'Only one ' + X + ' can be pushed at a time', 'No rule passes the push on from one ' + X + ' to the next, so two in a row are stuck. Add this rule under it:  [ > ' + X + ' | ' + X + ' ] -> [ > ' + X + ' | > ' + X + ' ]', { after: raw(r.line) + '\n[ > ' + X + ' | ' + X + ' ] -> [ > ' + X + ' | > ' + X + ' ]' });
			}
			// ---- the player puts itself in the next square, whatever is there
			if (one && cells.length === 2 && cells[0].length === 1 && !cells[1].length && out.length === 2 && out[1].some(x => low(x.name) === low(one.name)) && !out[0].some(x => me(x.name))) {
				const way = things.filter(o => solid(o) && !m.players.has(o) && (m.drawnAnywhere.has(o) || m.madeByRules.has(o)));
				const G = way.length > 1 && [...m.legendMap.values()].find(e => e.key.length > 1 && !e.alias && e.op !== 'and' && way.every(o => objsOf(e.key).includes(o)) && !objsOf(e.key).some(o => !solid(o)));
				if (way.length) S('condition-missing', r.line, 0.94, 'An empty square means "whatever is there"', 'So ' + one.name + ' goes there even when ' + list(way.slice(0, 2).map(o => o.name), 'or') + ' is in it, and wipes that out. ' + 'Write  ' + (G ? 'no ' + G.shown : way.slice(0, 4).map(o => 'no ' + o.name).join(' ')) + '  in that square on the left side.', edited(r, c => { c.lhs[0][1] = (G ? [G.shown] : way.map(o => o.name)).map(n => ({ dir: 'no', name: n })); }));
			}
			// ---- a thing has to be under it, but the two share a line of layers
			const on = cells.length === 2 && cells[0].length === 1 && ['>', 'moving'].includes(cells[0][0].dir) && !me(cells[0][0].name) && objsOf(cells[0][0].name).length === 1 && objsOf(cells[0][0].name)[0];
			if (on && !yes(cells[1]).length && (has(r, 'cancel') || out.length === 2 && out[0].some(x => low(x.name) === low(cells[0][0].name) && !x.dir))) for (const x of cells[1]) {
				const U = objsOf(x.name);
				if (U.length !== 1 || U[0] === on || U[0].layer !== on.layer || U[0] === m.wall || m.moved.has(U[0]) || !m.drawnAnywhere.has(U[0])) continue;
				damp(null, /^(wrong-object|rule-order)$/, 0.5);
				S('same-layer', m.layers[on.layer].line, 0.95, on.name + ' can never be on top of ' + U[0].name, 'Things on one line of COLLISIONLAYERS can\'t share a square, so ' + U[0].name + ' stands in the way of ' + on.name + ' instead of lying under it. Give ' + U[0].name + ' a line of its own, above this one.', moveToOwnLayer(m, U[0]));
			}
		}

		// ---- things that move without a key press
		const alive = [...said, m.headTalk].find(q => /\b(all )?(by|on) (themselves|itself|their own|its own)\b|\b(once|twice|\w+ times) (a|every|each|per) second\b|\bevery (half |single )?(a )?second\b|\b(even (if|when|while)|while) (you|the player|nobody|no one) (stands? still|don'?t move|do(es)? nothing|waits?|moves?)\b|\bdon'?t stand still\b|\breal ?time\b/i.test(q));
		if (alive && !book.notes.some(q => q.kind === 'switch-realtime') && m.prelude.realtime_interval === undefined && m.sectionLine.objects && rules.some(r => !r.lhs.flat(2).some(x => me(x.name)) && r.rhs.flat(2).some(x => x.dir && x.dir !== 'no' && !me(x.name))) && !rules.some(r => has(r, 'again'))) {
			const sec = /\btwice (a|every|each|per) second|half (a )?second/i.test(alive) ? '0.5' : /\b(once|every) (a |per |single )?second/i.test(alive) ? '1' : '0.5';
			let at = 0;
			m.raw.forEach((t, i) => { if (i < m.sectionLine.objects - 1 && /^\s*(title|author|homepage|noaction|run_rules_on_level_start|again_interval|require_player_movement|key_repeat_interval|background_color|text_color)\b/i.test(t)) at = i + 1; });
			if (at) S('switch-realtime', at, /second|still|time/i.test(alive) ? 0.95 : 0.8, 'Nothing moves until you press a key', 'You write ' + cut(alive.trim()) + ', but the rules only run after a key press. For a game that goes on by itself, add this line at the top:  realtime_interval ' + sec, { after: raw(at) + '\nrealtime_interval ' + sec });
		}

		// ---- an object that nothing makes, named after another one
		if (rules.length && rules.length < 15) for (const o of things) {
			if (m.drawnAnywhere.has(o) || inRules(o) || inWins(o) || m.players.has(o) || o.layer === null) continue;
			const from = things.find(q => q !== o && q.key.length > 2 && o.key.includes(q.key) && m.drawnAnywhere.has(q)), by = from && [...m.moved].find(q => !m.players.has(q) && q.layer !== from.layer);
			if (!from || !by || m.madeByRules.size && rules.some(r => r.lhs.flat(2).some(x => x.dir !== 'no' && objsOf(x.name).includes(from)) && r.lhs.flat(2).some(x => objsOf(x.name).includes(by)))) continue;
			const last = rules[rules.length - 1], line = 'late [ ' + by.name + ' ' + from.name + ' ] -> [ ' + o.name + ' ]';
			S('thing-not-made', last.line, 0.88, 'No rule ever makes ' + o.name, 'You made an object ' + o.name + ', but no rule and no level uses it. If a ' + by.name + ' should turn ' + from.name + ' into it, add this rule:  ' + line, { after: raw(last.line) + '\n' + line });
		}

		// ---- two letters that stand for each other's word: L = BeltRight, R = BeltLeft
		const wordsOf = n => n.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[\s_]+/), single = (m.legend || []).filter(e => e.key.length === 1 && e.names.length === 1 && e.line);
		for (const a of single) for (const b of single) if (b.line > a.line) {
			const A = wordsOf(a.names[0]), B = wordsOf(b.names[0]), k = A.findIndex((w, i) => w !== B[i]);
			if (A.length !== B.length || k < 0 || A.filter((w, i) => w !== B[i]).length !== 1 || A.length < 2) continue;
			if (low(a.key) !== B[k][0] || low(b.key) !== A[k][0] || A[k][0] === B[k][0] || book.notes.some(q => q.kind === 'legend-swapped')) continue;
			S('legend-swapped', a.line, 0.95, 'These two letters look swapped', a.shown + ' stands for ' + a.names[0] + ' and ' + b.shown + ' for ' + b.names[0] + '. So wherever you drew ' + a.shown + ' in a level, there is a ' + a.names[0] + '. Change the two names round.', { edit: src => src.map((t, i) => i === a.line - 1 ? swapWord(t, a.names[0], b.names[0]) : i === b.line - 1 ? swapWord(t, b.names[0], a.names[0]) : t), related: [{ line: b.line, text: 'the other letter' }] });
		}

		// ---- the message asks for more than the win conditions do
		if (m.wins.length && m.wins.length < 3 && rules.length && maps.length) {
			const free = things.filter(o => !inWins(o) && o !== m.wall && !WALLISH.test(o.key) && !m.players.has(o) && maps.every(l => l.has.has(o)));
			const pushed = free.filter(o => m.moved.has(o) && !m.removed.has(o)), spots = free.filter(o => !inRules(o) && !solid(o) && !/floor|ground|carpet|path|grass|tile|sand|snow|water/.test(o.key));
			if (pushed.length === 1 && spots.length === 1 && pushed[0].layer !== spots[0].layer && !rules.some(r => r.late && r.lhs.flat(2).some(x => objsOf(x.name).includes(pushed[0])))) {
				const A = spots[0], B = pushed[0], last = m.wins[m.wins.length - 1], less = maps.every(l => l.has.get(A) <= l.has.get(B));
				const line = less ? 'All ' + A.name + ' on ' + B.name : 'All ' + B.name + ' on ' + A.name, names = said.some(q => saysName(q, A.name) || saysName(q, B.name));
				S('win-missing', last.line, names ? 0.93 : 0.7, 'You can win without the ' + A.name, 'Nothing here asks for ' + B.name + ' on ' + A.name + ', so the player can leave them alone and still win. Add a line under this one:  ' + line, { after: raw(last.line) + '\n' + line });
			}
		}

		// ---- the thing to stand on is changed by the step onto it
		for (const w of m.wins) if (w.b && (me(w.a) || me(w.b))) {
			const X = me(w.a) ? w.b : w.a, O = objsOf(X);
			const r = O.length && rules.find(q => q.late && q.lhs.length === 1 && q.lhs[0].length === 1 && q.lhs[0][0].some(x => me(x.name)) && q.lhs[0][0].some(x => x.dir !== 'no' && objsOf(x.name).length && O.every(o => objsOf(x.name).includes(o))) && q.rhs.length && !q.rhs.flat(2).some(x => O.some(o => objsOf(x.name).includes(o))) && q.lhs[0][0].filter(x => x.dir !== 'no').length === 2);
			if (!r || O.some(o => m.madeByRules.has(o)) || !said.some(q => /\b(every|all|each)\b/i.test(q) && saysName(q, X))) continue;
			damp(r.line, /^(thing-gone|wrong-object)$/, 0.3);
			S('win-wrong-thing', w.line, 0.95, 'The player never stands on a ' + X, 'As soon as the player steps on one, the rule on line ' + r.line + ' takes it away. To win when every ' + X + ' has had its turn, write  No ' + X + ' .', { after: raw(w.line).match(/^\s*/)[0] + 'No ' + X, related: [{ line: r.line, text: 'takes it away' }] });
		}

		// ---- "and" for a list of things that are never all in one square
		for (const e of m.legendMap.values()) {
			if (e.key.length < 2 || e.op !== 'and' || e.names.length < 2 || !e.line || !/\band\b/i.test(raw(e.line)) || book.notes.some(q => q.kind === 'legend-and' && q.line === e.line)) continue;
			const O = e.names.map(n => objsOf(n)).filter(x => x.length);
			if (O.length < 2 || !rules.some(r => r.names.some(x => low(x.name) === e.key)) && !m.wins.some(w => [w.a, w.b].some(n => n && low(n) === e.key))) continue;
			const full = [...new Set(maps.flatMap(l => l.rows.flatMap(row => [...row])))].some(ch => { const g = m.glyph(ch); return g && O.every(o => o.some(x => g.objs.includes(x))); });
			if (full || O.some(o => o.some(x => m.madeByRules.has(x) || m.moved.has(x)))) continue;
			damp(null, /^wrong-object$/, 0.5);
			S('legend-and', e.line, 0.95, 'Use "or" for a list of things', '"and" means all of them in one square at once, and your levels have no such square. For any one of them, write or.', { after: raw(e.line).replace(/\band\b/gi, 'or') });
		}
	}

	// Seen in play: a game that never comes to rest, and a thing the player carries
	// that comes apart from it.
	function playFindings(m, book, sim, bench) {
		const rules = rules2(m), me = n => isPlayerName(m, n), objsOf = n => (m.meaning(n) || { objs: [] }).objs, raw = n => m.raw[n - 1];
		const maps = m.maps.filter(l => l.rows.length > 1).slice(0, 3), loud = rules.filter(r => r.commands.some(c => c[0] === 'again'));
		if (loud.length && maps.some(l => sim.restless(l, spentSoFar() + 30))) {
			// which "again" has to go for the game to come to rest?
			const calm = lines => { const v = bench.open(lines); return v.sim && v.m.maps.filter(l => l.rows.length > 1).slice(0, 3).every(l => { const end = spentSoFar() + 40; return !v.sim.restless(l, end) && spentSoFar() < end; }); };
			const without = list => m.raw.map((t, i) => list.some(r => i === r.line - 1) ? t.replace(/\s*\bagain\b(?=[^\]]*$)/i, '') : t);
			const hit = loud.slice(0, 6).find(r => calm(without([r]))), all = !hit && calm(without(loud));
			const told = m.notesAt.concat(m.levelTalk.map(l => l.text)).some(q => q && /\b(each|every|one|per|when|after|as soon as) \w*\s*(step|turn|move|time|key|you|i)\b/i.test(q));
			if (hit || all) book.add('silent', 'again-extra', (hit || loud[0]).line, told ? 0.97 : (hit || loud[0]).prefix.includes('random') ? 0.4 : 0.7, 'This never stops', 'The word again asks for another turn straight away. ' + (hit ? 'This rule finds something to do in every turn' : 'These rules find something to do in every turn') + ', so after one key press it goes on for ever. Take the word again off the end' + (all && loud.length > 1 ? ' of all ' + loud.length + ' of them' : '') + '.', { sure: true, edit: () => without(hit ? [hit] : loud) });
		}
		const alone = maps.filter(l => l.count('player') === 1), twice = m.maps.filter(l => l.rows.length > 1 && l.count('player') === 2);
		if (twice.length === 1 && alone.length && !book.notes.some(q => q.kind === 'player-letter')) {
			const l = twice[0], w = m.wins.find(q => q.kind === 'all' && q.b && l.count(q.a) > l.count(q.b)), of = w && objsOf(w.b);
			const letter = of && [...new Set(m.maps.flatMap(q => q.rows.flatMap(row => [...row])))].find(ch => { const g = m.glyph(ch); return g && g.objs.some(o => of.includes(o)) && g.objs.every(o => of.includes(o) || m.floor.has(o)); });
			if (letter) l.rows.forEach((row, y) => [...row].forEach((ch, x) => {
				const g = m.glyph(ch), n = l.line + y;
				if (!g || !g.objs.some(o => m.players.has(o)) || !raw(n) || raw(n).trim() !== row.trim()) return;
				const cells = [...raw(n)], k = raw(n).indexOf(row.trim()) + x;
				if (cells[k] !== ch) return;
				cells[k] = letter;
				const lines = m.raw.map((t, i) => i === n - 1 ? cells.join('') : t), v = bench.open(lines), res = bench.levels(v);
				if (!res || !res.length || !res.every(q => q.status === 'won' && q.moves > 1)) return;
				for (const q of book.notes) if (/^(two-players|level-count)$/.test(q.kind)) q.confidence *= 0.5;
				book.add('silent', 'player-letter', n, 0.97, 'This ' + ch + ' should be ' + letter, 'Level ' + l.number + ' has two players and not enough ' + w.b + '. Draw ' + letter + ' for ' + w.b + ' where this ' + ch + ' is, and the level can be won.', { sure: true, edit: () => lines });
			}));
		}
		for (const r of rules) {
			if (r.late || r.lhs.length !== 1 || r.lhs[0].length !== 1 || r.rhs.length !== 1 || r.rhs[0].length !== 1 || r.lhs[0][0].length !== 2) continue;
			const p = r.lhs[0][0].find(x => me(x.name) && x.dir), k = r.lhs[0][0].find(x => !me(x.name) && !x.dir), K = p && k && r.rhs[0][0].some(x => x.name === k.name && x.dir === p.dir) ? objsOf(k.name) : [];
			if (K.length !== 1 || [...m.players].some(o => o.layer === K[0].layer) || rules.some(q => q.late && q.lhs.length > 1 && q.lhs.flat(2).some(x => x.dir !== 'no' && objsOf(x.name).includes(K[0])))) continue;
			if (!maps.some(l => sim.apart(l, K[0]))) continue;
			const line = 'late [ ' + k.name + ' no ' + p.name + ' ] [ ' + p.name + ' ] -> [ ] [ ' + p.name + ' ' + k.name + ' ]', last = Math.max(...rules.map(q => q.line));
			book.add('silent', 'comes-apart', r.line, 0.95, k.name + ' can get away from the player', 'When the player bumps into something, it stays where it is, but ' + k.name + ' is on a layer of its own and moves on without it. Add a last rule that puts it back:  ' + line, { edit: src => { const o = src.slice(); o.splice(last, 0, line); return o; } });
		}
	}


	// ------------------------------------------------- what the maker promises
	// One list of promises, read from the notes, the messages, the title and the names,
	// each of which can be tried out on small scenes. A finding counts when the promise is
	// broken now and kept after the correction.

	const ACTS = [
		['restart', /\b(restarts?|back (to|at) (the )?(very )?(start|beginning)|starts? (again|over|the level)|lose[sd]?|dies?|dead|die|killed?|kills? (you|me|him|her|the player)|game over|caught|catch(es)? (you|me)|gets? (you|me)|drown(s|ed)?)\b/],
		['swap', /\b(swap(s|ped|ping)? (places|with|round)|(change|trade)s? places)\b/],
		['become', /\b(turn(s|ed|ing)? (back )?(in)?to|becomes?|chang(e|es|ed|ing) (back )?(in)?to|(is|are) replaced by|opens? into|hatch(es)? into|grows? into|makes?)\b/],
		['gone', /\b(eat(s|en|ing)?|ate|collect(s|ed|ing)?|pick(s|ed|ing)?( \w+)?( \w+)? up|pick up|pick(s|ed|ing)?|steal(s|ing)?|grab(s|bed|bing)?|gather(s|ed)?|squash(es|ed)?|crush(es|ed)?|smash(es|ed)?|break(s|ing)?|broken|destroy(s|ed)?|melt(s|ed|ing)?|pop(s|ped|ping)?|burn(s|ed|t)?( up| away)?|clean(s|ed)?( up)?|clear(s|ed)?( up)?|sweep(s)?|vanish(es|ed)?|disappear(s|ed)?|remov(e|es|ed)|goes away|go away|gone|chop(s|ped)?|cut(s)?|dig(s)?|drink(s)?|open(s|ed|ing)?|unlock(s|ed)?|snuff(s|ed)?|blow(s|n)? out|blows? up|explodes?|kills?)\b/],
		['pull', /\b(pull(s|ed|ing)?|drag(s|ged|ging)?|tow(s|ed|ing)?|follow(s|ed|ing)?|trail(s|ed|ing)?|comes? (along|with))\b/],
		['push', /\b(push(es|ed|ing)?|shov(e|es|ed|ing)|nudg(e|es|ed|ing)|kick(s|ed|ing)?|roll(s|ed|ing)?|knock(s|ed|ing)?)\b/],
		['fall', /\b(falls?|falling|fell|drops? down|dropping|gravity|tumbles?|comes? down)\b/],
		['rise', /\b(rises?|floats? up|flies up|goes up)\b/],
		['go', /\b(slides?|moves?|walks?|crawls?|runs?|flies|fly|flows?|shoots? off|drifts?|creeps?|rolls?|travels?|goes|go|comes?|blows?|steps?|swims?|hops?|jumps?|pushes|carries|carry)\b/],
		['spread', /\b(spreads?|grows?|multipl(y|ies)|floods?|fills? up)\b/],
	];
	const AVOID = /\b(don'?t (touch|step on|go near|bump into|get (caught|too close))|avoid|beware( of)?|watch out for|keep away from|stay away from|out of (the )?(\w+'?s? )?reach|look out for|mind the)\b/;
	const NOTDO = /\b(can'?t|cannot|can not|won'?t|doesn'?t|don'?t|never|nobody|nothing|no ?one|not|isn'?t|aren'?t|stops?|blocks?|unable|too heavy)\b/;
	const PRESSX = /(\bpress(es|ing)? (the )?(x|space|action)\b|\b(action|x|space) ?(key|button|bar)\b|\bspace ?bar\b|\b(hit|with|use|tap) x\b|\bx (is|to|does|makes|for|sets|switches|turns|blows|lights|fires|shoots|drops|puts|opens)\b)/;

	function readPromises(m) {
		if (m.promises) return m.promises;
		readNotes(m);
		const out = m.promises = [], low = m.low;
		const things = [...m.objectMap.values()].filter(o => !o.phantom && !m.floor.has(o));
		const groups = [...m.legendMap.values()].filter(e => e.key.length > 1 && !e.alias && e.op !== 'and');
		const words = [];
		const word = (name, objs, k) => { const s = spoken(name); if (s && objs.length) words.push({ re: new RegExp('(?<![a-z])' + s + '(?![a-z])', 'gi'), objs, name, k }); };
		for (const o of things) word(o.name, [o], 3);
		for (const e of groups) { const g = m.meaning(e.shown); if (g && !g.objs.some(o => m.floor.has(o))) word(e.shown, g.objs, 3); }
		// "the gate" for ShutGate and OpenGate
		const parts = new Map();
		for (const o of things) { const w = String(o.name).replace(/([a-z])([A-Z])/g, '$1 $2').split(/[\s_\d]+/).filter(x => x.length > 2); if (w.length > 1 || /\d/.test(o.name)) for (const x of w) { const k = x.toLowerCase(); (parts.get(k) || parts.set(k, []).get(k)).push(o); } }
		for (const [k, objs] of parts) if (!things.some(o => o.key === k) && !/^(red|blue|green|yellow|big|small|open|shut|closed|left|right|up|down|top|full|empty|lit|was|new|old|on|off|the|has|with)$/.test(k)) word(k, objs, 2);
		const me = [...m.players];
		const mentions = t => {
			const found = [];
			for (const w of words) for (const x of t.matchAll(w.re)) found.push({ at: x.index, end: x.index + x[0].length, objs: w.objs, name: w.name, k: w.k });
			for (const x of t.matchAll(/\b(you|i|me|we|the player|nobody|yourself|myself)\b/gi)) found.push({ at: x.index, end: x.index + x[0].length, objs: me, name: x[0], me: true, k: 1 });
			found.sort((a, b) => a.at - b.at || b.end - b.at - (a.end - a.at) || b.k - a.k);
			const keep = [];
			for (const f of found) if (!keep.length || f.at >= keep[keep.length - 1].end) { f.me = f.me || f.objs.length > 0 && f.objs.every(o => m.players.has(o)); keep.push(f); }
			return keep;
		};
		const usesX = m.rules.some(r => !r.special && r.lhs.flat(2).some(x => x.dir === 'action'));
		const read = (text, line, rules) => {
			const whole = text.toLowerCase(), pressed = PRESSX.test(whole);
			let subject = null;
			for (const s of text.split(/[.!?;:]+/)) {
				if (!s.trim()) continue;
				const bits = s.replace(/\b(left|right|up|down) and (left|right|up|down)\b/gi, '$1 or $2').split(/,|\b(?:and|but|then|so|while|because|where|before|after)\b/i);
				let trigger = null;
				if (/\b(against|one[- ]way|the wrong way|(this|that) way only)\b/i.test(s) && NOTDO.test(s.toLowerCase())) continue; // depends on the way you come from
				for (const bit of bits) {
					const cut = bit.search(/\b(when|if|whenever|once|every time|each time|as soon as|by)\b/i), after = cut >= 0 ? bit.slice(cut) : '';
					const t = cut === 0 ? bit : cut > 0 ? bit.slice(0, cut) : bit;
					const l = t.toLowerCase(), M = mentions(t);
					if (cut === 0) { trigger = { text: l, M }; if (!/\b(it|you|they|the)\b.*\b(it|they|the)\b/.test(l)) { const f = M.find(x => !x.me); if (f) subject = f; continue; } }
					const wide = after ? { text: after.toLowerCase(), M: mentions(after) } : trigger;
					const flee = AVOID.exec(l);
					if (flee) { const x = M.find(q => !q.me); if (x && (x.at >= flee.index || /reach/.test(flee[0]))) { add({ act: 'restart', what: x.objs, soft: true }, 0.6); subject = x; } continue; }
					const no = NOTDO.test(l);
					const along = /\bonly (ever )?(\w+ )?(\w+ )?(along|on|over|inside|in)\b/.exec(l) || /\b(can'?t|never|won'?t|doesn'?t|don'?t) (leave|come off|go off|get off|roll off)\b/.exec(l) || /\b(stays?|kept|stuck) (on|in|inside)\b/.exec(l);
					if (along) { const a = M.filter(x => x.end <= along.index && !x.me).pop() || (/\b(it|they)\b/.test(l.slice(0, along.index)) ? subject : null), b = M.find(x => x.at >= along.index && !x.me); if (a && b && a.objs !== b.objs) { add({ act: 'confine', what: a.objs, by: b.objs }, 0.8); subject = a; } if (along[0].startsWith('only') || a) continue; }
					let hit = null;
					for (const [act, re] of ACTS) { const x = re.exec(l); if (x && (!hit || act === 'restart' && !no)) { hit = { act, at: x.index, end: x.index + x[0].length, word: x[0] }; if (act !== 'gone') break; } }
					const nouns = M.filter(x => !hit || x.end <= hit.at || x.at >= hit.at + 1);
					if (!hit) { const f = nouns.filter(x => !x.me); if (f.length) subject = f[0]; if (/\b(solid|like a wall)\b/.test(l) && f.length && !no) add({ act: 'block', who: me, what: f[0].objs }, 0.8); continue; }
					// "dough in the oven": it is the dough that does it
					let before = nouns.filter((x, i, all) => x.end <= hit.at && !(i && /\b(in|on|onto|into|next to|beside|under|over|near|of|with|from|by|against)( the| a| an| your| its)?\s*$/.test(l.slice(0, x.at)))).pop() || (/\b(it|they|them|which|that)\b/.test(l.slice(0, hit.at)) || hit.at < 2 && /s$/.test(hit.word.split(' ')[0]) ? subject && Object.assign({}, subject, { carried: true }) : null);
					const PREP = /\b(behind|in|on|onto|under|to|from|with|at|near|beside|next|until|for|off|over|by|through|without)\b/, NEAR0 = nouns.find(x => x.at >= hit.end), NEAR = NEAR0 && subject && /^\s*(it|them)\b/.test(l.slice(hit.end, NEAR0.at)) ? null : NEAR0; // "shove it into the dump"
					const next = (NEAR && !(hit.act === 'gone' && PREP.test(l.slice(hit.end, NEAR.at)) && !/\bup$/.test(hit.word) && !/\b(of|the)\b.*\bof\b/.test(l)) ? NEAR : null) || (/\b(it|them)\b/.test(l.slice(hit.end)) ? subject : null), second = nouns.filter(x => x.at >= hit.end)[1] || null;
					const passive = /\b(gets?|is|are|be|been|get|being)\s+(\w+\s+)?$/.test(l.slice(0, hit.at)) || /\b(\w+ed|eaten|broken|taken)\b/.test(hit.word) && !next;
					const f = nouns.filter(x => !x.me); if (f.length) subject = f[0];
					const at = { with: (wide ? wide.M : []).concat(M), blind: !!wide && !wide.M.some(q => !q.me) && !/every (time|step|turn|move)|each (time|step|turn|move)|\b(walk|step|move|bump|press|push|touch)/.test(wide.text), all: wide ? /\b(every|all|no more|none|last|both)\b/.test(wide.text) : false, press: pressed, touch: !pressed && /\b(walk(s|ing)?|bump(s|ing)?|run(s|ning)?|touch(es|ing)?) (in)?to\b|\btouch(es|ing)?\b|\bwalk(s|ing)? against\b/.test(s.toLowerCase()), said: s.trim(), line, rules };
					const go = p => add(Object.assign(p, at), 0.8);
					function add(p, k) { p.sure = k; p.line = p.line || line; p.rules = p.rules || rules; p.said = p.said || s.trim(); p.with = p.with || []; p.press = pressed; out.push(p); }
					if (no) {
						// somebody can't go somewhere
						const who = before || (/\bnobody\b/.test(l) ? { objs: me } : null);
						if (who && next && /\b(walk|go|pass|get|move|cross|enter|leave|climb|swim|step|push|roll|fly|drive|run|squeeze)\b/.test(l) && !wide && !/\b(until|without|unless|first|yet|again|only|back|all|off|see|leave|out of)\b/.test(l) && who.objs !== next.objs)
							go({ act: 'block', who: who.objs, what: next.objs });
						continue;
					}
					if (hit.act === 'restart') { const x = before && !before.me ? before : next && !next.me ? next : wide && wide.M.find(q => !q.me); if (x && !x.me) go({ act: 'restart', what: x.objs }); }
					else if (hit.act === 'gone') {
						const x = passive || !next && before && /\b(melt|pop|vanish|disappear|burn|break|open|go|goes|gone|explode)/.test(hit.word) ? before : next && !next.me ? next : !next && before && !before.me && /open|melt|pop|vanish|disappear|gone|away/.test(hit.word) ? before : null;
						const by = x === before ? next : before;
						if (x && x.carried && /open/.test(hit.word)) continue;
						if (x && !x.me) go({ act: 'gone', what: x.objs, by: by ? by.objs : null, open: /open|unlock/.test(hit.word), exact: x.k > 2 && !x.carried, any: x.k < 3 });
					}
					else if (hit.act === 'become') { const x = before, y = next; if (x && y && x.objs !== y.objs && (!y.me || x.me) && !y.objs.every(o => x.objs.includes(o))) { if (!/make/.test(hit.word)) go({ act: 'become', what: x.objs, to: y.objs }); } }
					else if (hit.act === 'swap') { const x = [before, next].find(q => q && !q.me); if (x) go({ act: 'swap', what: x.objs }); }
					else {
						// something moves
						if (/\bleft\b/i.test(s) && /\bright\b/i.test(s) && !/\bleft (and|or) right|right (and|or) left|left\/right/i.test(s) || /\bup\b/i.test(s) && /\bdown\b/i.test(s) && !/\bup (and|or) down|down (and|or) up|up\/down/i.test(s)) continue; // there and back again
						if (/\b(up|down|left|right|sideways)\b/i.test(s) && isExample(s, true)) continue; // one way named as an example
						const dir = [['down', /\b(down(wards?)?)\b/], ['up', /\b(up(wards?)?)\b/], ['left', /\b(to the |goes |go |moves? )?left\b/], ['right', /\b(to the |goes |go |moves? )?right(?! (next|away|after|there|behind|beside|by|in|on|at|now))\b/]].filter(x => x[1].test(l)).map(x => x[0]);
						const far = /\b(until|all the way|keeps?|as far as|shoots? off|forever|non-?stop|by itself|by themselves|on (its|their) own)\b/.test(s.toLowerCase()), one = /\b(one|a|1|single) (more )?(square|step|space|tile|cell|closer|further)\b/.test(s.toLowerCase());
						const rel = /\bopposite\b/.test(l) ? 'opposite' : /\b(closer|towards?|nearer) ?(to )?(you|me|the player)?/.test(l) && /(closer|towards?|nearer)/.test(l) ? 'toward' : /\b(further|farther) (away)?|away from (you|me)\b/.test(l) ? 'away' : /\bsame (way|direction)\b/.test(l) ? 'same' : null;
						let x = hit.act === 'push' || hit.act === 'pull' && !/follow|trail|come/.test(hit.word) ? passive ? before : next && !next.me ? next : before && !before.me && !/push|shov|nudg|kick|knock/.test(hit.word) ? before : null : before && !before.me ? before : next && !next.me && /blow|push|carr/.test(hit.word) ? next : null;
						if (!x || x.me) continue;
						const p = { what: x.objs, exact: x.k > 2, far, one: one && !far, dir: dir.length === 1 ? dir[0] : null, rel };
						const axis = !p.rel && (/\b(sideways|side to side|horizontal(ly)?|left (and|or) right|right (and|or) left|left\/right)\b/.test(s.toLowerCase()) ? 'h' : /\b(vertical(ly)?|up (and|or) down|down (and|or) up|up\/down)\b/.test(s.toLowerCase()) ? 'v' : null);
						if (axis) { p.act = 'axis'; p.axis = axis; p.dir = null; go(p); continue; }
						if (hit.act === 'fall' || hit.act === 'rise') { p.act = 'drift'; p.dir = hit.act === 'fall' ? 'down' : 'up'; if (/\b(in|into|through|down) (a|the|any) (hole|pit|water|gap)/.test(l)) continue; go(p); }
						else if (hit.act === 'push') { if (/^(go|roll)/.test(hit.word) && !next) continue; p.act = before && !before.me && !passive && before !== x ? 'drift' : 'push'; if (p.act === 'drift' && !p.dir) continue; go(p); }
						else if (hit.act === 'pull') { p.act = 'pull'; go(p); }
						else if (hit.act === 'go') { if (p.dir) { p.act = 'drift'; go(p); } else if (rel) { p.act = 'rel'; go(p); } else if (far) { p.act = 'far'; go(p); } }
						else if (hit.act === 'spread') { p.act = 'spread'; go(p); }
					}
				}
			}
		};
		// notes speak about the rules they stand by; messages about the whole game
		const seen = new Set(), rs = m.rules.filter(r => !r.special);
		let last = null;
		for (const r of rs) {
			const n = m.noteFor(r.line);
			if (n) { if (!seen.has(n)) { seen.add(n); last = { text: n, line: r.line, rules: [r.line] }; read(n, r.line, last.rules); } }
			else if (last && last.end === r.line - 1) last.rules.push(r.line);
			else last = null;
			if (last) last.end = r.line;
		}
		// a note with no rule under it: the rule may never have been written
		const near = new Set(), end = m.sectionLine.winconditions || m.raw.length;
		for (const r of rs) { near.add(r.line); for (let i = r.line - 1; i > 0 && m.notesAt[i - 1] !== undefined && !/->/.test(m.raw[i - 1]) && (m.notesAt[i - 1] || !m.raw[i - 1].trim()); i--) if (m.notesAt[i - 1] && seen.has(m.noteFor(r.line))) near.add(i); }
		if (m.sectionLine.rules) for (let i = m.sectionLine.rules; i < end - 1; i++) if (m.notesAt[i] && !/->/.test(m.raw[i]) && !near.has(i + 1)) read(m.notesAt[i], i + 1, []);
		for (const t of m.levelTalk) read(t.text, null, []);
		const top = m.notesAt.slice(0, (m.sectionLine.objects || 1) - 1).filter(Boolean).join(' . ');
		if (top) read(top, null, []);
		if (!usesX) for (const p of out) p.press = false;
		// once is enough
		const key = p => [p.act, p.what.map(o => o.key), (p.to || []).map(o => o.key), (p.who || []).map(o => o.key), p.dir, p.rel, p.press].join('/');
		const had = new Set();
		m.promises = out.filter(p => { const k = key(p); if (had.has(k)) return false; had.add(k); return p.what.length && p.what.length <= 8 && !(p.who && p.who.some(o => p.what.includes(o))); }).slice(0, 14);
		m.promises.forEach((p, i) => { p.id = i; });
		return m.promises;
	}

	// The scenes a promise is tried on: the levels as they start, with the things it is
	// about put next to each other. Kept as names, so that any version of the game can play them.
	function scenesFor(m, p, starts) {
		const out = [], MOST = 64, D = [[0, -1], [-1, 0], [0, 1], [1, 0]]; // up, left, down, right, as the engine counts
		const layer = o => o.layer, same = (a, b) => a.layer === b.layer;
		const others = ['gone', 'become', 'restart', 'drift', 'far', 'rel'].includes(p.act) ? [...new Set([...(p.by || []), ...p.with.filter(x => !x.me).flatMap(x => x.objs)])].filter(o => !m.players.has(o) && !p.what.includes(o) && !(p.to || []).includes(o)).slice(0, 4) : [];
		for (const s of starts) {
			const { w, h } = s, at = (x, y) => y * w + x, inside = (x, y) => x >= 0 && y >= 0 && x < w && y < h;
			const where = o => { const l = []; s.cells.forEach((c, i) => { if (c.includes(o)) l.push(i); }); return l; };
			const pc = s.cells.findIndex(c => c.some(o => m.players.has(o)));
			if (pc < 0) continue;
			const P = s.cells[pc].find(o => m.players.has(o)), body = [P];
			const without = (cells, o, i) => { const c = cells.slice(); c[i] = c[i].filter(x => x !== o); return c; };
			const put = (cells, o, i) => { if (cells[i].some(x => same(x, o) && !m.floor.has(x))) return null; const c = cells.slice(); c[i] = c[i].concat(o); return c; };
			const add = (cells, key, more) => { if (cells && out.length < MOST * 3) out.push(Object.assign({ w, h, cells, key }, more)); };
			const subjects = p.act === 'block' ? p.who : [P];
			for (const X of p.what) {
				let spots = where(X), base = s.cells;
				if (!spots.length) {
					// not drawn yet: put one on a free square
					const free = s.cells.findIndex((c, i) => { const x = i % w, y = (i - x) / w; return x > 1 && y > 1 && x < w - 2 && y < h - 2 && c.every(o => m.floor.has(o)); });
					const spot = free >= 0 ? free : s.cells.findIndex((c, i) => i !== pc && !c.some(o => o === m.wall || same(o, X)) && (() => { const x = i % w; return x > 1 && x < w - 2; })());
					if (spot < 0) continue;
					base = put(s.cells, X, spot); if (!base) continue; spots = [spot];
				}
				let mine = 0;
				for (const t of spots.slice(0, 4)) {
					const x = t % w, y = (t - x) / w;
					if (['drift', 'spread', 'far', 'rel', 'gone', 'become'].includes(p.act)) for (const k of p.act === 'gone' || p.act === 'become' ? [3, 1, 4] : [0, 1, 2, 3, 4]) add(base, k, { t, X });
					if ((p.act === 'drift' || p.act === 'far') && t === spots[0]) { // with room to go
						const bare = i => base[i].every(o => m.floor.has(o)), lift = without(base, X, t);
						for (const [dx, dy] of p.dir ? [D[{ up: 0, left: 1, down: 2, right: 3 }[p.dir]]] : D) {
							const i = base.findIndex((c, i) => { const a = i % w, b = (i - a) / w; return [0, 1, 2].every(n => inside(a + n * dx, b + n * dy) && bare(at(a + n * dx, b + n * dy))) && Math.abs(i - pc) > 1 && Math.abs(i - pc) !== w; });
							if (i >= 0) for (const k of [3, 1, 4]) add(put(lift, X, i), k, { t: i, X });
						}
						for (const Z of others) for (const z of where(Z).slice(0, 2)) D.forEach(([dx, dy]) => { const a = z % w + 2 * dx, b = (z - z % w) / w + 2 * dy; if (inside(a, b) && bare(at(a, b)) && bare(at(a - dx, b - dy))) for (const k of [3, 1]) add(put(lift, X, at(a, b)), k, { t: at(a, b), X }); });
					}
					if (p.act === 'confine') D.forEach(([dx, dy], k) => {
						// on the edge of the track, pushed off it
						for (const z of s.cells.map((c, i) => c.some(o => p.by.includes(o)) ? i : -1).filter(i => i >= 0)) {
							const a = z % w, b = (z - a) / w; if (mine > 14 || !inside(a + dx, b + dy) || !inside(a - dx, b - dy)) continue;
							const n = at(a + dx, b + dy); if (s.cells[n].some(o => !m.floor.has(o))) continue;
							const c = put(z === t ? base : without(base, X, t), X, z), d = z === t ? base : c, e = d && put(without(d, P, pc), P, at(a - dx, b - dy));
							if (e) { add(e, k, { t: z, X, near: true, to: n }); mine++; }
						}
					});
					if (p.act === 'confine') continue;
					if (!same(P, X)) { const on = put(without(base, P, pc), P, t); for (const k of [0, 1, 2, 3, 4]) add(on, k, { t, X, met: true, on: true }); }
					D.forEach(([dx, dy], k) => {
						// the player on one side, walking (or pressing X) towards it; and away from it
						const from = at(x - dx, y - dy), to = inside(x + dx, y + dy) ? at(x + dx, y + dy) : -1;
						if (!inside(x - dx, y - dy) || mine > 14) return;
						const who = p.act === 'block' && !subjects.includes(P) ? subjects.find(o => where(o).length) || subjects[0] : null;
						if (who) {
							// something pushed against it
							if (!inside(x - 2 * dx, y - 2 * dy)) return;
							let c = where(who).length ? without(base, who, where(who)[0]) : base;
							c = put(c, who, from); c = c && put(without(c, P, pc), P, at(x - 2 * dx, y - 2 * dy));
							add(c, k, { t, X, who }); mine++;
							return;
						}
						const c = from === pc ? base : put(without(base, P, pc), P, from);
						if (!c) return;
						mine++;
						add(c, k, { t, X, near: true, to, from });
						add(c, 4, { t, X, near: true, to, from });
						if (p.act === 'pull') add(c, (k + 2) % 4, { t, X, near: true, back: true, from });
						if (p.act === 'rel' && inside(x - 2 * dx, y - 2 * dy)) { const f = at(x - 2 * dx, y - 2 * dy), z = put(without(base, P, pc), P, f); if (z && base[from].every(o => m.floor.has(o) || !same(o, X))) add(z, 4, { t, X, from: f, to }); }
					});
					// what it meets, on the same square, or next to it with the player behind it
					for (const Z of others) {
						const zs = where(Z), src = zs.length ? without(base, Z, zs[0]) : base;
						if (zs.length) for (const [k, [dx, dy]] of D.entries()) { const a = zs[0] % w - dx, b = (zs[0] - zs[0] % w) / w - dy; if (inside(a, b)) { const c = put(without(base, P, pc), P, at(a, b)); add(c, k, { t, X, met: true, byZ: true }); add(c, 4, { t, X, met: true, byZ: true }); } }
						if (p.all) { const none = base.map(c => c.filter(o => o !== Z)); D.forEach(([dx, dy], k) => { if (inside(x - dx, y - dy)) add(put(without(none, P, pc), P, at(x - dx, y - dy)), k, { t, X, near: true, met: true, from: at(x - dx, y - dy), to: -1 }); }); }
						if (!same(Z, X)) for (const k of [0, 4, 3]) add(put(src, Z, t), k, { t, X, met: true });
						D.slice(1, 4).forEach(([dx, dy], k) => {
							if (!inside(x - dx, y - dy) || !inside(x - 2 * dx, y - 2 * dy)) return;
							const a = put(src, Z, at(x - dx, y - dy)); if (!a) return;
							add(a, 4, { t, X, met: true });
							const b = put(without(a, P, pc), P, at(x - 2 * dx, y - 2 * dy)); add(b, k + 1, { t, X, met: true });
						});
						if (zs.length) { // and the other way about: X pushed onto Z
							const z = zs[0], zx = z % w, zy = (z - zx) / w;
							D.forEach(([dx, dy], k) => {
								if (!inside(zx - dx, zy - dy) || !inside(zx - 2 * dx, zy - 2 * dy)) return;
								const f = at(zx - dx, zy - dy), a = put(without(base, X, t), X, f), b = a && put(without(a, P, pc), P, at(zx - 2 * dx, zy - 2 * dy));
								add(b, k, { t: f, X, met: true });
							});
							const on = !same(X, Z) && put(without(base, X, t), X, z); if (on) add(on, 4, { t: z, X, met: true }); if (on) add(on, 0, { t: z, X, met: true });
						}
					}
				}
			}
		}
		// a fair choice from all of them
		if (out.length <= MOST) return out;
		const step = out.length / MOST;
		return Array.from({ length: MOST }, (_, i) => out[Math.floor(i * step)]);
	}
	// Positions to start from: how the levels begin.
	function startsOf(m, sim) {
		const maps = m.maps.filter(l => l.rows.length > 1).slice(0, 3);
		if (sim && sim.opening) try { const out = maps.map(l => sim.opening(m.maps.indexOf(l), m.maps.length)).filter(s => s && s.w * s.h <= 600).map(s => ({ w: s.w, h: s.h, cells: s.cells.map(c => c.map(o => m.objectMap.get(o.key)).filter(Boolean)) })); if (out.length) return out; } catch (e) { /* as drawn, then */ }
		return m.maps.filter(l => l.rows.length > 1).slice(0, 3).map(l => {
			const w = Math.max(...l.rows.map(r => r.length)), h = l.rows.length, cells = [];
			for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const g = m.glyph(l.rows[y][x] || '.'); cells.push(g ? (g.op === 'and' || g.objs.length === 1 ? g.objs : [g.objs[0]]) : []); }
			return { w, h, cells };
		}).filter(s => s.w * s.h <= 600);
	}
	// Does this version of the game keep the promise? true, false, or null for can't tell.
	function keepsPromise(m, sim, p) {
		if (!p.scenes) p.scenes = scenesFor(m, p, m.starts = m.starts || startsOf(m, sim));
		const S = p.scenes, D = [[0, -1], [-1, 0], [0, 1], [1, 0]], WAY = { up: 0, left: 1, down: 2, right: 3 };
		if (!S.length) return null;
		const P = [...m.players], members = new Map(p.what.map(o => [o, { yes: 0, no: 0 }]));
		const meDir = p.press && !['drift', 'spread'].includes(p.act);
		for (const s of S) {
			const e = members.get(s.X);
			if (meDir && p.act !== 'block' && s.key !== 4) { if (s.near) { const a = sim.play(s); if (a && outcome(s, a) === true) e.walks = (e.walks || 0) + 1; } continue; }
			const a = sim.play(s);
			if (!a) continue;
			const r = outcome(s, a);
			if (r === true) e.yes++; else if (r === false) e.no++; else if (r === 'still') e.still = (e.still || 0) + 1;
		}
		let sum = null, tried = 0;
		for (const [o, e] of members) {
			if (!e.yes && !e.no && !e.still) continue;
			if (p.act === 'confine' && !e.no && !e.yes) continue;
			tried++;
			const good = ['block', 'drift', 'axis'].includes(p.act) || p.rel ? e.yes > 0 && !e.no : p.act === 'far' && p.touch ? e.yes > e.no : e.yes > 0;
			if (p.any && e.yes) { sum = true; break; }
			if (p.act === 'block' || p.act === 'confine' ? e.no > 0 : !good) sum = false; else if (sum === null) sum = true;
		}
		return tried ? sum : null;

		function outcome(s, a) {
			const { t, X, w, h } = s, x = t % w, y = (t - x) / w, here = a.has(t, X);
			const lostIt = () => !here && a.count(X) < s.cells.reduce((n, c) => n + c.includes(X), 0);
			const moved = () => { // where it went, in squares
				if (here) return [0, 0];
				for (let n = 1; n < Math.max(w, h); n++) for (const [dx, dy] of D) { const i = x + dx * n, j = y + dy * n; if (i < 0 || j < 0 || i >= w || j >= h) continue; const q = j * w + i; if (a.has(q, X) && !s.cells[q].includes(X)) return [dx * n, dy * n]; }
				return null;
			};
			const gone = () => lostIt() ? 'still' : null;
			const pushed = () => s.key < 4 && s.cells.some((c, i) => c.some(o => m.players.has(o)) && (() => { const a = i % w, b = (i - a) / w; const [dx, dy] = D[s.key]; return [-1, 1, 2].some(n => a + n * dx === x && b + n * dy === y); })());
			const free = (i, j) => i >= 0 && j >= 0 && i < w && j < h && !s.cells[j * w + i].some(o => o.layer === X.layer && !m.floor.has(o));
			switch (p.act) {
			case 'gone': if (a.restart) return null; return a.count(X) < s.cells.reduce((n, c) => n + c.includes(X), 0);
			case 'confine': if (a.restart || a.cancel) return true; return a.has(s.to, X) ? false : true;
			case 'become': return a.restart ? null : a.count(X) < s.cells.reduce((n, c) => n + c.includes(X), 0) && p.to.some(o => a.count(o) > s.cells.reduce((n, c) => n + c.includes(o), 0));
			case 'restart': return !!s.near && s.key !== 4 && (a.restart || !P.some(o => a.count(o))) ? true : s.near ? false : a.restart || !P.some(o => a.count(o)) ? true : null;
			case 'block': {
				const who = s.who || null;
				if (s.key === 4) return null;
				if (who) return a.has(t, who) ? false : true;
				return s.near ? !P.some(o => a.has(t, o)) : null;
			}
			case 'axis': { if (!s.near || s.key === 4 && !p.press || s.to < 0) return null; const [dx, dy] = D[s.key === 4 ? wayOf(s) : s.key], v = moved(), along = p.axis === 'h' ? dx : dy; if (!v || !free(x + dx, y + dy)) return null; if (along) return v[0] || v[1] ? true : 'still'; return v[0] || v[1] ? (LIMIT.test(p.said) ? false : null) : null; }
			case 'push': { if (!s.near || s.key === 4 && !p.press || s.to < 0) return null; const [dx, dy] = D[s.key === 4 ? wayOf(s) : s.key]; if (!free(x + dx, y + dy)) return null; const v = moved(); return !!v && Math.sign(v[0]) === dx && Math.sign(v[1]) === dy && (!p.one || Math.abs(v[0] + v[1]) === 1) && (!p.far || !free(x + 2 * dx, y + 2 * dy) || Math.abs(v[0] + v[1]) > 1); }
			case 'pull': { if (!s.back) return null; const [dx, dy] = D[s.key], fx = s.from % w, fy = (s.from - fx) / w; if (!free(fx + dx, fy + dy)) return null; const v = moved(); return !!v && v[0] === dx && v[1] === dy; }
			case 'drift': { if (s.near || pushed()) return null; const [dx, dy] = D[WAY[p.dir]], v = moved(); if (!v) return gone(); if (!v[0] && !v[1]) return free(x + dx, y + dy) && s.cells[(y + dy) * w + x + dx].every(o => m.floor.has(o)) ? 'still' : null; if (Math.sign(v[0]) !== dx || Math.sign(v[1]) !== dy) return false; return p.far && free(x + 2 * dx, y + 2 * dy) && Math.abs(v[0] + v[1]) < 2 ? false : p.one && !p.far && Math.abs(v[0] + v[1]) > 1 ? false : true; }
			case 'far': { if (p.dir && pushed()) return null; const v = moved(); if (!v) return gone(); if (!v[0] && !v[1]) return p.touch && s.near && s.key === D.findIndex(([i, j]) => s.from === (y - j) * w + x - i) && free(x + D[s.key][0], y + D[s.key][1]) ? false : null; const dx = Math.sign(v[0]), dy = Math.sign(v[1]), n = Math.abs(v[0] + v[1]); return n > 1 ? true : free(x + 2 * dx, y + 2 * dy) ? false : null; }
			case 'rel': {
				const v = moved(); if (!v) return gone();
				if (p.rel === 'opposite' || p.rel === 'same') { if (s.key === 4) return null; const k = p.rel === 'same' ? 1 : -1, [dx, dy] = D[s.key]; if (!free(x + k * dx, y + k * dy)) return null; return Math.sign(v[0]) === k * dx && Math.sign(v[1]) === k * dy; }
				if (s.from === undefined) return null;
				const fx = s.from % w, fy = (s.from - fx) / w, k = p.rel === 'toward' ? -1 : 1, dx = k * Math.sign(x - fx), dy = k * Math.sign(y - fy);
				if (!free(x + dx, y + dy) || (x + dx === fx && y + dy === fy)) return null;
				return Math.sign(v[0]) === dx && Math.sign(v[1]) === dy && (!p.one || Math.abs(v[0] + v[1]) === 1);
			}
			case 'spread': return a.count(X) > s.cells.reduce((n, c) => n + c.includes(X), 0);
			case 'swap': if (!s.near || s.key === 4) return null; return P.some(o => a.has(t, o)) && a.has(s.from, X);
			}
			return null;
		}
		function wayOf(s) { const { w, t, from } = s, d = t - from; return d === 1 ? 3 : d === -1 ? 1 : d === w ? 2 : 0; }
	}
	// How well does this version keep what was promised? A list, one answer for each promise.
	function promisesKept(m, v) {
		if (v.kept) return v.kept;
		const list = readPromises(m);
		if (!v.sim || !v.sim.play) return null;
		return v.kept = list.map(p => { try { const k = keepsPromise(m, v.sim, p); return k === false && p.blind ? null : k; } catch (e) { if (/stopped/.test(e.message)) return null; throw e; } });
	}

	// Every small change near a rule that could make a promise come true. cost: how far-fetched.
	function changesFor(m, p) {
		const out = [], raw = m.raw, seen = new Set([raw.join('\n')]), D4 = ['up', 'down', 'left', 'right'];
		const objsOf = n => (m.meaning(n) || { objs: [] }).objs, isMe = n => isPlayerName(m, n);
		const about = new Set([...p.what, ...(p.to || []), ...(p.by || []), ...(p.who || []), ...p.with.flatMap(x => x.objs)]);
		const real = m.rules.filter(r => !r.special && r.line);
		const speaks = r => r.names.some(x => objsOf(x.name).some(o => p.what.includes(o)));
		let near = p.rules.length ? real.filter(r => p.rules.includes(r.line)) : real.filter(speaks);
		if (!near.length && real.length <= 4) near = real;
		const rest = real.filter(r => !near.includes(r) && speaks(r)).slice(0, 4);
		const groups = [...m.legendMap.values()].filter(e => e.key.length > 1 && !e.alias && e.op !== 'and');
		const me = (() => { const n = new Map(); for (const r of real) for (const x of r.names) if (isMe(x.name)) n.set(x.name, (n.get(x.name) || 0) + 1); return [...n].sort((a, b) => b[1] - a[1]).map(x => x[0])[0] || (m.players.size === 1 ? [...m.players][0].name : 'Player'); })();
		const pool = [...new Set([...about].filter(o => !m.players.has(o)).map(o => o.name).concat(groups.filter(e => objsOf(e.shown).some(o => about.has(o) && !m.players.has(o))).map(e => e.shown)))].slice(0, 7);
		const exact = n => about.size && objsOf(n).some(o => about.has(o));
		const write = (r, c) => { const t = raw[r.line - 1], tail = (t.match(/\s*(\/\/.*|\([^()]*\))\s*$/) || [''])[0]; return t.match(/^\s*/)[0] + ruleText(c) + (/->/.test(tail) ? '' : tail); };
		const put = (kind, cost, line, lines, title, text, more) => { const k = lines.join('\n'); if (seen.has(k)) return; seen.add(k); out.push(Object.assign({ kind, cost, line, lines, title, text }, more)); };
		for (const r of near.concat(rest)) {
			const far = near.includes(r) ? 0 : 0.35;
			const edit = (kind, cost, change, title, text) => { const c = copyRule(r); if (change(c) === false) return; c.late = c.prefix.includes('late'); const t = write(r, c); if (t.replace(/\s+/g, ' ') === raw[r.line - 1].replace(/\s+/g, ' ')) return; put(kind, cost + far, r.line, raw.map((q, i) => i === r.line - 1 ? t : q), title, text + ' Write:  ' + ruleText(c)); };
			const motion = ['push', 'pull', 'drift', 'far', 'rel'].includes(p.act);
			const cells = [];
			for (const side of ['lhs', 'rhs']) r[side].forEach((row, g) => row.forEach((cell, c) => cell.forEach((x, k) => { if (x.name !== '...') cells.push({ side, g, c, k, x }); })));
			const at = (c, q) => c[q.side][q.g][q.c][q.k], twin = q => cells.find(z => z.side !== q.side && z.g === q.g && z.c === q.c && m.low(z.x.name) === m.low(q.x.name) && z.x.dir !== 'no');
			const moving = cells.some(q => q.x.dir && !['no', 'stationary'].includes(q.x.dir)), two = r.lhs.length === 1 && r.lhs[0].length === 2 && r.rhs.length === 1 && r.rhs[0].length === 2;
			const cmds = r.commands.map(c => c[0]);
			// how it starts
			for (const q of cells) if (q.side === 'lhs' && isMe(q.x.name) && q.x.dir !== 'no') {
				const n = q.x.name, both = d => c => { at(c, q).dir = d; const t = twin(q); if (t && t.x.dir) at(c, t).dir = d; };
				if (q.x.dir === 'action') { edit('action-word', 0.9, both('>'), '"action" means the X key', 'The rule on this line waits for the X key ("action ' + n + '"), so walking there does nothing. "> ' + n + '" means the player is walking.'); edit('action-word', 0.95, c => { at(c, q).dir = '>'; c.rhs.flat(2).forEach(x => { if (isMe(x.name) && (!x.dir || x.dir === 'action')) x.dir = '>'; }); }, '"action" means the X key', 'The rule on this line waits for the X key ("action ' + n + '"), so walking there does nothing. "> ' + n + '" means the player is walking.'); }
				else if (p.press) { edit('action-word', 0.8, both('action'), 'This rule doesn\'t wait for the X key', 'Nothing in the rule asks for the X key. In a rule, the X key is called action.'); }
				if (!q.x.dir && !r.late) edit('no-arrow-left', 1, c => { at(c, q).dir = '>'; }, 'This rule doesn\'t wait for the player to walk', 'There is no arrow in front of ' + n + ' on the left side, so the rule doesn\'t ask which way the player walks.');
				if (['>', '<'].includes(q.x.dir)) edit('arrow-wrong', 1, c => { const d = q.x.dir === '>' ? '<' : '>'; c.lhs.concat(c.rhs).flat(2).forEach(x => { if (x.dir === q.x.dir) x.dir = d; }); }, 'The arrows point the wrong way', '"' + q.x.dir + '" means walking ' + (q.x.dir === '>' ? 'towards the next square, "<" means walking away from it.' : 'away from the next square, ">" means walking towards it.'));
			}
			// arrows
			for (const q of cells) if (q.x.dir !== 'no' && q.x.dir !== 'action') {
				const n = q.x.name, side = q.side === 'lhs' ? 'left' : 'right';
				for (const d of ['>', '<', '^', 'v', '']) if (d !== q.x.dir) {
					if (r.late && d || q.side === 'lhs' && d && !q.x.dir && !objsOf(n).some(o => m.moved.has(o)) || 'ˆ^v'.includes(d) && d && !p.dir) continue;
					const kind = !d ? 'arrow-extra' : q.x.dir ? 'arrow-wrong' : q.side === 'rhs' ? 'no-arrow-right' : 'no-arrow-left';
					edit(kind, (exact(n) ? 0.9 : isMe(n) ? 1.05 : 1.2) + ('^v'.includes(d) && d ? 0.3 : 0), c => { at(c, q).dir = d; },
						!d ? 'The ' + q.x.dir + ' in front of ' + n + ' is too much' : q.x.dir ? 'The arrow on ' + n + ' points the wrong way' : n + ' has no arrow on the ' + side + ' side',
						!d ? (q.side === 'lhs' ? 'On the left side, "' + q.x.dir + ' ' + n + '" only fits while ' + n + ' is moving.' : 'On the right side, "' + q.x.dir + ' ' + n + '" gives it another push.') + ' Without the arrow it works.'
							: q.x.dir ? 'On the ' + side + ' side it says "' + q.x.dir + ' ' + n + '".' : q.side === 'rhs' ? 'Without an arrow on the right side, ' + n + ' stays where it is.' : 'The rule doesn\'t say that ' + n + ' has to be moving.');
				}
				if (q.side === 'rhs' && p.dir) for (const d of [p.dir]) if (q.x.dir !== d) edit(q.x.dir ? 'direction-wrong' : 'no-arrow-right', exact(n) ? 1 : 1.3, c => { at(c, q).dir = d; }, n + ' doesn\'t go ' + d, 'The arrows turn with the rule, so they don\'t always mean what they look like. The word ' + d + ' does.');
			}
			// words in front
			const dirs = r.prefix.filter(x => D4.includes(x) || x === 'horizontal' || x === 'vertical');
			if (p.dir) for (const d of [p.dir]) if (!dirs.includes(d)) edit('direction-wrong', 0.8, c => { c.prefix = c.prefix.filter(x => !dirs.includes(x)).concat(d); }, dirs.length ? 'This rule works in the wrong direction' : 'This rule works in every direction', dirs.length ? 'The word ' + dirs[0] + ' in front makes it work ' + ({ horizontal: 'left and right', vertical: 'up and down' }[dirs[0]] || dirs[0]) + '. It should be ' + d + '.' : 'With no direction in front, a rule works up, down, left and right. Put ' + d + ' in front.');
			if (p.axis && (dirs.length || LIMIT.test(p.said))) for (const d of [p.axis === 'h' ? 'horizontal' : 'vertical']) if (!dirs.includes(d)) edit('direction-wrong', 0.7, c => { c.prefix = c.prefix.filter(x => !dirs.includes(x)).concat(d); }, dirs.length ? 'This rule works in the wrong direction' : 'This rule works in every direction', dirs.length ? 'The word ' + dirs[0] + ' in front makes it work ' + ({ horizontal: 'left and right', vertical: 'up and down' }[dirs[0]] || 'only ' + dirs[0]) + '. For ' + (p.axis === 'h' ? 'left and right' : 'up and down') + ' the word is ' + d + '.' : 'With no direction in front, a rule works up, down, left and right. Put ' + d + ' in front.');
			if (dirs.length && !p.dir) edit('one-direction', 1, c => { c.prefix = c.prefix.filter(x => !dirs.includes(x)); }, 'This rule only works ' + ({ horizontal: 'left and right', vertical: 'up and down' }[dirs[0]] || 'going ' + dirs[0]), 'The word ' + dirs[0] + ' in front limits it. Without that word it works every way.');
			if (r.late) edit('late-extra', 1, c => { c.prefix = c.prefix.filter(x => x !== 'late'); }, 'This rule may not want "late"', 'A late rule runs after everything has moved, and that is too late here.');
			else if (!moving) edit('late-missing', 0.8, c => { c.prefix.unshift('late'); }, 'This rule needs the word "late"', 'Rules run before anything has moved. This one is about where things have ended up, so it needs late in front.');
			// words at the end
			if (!cmds.includes('again') && (p.far || p.act === 'drift')) edit('again-missing', p.far ? 0.7 : 1.2, c => { c.commands.push(['again']); }, 'This happens only once for each key press', 'A rule runs once per key press, so it goes one step and waits for the next key. The word again at the end makes it carry on by itself.');
			if (cmds.includes('again') && p.one) edit('again-extra', 0.8, c => { c.commands = c.commands.filter(x => x[0] !== 'again'); }, '"again" makes it keep going', 'The word again at the end makes the rule carry on without a key press.');
			if (p.act === 'restart') { if (!cmds.includes('restart')) edit('command-wrong', 0.7, c => { c.commands = [['restart']]; c.rhs = []; }, cmds.length ? '"' + cmds[0] + '" doesn\'t begin the level again' : 'Nothing starts the level again', (cmds.length ? 'The rule ends with ' + cmds[0] + '. ' : '') + 'To begin the level again, a rule ends with restart.'); }
			if (p.act === 'block' && cmds.length && !cmds.includes('cancel')) edit('command-wrong', 0.7, c => { c.commands = [['cancel']]; c.rhs = []; }, '"' + cmds[0] + '" doesn\'t stop the move', 'The rule ends with ' + cmds[0] + '. The word for "don\'t let this move happen" is cancel.');
			if (p.act !== 'block' && p.act !== 'restart' && (cmds.includes('cancel') || cmds.includes('restart'))) edit('command-extra', 1.1, c => { c.commands = c.commands.filter(x => !['cancel', 'restart'].includes(x[0])); }, '"' + (cmds.includes('cancel') ? 'cancel' : 'restart') + '" takes it all back', 'That word undoes everything the rule does.');
			// names
			for (const q of cells) if (!isMe(q.x.name) || q.side === 'lhs' && p.act !== 'block') for (const n of pool) if (m.low(n) !== m.low(q.x.name) && !isMe(n)) {
				if (isMe(q.x.name) && cells.filter(z => isMe(z.x.name) && z.side === 'lhs').length < 2) continue;
				const old = q.x.name, said = exact(old), W = said ? 0.5 : 0;
				if (q.side === 'lhs' || !twin(q)) edit('wrong-object', 1.05 + W, c => { for (const x of c.lhs.concat(c.rhs).flat(2)) if (m.low(x.name) === m.low(old)) x.name = n; }, 'This rule is about ' + old + ', not ' + n, 'It says ' + old + ' where ' + n + ' should be.');
				edit('wrong-object', 1.15 + W, c => { at(c, q).name = n; }, 'One name in this rule is wrong', 'On the ' + (q.side === 'lhs' ? 'left' : 'right') + ' side it says ' + old + '. That should be ' + n + '.');
			}
			// too little, too much
			for (const q of cells) {
				const n = q.x.name, t = twin(q);
				if (q.x.dir === 'no') { edit('no-extra', 1.1, c => { c[q.side][q.g][q.c].splice(q.k, 1); }, 'The "no ' + n + '" stops this rule', 'It only happens where there is no ' + n + '. Take "no ' + n + '" out.'); edit('no-extra', 1.1, c => { at(c, q).dir = ''; }, 'The "no" in front of ' + n + ' turns this rule round', 'With no, the rule happens only where there is no ' + n + '.'); continue; }
				if (q.side === 'rhs' && t && !isMe(n)) edit('thing-left', exact(n) ? 0.8 : 1.2, c => { c.rhs[q.g][q.c].splice(q.k, 1); }, n + ' is still there afterwards', n + ' is on the right side too, and whatever is on the right side stays. Take it out there.');
				if (q.side === 'lhs' && !t && r.rhs.length && r.rhs[q.g] && r.rhs[q.g][q.c]) edit(isMe(n) ? 'player-gone' : 'thing-gone', isMe(n) ? 0.9 : 1.1, c => { c.rhs[q.g][q.c].unshift({ dir: q.x.dir === 'stationary' ? '' : q.x.dir, name: n }); }, n + ' disappears in this rule', n + ' is on the left side but not on the right. Whatever isn\'t on the right side is taken away.');
				if (motion && q.side === 'lhs' && !t && r.rhs.length && r.rhs[q.g] && r.rhs[q.g][q.c] && p.what.some(o => objsOf(n).includes(o))) for (const d of ['>', '<', p.dir]) if (d) edit('thing-gone', 0.95, c => { c.rhs[q.g][q.c].unshift({ dir: d, name: n }); }, n + ' disappears in this rule', n + ' is on the left side but not on the right. Whatever isn\'t on the right side is taken away.');
				if (q.side === 'rhs' && !t && r.lhs[q.g] && r.lhs[q.g][q.c] && !cells.some(z => z.side === 'lhs' && m.low(z.x.name) === m.low(n) && z.x.dir !== 'no')) edit(isMe(n) ? 'no-player-left' : 'no-thing-left', isMe(n) ? 0.85 : 1.1, c => { c.lhs[q.g][q.c].unshift({ dir: ['>', '<', 'action'].includes(q.x.dir) || !isMe(n) ? q.x.dir : r.late || p.act === 'gone' && r.lhs[q.g].length === 1 ? '' : p.press ? 'action' : '>', name: n }); }, n + ' is missing on the left side', 'The left side doesn\'t mention ' + n + ', so the rule happens without it, and makes a new one.');
				if (cells.filter(z => z.side === 'lhs').length > 1 && q.side === 'lhs' && !isMe(n)) edit('condition-extra', 1.35, c => { c.lhs[q.g][q.c].splice(q.k, 1); if (t) c.rhs[t.g][t.c].splice(t.k, 1); }, 'This rule also wants ' + n, 'It only happens when ' + n + ' is there. Take it out.');
			}
			for (const n of [...pool, ...(cells.some(q => q.side === 'lhs' && isMe(q.x.name)) ? [] : [me])]) if (!cells.some(q => m.low(q.x.name) === m.low(n))) r.lhs.forEach((row, g) => row.forEach((cell, c) => {
				if (cell.some(x => x.name === '...')) return;
				const d = isMe(n) ? (r.late || !row[1] ? '' : p.press ? 'action' : '>') : '';
				edit(isMe(n) ? 'no-player-left' : 'condition-missing', 1.05, e => { e.lhs[g][c].push({ dir: d, name: n }); if (e.rhs[g] && e.rhs[g][c]) e.rhs[g][c].push({ dir: d, name: n }); }, 'This rule never checks for ' + n, n + ' isn\'t in this rule, so the rule doesn\'t wait for it.');
				if (!isMe(n)) { edit('thing-left', 1.1, e => { e.lhs[g][c].push({ dir: '', name: n }); }, n + ' is missing in this rule', 'The rule is meant to take ' + n + ' away, but ' + n + ' isn\'t on the left side.'); if (r.rhs[g] && r.rhs[g][c]) edit('thing-not-made', 1.1, e => { e.rhs[g][c].push({ dir: '', name: n }); }, 'This rule never makes ' + n, n + ' isn\'t on the right side, so it doesn\'t appear.');
					edit('condition-missing', 1.2, e => { e.lhs[g][c].push({ dir: 'no', name: n }); }, 'This rule never checks for ' + n, 'It should only happen where there is no ' + n + '.'); }
			}));
			// squares
			if (!/\b(beside|next to|touch\w*|bump\w*|neighbou?r\w*|adjacent)\b/i.test(p.said) && r.lhs.length === 1 && !r.lhs[0].some(c => c.some(x => x.name === '...')) && r.lhs[0].length === 2 && r.rhs.length <= 1) edit('far-missing', 1, c => { for (const s of ['lhs', 'rhs']) if (c[s].length) c[s][0].splice(1, 0, [{ dir: '...', name: '...' }]); }, 'This only works on the square next door', 'The | means the very next square. For any distance in a straight line, write three dots between them.');
			if (r.lhs.length === 1 && r.lhs[0].length === 3 && r.lhs[0][1].some(x => x.name === '...')) edit('dots-extra', 1, c => { for (const s of ['lhs', 'rhs']) if (c[s].length) c[s][0].splice(1, 1); }, 'This works from any distance', 'The three dots mean "any number of squares in between".');
			if (two || r.lhs.length === 1 && r.lhs[0].length === 2 && !r.rhs.length) if (!moving) for (const late of [true, false]) edit('next-to', 1, c => { for (const s of ['lhs', 'rhs']) if (c[s].length) c[s][0] = [c[s][0].flat()]; if (late && !r.late) c.prefix.unshift('late'); }, 'This happens next door, not on the same square', 'The | means the square next door. For things on the same square, put the names together with no | between them.');
			if (r.lhs.length === 1 && r.lhs[0].length === 1 && r.lhs[0][0].length === 2 && r.rhs.length <= 1) edit('cells-together', 0.95, c => { const L = c.lhs[0][0], k = 1, A = L.slice(0, k), B = L.slice(k); c.lhs[0] = [A, B]; if (c.rhs.length) { const b = new Set(B.map(x => m.low(x.name))); c.rhs[0] = [c.rhs[0][0].filter(x => !b.has(m.low(x.name))), c.rhs[0][0].filter(x => b.has(m.low(x.name)))]; } }, 'These are never on one square', 'With both names together, the rule waits for them to share a square. For next to each other, put a | between them.');
			if (r.plus) edit('plus-extra', 1.1, c => { c.plus = false; }, 'The + ties two rules together', 'A + joins this rule to the one above, and the two repeat together until nothing changes.');
			// the rule next door
			const i = real.indexOf(r);
			for (const j of [i - 1, i + 1]) { const o = real[j]; if (!o || o.plus || r.plus || o.late !== r.late || (real[Math.max(i, j) + 1] || {}).plus) continue; if (!o.names.some(x => r.names.some(y => m.low(x.name) === m.low(y.name) && !isMe(x.name)))) continue; put('rule-order', 1.15 + far, r.line, raw.map((q, k) => k === r.line - 1 ? raw[o.line - 1] : k === o.line - 1 ? raw[r.line - 1] : q), 'These two rules are in the wrong order', 'Rules run from top to bottom. The ' + (j < i ? 'one above' : 'one below') + ' has to come ' + (j < i ? 'after' : 'before') + ' this one. Swap the two lines.', { related: [o.line] }); }
			// lists used in it
			for (const q of cells) { const e = groups.find(e => m.low(e.shown) === m.low(q.x.name)); if (e && !isMe(q.x.name) && !e.names.some(isMe)) for (const o of about) if (!m.players.has(o) && !objsOf(e.shown).includes(o)) put('list-short', 0.95, e.line, raw.map((t, k) => k === e.line - 1 ? t.replace(/\s*(\(.*\)|\/\/.*)?\s*$/, x => ' or ' + o.name + x.replace(/\s+$/, '')) : t), o.name + ' is not in the list ' + e.shown, 'The rule on line ' + r.line + ' is about ' + e.shown + ', and ' + o.name + ' isn\'t one of those. Add it to the list.', { related: [r.line] }); }
		}
		// is there a rule for it already? then nothing is missing: at most that rule is wrong
		const has = (side, o) => side.flat(2).some(x => x.dir !== 'no' && objsOf(x.name).includes(o));
		const goes = r => p.what.some(o => has(r.lhs, o) && r.rhs.length && !has(r.rhs, o));
		const stops = r => p.what.some(o => has(r.lhs, o)) && r.lhs.flat(2).some(x => isMe(x.name) && x.dir && x.dir !== 'no') && (r.commands.some(c => c[0] === 'cancel') || r.rhs.length > 0 && r.rhs.flat(2).some(x => isMe(x.name) && !x.dir));
		const carried = r => p.what.some(o => r.rhs.flat(2).some(x => x.dir && !['no', 'stationary'].includes(x.dir) && objsOf(x.name).includes(o)));
		const loses = r => r.commands.some(c => c[0] === 'restart') && p.what.concat(p.by || []).some(o => has(r.lhs, o));
		const done = real.some({ gone: goes, become: goes, push: carried, pull: r => carried(r) || goes(r), restart: loses, block: stops }[p.act] || (() => false));
		// "mind the statue", about something that only stands there, is no more than a word of advice
		const stands = p.act === 'restart' && p.what.every(o => !m.moved.has(o) && [...m.players].every(q => q.layer === o.layer)) && !/\b(lose|lost|die|dead|dies|kill\w*|restart|start again|game over|caught|eats?|hurts?|bites?|burns?)\b/i.test(p.said);
		// what stands in whose way
		if (p.act === 'block' && !done) for (const who of p.who) for (const o of p.what) if (who.layer !== null && o.layer !== null && who.layer !== o.layer && who.layers.length === 1 && o.layers.length === 1) {
			const A = m.layers[who.layer], B = m.layers[o.layer];
			if (!A || !B) continue;
			const join = raw.slice(); const line = B.names.length === 1 || A.names.length > 1 ? A : B, other = line === A ? B : A, mover = line === A ? o : who;
			const left = other.names.filter(n => m.low(n) !== mover.key);
			if (left.length < other.names.length) { join[line.line - 1] = raw[line.line - 1].replace(/\s*$/, ', ' + mover.name); join[other.line - 1] = left.length ? left.join(', ') : null;
				put('wall-layer', 0.8, other.line, join, who.name + ' can walk through ' + o.name, 'Things only bump into each other when they are on the same line of COLLISIONLAYERS. ' + who.name + ' and ' + o.name + ' are on different lines. Put them on one line.', { related: [line.line] }); }
		}
		// a rule that was never written
		if (!done && !stands && p.rules.length < 2) {
			const X = p.what.length === 1 ? p.what[0].name : (groups.find(e => { const g = objsOf(e.shown); return g.length === p.what.length && g.every(o => p.what.includes(o)); }) || p.what[0]).shown || p.what[0].name;
			const o = p.what[0], P0 = [...m.players][0], bump = P0.layer === o.layer, Y = (p.by || p.with.filter(x => !x.me).flatMap(x => x.objs)).filter(q => !m.players.has(q) && !p.what.includes(q))[0];
			const made = [];
			const drop = (to) => { if (p.press) made.push('[ action ' + me + ' | ' + X + ' ] -> [ action ' + me + ' | ' + to + ' ]'); else if (Y && p.act !== 'swap') { if (Y.layer !== o.layer) made.push('late [ ' + X + ' ' + Y.name + ' ] -> [ ' + (to ? to + ' ' : '') + Y.name + ' ]'); else made.push('late [ ' + X + ' | ' + Y.name + ' ] -> [ ' + to + ' | ' + Y.name + ' ]'); } if (!p.press && (!Y || p.by)) made.push(bump ? '[ > ' + me + ' | ' + X + ' ] -> [ > ' + me + ' | ' + to + ' ]' : 'late [ ' + me + ' ' + X + ' ] -> [ ' + me + (to ? ' ' + to : '') + ' ]'); };
			if (p.act === 'gone' && !p.open) drop('');
			if (p.act === 'gone' && p.open && Y) made.push('[ > ' + me + ' | ' + X + ' ] [ ' + Y.name + ' ] -> [ > ' + me + ' | ] [ ]');
			if (p.act === 'become' && p.to.length === 1) drop(p.to[0].name);
			if (p.act === 'push') made.push('[ > ' + me + ' | ' + X + ' ] -> [ > ' + me + ' | > ' + X + ' ]');
			if (p.act === 'pull') made.push('[ < ' + me + ' | ' + X + ' ] -> [ < ' + me + ' | < ' + X + ' ]');
			if (p.act === 'restart') made.push(bump ? '[ > ' + me + ' | ' + X + ' ] -> restart' : 'late [ ' + me + ' ' + X + ' ] -> restart');
			if (p.act === 'block' && p.who.every(o => m.players.has(o)) && !bump) made.push('[ > ' + me + ' | ' + X + ' ] -> [ ' + me + ' | ' + X + ' ]');
			const covered = real.some(r => speaks(r) && (!Y || p.act === 'block' || r.names.some(x => objsOf(x.name).includes(Y))));
			const head = m.sectionLine.rules;
			let after = p.line || (real.length ? real[real.length - 1].line : null);
			if (!after && head) { after = head; while (/^\s*=+\s*$/.test(raw[after] || '')) after++; }
			if (after) for (const t of made) put('rule-missing', (covered ? 1.3 : 0.75) + (p.rules.length ? 0.1 : 0), after, raw.flatMap((q, i) => i === after - 1 ? [q, t] : [q]), 'No rule does this yet', (covered ? '' : 'No rule says what happens with ' + X + '. ') + 'Add this rule:  ' + t);
		}
		return out.sort((a, b) => a.cost - b.cost);
	}

	// A sentence often leaves something out ("a key opens the door", for the key you hold).
	// Does a rule do what it says, once everything that rule asks for is there, and is
	// that no more than the sentence speaks of? Then the promise isn't broken.
	function onItsOwnTerms(m, sim, p, anything) {
		if (!['gone', 'become', 'restart', 'push', 'pull'].includes(p.act)) return false;
		const objsOf = n => (m.meaning(n) || { objs: [] }).objs, D = [[0, -1], [-1, 0], [0, 1], [1, 0]], said = ' ' + p.said.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ') + ' ';
		const parts = o => String(o.name).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[\s_\d]+/).filter(w => w.length > 2);
		const named = o => p.what.includes(o) || (p.by || []).includes(o) || m.players.has(o) || m.floor.has(o) || parts(o).some(w => said.includes(' ' + w));
		for (const r of m.rules) {
			if (r.special || !r.line || r.lhs.length > 3) continue;
			const wants = r.lhs.flat(2).filter(x => x.dir !== 'no' && x.name !== '...');
			if (!wants.some(x => objsOf(x.name).some(o => p.what.includes(o))) || !anything && !wants.every(x => objsOf(x.name).some(named))) continue;
			for (const s of (m.starts || []).slice(0, 2)) for (let k = 0; k < 4; k++) {
				const cells = s.cells.map(c => c.slice()), used = new Set();
				const plays = wants.some(x => isPlayerName(m, x.name)), [dx, dy] = D[k];
				if (plays) for (let i = 0; i < cells.length; i++) cells[i] = cells[i].filter(o => !m.players.has(o));
				let key = 4, X = null, fits = true;
				for (const row of r.lhs) {
					const line = row.filter(c => !c.some(x => x.name === '...'));
					let spot = null;
					for (let i = 0; i < cells.length && !spot; i++) {
						const x = i % s.w, y = (i - x) / s.w, q = line.map((c, n) => [x + n * dx, y + n * dy]);
						if (!q.every(([a, b]) => a > 0 && b > 0 && a < s.w - 1 && b < s.h - 1)) continue;
						const at = q.map(([a, b]) => b * s.w + a);
						if (at.every(j => !used.has(j) && cells[j].every(o => m.floor.has(o)))) spot = at;
					}
					if (!spot) { fits = false; break; }
					line.forEach((c, n) => { used.add(spot[n]); for (const x of c) if (x.dir !== 'no') {
						const of = objsOf(x.name), o = of.find(o => p.what.includes(o)) || of.find(named) || of[0];
						if (!o) continue;
						if (p.what.includes(o)) X = o;
						cells[spot[n]] = cells[spot[n]].filter(z => z.layer !== o.layer).concat(o);
						if (isPlayerName(m, x.name)) key = x.dir === '>' ? k : x.dir === '<' ? (k + 2) % 4 : 4;
					} });
				}
				if (!fits || !X) continue;
				const a = sim.play({ w: s.w, h: s.h, cells, key });
				if (!a) continue;
				const had = cells.reduce((n, c) => n + c.includes(X), 0), same = cells.every((c, i) => c.includes(X) === a.has(i, X));
				if (p.act === 'restart' ? a.restart || plays && ![...m.players].some(o => a.count(o)) : p.act === 'push' || p.act === 'pull' ? a.count(X) === had && !same : a.count(X) < had) return true;
			}
		}
		return false;
	}
	// Looks for the smallest change that makes each broken promise come true, and none of the others false.
	function promiseFindings(m, book, bench) {
		const base = bench.open(m.raw);
		if (!base.sim || m.exercise || unwritten(m)) return;
		const now = promisesKept(m, base);
		if (!now) return;
		const list = m.promises.map(p => Object.assign(p, { broken: now[p.id] === false && !onItsOwnTerms(m, base.sim, p) })), end = spentSoFar() + WORK * 0.3;
		for (const p of list) {
			if (!p.broken || spentSoFar() > end) continue;
			const found = [], works = onItsOwnTerms(m, base.sim, p, true); // the rule works: asking for one thing more was meant
			let best = Infinity, n = 0;
			for (const c of changesFor(m, p)) {
				if (bench.spent() || spentSoFar() > end || c.cost > best + 0.35 || ++n > 90) break;
				if (works && /^(condition|late)-extra$/.test(c.kind)) continue;
				const lines = c.lines.filter(x => x !== null), v = bench.open(lines);
				if (!v.sim || v.warnings.length > base.warnings.length) continue;
				const then = promisesKept(m, v);
				if (!then || then[p.id] !== true || then.some((k, i) => k === false && now[i] === true)) continue;
				const more = then.filter((k, i) => k === true && now[i] === false).length;
				found.push(Object.assign(c, { v, now: lines, score: c.cost - 0.15 * (more - 1) }));
				best = Math.min(best, c.cost);
				if (found.length > 5) break;
			}
			// among those, the ones that don't spoil a level, and rather those that rescue one
			for (const c of found) { const g = levelGain(bench, base, c.v); const worse = () => (c.v.levels || []).some((r, i) => ['impossible', 'already'].includes(r.status) && ((base.levels || [])[i] || {}).status === 'won'); c.score += g === null ? 0.05 : g < 0 ? (['block', 'restart', 'confine'].includes(p.act) && !worse() ? 0 : 2) : g > 0 ? -0.3 : 0; }
			found.sort((a, b) => a.score - b.score);
			const c = found[0];
			if (!c || c.score > 2) continue;
			const rival = found.find(q => q !== c && q.line !== c.line), close = rival ? rival.score - c.score : 1;
			const conf = (p.rules.length ? 0.9 : 0.84) * (p.sure < 0.7 ? 0.85 : 1) * (c.score > 1.2 ? 0.85 : 1) * (close < 0.1 ? 0.75 : close < 0.25 ? 0.88 : 1) * (m.rules.length > 14 ? 0.5 : 1); // long games say more than can be read here
			const words = p.said.replace(/\s+/g, ' ').trim(), short = words.length > 90 ? words.slice(0, 88).replace(/\s\S*$/, '') + ' ...' : words;
			const note = book.add('silent', c.kind, c.line, conf, c.title, 'You write "' + short + '", but it doesn\'t work like that when you play. ' + c.text, { intent: true, related: c.related, edit: () => c.now });
			note.proved = true; note.promise = p.id;
		}
	}

	// What the drawing and the lists give away before any words are read.
	// Rules that come in sets, one for each colour or direction: the odd one out is a slip.
	function siblingFindings(m, book) {
		const rules = m.rules.filter(r => !r.special && r.line), low = m.low;
		if (rules.length > 60) return; // comparing every rule with every other takes too long, and it is no beginner's game
		const names = new Set([...m.objectMap.keys(), ...m.legendMap.keys()]);
		const cut = n => String(n).replace(/([a-z])([A-Z])/g, '$1 $2').split(/[\s_]+/).filter(Boolean).map(x => x.toLowerCase());
		const words = r => ruleText(r).match(/->|\.\.\.|[\w]+|[^\s\w]/g) || [];
		const sets = [['up', 'down', 'left', 'right'], ['red', 'blue', 'green', 'yellow', 'orange', 'purple', 'pink', 'white', 'black', 'brown', 'gold', 'silver'], ['a', 'b', 'c'], ['one', 'two', 'three'], ['small', 'medium', 'big', 'large'], ['1', '2']];
		const table = new Map(rules.map(r => [r, words(r)])), texts = new Set(rules.map(r => table.get(r).join(' ').toLowerCase()));
		const tell = (r, want, model) => {
			const A = table.get(r).map(x => x.toLowerCase()), B = want.map(x => x.toLowerCase());
			let p = 0; while (p < A.length && p < B.length && A[p] === B[p]) p++;
			let q = 0; while (q < A.length - p && q < B.length - p && A[A.length - 1 - q] === B[B.length - 1 - q]) q++;
			const a = A.slice(p, A.length - q), b = B.slice(p, B.length - q);
			return { a, b, B, n: a.concat(b).some(w => /^[v^<>]$/.test(w)) ? 99 : a.length + b.length };
		};
		for (const s of rules) {
			const W = table.get(s), found = new Map();
			for (const set of sets) for (const x of set) {
				const hit = W.filter(w => cut(w).includes(x) || w.toLowerCase() === x);
				if (!hit.some(w => names.has(low(w)))) continue;
				if (set[0] === 'up' && new Set(W.flatMap(cut).filter(w => set.includes(w))).size > 1) continue; // two directions in one rule: no telling which goes with which
				for (const y of set) if (y !== x) {
					let whole = true;
					const want = W.map(w => {
						if (w.toLowerCase() === x) return y;
						if (!cut(w).includes(x)) return w;
						const v = w.replace(new RegExp(x, 'i'), z => z[0] === z[0].toUpperCase() ? y[0].toUpperCase() + y.slice(1) : y);
						if (!names.has(low(v))) whole = false;
						return v;
					});
					if (whole && !texts.has(want.join(' ').toLowerCase())) found.set(y, want);
				}
			}
			for (const [y, want] of found) {
				const near = rules.filter(r => r !== s && r.commands.length === s.commands.length).map(r => ({ r, d: tell(r, want) })).filter(q => q.d.n <= 2 && q.d.B.some(w => cut(w).includes(y)) && table.get(q.r).some(w => cut(w).includes(y)));
				if (near.length !== 1) continue;
				const { r, d } = near[0];
				// both could be the odd one: a third of the set decides, or the one with something missing is it
				const third = rules.some(q => q !== r && q !== s && tell(q, W).n <= 6 && table.get(q).length === W.length);
				if (table.get(r).length >= want.length && !third && !(d.a.length === 1 && d.b.length === 1 && !d.b.some(w => cut(w).includes(y)))) continue;
				if (/\bgoto\b/i.test(m.raw[r.line - 1]) || d.a.concat(d.b).every(w => /^\d+$/.test(w))) continue; // level numbers and the like
				const at = m.raw[r.line - 1], tail = (at.match(/\s*(\/\/.*|\([^()]*\))\s*$/) || [''])[0], text = want.join(' ').replace(/ (?=\])/g, ' ');
				const has = d.b.filter(w => /\w/.test(w)), extra = d.a.filter(w => /\w/.test(w)), show = w => { const q = want.find(z => z.toLowerCase() === w); return q || w; };
				const n = book.add('silent', 'odd-one-out', r.line, 0.95, 'This rule is not like the one on line ' + s.line, 'The two rules do the same job, one for ' + ([...W].map(cut).flat().find(w => sets.some(z => z.includes(w) && z.includes(y))) || 'one') + ' and one for ' + y + '. But ' + (d.b.length && d.a.length ? 'here it says "' + d.a.map(w => table.get(r).find(z => z.toLowerCase() === w) || w).join(' ') + '" where the other has "' + d.b.map(show).join(' ') + '".' : d.b.length ? '"' + d.b.map(show).join(' ') + '" is missing here.' : '"' + d.a.join(' ') + '" is too much here.') + ' Write:  ' + text, { after: at.match(/^\s*/)[0] + text + (/->/.test(tail) ? '' : tail), related: [{ line: s.line, text: 'the other one' }], intent: true, sure: true });
				n.proved = true; void has; void extra;
				return;
			}
		}
	}
	// A list that was made and is used nowhere: some rule was meant to use it.
	function idleListFindings(m, book) {
		const low = m.low, used = new Set([...m.uses.filter(u => u.where !== 'legend').map(u => low(u.name)), ...[...m.legendMap.values()].flatMap(e => e.names.map(low))]);
		if (m.rules.length > 14) return;
		const lists = [...m.legendMap.values()].filter(e => e.key.length > 1 && !e.alias && e.op === 'or' && !used.has(e.key) && !/^(player|background)$/.test(e.key));
		if (lists.length !== 1) return;
		const e = lists[0], G = m.meaning(e.shown);
		if (!G) return;
		const spots = [];
		for (const r of m.rules) if (!r.special && r.line) r.lhs.forEach((row, g) => row.forEach((cell, c) => cell.forEach((x, k) => {
			if (x.dir !== 'no') return;
			const o = m.meaning(x.name);
			if (!o || !o.objs.every(z => G.objs.includes(z)) || o.objs.length >= G.objs.length) return;
			spots.push({ r, g, c, k, x, self: row.some((q, i) => i !== c && q.some(y => y.dir !== 'no' && low(y.name) === low(x.name))) });
		})));
		const t = spots.find(q => q.self) || spots.length === 1 && spots[0];
		if (!t) return;
		const c = copyRule(t.r); c.lhs[t.g][t.c][t.k].name = e.shown;
		const at = m.raw[t.r.line - 1], tail = (at.match(/\s*(\/\/.*|\([^()]*\))\s*$/) || [''])[0];
		const rest = G.objs.filter(o => !m.meaning(t.x.name).objs.includes(o)).slice(0, 3).map(o => o.name);
		book.add('silent', 'member-for-group', t.r.line, t.self ? 0.92 : 0.8, 'This rule only looks out for ' + t.x.name, 'You made a list called ' + e.shown + ', but nothing uses it. This rule checks for "no ' + t.x.name + '", so it takes no notice of ' + list(rest) + '. Write "no ' + e.shown + '" there.', { after: at.match(/^\s*/)[0] + ruleText(c) + (/->/.test(tail) ? '' : tail), related: [{ line: e.line, text: 'the list ' + e.shown }], intent: true, sure: true }).proved = true;
	}
	// The X key: in a rule, but never spoken of
	function silentKey(m, book) {
		readNotes(m);
		const acts = m.rules.filter(r => !r.special && r.lhs.flat(2).some(x => x.dir === 'action'));
		const talk = [m.headTalk, ...m.notesAt, ...m.levelTalk.map(l => l.text)].join(' ');
		if (acts.length !== 1 || !talk.trim() || !m.levelTalk.length && !m.notesAt.some(Boolean) || /(\bx\b|action|space|press|button|\bkey\b)/i.test(talk) || m.rules.length > 14) return;
		const r = acts[0], who = r.lhs.flat(2).find(x => x.dir === 'action').name, off = m.prelude.noaction !== undefined;
		if (!isPlayerName(m, who) || !r.lhs.some(row => row.length > 1) && !off) return;
		const c = copyRule(r);
		c.lhs.flat(2).forEach(x => { if (x.dir === 'action') x.dir = '>'; });
		const other = c.lhs.some((row, g) => row.some((cell, i) => i && cell.length && c.rhs[g] && (!c.rhs[g][i].length || c.rhs[g][i].some(x => x.dir === '>'))));
		c.rhs.flat(2).forEach(x => { if (x.dir === 'action' || !x.dir && isPlayerName(m, x.name) && other) x.dir = '>'; });
		const at = m.raw[r.line - 1], tail = (at.match(/\s*(\/\/.*|\([^()]*\))\s*$/) || [''])[0];
		if (off) for (const n of book.notes) if (n.kind === 'switch-action') n.confidence *= 0.7;
		book.add('silent', 'action-word', r.line, off ? 0.93 : 0.8, '"action" means the X key', 'This rule waits for the X key ("action ' + who + '"), but you never say that the player has to press X' + (off ? ', and noaction at the top turns that key off' : '') + '. If it should happen by walking, write "> ' + who + '".', { after: at.match(/^\s*/)[0] + ruleText(c) + (/->/.test(tail) ? '' : tail), intent: true, sure: true }).proved = true;
	}
	// Counting what is drawn against what the win condition asks for.
	function countFindings(m, book) {
		const objsOf = n => (m.meaning(n) || { objs: [] }).objs, low = m.low, maps = m.maps.filter(l => l.rows.length > 1);
		if (!maps.length) return;
		const S = (kind, w, k, title, text, after) => { if (!book.notes.some(q => q.line === w.line && q.kind === kind)) book.add('silent', kind, w.line, k, title, text, { after, intent: true, sure: true }).proved = true; };
		const swap = (w, a, b) => swapWord(m.raw[w.line - 1], a, b);
		for (const w of m.wins) {
			const A = objsOf(w.a), B = w.b ? objsOf(w.b) : [];
			if (w.kind === 'some' && w.b && A.length && B.length && !A.concat(B).some(o => m.players.has(o)) && maps.every(l => l.count(w.a) > 1 && l.count(w.a) === l.count(w.b)))
				S('win-some', w, 0.88, 'One ' + w.a + ' is enough to win', 'Some means "at least one", so the level is won as soon as a single ' + w.a + ' is on ' + w.b + '. But you drew as many ' + w.b + ' as ' + w.a + ', one for each. For that the word is All.', swap(w, m.raw[w.line - 1].trim().split(/\s+/)[0], 'All'));
			if (w.kind === 'no' && !w.b && A.length === 1) {
				// a tool that is used up together with something else
				const takes = m.rules.filter(r => !r.special && r.rhs.length && r.lhs.flat(2).some(x => x.dir !== 'no' && objsOf(x.name).includes(A[0])) && !r.rhs.flat(2).some(x => x.dir !== 'no' && objsOf(x.name).includes(A[0])));
				const partner = r => { const g = r.lhs.flat(2).filter(x => x.dir !== 'no' && x.name !== '...' && !objsOf(x.name).includes(A[0]) && !isPlayerName(m, x.name) && objsOf(x.name).length && !r.rhs.flat(2).some(y => low(y.name) === low(x.name))); return g.length === 1 ? g[0].name : null; };
				const Y = takes.length === 1 && partner(takes[0]);
				if (Y && maps.every(l => l.count(Y) > 0 && l.count(w.a) > l.count(Y)) && !m.wins.some(q => q !== w && [q.a, q.b].some(n => n && low(n) === low(Y))))
					S('win-wrong-thing', w, 0.93, 'There is always a ' + w.a + ' left over', 'Each ' + w.a + ' goes together with one ' + Y + ' (line ' + takes[0].line + '), and you drew more ' + w.a + ' than ' + Y + '. So "No ' + w.a + '" can never be true. Did you mean  No ' + Y + ' ?', swap(w, w.a, Y));
			}
		}
	}
	function structureFindings(m, book, bench) {
		siblingFindings(m, book); idleListFindings(m, book); silentKey(m, book); countFindings(m, book);
		const base = bench.open(m.raw), S = (...a) => book.add('silent', ...a);
		if (!base.sim || m.exercise || unwritten(m) || !m.wins.length) return;
		const objsOf = n => (m.meaning(n) || { objs: [] }).objs, raw = m.raw;
		const before = bench.levels(base);
		if (!before || !before.length) return;
		const fine = r => r.status === 'won' && r.moves > 2, good = list => list && list.length && list.every(fine);
		const talked = new Set([...m.wins.flatMap(q => [q.a, q.b]), ...m.rules.filter(r => !r.special).flatMap(r => [...r.lhs, ...r.rhs].flat(2).map(x => x.name))].filter(Boolean).flatMap(objsOf));
		const talkedInRules = new Set(m.rules.filter(r => !r.special).flatMap(r => r.names.map(x => x.name)).flatMap(objsOf));
		const idle = [...m.drawnAnywhere].filter(o => !talked.has(o) && o !== m.wall && !m.floor.has(o) && !WALLISH.test(o.key) && o.layer !== null && !m.players.has(o) && !/floor|ground|grass|path|water|decor|sky/.test(o.key));
		// the win condition: is there a small change that makes every level a real puzzle?
		if (!before.some(fine)) {
			const said = (m.notesAt || []).join(' ') + ' ' + (m.levelTalk || []).map(l => l.text).join(' ');
			const tries = [];
			for (const w of m.wins) {
				const add = (kind, k, after, title, text) => { if (after.trim() !== raw[w.line - 1].trim()) tries.push({ kind, k, w, after, title, text }); }, quote = '"' + raw[w.line - 1].trim().replace(/\s*\(.*$/, '') + '"';
				for (const n of [w.a, w.b].filter(Boolean)) for (const o of idle) add('win-wrong-thing', idle.length === 1 ? 0.95 : 0.88, swapWord(raw[w.line - 1], n, o.name), 'Nothing uses ' + o.name, 'You drew ' + o.name + ' in your levels, but no rule and no win condition mentions it. With ' + quote + ' your levels can\'t be played properly. With ' + o.name + ' in place of ' + n + ' they can.');
				for (const e of winEdits(m, w)) if (/reversed|wrong-word/.test(e.kind)) if (before.every(r => r.status === 'already') || !book.notes.some(q => q.confidence >= 0.6 && !/^win-/.test(q.kind))) add(e.kind, (e.kind === 'win-reversed' ? 0.92 : 0.9) * (before.every(r => r.status === 'already') ? 1 : 0.8), e.after, before.every(r => r.status === 'already') ? 'This win condition is true before you start' : e.title, before.every(r => r.status === 'already') ? 'With ' + quote + ' every level is won before the first move. Did you mean  ' + e.after.trim() + ' ?' : e.text(e.after));
			}
			const works = [];
			for (const t of tries.slice(0, 24)) {
				if (bench.spent()) break;
				const v = bench.open(raw.map((q, i) => i === t.w.line - 1 ? t.after : q));
				if (!v.sim || v.warnings.length) continue;
				if (good(bench.levels(v))) works.push(t);
			}
			works.sort((a, b) => b.k - a.k);
			const t = works[0];
			if (t) { if (t.k > 0.9) for (const q of book.notes) if (/^(same-layer|win-|wrong-object|no-push-rule)/.test(q.kind)) q.confidence *= 0.8; const n = S(t.kind, t.w.line, t.k * (works.length > 1 && works[1].k === t.k ? 0.9 : 1), t.title, t.text, { after: t.after, intent: true }); n.proved = true; }
		}
		// "No X", and not one rule about X: the rule was never written
		for (const w of m.wins) if (w.kind === 'no' && !w.b && !before.some(r => r.status === 'won')) {
			const A = objsOf(w.a);
			if (!A.length || A.some(o => talkedInRules.has(o) || m.players.has(o) || !m.drawnAnywhere.has(o) || o === m.wall)) continue;
			const P = [...m.players][0], me = m.players.size === 1 ? P.name : 'Player', bump = P.layer === A[0].layer, last = m.rules.filter(r => !r.special && r.line).pop();
			if (!last || book.notes.some(n => n.kind === 'rule-missing' && n.confidence > 0.6)) continue;
			// something else is taken away by the rules, and winning doesn't mention it: then the line is wrong, not the rules
			if ([...m.drawnAnywhere].some(o => m.removed.has(o) && !m.players.has(o) && !m.wins.some(q => [q.a, q.b].some(n => n && objsOf(n).includes(o))))) continue;
			let rule = bump ? '[ > ' + me + ' | ' + w.a + ' ] -> [ > ' + me + ' | ]' : 'late [ ' + me + ' ' + w.a + ' ] -> [ ' + me + ' ]';
			// a sentence may say who or what takes it away
			const tell = m.notesAt.concat(m.levelTalk.map(l => l.text)).flatMap(q => String(q || '').split(/[.!?;]+/)).find(q => saysName(q.toLowerCase(), w.a) && /\b(eats?|melts?|crush\w*|squash\w*|smash\w*|breaks?|burns?|pops?|catch\w*|puts? out|destroys?|pick\w*|collects?|takes?)\b/i.test(q));
			const by = tell ? [...m.objectMap.values()].filter(o => !o.phantom && !m.players.has(o) && !m.floor.has(o) && o !== m.wall && !A.includes(o) && m.drawnAnywhere.has(o) && m.moved.has(o) && saysName(tell.toLowerCase(), o.name)) : [];
			if (by.length === 1) rule = by[0].layer === A[0].layer ? '[ > ' + by[0].name + ' | ' + w.a + ' ] -> [ > ' + by[0].name + ' | ]' : 'late [ ' + by[0].name + ' ' + w.a + ' ] -> [ ' + by[0].name + ' ]';
			const lines = raw.flatMap((q, i) => i === last.line - 1 ? [q, rule] : [q]), v = bench.open(lines), after = v.sim && !v.warnings.length && bench.levels(v);
			if (!after || after.some(r => r.status === 'impossible')) continue;
			const n = S('rule-missing', last.line, 0.93, 'No rule takes ' + w.a + ' away', 'You win when every ' + w.a + ' is gone, but no rule says anything about ' + w.a + '. Add one, for when ' + (by.length === 1 ? by[0].name + ' gets to it' : 'the player ' + (bump ? 'walks into it' : 'steps on it')) + ':  ' + rule, { edit: () => lines, related: [{ line: w.line, text: 'the win condition' }], intent: true });
			n.proved = true;
			for (const q of book.notes) if (q !== n && /^(win-never|win-absent|win-wrong)/.test(q.kind)) q.confidence *= 0.6;
		}
		// two letters changed round: the levels say which way they were meant
		const letters = [...m.legendMap.values()].filter(e => e.key.length === 1 && e.line && !e.alias && m.maps.some(l => l.rows.some(q => [...q].some(ch => m.low(ch) === e.key))) && e.key !== '.' );
		if (!before.some(fine)) {
			const pairs = [];
			for (let i = 0; i < letters.length; i++) for (let j = 0; j < i; j++) {
				const a = letters[j], b = letters[i], A = objsOf(a.shown), B = objsOf(b.shown);
				if (a.names.length !== 1 || b.names.length !== 1 || A.includes(m.wall) && B.every(o => m.floor.has(o))) continue;
				const usual = (e, f) => e.key === '#' ? objsOf(f.shown).includes(m.wall) : /[p@]/.test(e.key) && objsOf(f.shown).some(o => m.players.has(o)); // # is a wall and P the player, nearly always
				const ini = (e, f) => m.low(f.names[0])[0] === e.key || usual(e, f) ? 1 : 0, now = ini(a, a) + ini(b, b), then = ini(a, b) + ini(b, a);
				if (then < now || now && then === now || /[a-z]/.test(a.key + b.key) && then === 0) continue;
				pairs.push({ a, b, k: then - now });
			}
			pairs.sort((x, y) => y.k - x.k);
			const works = [];
			for (const { a, b, k } of pairs.slice(0, 10)) {
				if (bench.spent()) break;
				const v = bench.open(raw.map((q, i) => i === a.line - 1 ? swapWord(q, a.names[0], b.names[0]) : i === b.line - 1 ? swapWord(q, b.names[0], a.names[0]) : q));
				if (v.sim && !v.warnings.length && good(bench.levels(v))) works.push({ a, b, k, lines: v.lines });
			}
			const t = works[0];
			if (t && !(works[1] && works[1].k === t.k)) S('legend-swapped', t.a.line, t.k > 0 ? 0.95 : 0.85, 'These two letters look swapped', t.a.shown + ' stands for ' + t.a.names[0] + ' and ' + t.b.shown + ' for ' + t.b.names[0] + '. Drawn like that, your levels can\'t be won. With the two names changed round they can.', { edit: () => t.lines, related: [{ line: t.b.line, text: 'the other letter' }], intent: true }).proved = true;
		}
		// a level with one player too many and nothing of what the others have
		if (m.players.size === 1 && m.maps.length) for (const l of m.maps) {
			const P = [...m.players][0], n = l.has.get(P) || 0;
			if (n !== 2 || m.maps.some(q => q !== l && (q.has.get(P) || 0) !== 1)) continue;
			const needed = [...new Set(m.wins.flatMap(w => [w.a, w.b]).filter(Boolean).flatMap(objsOf))].filter(o => !m.players.has(o) && !m.floor.has(o) && m.drawnAnywhere.has(o) && !(l.has.get(o) || 0));
			if (needed.length !== 1) continue;
			const X = needed[0], letter = [...m.legendMap.values()].find(e => e.key.length === 1 && e.names.length === 1 && objsOf(e.shown).length === 1 && objsOf(e.shown)[0] === X);
			if (!letter) continue;
			const spots = [];
			l.rows.forEach((row, y) => [...row].forEach((ch, x) => { const g = m.glyph(ch); if (g && g.objs.includes(P)) spots.push([x, y, ch]); }));
			const fixes = spots.map(([x, y]) => ({ line: l.line + y, lines: raw.map((q, i) => i === l.line + y - 1 ? q.slice(0, x) + letter.shown + q.slice(x + 1) : q) }));
			const ok = fixes.filter(f => { const v = bench.open(f.lines); const r = v.sim && bench.levels(v); return r && r.every(q => q.status !== 'impossible' && q.status !== 'already'); }), f = ok[ok.length - 1];
			if (f) S('level-letter', f.line, 0.93, 'One of the two players should be ' + X.name, (m.maps.length > 1 ? 'Level ' + l.number : 'The level') + ' has two players and no ' + X.name + '. The letter ' + letter.shown + ' is ' + X.name + ', so one ' + spots[0][2] + ' was probably meant to be ' + letter.shown + '.', { edit: () => f.lines, intent: true }).proved = true;
		}
	}

	// ------------------------------------------------------- trying corrections

	// Turns "these lines became those lines" into a fix the editor can carry out:
	// { line, before, after, more: [the same again] }. after: null deletes the line.
	function fixBetween(was, now, near) {
		let a = 0, b = 0;
		while (a < was.length && a < now.length && was[a] === now[a]) a++;
		while (b < was.length - a && b < now.length - a && was[was.length - 1 - b] === now[now.length - 1 - b]) b++;
		const x = was.slice(a, was.length - b), y = now.slice(a, now.length - b);
		if (x.length * y.length > 250000) return null;
		// longest common lines in between
		const T = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1));
		for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) T[i][j] = x[i] === y[j] ? T[i + 1][j + 1] + 1 : Math.max(T[i + 1][j], T[i][j + 1]);
		const parts = [];
		for (let i = 0, j = 0; i < x.length || j < y.length;) {
			if (i < x.length && j < y.length && x[i] === y[j]) { i++; j++; continue; }
			const i0 = i, add = [];
			while (i < x.length || j < y.length) {
				if (i < x.length && j < y.length && x[i] === y[j]) break;
				if (j >= y.length || i < x.length && T[i + 1][j] >= T[i][j + 1]) i++; else add.push(y[j++]);
			}
			const del = i - i0, at = a + i0;
			if (del) for (let k = 0; k < del; k++) parts.push({ line: at + k + 1, before: was[at + k], after: k < add.length ? (k === del - 1 ? add.slice(k).join('\n') : add[k]) : null });
			else if (at > 0) parts.push({ line: at, before: was[at - 1], after: was[at - 1] + '\n' + add.join('\n') });
			else parts.push({ line: 1, before: was[0], after: add.join('\n') + '\n' + was[0] });
		}
		if (!parts.length || parts.length > 12) return null;
		parts.sort((p, q) => Math.abs(p.line - near) - Math.abs(q.line - near) || p.line - q.line);
		const [first, ...more] = parts;
		return more.length ? Object.assign(first, { more }) : first;
	}
	function withFix(raw, fix) {
		const out = raw.slice();
		for (const f of [fix, ...(fix.more || [])].sort((p, q) => q.line - p.line)) out.splice(f.line - 1, 1, ...(f.after === null ? [] : f.after.split('\n')));
		return out;
	}

	// A bench for trying versions of the game on. Remembers what it has tried.
	function makeLab(m, compiled, options) {
		const compile = options.compile;
		const seen = new Map();
		const bench = { until: options.until, compile, spent: () => spentSoFar() >= bench.until };
		// One version: does it compile, and which levels can be won?
		bench.open = lines => {
			const text = lines.join('\n');
			if (seen.has(text)) return seen.get(text);
			if (over() && text !== m.raw.join('\n')) return { lines, errors: null, warnings: [], sim: null, m: null, levels: null, late: true };
			let made = text === m.raw.join('\n') ? compiled : null;
			if (!made) spend(costOfText(text.length, clock.rules || 0));
			try { made = made || compile && compile(text); } catch (e) { made = null; }
			const v = { lines, errors: made ? made.errors || [] : null, warnings: made ? made.warnings || [] : [], sim: null, m: null, levels: null };
			if (made && !v.errors.length && made.state) {
				v.m = readGame(text); nameThings(v.m);
				if (!v.m.advanced) { studyGame(v.m); v.sim = makeSim(v.m, made.state); }
			}
			seen.set(text, v);
			return v;
		};
		bench.levels = v => {
			if (v.levels || !v.sim) return v.levels;
			v.maps = v.m.maps.filter(l => l.rows.length > 1).slice(0, 4);
			try { v.levels = v.maps.map(l => v.sim.solve(l, 20000, Math.min(bench.until, spentSoFar() + 100))); } catch (e) { v.levels = null; }
			return v.levels;
		};
		// Which rules make any difference in play? Null for one that can't be told.
		bench.busy = v => {
			if (v.busy) return v.busy;
			v.busy = new Map();
			if (!v.sim || !v.m.maps.length) return v.busy;
			const at = [];
			for (const l of v.m.maps.filter(q => q.rows.length > 1).slice(0, 4)) if (!bench.spent()) at.push(...v.sim.explore(l, 250), ...v.sim.explore(v.sim.openRoom(l, v.m.wall), 120));
			v.at = at;
			const results = at.map(p => v.sim.look(p));
			for (const r of v.m.rules) {
				if (r.special || bench.spent()) continue;
				if (!r.rhs.length && r.commands.every(c => /^sfx/.test(c[0]) || c[0] === 'again')) continue;
				const other = bench.open(v.lines.map((t, i) => i === r.line - 1 ? '' : t));
				if (!other.sim) continue;
				let differs = false;
				try { differs = at.some((p, i) => { if ((i & 31) === 31 && bench.spent()) throw 0; const o = other.sim.look(p); return o.some((t, k) => t !== results[i][k]); }); } catch (e) { continue; }
				v.busy.set(r.line, differs);
			}
			return v.busy;
		};
		return bench;
	}

	// How good is a version of the game? Compares it with the game as it is.
	// Positive: better. Null: it doesn't work at all.
	const STANDING = { won: 2, unknown: 1, already: -1, impossible: 0 };
	function levelGain(bench, was, now) {
		const a = bench.levels(was), b = bench.levels(now);
		if (!b) return null;
		if (!a || a.length !== b.length) return 0;
		let gain = 0;
		b.forEach((r, i) => {
			const q = r.status === 'won' && r.moves < 2 ? 0.5 : STANDING[r.status], p = a[i].status === 'won' && a[i].moves < 2 ? 0.5 : STANDING[a[i].status];
			gain += q - p;
		});
		return gain;
	}

	// Every small change to one rule that a slip of the hand or a mix-up would make.
	function ruleEdits(m, r) {
		const out = [], names = new Set();
		const raw = m.raw[r.line - 1], tail = (raw.match(/\s*(\/\/.*|\([^)]*\)\s*)$/) || [''])[0], indent = raw.match(/^\s*/)[0];
		const add = (kind, prior, q, title, text) => {
			const after = indent + ruleText(q) + (/->/.test(tail) ? '' : tail);
			if (ruleText(q) === ruleText(r) || names.has(after)) return;
			names.add(after);
			out.push({ kind, prior, line: r.line, after, title, text });
		};
		const wordy = d => ({ '>': 'walking towards it', '<': 'walking away from it', '': 'standing still or doing anything' }[d] || d);
		const cells = [];
		for (const side of ['lhs', 'rhs']) r[side].forEach((row, g) => row.forEach((cell, c) => cell.forEach((x, k) => { if (x.name !== '...') cells.push({ side, g, c, k, x }); })));
		const moving = cells.some(q => q.x.dir && !['no', 'stationary'].includes(q.x.dir));
		// late
		const lt = copyRule(r);
		if (r.late) { lt.prefix = lt.prefix.filter(p => p !== 'late'); lt.late = false; add('late-extra', 0.6, lt, 'This rule may not want "late"', () => 'A late rule runs after everything has moved. This one has to run before that, so take the word "late" away.'); }
		else if (!moving) { lt.prefix.unshift('late'); add('late-missing', 0.75, lt, 'This rule needs the word "late"', () => 'Rules normally run before anything moves. This one looks at where things have ended up, so it has to run after the move. Put "late" in front.'); }
		// arrows, one at a time
		const carried = r.lhs.length === 1 && r.lhs[0].length <= 2 && r.lhs[0][0].filter(x => x.dir !== 'no').length > 1 && moving; // goes along on the same square
		for (const q of cells) if (!carried && q.x.dir !== 'no' && q.x.dir !== 'action') for (const d of ['>', '<', '']) if (d !== q.x.dir) {
			const e = copyRule(r); e[q.side][q.g][q.c][q.k].dir = d;
			if (r.late && d || d && !q.x.dir && !(m.meaning(q.x.name) || { objs: [] }).objs.some(o => m.moved.has(o)) && q.side === 'lhs' || isPlayerName(m, q.x.name) && d && q.x.dir) continue;
			const where = q.side === 'lhs' ? 'left' : 'right';
			add(d === '' ? 'arrow-extra' : q.x.dir ? 'arrow-wrong' : q.side === 'rhs' ? 'no-arrow-right' : 'no-arrow-left', q.x.dir && d ? 0.72 : 0.68, e,
				d === '' ? 'The ' + q.x.dir + ' in front of ' + q.x.name + ' may be too much' : q.x.dir ? 'The arrow on ' + q.x.name + ' points the wrong way' : q.x.name + ' needs an arrow',
				() => 'On the ' + where + ' side it says "' + (q.x.dir ? q.x.dir + ' ' : '') + q.x.name + '". ' + (d === '' ? 'Without the arrow the rule does its job.' : 'It should be "' + d + ' ' + q.x.name + '", ' + (q.side === 'lhs' ? 'which means it is ' + wordy(d) + '.' : 'so that it moves along.')));
		}
		// a direction word in place of an arrow, or a direction in front of the rule
		if (r.prefix.some(p => p !== 'late')) { const e = copyRule(r); e.prefix = e.prefix.filter(p => p === 'late'); add('one-direction', 0.66, e, 'This rule only works in one direction', () => 'The word "' + r.prefix.filter(p => p !== 'late').join(' ') + '" in front limits the rule to that direction. Take it out and it works every way.'); }
		// the bar: side by side or on the same square
		for (let g = 0; g < r.lhs.length; g++) {
			const L = r.lhs[g], R = r.rhs[g];
			if (L.length === 2 && !L.flat().some(x => x.name === '...') && (!R || R.length === 2) && !moving) {
				const e = copyRule(r); e.lhs[g] = [L.flat().map(x => Object.assign({}, x))]; if (R) e.rhs[g] = [R.flat().map(x => Object.assign({}, x))];
				add('next-to', 0.7, e, 'This happens next door, not on the same square', () => 'The | means "the square next door". To say that things are on the same square, put their names together with no | between them.');
				if (!r.late) { const f = copyRule(e); f.prefix.unshift('late'); add('next-to', 0.62, f, 'This happens next door, not on the same square', () => 'The | means "the square next door". To say that things are on the same square, put their names together with no | between them, and "late" in front so it runs after the move.'); }
			}
			if (L.length === 1 && L[0].length === 2 && (!R || R.length === 1) && L[0].every(x => x.dir !== 'no') && (() => { const [a, b] = L[0].map(x => m.meaning(x.name)); return a && b && a.objs.some(o => b.objs.some(q => q.layer === o.layer)); })()) {
				const e = copyRule(r); e.lhs[g] = L[0].map(x => [Object.assign({}, x)]);
				if (R) { const second = m.low(L[0][1].name); e.rhs[g] = [R[0].filter(x => m.low(x.name) !== second), R[0].filter(x => m.low(x.name) === second)].map(c => c.map(x => Object.assign({}, x))); }
				add('cells-together', 0.6, e, L[0][0].name + ' and ' + L[0][1].name + ' are never on one square here', () => 'With both names in one square, the rule waits for ' + L[0][0].name + ' to be on top of ' + L[0][1].name + '. If you mean side by side, put a | between them, on both sides.');
			}
		}
		// something missing or left over on the right
		if (r.rhs.length) for (const q of cells) if (q.x.dir !== 'no') {
			const there = (r[q.side === 'lhs' ? 'rhs' : 'lhs'][q.g] || [])[q.c];
			if (!there) continue;
			const twin = there.some(y => m.low(y.name) === m.low(q.x.name) && y.dir !== 'no');
			if (q.side === 'lhs' && !twin && !(isPlayerName(m, q.x.name) && r.rhs.flat(2).some(y => isPlayerName(m, y.name)))) {
				const e = copyRule(r); e.rhs[q.g][q.c].unshift({ dir: q.x.dir === 'stationary' ? '' : q.x.dir, name: q.x.name });
				if (!r.rhs.flat(2).some(x => x.name === q.x.name)) add(isPlayerName(m, q.x.name) ? 'player-gone' : 'thing-gone', 0.72, e, q.x.name + ' disappears in this rule', () => q.x.name + ' is on the left side but not on the right. Whatever is missing on the right gets removed. Write ' + q.x.name + ' there too.');
			}
			if (q.side === 'rhs' && twin && !q.x.dir && !isPlayerName(m, q.x.name) && !m.wins.some(w => w.kind === 'all' && m.meaning(w.a) && m.meaning(w.a).objs.some(o => (m.meaning(q.x.name) || { objs: [] }).objs.includes(o)))) {
				const e = copyRule(r); e.rhs[q.g][q.c].splice(q.k, 1);
				add('thing-left', 0.68, e, q.x.name + ' is still there after this rule', () => 'Whatever is on the right side stays. So ' + q.x.name + ' is left where it was. If it should be gone, take it out of the right side.');
			}
			if (q.side === 'rhs' && !twin && !there.length) {
				const e = copyRule(r); e.rhs[q.g][q.c].splice(q.k, 1);
				add('thing-made', 0.4, e, 'This rule makes a new ' + q.x.name, () => q.x.name + ' is on the right side but not on the left, so the rule makes a new one every time it happens.');
			}
		}
		// no
		cells.forEach(q => { if (q.x.dir === 'no') {
			const e = copyRule(r); e[q.side][q.g][q.c].splice(q.k, 1);
			add('no-extra', 0.5, e, 'The "no ' + q.x.name + '" stops this rule', () => 'The rule only happens where there is no ' + q.x.name + '. That is never so when it is needed. Take "no ' + q.x.name + '" out.');
			const f = copyRule(r); f[q.side][q.g][q.c][q.k].dir = '';
			add('no-extra', 0.5, f, 'The "no" in front of ' + q.x.name + ' turns this rule round', () => 'With "no", the rule happens only where there is no ' + q.x.name + '. Take the word out.');
		} });
		// the wrong name, or two names changed round
		const used = [...new Set(cells.map(q => m.low(q.x.name)))];
		const every = [...new Set([...[...m.objectMap.values()].filter(o => !o.phantom).map(o => o.name), ...[...m.legendMap.values()].filter(e => e.key.length > 1 && !e.alias && e.op !== 'and').map(e => e.shown)])].filter(n => !(m.meaning(n) || { objs: [] }).objs.some(o => m.floor.has(o)));
		if (every.length <= 14) for (const old of used) for (const n of every) {
			if (used.includes(m.low(n)) || isPlayerName(m, old) || isPlayerName(m, n)) continue;
			const e = copyRule(r); let shown = old;
			for (const side of ['lhs', 'rhs']) e[side].flat(2).forEach(x => { if (m.low(x.name) === old) { shown = x.name; x.name = n; } });
			add('wrong-object', 0.6, e, 'This rule may name the wrong thing', () => 'It is about ' + shown + ', and that does nothing useful in your levels. With ' + n + ' in its place it works.');
			for (const q of cells) if (m.low(q.x.name) === old && cells.filter(z => m.low(z.x.name) === old).length > 1) {
				const f = copyRule(r); f[q.side][q.g][q.c][q.k].name = n;
				add('wrong-object', 0.5, f, 'One name in this rule may be wrong', () => 'On the ' + (q.side === 'lhs' ? 'left' : 'right') + ' side it says ' + q.x.name + '. With ' + n + ' there, the rule works.');
			}
		}
		if (r.rhs.length) for (const row of ['rhs', 'lhs']) r[row].forEach((R, g) => { for (let c = 0; c + 1 < R.length; c++) {
			const e = copyRule(r); [e[row][g][c], e[row][g][c + 1]] = [e[row][g][c + 1], e[row][g][c]];
			add('swapped', 0.6, e, 'Two squares of this rule are changed round', () => 'The squares on the ' + (row === 'rhs' ? 'right' : 'left') + ' side have to be in the same order as on the other side.');
		} });
		return out;
	}

	// Small changes to a win condition.
	function winEdits(m, w) {
		const out = [], raw = m.raw[w.line - 1];
		const add = (kind, prior, after, title, text) => { if (after !== raw) out.push({ kind, prior, line: w.line, after, title, text }); };
		const say = '"' + raw.trim() + '"', objs = n => (m.meaning(n) || { objs: [] }).objs, A = objs(w.a), B = w.b ? objs(w.b) : null;
		// "No X on Y" or "Some X" that already holds when a level opens asks for nothing: no cure
		const meets = l => l.rows.some(row => [...row].some(ch => { const g = m.glyph(ch); const o = g ? g.objs : []; return A.some(x => o.includes(x)) && (!B || B.some(x => o.includes(x))); }));
		const maps = m.maps.filter(l => l.rows.length > 1), idle = word => maps.length > 0 && w.kind !== word.toLowerCase() && (word === 'No' ? !maps.some(meets) : word === 'Some' ? maps.every(meets) : false);
		if (w.b) {
			add('win-reversed', 0.72, raw.replace(/^(\s*\S+\s+)(\S+)(\s+on\s+)(\S+)/i, '$1$4$3$2'), 'The win condition may be the wrong way round', a => say + ' can\'t come true in your levels. Turned round, "' + a.trim() + '", it can.');
			for (const word of ['All', 'Some', 'No']) if (!idle(word)) add('win-wrong-word', 0.6, raw.replace(/^(\s*)\S+/, '$1' + word), 'The first word of the win condition may be wrong', a => say + ' isn\'t what your levels need. "' + a.trim() + '" works.');
		} else for (const word of ['Some', 'No']) if (!idle(word)) add('win-wrong-word', 0.6, raw.replace(/^(\s*)\S+/, '$1' + word), 'The first word of the win condition may be wrong', a => say + ' isn\'t what your levels need. "' + a.trim() + '" works.');
		for (const o of m.drawnAnywhere) for (const n of [w.a, w.b].filter(Boolean))
			if (!m.floor.has(o) && o !== m.wall && !m.meaning(n).objs.includes(o) && !m.players.has(o))
				add('win-wrong-thing', 0.6, swapWord(raw, n, o.name), 'The win condition may name the wrong thing', () => 'With ' + say + ' the levels can\'t be won. With ' + o.name + ' in place of ' + n + ' they can.');
		return out;
	}

	// Do the comments ask the reader to write something themselves, as an exercise
	// does? Then what is missing is theirs to find, not a mistake to correct.
	function unwritten(m) {
		if (m.exercise === undefined) {
			const said = m.comments.map(c => m.raw.slice(c.from - 1, c.to).join(' ')).join('\n');
			m.exercise = /\b(write|put|add|type)\s+(your|the missing|a|one|two|some)\s+(own\s+)?(new\s+)?(rules?|win condition\w*)\b(?![^)\n]*\b(to change|if you)\b)|\byour (rules?|win condition\w*) (goes?|here)|^\W*(task|exercise)\b\s*:?|\s(TASK|EXERCISE)\s/im.test(said);
		}
		return m.exercise && (!m.rules.length || /\(\s*(write|put|add|type)? ?your (own )?rules?/i.test(m.raw.join('\n')));
	}

	// Rules with "again" go on by themselves until all is still. Is there a move
	// after which something is left half way, and only goes on at the next key?
	function hangFindings(m, book, sim, maps, bench) {
		const rules = rules2(m), r = rules.find(q => q.commands.some(c => c[0] === 'again') && !q.lhs.flat(2).some(x => isPlayerName(m, x.name)));
		if (!r || m.prelude.realtime_interval) return;
		const search = (s, M) => { for (const l of M.maps.filter(q => q.rows.length > 1).slice(0, 3)) for (const at of [l, s.openRoom(l, M.wall)]) for (const p of s.explore(at, 120)) { if (bench.spent()) return null; const h = s.hangs(p); if (h) return h; } return false; };
		let h = search(sim, m);
		if (h === null) return;
		const fall = !h && rules.find(q => q.prefix.includes('down') && q.lhs.length === 1 && q.lhs[0].length === 2 && q.commands.some(c => c[0] === 'again') && !q.lhs.flat(2).some(x => x.dir !== 'no' && isPlayerName(m, x.name)));
		// not in these levels, but it can happen: the player walks away from under it
		if (fall && !rules.some(q => q.commands.some(c => c[0] === 'again') && q.lhs.flat().length === 1 && q.lhs.flat(2).some(x => isPlayerName(m, x.name)))) h = { name: fall.lhs[0][0].find(x => x.dir !== 'no').name, far: true };
		if (!h) return;
		const who = [...m.players][0].name, line = '[ moving Player ] -> [ moving Player ] again';
		const at = Math.min(...rules.filter(q => !q.late).map(q => q.line)), now = m.raw.slice();
		now.splice(at - 1, 0, line);
		const v = bench.open(now);
		if (!v.sim || search(v.sim, v.m) !== false) return;
		book.add('silent', 'again-missing', (fall || r).line, !/\b(falls?|lands?) (on|until)\b(?:(?!want|press|wait|push|walk)[^.]){0,70}\b(or|and) (on )?(the )?(player|me|you)\b/i.test(m.notesAt.join(' ')) ? 0.42 : 0.86, h.name + ' can be left hanging', (h.far ? 'When the player walks away from under ' + h.name + ', it stays up' : 'After some moves ' + h.name + ' stops half way') + ' and only goes on at the next key press. The word again only works when this rule itself did something. Add a rule that asks for one more turn after every step:  ' + line, { edit: () => now });
	}

	// Looks for the one small change that puts the game right, when it can be
	// seen in play that something is wrong: no level can be won, or a rule never
	// makes any difference.
	function searchRepairs(m, book, bench) {
		const lines = m.raw, base = bench.open(lines);
		if (!base.sim || unwritten(m)) return;
		const before = bench.levels(base);
		if (!before || !before.length) return;
		const busy = bench.busy(base);
		const rules = rules2(m), idle = rules.filter(r => busy.get(r.line) === false);
		const lost = m.wins.length > 0 && before.every(r => ['impossible', 'already'].includes(r.status)) && !m.sound;
		if (!lost && !idle.length) return;
		const swapped = (i, j) => { const out = lines.slice(); [out[i - 1], out[j - 1]] = [out[j - 1], out[i - 1]]; return out; };
		const tries = [];
		for (const r of rules) for (const e of ruleEdits(m, r)) tries.push(Object.assign(e, { rule: r, prior: e.prior * (idle.includes(r) ? 1.15 : lost ? 1 : 0) }));
		for (let i = 0; i + 1 < rules.length; i++) if (rules[i].late === rules[i + 1].late && !rules[i + 1].plus) tries.push({ kind: 'rule-order', prior: 0.66 * (idle.includes(rules[i]) || idle.includes(rules[i + 1]) ? 1.15 : lost ? 1 : 0), rule: idle.includes(rules[i]) ? rules[i] : rules[i + 1], line: rules[i + 1].line, lines: swapped(rules[i].line, rules[i + 1].line), title: 'These two rules are in the wrong order', text: () => 'Rules run from top to bottom, so the order counts. This rule has to come before the one on line ' + rules[i].line + '. Swap the two lines.', related: [{ line: rules[i].line, text: 'the other rule' }] });
		// something left out of a list
		for (const e of m.legendMap.values()) {
			if (e.key.length < 2 || e.alias || e.op === 'and' || e.key === 'player' || !m.meaning(e.key) || m.meaning(e.key).objs.some(o => m.players.has(o))) continue;
			const r = rules.find(q => q.names.some(x => m.low(x.name) === e.key) && (idle.includes(q) || lost));
			const G = m.meaning(e.key).objs;
			if (r) for (const o of m.objectMap.values()) if (m.drawnAnywhere.has(o) && !G.includes(o) && !m.players.has(o) && o !== m.wall && !m.floor.has(o) && G.some(q => q.layer === o.layer))
				tries.push({ kind: 'list-short', prior: idle.includes(r) ? 0.95 : 0.8, line: e.line, lines: lines.map((q, i) => i === e.line - 1 ? q.replace(/\s*(\(.*\)|\/\/.*)?\s*$/, x => ' or ' + o.name + x.replace(/\s+$/, '')) : q), title: o.name + ' is not in the list ' + e.shown, text: () => 'The rule on line ' + r.line + ' is about ' + e.shown + ', and that means ' + list(G.map(q => q.name), 'or') + '. ' + o.name + ' isn\'t in that list, so the rule does nothing with it. Add it here.', related: [{ line: r.line, text: 'the rule that uses the list' }] });
		}
		if (lost && !m.exercise) for (const w of m.wins) for (const v of m.wins) if (w.b && v.b && v.line > w.line) {
			const on = /(\son\s+)(\S+)/i, a = lines[w.line - 1].match(on), b = lines[v.line - 1].match(on);
			if (a && b) tries.push({ kind: 'win-swapped', prior: 0.8, line: w.line, lines: lines.map((q, i) => i === w.line - 1 ? q.replace(on, '$1' + b[2]) : i === v.line - 1 ? q.replace(on, '$1' + a[2]) : q), title: 'These two win conditions are mixed up', text: () => 'With ' + w.a + ' on ' + w.b + ' and ' + v.a + ' on ' + v.b + ' the levels can\'t be won. Change ' + w.b + ' and ' + v.b + ' round, and they can.', related: [{ line: v.line, text: 'the other one' }] });
		}
		if (lost && rules.length && !m.exercise) for (const w of m.wins) if (m.meaning(w.a) && (!w.b || m.meaning(w.b))) tries.push(...winEdits(m, w));
		tries.sort((a, b) => b.prior - a.prior);
		const found = [];
		for (const t of tries) {
			if (bench.spent()) break;
			if (t.prior <= 0) continue;
			if (!lost && !['late-missing', 'late-extra', 'next-to', 'cells-together', 'rule-order', 'no-extra', 'one-direction'].includes(t.kind)) continue;
			const now = bench.open(t.lines || lines.map((q, i) => i === t.line - 1 ? t.after : q));
			if (!now.sim) continue;
			const gain = levelGain(bench, base, now);
			if (gain === null || gain < 0) continue;
			let wakes = false;
			if (t.rule && idle.includes(t.rule) && base.at) {
				// does the changed rule do something now?
				const at = t.lines ? now.lines.indexOf(lines[t.rule.line - 1]) : t.line - 1;
				const other = bench.open(now.lines.map((q, i) => i === at ? '' : q));
				if (other.sim) try { wakes = base.at.some(p => { const a = now.sim.look(p), b = other.sim.look(p); return a.some((q, k) => q !== b[k]); }); } catch (e) { /* can't tell */ }
				if (!wakes && !(lost && gain > 0)) continue;
			} else if (!(gain > 0)) continue;
			t.score = t.prior + Math.min(gain, 2) * 0.12 + (wakes ? 0.1 : 0);
			t.gain = gain; t.wakes = wakes; t.now = now.lines;
			found.push(t);
		}
		found.sort((a, b) => b.score - a.score);
		return { found, idle, lost };
	}

	// How the levels of a version stand, in one letter: W all can be won, S some
	// can and some can't, L none can, U it can't be told.
	// ------------------------------------------------------- mending what the compiler refuses

	// Writes down the likely corrections of one line that the compiler refuses. Each is
	// tried afterwards: { lines, p, say, title, text }. p is how likely it looks, say is
	// the advice in words, title and text (when given) explain the slip better than the
	// note that led here.
	function mendings(m, n) {
		const at = n.line, src = m.raw, t0 = src[at - 1], out = [];
		if (!at || t0 === undefined) return out;
		const low = m.low, seen = new Set([src.join('\n')]);
		const add = (lines, p, say, more) => { const k = lines.join('\n'); if (!seen.has(k)) { seen.add(k); out.push(Object.assign({ lines, p, say }, more)); } };
		const put = (after, p, say, more) => add(src.flatMap((t, i) => i === at - 1 ? (after === null ? [] : after.split('\n')) : [t]), p, say, more);
		const objs = m.objects.filter(o => o.line), byName = new Map(objs.map(o => [low(o.name), o.name]));
		for (const e of m.legend) if (e.key.length > 1 && !byName.has(low(e.key))) byName.set(low(e.key), e.shown || e.key);
		for (const w of ['player', 'background']) if (!byName.has(w) && m.legend.some(e => low(e.key) === w)) byName.set(w, cap(w));
		const known = w => byName.get(low(w)), all = [...byName.values()].filter(x => low(x) !== 'background');
		const words = s => s.match(/[\p{L}\p{N}_$]+/gu) || [], parts = w => w.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[\s_]+/);
		const like = (a, b) => { const x = a.toLowerCase(), y = b.toLowerCase(); return x === y ? 1 : x.length > 2 && y.length > 2 && (x.includes(y) || y.includes(x)) ? 0.92 : distance(x, y) <= Math.max(1, Math.floor(Math.min(x.length, y.length) / 4)) ? 0.9 : parts(a).some(q => q.length > 2 && parts(b).includes(q)) ? 0.85 : 0; };
		const near = (() => { let s = ''; for (let i = at - 2; i >= Math.max(0, at - 5); i--) { if (/^\s*(\(|\/\/)/.test(src[i])) s = src[i] + ' ' + s; else if (src[i].trim() && !/->/.test(src[i])) break; } return s + ' ' + (t0.match(/\([^()]*\)\s*$|\/\/.*$/) || [''])[0]; })();
		const sec = (m.sections.find(s => s.lines.includes(at)) || { name: '' }).name;
		const letters = m.legend.filter(e => e.key.length === 1), usedNames = new Set(letters.flatMap(e => e.names.map(low)));
		const lone = objs.filter(o => !usedNames.has(low(o.name)) && !m.legend.some(e => e.names.map(low).includes(low(o.name))) && o.key !== 'background');
		// names that could stand in place of an unknown one
		const instead = (u, take, not = []) => all.filter(x => !not.includes(low(x))).map(x => ({ x, p: Math.max(like(u, x), saysName(near, x) ? 0.8 : 0, take(x) || 0, 0.35) })).sort((a, b) => b.p - a.p).slice(0, 7);

		const swapAt = (l, text) => src.flatMap((t, i) => i === l - 1 ? (text === null ? [] : [text]) : [t]);
		// ---- a heading nobody recognised
		for (const s of REQUIRED) if (!m.sections.some(q => q.name === s && !q.guessed)) src.forEach((t, i) => {
			const w = t.trim().toLowerCase().replace(/[\s:=.\-_]+/g, '');
			if (!w || w.length > s.length + 4 || /[\[|>]/.test(w)) return;
			const bars = /^\s*=+\s*$/.test(src[i - 1] || '') || /^\s*=+\s*$/.test(src[i + 1] || '');
			if (distance(w, s) <= (bars ? 3 : 2) || SECTION_ALIASES[w] === s && bars) add(swapAt(i + 1, s.toUpperCase()), 1, 'Write  ' + s.toUpperCase() + ' .', { line: i + 1, title: 'The ' + s.toUpperCase() + ' heading is misspelt', text: 'This line says "' + t.trim() + '". The heading has to be exactly ' + s.toUpperCase() + ', or the game doesn\'t know where that part starts.' });
		});
		// ---- an object named after a word of the rules
		if (n.kind === 'reserved') for (const o of objs.filter(x => x.line === at)) for (const fresh of [...m.unknown.filter(u => !RESERVED.has(low(u.name))).map(u => u.name), o.name + 'Tile']) if (!known(fresh)) {
			const rs = m.sectionLine.rules || 1e9, re = m.sectionLine.winconditions || 1e9, any = new RegExp('(^|[^\\p{L}\\p{N}_])' + esc(o.name) + '(?![\\p{L}\\p{N}_])', 'giu'), last = new RegExp('(^|[^\\p{L}\\p{N}_])' + esc(o.name) + '(?=\\s*[\\]|])', 'giu');
			add(src.map((t, i) => i + 1 < at || i + 1 > (m.sectionLine.levels || 1e9) ? t : t.replace(i + 1 > rs && i + 1 < re ? last : any, (x, a) => a + fresh)), 1, 'Choose another name, such as ' + fresh + ', and change it everywhere you use it.', { line: at, text: 'You named an object "' + o.name + '", but that word already means something in rules.' });
		}
		// ---- a name in two words that is one word everywhere else
		for (const o of objs) { const w = src[o.line - 1].trim().split(/\s+/); if (w.length > 1 && w[0].toLowerCase() === low(o.name).toLowerCase()) { const j = w.join(''); if (src.some((t, i) => i !== o.line - 1 && new RegExp('(^|[^\\p{L}\\p{N}_])' + esc(j) + '($|[^\\p{L}\\p{N}_])', 'iu').test(t))) add(swapAt(o.line, j), 1, 'Write it like that here too:  ' + j, { line: o.line, title: 'A name has to be one word', text: '"' + w.join(' ') + '" is read as two names because of the space. Everywhere else you write ' + j + '.' }); } }
		// ---- an object under a wrong name: made, but never mentioned again
		const spoken2 = new Set([...m.legend.flatMap(e => [e.key, ...e.names]), ...m.layers.flatMap(l => l.names), ...m.rules.flatMap(r => r.names.map(x => x.name || ''))].map(low));
		for (const u of m.unknown.filter(q => (q.uses || []).length > 1)) for (const o of objs) {
			const twice = objs.some(q => q !== o && q.key === o.key) || m.duplicates.some(d => d.what === 'object' && low(d.name) === o.key);
			if (!twice && (spoken2.has(o.key) || like(u.name, o.name) < 0.85)) continue;
			for (const l of new Set([o.line, ...m.duplicates.filter(d => d.what === 'object' && low(d.name) === o.key).flatMap(d => [d.line, d.first])])) if (src[l - 1]) add(swapAt(l, src[l - 1].replace(/\S+/, u.name)), 0.99, 'Write ' + u.name + ' here.', twice ? { line: l, title: 'Two objects are called ' + o.name, text: 'And there is none called ' + u.name + ', which you use further down. One of the two should have that name.' } : { line: l, title: '"' + o.name + '" should be ' + u.name, text: 'Everywhere else you write ' + u.name + ', so the name here looks like a slip.' });
		}
		// ---- a row of the picture that starts with the letter O
		m.raw.forEach((t, i) => { if (/^\s*[.\do]{3,}\s*$/i.test(t) && /o/i.test(t) && objs.some(o => o.line <= i + 1) && i + 1 < (m.sectionLine.legend || 1e9)) add(swapAt(i + 1, t.replace(/o/gi, '0')), 0.99, 'Write the number 0 there.', { line: i + 1, title: 'The letter O instead of a zero', text: 'A picture is made only of numbers and dots. This row has the letter O in it.' }); });
		// ---- a letter in the LEGEND written so that the levels don't find it
		const lost = [...new Set(m.maps.flatMap(l => [...l.rows.join('')]))].filter(c => c.trim() && !letters.some(e => low(e.key) === low(c)) && !objs.some(o => o.key === low(c)));
		if (lost.length) for (const e of m.legend) if (e.line && e.names.length) {
			const bare = e.key.replace(/["'`“”‘’()\[\]]/g, ''), c = lost.find(q => low(q) === low(bare[0] || '')), rest = src[e.line - 1].replace(/^[^=]*=/, '');
			if (c && e.key.length > 1 && (bare.length === 1 || new Set(low(bare)).size === 1)) add(swapAt(e.line, c + ' =' + rest), 1, 'Write:  ' + c + ' =' + rest, { line: e.line, title: bare.length === 1 ? 'No marks around the letter' : 'One letter is enough', text: 'In the levels one square is one letter. So ' + e.names.join(' and ') + ' needs just ' + c + ' here, exactly as it is drawn.' });
			if (letters.filter(q => low(q.key) === low(e.key)).length > 1) for (const q of lost) if (e.key.length === 1) add(swapAt(e.line, q + ' =' + rest), low(e.names[0])[0] === low(q) ? 1 : 0.97, 'Write:  ' + q + ' =' + rest, { line: e.line, title: 'The letter ' + (e.shown || e.key) + ' is used twice', text: 'Two lines of the LEGEND start with ' + (e.shown || e.key) + ', and none with ' + q + ', which is in your levels.' });
		}
		// ---- a LEGEND line without its =
		const lh = m.sectionLine.legend || 0, stop = Math.min(...m.sections.map(s => s.line).filter(l => l > lh), src.length + 1);
		if (lh) for (let i = lh; i < stop - 1; i++) { const q = src[i].match(/^\s*(\S+)\s+(?:is\s+|:\s*|-\s*)?(\p{L}[\p{L}\p{N}_]*(?:\s+(?:and|or)\s+[\p{L}\p{N}_]+)*)\s*$/iu); if (q && !/=/.test(src[i]) && known(q[2].split(/\s/)[0])) add(swapAt(i + 1, q[1] + ' = ' + q[2]), 1, 'Write:  ' + q[1] + ' = ' + q[2], { line: i + 1, title: 'The = is missing', text: 'Every line of the LEGEND has an = in the middle.' }); }
		// ---- a letter of the levels that the LEGEND leaves out
		if (lh && lost.length && n.kind === 'level-letter') for (const c of lost) {
			const rows = m.maps.flatMap(l => l.rows).filter(r => low(r).includes(low(c))).length, bg = !letters.some(e => e.names.length === 1 && low(e.names[0]) === 'background');
			const end = Math.max(lh + 1, ...m.legend.map(e => e.line || 0));
			for (const x of c === '.' && bg ? ['Background'] : lone.map(o => o.name)) add([...src.slice(0, end), c + ' = ' + x, ...src.slice(end)], x === 'Background' ? 1 : (rows > 2 ? 0.8 : 0.6) + (low(x)[0] === low(c) || lone.length === 1 ? 0.18 : 0), 'Add a line to the LEGEND:  ' + c + ' = ' + x, { title: 'The LEGEND doesn\'t say what "' + c + '" is', text: 'Your levels use "' + c + '", but no line of the LEGEND starts with it.' });
		}
		if (sec === '') {
			if (/^\s*by\b/i.test(t0)) put(t0.replace(/by\b\s*:?\s*/i, 'author '), 0.95, 'Write  author  in place of  by .');
			if (/^\s*(name|game|called)\b/i.test(t0)) put(t0.replace(/^\s*(name|game|called)\b\s*[:=]?\s*/i, 'title '), 0.95, 'Write  title  in front of the name of the game.');
			const w = t0.trim().split(/\s+/);
			for (let k = Math.min(5, w.length); k > 1; k--) {
				const j = w.slice(0, k).join('_').toLowerCase(), j2 = w.slice(0, k).join('').toLowerCase(), hit = [...PRELUDE].find(x => x === j || x === j2);
				if (hit) { put([hit, ...w.slice(k)].join(' '), 0.98, 'Write it like this:  ' + hit, { title: 'A setting is one word', text: '"' + w.slice(0, k).join(' ') + '" is a setting, but the game only knows it written together.' }); break; }
			}
			put(t0.replace(/\s*[:=]\s*/, ' '), 0.9, 'Take out the ' + (/=/.test(t0) ? '=' : ':') + ' .');
			if (/^\s*[\p{L}_]+\b/u.test(t0)) put(null, 0.5, 'There is no such setting. Delete the line, or make it a note.', { title: 'The game has no setting for this' });
		}
		if (sec === 'objects') {
			const o = [...objs].reverse().find(x => x.line <= at);
			if (o) {
				const cl = o.colourLine || o.line + 1, c = src[cl - 1] || '', rows = [];
				for (let i = o.colourLine ? cl : o.line; i < src.length && /^\s*[.\d]+\s*$/.test(src[i]); i++) rows.push(i);
				const digits = rows.map(i => src[i]).join('').replace(/\D/g, ''), top = Math.max(-1, ...digits), least = Math.min(9, ...digits);
				const cols = o.colourLine ? c.trim().split(/\s+/) : [], fresh = ['White', 'Black', 'Yellow', 'Red', 'Blue', 'Green', 'Orange', 'Pink', 'Brown', 'Gray'].filter(x => !cols.some(y => low(y) === low(x)));
				if (!o.colourLine) { const g = COLOURS.find(q => low(o.name).includes(q)); add([...src.slice(0, o.line), [g ? cap(g) : 'Gray', ...fresh.filter(x => x !== 'Gray')].slice(0, Math.max(1, top + 1)).join(' '), ...src.slice(o.line)], 0.9, 'Add a line under ' + o.name + (top > 0 ? ' with ' + (top + 1) + ' colours, one for each number in the picture:  ' : ' with its colour, for example:  ') + [g ? cap(g) : 'Gray', ...fresh.filter(x => x !== 'Gray')].slice(0, Math.max(1, top + 1)).join(' ')); }
				if (cols.length) {
					const tidy = c.replace(/\s*,\s*|\s+(and|&|\+)\s+/gi, ' ').replace(/(^|\s)([0-9a-f]{6}|(?=[0-9a-f]*\d)[0-9a-f]{3})(?=\s|$)/gi, '$1#$2').replace(/#([0-9a-f]+)(?![0-9a-z])/gi, (x, h) => h.length === 3 || h.length === 6 ? x : h.length > 6 ? '#' + h.slice(0, 6) : h.length > 3 ? '#' + h.padEnd(6, h[h.length - 1]) : '#' + h.padEnd(3, h[h.length - 1]));
					if (tidy !== c) {
						const comma = /,/.test(c), and = /\s(and|&|\+)\s/i.test(c), hash = /(^|\s)[0-9a-f]{6}(?=\s|$)|(^|\s)(?=[0-9a-f]*\d)[0-9a-f]{3}(?=\s|$)/i.test(c);
						add(src.map((t, i) => i === cl - 1 ? tidy : t), 0.96, comma || and ? 'Write only spaces between the colours.' : hash ? 'Put a # in front of the number.' : 'It has to have 3 or 6 letters and numbers after the #. This one is close to what you wrote:  ' + tidy.trim(), comma ? { title: 'No commas between colours', text: 'The colours of ' + o.name + ' are separated by spaces, not commas.' } : and ? { title: 'Only colours on this line', text: 'The word "and" is read as a colour here.' } : hash ? { title: 'A colour number needs a # in front', text: 'The game takes the number for the name of a colour.' } : {});
					}
					if (top >= cols.length) {
						const gap = top + 1 - cols.length, count = [...digits].filter(d => +d >= cols.length).length, extra = c.trimEnd() + ' ' + fresh.slice(0, gap).join(' ');
						if (least >= 1 && top === cols.length) add(src.map((t, i) => rows.includes(i) ? t.replace(/\d/g, d => d - 1) : t), 0.97, 'Make every number in the picture one smaller.', { title: 'The colours are counted from 0', text: 'In a picture, 0 is the first colour, 1 the second and so on. The picture of ' + o.name + ' starts with 1, so its last number has no colour.' });
						add(src.map((t, i) => i === cl - 1 ? extra : t), count === 1 && cols.length > 1 ? 0.8 : 0.9, 'Add ' + (gap > 1 ? gap + ' more colours' : 'one more colour') + ' on line ' + cl + ', for example:  ' + extra.trim() + (count < 4 ? ' . Or, if the ' + top + ' is a slip, change it to one of the numbers it has.' : ' .'), { line: cl, title: 'The picture of ' + o.name + ' needs one more colour'.replace('one more colour', gap > 1 ? gap + ' more colours' : 'one more colour'), text: 'Its picture uses the number ' + top + '. Counting starts at 0, so that means ' + (top + 1) + ' colours, but only ' + (cols.length === 1 ? 'one is' : cols.length + ' are') + ' listed.' });
						if (count < 3) add(src.map((t, i) => rows.includes(i) ? t.replace(/\d/g, d => +d >= cols.length ? cols.length - 1 : d) : t), count === 1 && cols.length > 1 ? 0.88 : 0.5, 'Change the ' + top + ' to one of the numbers it has, or add another colour on line ' + cl + '.');
					}
				}
			}
			if (n.kind === 'duplicate') for (const u of m.unknown) add(src.map((t, i) => i === at - 1 ? t.replace(/\S+/, u.name) : t), 0.95, 'Call this one ' + u.name + ', the name you use further down.');
		}
		if (sec === 'legend') {
			const e = m.legend.find(q => q.line === at), quoted = t0.replace(/["'`“”‘’]/g, ''), eq = quoted.indexOf('=');
			const key = eq > 0 ? quoted.slice(0, eq).trim() : '', rest = eq > 0 ? quoted.slice(eq + 1).trim() : '';
			if (quoted !== t0) put(quoted, 0.97, 'Take the marks away.', { title: 'No quotation marks in the LEGEND', text: 'The game reads the marks as part of the name.' });
			if (key && !rest) for (const o of lone.length ? lone : objs) put(quoted.trimEnd() + ' ' + o.name, Math.max(0.6 + (lone.length === 1 ? 0.3 : 0), low(o.name)[0] === low(key) || like(key, o.name) ? 0.95 : 0), 'Write the name after the =, for example:  ' + key + ' = ' + o.name);
			if (/\sand\s/i.test(rest) && /\sor\s/i.test(rest)) for (const w of ['or', 'and']) put(quoted.replace(/\s(and|or)\s/gi, ' ' + w + ' '), (key.length === 1) === (w === 'and') ? 0.9 : 0.6, w === 'or' ? 'For any one of them, write  or  every time.' : 'For all of them in one square, write  and  every time.');
			if (key && !rest && !letters.some(q => q.names.some(x => isPlayerName(m, x)))) put(quoted.trimEnd() + ' Player', 0.98, 'Write the name after the =:  ' + key + ' = Player');
			const cutShort = rest.match(/^(.*\S)\s+(and|or)$/i);
			if (cutShort) {
				put(quoted.replace(/\s+(and|or)\s*$/i, ''), 0.6, 'If nothing is missing, delete the "' + cutShort[2] + '".');
				const N = words(cutShort[1]).filter(x => !/^(and|or)$/i.test(x)).map(low), L = m.layers.find(l => l.names.some(x => N.includes(low(x)))), spoke = m.rules.flatMap(r => r.names.map(x => low(x.name || '')));
				for (const o of objs) if (!N.includes(o.key) && o.key !== 'background') put(quoted.trimEnd() + ' ' + o.name, 0.45 + (key.length > 1 ? (L && L.names.some(x => low(x) === o.key) ? 0.25 : 0) + (N.some(x => parts(known(x)).slice(1).some(q => parts(o.name).slice(1).includes(q))) ? 0.25 : 0) + (spoke.includes(o.key) ? 0 : 0.15) - (isPlayerName(m, o.name) ? 0.2 : 0) : (lone.includes(o) ? 0.35 : 0) + (L && L.names.some(x => low(x) === o.key) ? -0.3 : 0.1)), 'Write the name that is missing, for example  ' + o.name + ' .');
			}
			const u = words(rest).filter(x => !/^(and|or)$/i.test(x) && !known(x));
			if (u.length && !/^(and|or)$/i.test(u[0])) for (const c of instead(u[0], x => lone.some(o => o.name === x) ? (low(x)[0] === low(key) ? 0.94 : 0.8) : 0, words(rest).map(low).concat(low(key)))) put(swapWord(quoted, u[0], c.x), c.p, 'Write ' + c.x + ' in place of ' + u[0] + '.', { title: '"' + u[0] + '" should be ' + c.x, text: 'There is no object called ' + u[0] + ' in your game.' });
			if (e && rest && !/\s(and|or)\s/i.test(rest) && words(rest).length > 1) for (const w of ['or', 'and']) put(quoted.slice(0, eq + 1) + ' ' + words(rest).filter(x => !/^(and|or)$/i.test(x)).join(' ' + w + ' '), (key.length === 1) === (w === 'and') ? 0.9 : 0.7, w === 'or' ? 'For any one of them, write  or  between the names.' : 'For all of them in one square, write  and  between the names.');
			if (/\sand\s/i.test(rest)) put(quoted.replace(/\band\b/gi, 'or'), 0.7, 'Write  or .'); else if (/\sor\s/i.test(rest)) put(quoted.replace(/\bor\b/gi, 'and'), 0.7, 'Write  and .');
		}
		if (sec === 'collisionlayers') {
			const eq = t0.replace(/^\s*[\p{L}\d ]*[=:]\s*/u, '');
			if (eq !== t0) put(eq, 0.97, 'Leave only the names.', { title: 'Only names on these lines', text: 'A line in COLLISIONLAYERS has no name of its own. It is just a list of objects, with commas between them.' });
			put(t0.trim().replace(/[.;]\s*/g, ', ').replace(/(,\s*)+/g, ', ').replace(/,\s*$/, ''), 0.9, 'Write commas between the names.');
			// one object on two lines
			const where = new Map();
			m.layers.forEach(l => l.names.forEach(x => { const k = low(x); if (!where.has(k)) where.set(k, []); where.get(k).push([l, x]); }));
			for (const w of where.values()) if (w.length > 1) for (const [l, x] of w) {
				const others = l.names.filter(y => low(y) !== low(x)), last = l === w[w.length - 1][0];
				add(src.flatMap((t, i) => i === l.line - 1 ? (others.length ? [others.join(', ')] : []) : [t]), last ? 0.9 : 0.86, 'Take ' + x + ' out of line ' + l.line + '.', { line: l.line, title: x + ' is on two lines', text: 'Every object belongs on one line of COLLISIONLAYERS. ' + x + ' is on line ' + w[0][0].line + ' and on line ' + w[w.length - 1][0].line + '.' });
			}
			for (const u of words(t0).filter(x => !known(x))) for (const c of instead(u, () => 0, words(t0).map(low))) put(swapWord(t0, u, c.x), c.p, 'Write ' + c.x + ' in place of ' + u + '.');
		}
		if (sec === 'winconditions') {
			let t = t0.trim().replace(/[.;,!]+\s*$/, '');
			const has = (a, b) => a && b && known(a) && known(b), k = cap(t.split(/\s+/)[0] || '').replace(/^None$/, 'No').replace(/^(Every|Each)$/, 'All').replace(/^Any$/, 'Some');
			const two = t.match(/^(.*\S)\s*(?:\band\b|&|,)\s*((?:all|some|no|any|every)\b.*)$/i);
			if (two) put(two[1] + '\n' + two[2], 0.98, 'Write them on two lines. All the lines have to be true to win.', { title: 'Only one win condition on each line', text: 'The word "and" can\'t join two of them.' });
			const plainer = t.replace(/^(you )?(win|won) (when|if)\s+/i, '').replace(/^(when|if)\s+/i, '').replace(/\b(the|a|an|are|is|be)\s+/gi, '');
			if (plainer !== t) put(plainer, 0.96, 'Write only:  ' + plainer, { title: 'Too many words on this line', text: 'A win condition is made of All, Some or No, the names, and the word on.' });
			const b = t.match(/^\[\s*(\S+)\s+(\S+)\s*\]/) || t.match(/^\[\s*(\S+)\s*\]/);
			if (b) for (const q of b[2] ? ['All ' + b[1] + ' on ' + b[2], 'All ' + b[2] + ' on ' + b[1]] : ['No ' + b[1]]) put(q, q.endsWith(b[2]) ? 0.8 : 0.78, 'Here it is written:  ' + q, { title: 'Win conditions are not rules', text: 'Lines with [ ] and -> belong in RULES. Under WINCONDITIONS you say what has to be true.' });
			const w = plainer.split(/\s+/);
			if (w.length === 4 && has(w[1], w[3]) || w.length === 5 && has(w[1], w[4])) { const q = k + ' ' + w[1] + ' on ' + w[w.length - 1], mid = w.slice(2, -1).join(' '); put(q, 0.97, 'Write:  ' + q, low(mid) === 'on' ? {} : { title: 'The only word here is "on"', text: '"' + mid + '" is not a word the game knows. ' + (/under|below|beneath/i.test(mid) ? 'On means in the same square, so it covers this as well.' : '') }); }
			for (const x of ['All', 'Some', 'No']) { const d = distance((plainer.split(/\s+/)[0] || '').toLowerCase(), x.toLowerCase()); if (d > 0 && d <= 2 && d < x.length + 0 && !known(plainer.split(/\s+/)[0])) put(plainer.replace(/^\S+/, x), 1 - 0.1 * d, 'Write  ' + x + ' .', { title: '"' + plainer.split(/\s+/)[0] + '" should be "' + x + '"', text: 'A win condition starts with All, Some or No.' }); }
			if (/^(all|some|no)\s+\S+\s+on$/i.test(t) || w.length === 1 && known(w[0])) for (const x of all) {
				if (w.length === 1) { for (const [a, p] of [['No ', 0.7], ['All ', 0.5]]) put(a + known(w[0]) + (a === 'All ' ? ' on ' + x : ''), low(x) === low(w[0]) ? 0 : p + (GOAL.test(low(x)) ? 0.2 : 0), 'For example:  ' + a + known(w[0]) + (a === 'All ' ? ' on ' + x : '')); }
				else if (low(x) !== low(w[1])) put(t + ' ' + x, 0.6 + (GOAL.test(low(x)) ? 0.25 : 0) + (m.wins.length === 1 ? 0.05 : 0), 'Say what it has to be on, for example:  ' + t + ' ' + x, { text: '"' + t + '" stops in the middle.' });
			}
			for (const u of words(t).slice(1).filter(x => !/^(on|all|some|no|any|and)$/i.test(x) && !known(x))) for (const c of instead(u, x => GOAL.test(low(x)) && GOAL.test(low(u)) ? 0.7 : 0, words(t).map(low))) put(swapWord(t, u, c.x), c.p, 'Write ' + c.x + ' in place of ' + u + '.', { title: '"' + u + '" should be ' + c.x, text: 'There is no object called ' + u + ' in your game.' });
		}
		if (sec === 'levels') {
			const ok = new Set(letters.map(e => low(e.key)).concat(objs.filter(o => o.key.length === 1).map(o => o.key)));
			const bad = [...new Set([...t0.trim()].filter(c => c.trim() && !ok.has(low(c))))];
			const reads = /[a-z]{2,}/i.test(t0) && (/\s/.test(t0.trim()) || /[a-z][!?.']/i.test(t0)) && bad.length > 2 || bad.length > 1 && /[a-z]{3,}[!?.]*$/i.test(t0.trim());
			if (reads && !/^\s*message\b/i.test(t0)) put('message ' + t0.trim(), 0.98, 'Put the word message in front of it.', { title: 'Words in the middle of the levels', text: '"' + t0.trim() + '" looks like something to tell the player, but the game thinks it is a map.' });
			if (bad.length === 1 && [...t0].filter(c => c === bad[0]).length <= 3) {
				const map = m.maps.find(l => l.rows.length && at >= l.line && at < l.line + l.rows.length), others = m.maps.filter(l => l !== map && l.rows.length > 1);
				const inMap = c => map ? map.rows.join('').split(c).length - 1 : 0, elsewhere = c => others.reduce((s, l) => s + Math.min(1, l.rows.join('').split(c).length - 1), 0) / Math.max(1, others.length);
				const KEYS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'], place = c => { const y = KEYS.findIndex(r => r.includes(c)); return y < 0 ? null : [y, KEYS[y].indexOf(c)]; };
				const beside = (a, b) => { const p = place(a.toLowerCase()), q = place(b.toLowerCase()); return !!p && !!q && Math.abs(p[0] - q[0]) <= 1 && Math.abs(p[1] - q[1]) <= 1; };
				const rowsWith = m.maps.flatMap(l => l.rows).filter(r => r.includes(bad[0])).length;
				for (const e of letters.filter(q => q.op !== 'or')) {
					const c = e.shown || e.key, name = e.names.join(' and '), isP = e.names.some(x => low(x) === 'player') || isPlayerName(m, e.names[0]), missing = !inMap(c) && elsewhere(c) > 0.5;
					let p = 0.4 + (missing ? 0.35 : 0) + (low(name)[0] === low(bad[0]) ? 0.2 : 0) + (beside(bad[0], c) ? 0.2 : 0) + (/[o0]/i.test(bad[0]) && /[o0]/i.test(c) || /[1il|]/i.test(bad[0]) && /[1il|]/i.test(c) ? 0.3 : 0);
					if (isP && inMap(c)) p -= 0.3;
					// the same letter close by: a row of them, or the other half of a pattern
					if (!isP) p += Math.min(0.24, 0.12 * (t0.split(c).length - 1) + 0.04 * [src[at - 2], src[at]].filter(q => q && !/=|message/i.test(q)).join('').split(c).length);
					if (e.names.some(x => WALLISH.test(low(x)))) p -= 0.1;
					put(t0.replace(new RegExp(esc(bad[0]), 'g'), c), p, 'Change it to a letter you have. ' + c + ' for ' + name + ' fits here.', { letter: c + ' for ' + name });
					if (rowsWith > 2 && out.length) out[out.length - 1].p *= 0.5; // so often it is no slip
				}
			}
		}
		if (sec === 'rules') {
			const round = m.commentStyle !== '//' && !/->\s*\([^()]*\)\s*$/.test(t0) && t0.match(/\s*\([^()\[\]|]*\)\s*$/), tail = (t0.match(/\s*\/\/.*$/) || round || [''])[0], body = t0.slice(0, t0.length - tail.length), inside = /\[/.test(body);
			const base = (after, p, say, more) => put(after + tail, p, say, more);
			// a rule on two lines
			if (!/->/.test(body)) for (const [i, j] of [[at - 1, at], [at - 2, at - 1]]) if (src[j] !== undefined && i >= 0 && /^\s*->/.test(src[j])) add(src.flatMap((t, q) => q === i ? [t.trimEnd() + ' ' + src[j].trim()] : q === j ? [] : [t]), 0.99, 'Join the two lines.', { title: 'A rule has to be on one line', text: 'Everything of a rule, from the first [ to the last ], goes on the same line.' });
			if (/^\s*->/.test(body) && at > 1) add(src.flatMap((t, q) => q === at - 2 ? [t.trimEnd() + ' ' + t0.trim()] : q === at - 1 ? [] : [t]), 0.99, 'Join the two lines.', { title: 'A rule has to be on one line', text: 'Everything of a rule, from the first [ to the last ], goes on the same line.' });
			const MV = /(^|[\s\[|])(moves?|move to|moving to|push(?:es|ed)?|go(?:es)?|slides?|shoves?|walks?|runs?|steps?)\s+(?=[\p{L}])/giu, isKnown = new RegExp('^(' + all.map(esc).join('|') + ')$', 'i');
			const cutOut = (s, re) => s.replace(re, ' ').replace(/ {2,}/g, ' ').replace(/^ /, '');
			const steps = [
				[s => s.replace(/^\s*(if|when|whenever|and|then)\s+(?=.*\[)/i, ''), 'Take the first word out.', 'A rule starts straight away', 'The left side of a rule already means "when you see this", so there is no word for it.'],
				[s => s.replace(/(->\s*){2,}/, '-> '), 'Write only one -> .', 'There are two arrows', 'A rule has one -> in the middle.'],
				[s => s.replace(/\|\s*\|(?=\s*\S)/g, x => /^\|\s+\|/.test(x) ? x : '|'), 'Write only one | .', 'One | too many', 'The | separates two squares. Two of them mean there is another, empty square in between.'],
				[s => s.replace(/\s(I|l|!)\s(?=[><^\p{L}.])/gu, (x, c) => known(c) ? x : ' | '), 'Write | there.', 'This should be a |', 'The squares in a rule are separated by the sign | , not by a letter.'],
				[s => s.replace(/([\])])\s*[;.,]+\s*$/, '$1'), 'Take it out.', 'Nothing comes after the last ]', 'The sign at the end of the line is not part of a rule.'],
				[s => s.replace(/\(/g, '[').replace(/\)/g, ']'), 'Write [ and ] .', 'Rules use square brackets', 'Round brackets ( ) are for notes, so the game doesn\'t read what is inside them.'],
				[s => /->/.test(s) || /\]\s*\[/.test(s) ? s : s.replace(/\]\s*(?=(again|cancel|restart|win|checkpoint|message\b.*)\s*$)/i, '] -> '), 'Write -> in front of it.', 'This rule has no arrow in the middle', 'A rule says "when you see this -> do this". The -> is missing here.'],
				[s => s.replace(/([<>^]|\b(?:up|down|left|right|moving|action))\s+(not|no)\s+/gi, '$1 '), 'Take the word out.', 'An arrow and "no" don\'t go together', 'Something that isn\'t there can\'t move.'],
				[s => s.replace(/(^|\]|->|\blate|\bup|\bdown|\bleft|\bright|\bhorizontal|\bvertical)(\s*)((?:(?:no|[<>^])\s+)?[\p{L}\p{N}_]+)(?=[^\[\]>]*\])/giu, (x, a, b, w) => /^(late|up|down|left|right|horizontal|vertical|random|rigid|again)$/i.test(w) ? x : a + ' [ ' + w).trim(), 'Write [ in front of it.', 'A [ is missing', 'Every ] needs a [ where the squares begin.'],
				[s => s.replace(/\bno(\s+no)+\b/gi, 'no'), 'Write it once.', 'The word "no" is there twice', 'One no in front of a name is enough.'],
				[s => s.replace(/(^|[\s\[|])([<>^])(\s*\2)+/g, '$1$2'), 'One is enough.', 'Two arrows in front of one thing', 'A thing can only have one arrow.'],
				[s => s.replace(/([\p{L}\p{N}_]+)(\s+\1)+(?=[\s\]|])/giu, (x, a) => known(a) ? a : x), 'Write it once.', 'The same name twice in one square', 'There can only be one of a kind in a square.'],
				[s => s.replace(/\bno\s+(not|without)\b/gi, 'no').replace(/\b(without|isn'?t|not)\s+(no\s+)?/gi, 'no ').replace(/!\s*(?=\p{L})/gu, 'no ').replace(/([\s\[|])no([\p{L}\p{N}_]+)/giu, (x, a, b) => !known('no' + b) && known(b) ? a + 'no ' + b : x), 'Write  no  in front of the name, with a space.', 'The word for this is "no"', 'To say that something must not be there, the only word is no, as in  no ' + (m.wall && m.wall.name || known('wall') || all[0]) + ' .'],
				[s => { const k = s.indexOf('->'), G = /\[[^\[\]]*\]/g, a = s.slice(0, k).match(G) || [], b = s.slice(k + 2).match(G) || [], i = b.findIndex(g => /^\[\s*[\p{L}_]+\s*[+\-*=]\s*\d+\s*\]$/u.test(g)); return k > 0 && i >= 0 && a.length === b.length && a.length > 1 ? s.slice(0, k).replace(a[i], '').replace(/\s+$/, ' ') + '->' + s.slice(k + 2).replace(b[i], '').trimEnd() : s.replace(/\s*\b[\p{L}_]+\s*[+\-*=]\s*\d+/giu, ''); }, 'Leave the sum out.', 'The game can\'t count', 'There are no numbers in the rules. You collect things by making them disappear, and a win condition like  No ' + (all.find(x => saysName(body, x) && !isPlayerName(m, x)) || 'Coin') + '  is true when none is left.'],
				[s => s.replace(MV, (x, a, w) => known(w) ? x : a + '> ').replace(new RegExp('([\\[|]\\s*)([\\p{L}\\p{N}_]+)\\s+(moves?|pushed|goes|slides?)(?=\\s*[\\]|])', 'giu'), (x, a, b) => known(b) ? a + '> ' + b : x), 'Write > in front of the name.', 'Movement is written with an arrow', 'The game has no word for moving or pushing. The sign > in front of a thing makes it move.'],
				[s => s.replace(/(\]|->)\s*\[\s*(again|cancel|restart|win|checkpoint)\s*\]\s*$/i, '$1 $2'), 'Leave out the [ ] around it.', 'This word doesn\'t go in brackets', 'Words like again or restart stand at the very end of the rule, after the last ].'],
				[s => { const q = s.match(/^(.*\]\s*(?:again|cancel|restart|win)?)\s+((?:late|up|down|left|right|horizontal|vertical)\s*)+$/i); return q ? s.slice(q[1].length).trim() + ' ' + q[1].trim() : s; }, 'Put it in front of the first [ .', 'This word comes first', 'Words like late, up or horizontal stand at the start of the rule.'],
				[s => s.replace(/([\[|\s])(the|an?|some|any)\s+(?=\p{L})/giu, (x, a, w) => known(w) ? x : a), 'Take it out.', 'Only names go inside [ ]', 'Little words like "the" are read as names of objects.'],
				[s => s.replace(/\bmoving\b/gi, '>'), 'Write > in place of moving.', '"moving" doesn\'t say which way', 'On the right side the game has to know which way the thing goes. The > means the way the player is walking.'],
			];
			const texts = [[body, 1]];
			let done = body, did = [];
			for (const [f, say, title, text] of steps) {
				const q = cutOut(f(done), /^$/);
				const only = f(body);
				if (only !== body) base(only, (/The word for this/.test(title) && !/!/.test(body) ? 1.02 : 0.97) - 0.001 * steps.findIndex(z => z[0] === f), say, { title, text });
				if (f(done) !== done) { done = f(done); did.push([say, title, text]); }
			}
			if (did.length > 1) base(done, 0.9, did.map(q => q[0]).join(' '), { title: did[0][1], text: did[0][2] });
			if (done !== body) texts.push([done, 0.95]);
			for (const [s, f] of texts) {
				if (!/->/.test(s)) continue;
				const k = s.indexOf('->'), L = s.slice(0, k), R = s.slice(k + 2), GROUP = /\[([^\[\]]*)\]/g;
				const cellsOf = z => [...z.matchAll(GROUP)].map(g => g[1].split('|').map(c => c.trim())), lg = cellsOf(L), rg = cellsOf(R);
				const pre = L.slice(0, Math.max(0, L.indexOf('['))).trim(), end = R.slice(R.lastIndexOf(']') + 1).trim();
				const write = (a, b) => (pre ? pre + ' ' : '') + a.map(g => '[ ' + g.join(' | ') + ' ]').join(' ') + ' -> ' + b.map(g => '[ ' + g.join(' | ') + ' ]').join(' ') + (end ? ' ' + end : '');
				// Does this rule push x along? Only what is in the way of the moving thing can be pushed.
				// 1: yes, by its name, by the note, or since another rule moves it; 0.5: it may be a door as well.
				const pushable = (cells, x) => {
					const of = z => (m.meaning(z) || { objs: [] }).objs, X = of(x), M = [...cells.join(' | ').matchAll(/[<>^]\s+([\p{L}\p{N}_]+)/gu)].flatMap(q => of(q[1]));
					if (!X.length || !X.every(o => M.some(p => p.layer === o.layer && p !== o))) return 0;
					const told = near.match(/\b(?:push|mov|shov|kick)\w*\b(.*)/i), first = told && all.concat('background').map(z => [told[1].toLowerCase().indexOf(low(z)), z]).filter(q => q[0] >= 0).sort((a, b) => a[0] - b[0])[0];
					return first && low(first[1]) === low(x) || X.every(o => m.moved && m.moved.has(o) || /crate|box|block|boulder|ball|barrel/i.test(o.name)) ? 1 : 0.5;
				};
				// What becomes of x, which stands still on the left side and isn't on the right?
				// 'away', 'stays', or null when neither the rule nor the words tell.
				const fate = (long, short, x) => {
					if (!short.join('').trim()) return undefined; // an empty [ ]: all of it goes, as the note says already
					// "Girl Bones" for two squares: the | is what is missing
					if (short.some(c => names(c).length > 1 && names(c).some(a => !long.some(w => names(w).includes(a))))) return undefined;
					const AWAY = /\b(vanish|disappear|gone|remov|collect|pick(s|ed|ing)? (it |them )?up|takes?\b|eats?\b|eaten|fill|break|destroy|sinks?\b|sunk|turns? \w+ ?\w* into|turns? into|becomes?|opens\b|smash|squash|squish|crack|melt|burn|used up|cut|dig|crush|kill)/i, STAYS = /\b(stays?|remains?|blocks?|can ?not|can'?t|never|stops?|without|don'?t|doesn'?t|won'?t)\b/i;
					if (m.wins.some(w => new RegExp('^\\s*no\\s+' + esc(x) + '\\s*$', 'i').test(src[w.line - 1]))) return 'away'; // it has to go for you to win
					const others = [...new Set(long.flatMap(names))].filter(z => z !== low(x)), objects = m.objects.filter(o => o.line && !m.floor.has(o) && low(o.name) !== low(x));
					for (const text of [near, src.slice(0, Math.max(0, (m.sectionLine.objects || 1) - 1)).join(' ')]) {
						const said = text.split(/(?<=[.!?;])\s+|\s+-\s+/).filter(q => saysName(q, x)), both = said.filter(q => others.some(z => saysName(q, known(z) || z))), alone = said.filter(q => !objects.some(o => saysName(q, o.name)));
						for (const list of [text === near ? said : both, alone]) {
							const a = list.some(q => AWAY.test(q) && !STAYS.test(q)), b = list.some(q => STAYS.test(q) && !AWAY.test(q));
							if (a !== b) return a ? 'away' : 'stays';
							if (a) break;
						}
					}
					return null;
				};
				const names = c => words(c).filter(x => known(x) && !new RegExp('\\bno\\s+' + esc(x) + '\\b', 'i').test(c)).map(low);
				const fit = (a, b) => { let v = 0; a.forEach((c, i) => { const x = names(c), y = names(b[i] || ''); v += c === '...' || b[i] === '...' ? (c === b[i] ? 1 : -1) : x.length && y.length ? (x.some(z => y.includes(z)) ? 1 : 0.4) : !x.length && !y.length ? 0.9 : 0.5; }); return v / Math.max(1, a.length); };
				// a word in front of the first [
				for (const w of pre.split(/\s+/)) if (/^\p{L}+$/u.test(w) && !/^(late|rigid|random|up|down|left|right|horizontal|vertical|orthogonal)$/i.test(w)) {
					for (const x of ['late', 'up', 'down', 'left', 'right', 'horizontal', 'vertical', 'random']) { const d = distance(w.toLowerCase(), x); if (d <= (x.length > 3 ? 2 : 1) && d < x.length) base(s.replace(w, x), 1 - 0.06 * d + (x[0] === w[0].toLowerCase() ? 0.03 : 0), 'Write  ' + x + ' .', { title: '"' + w + '" should be "' + x + '"', text: 'In front of the first [ only a few words are allowed, such as late, up, down, left or right.' }); }
					base(s.replace(w, '').trim(), 0.5, 'Take it out.');
				}
				// names nobody knows
				const WORD = /^(late|rigid|random|again|cancel|restart|win|checkpoint|message|no|up|down|left|right|horizontal|vertical|orthogonal|moving|stationary|parallel|perpendicular|action|randomdir|v|or|and|not|without|then|if|when|sfx\d+)$/i;
				for (const u of [...new Set((L + ' ' + R.replace(/\bmessage\b.*$/i, '')).match(/[\p{L}\p{N}_$!]+/gu) || [])].filter(x => !WORD.test(x) && !known(x)).slice(0, 2)) {
					const pos = [...lg.map((g, i) => g.map((c, j) => [c, (rg[i] || [])[j]])), ...rg.map((g, i) => g.map((c, j) => [c, (lg[i] || [])[j]]))].flat().filter(z => new RegExp('(^|[^\\p{L}\\p{N}_])' + esc(u) + '($|[^\\p{L}\\p{N}_])', 'iu').test(z[0])).flatMap(z => names(z[1] || ''));
					for (const c of instead(u, x => pos.includes(low(x)) ? 0.88 : 0)) base(swapWord(s, u, c.x), c.p * f, 'Write ' + c.x + ' in place of ' + u + '.', { title: '"' + u + '" should be ' + c.x, text: 'There is no object called ' + u + ' in your game.' + (saysName(near, c.x) ? ' Your note speaks of ' + c.x + '.' : ''), name: true });
				}
				if (lg.length && rg.length) {
					// a pair of brackets more on one side
					if (lg.length !== rg.length) {
						const [long, short, right] = lg.length > rg.length ? [lg, rg, true] : [rg, lg, false];
						if (long.length - short.length === 1) long.forEach((g, i) => {
							const v = short.slice(); v.splice(i, 0, g);
							const score = z => z.reduce((q, c, j) => q + (c.length === long[j].length ? fit(c, long[j]) : -1), 0) / z.length;
							const rest = score(v), where = right ? 'on the right side' : 'on the left side';
							const text = 'Every [ ] on the left has its partner on the right, in the same order. One is missing ' + where + '.';
							base(right ? write(lg, v) : write(v, rg), 0.55 + 0.4 * rest, 'Write [ ' + g.join(' | ') + ' ] ' + where + ' as well' + (right ? ', if it should stay as it is.' : '.'), { text });
							const e = short.slice(); e.splice(i, 0, g.map(() => ''));
							// ShutterOpen on one side is likely Shutter on the other
							for (const x of names(g.join(' '))) for (const y of all) if (low(y) !== x && !isPlayerName(m, y) && like(known(x), y) >= 0.85) { const z = short.slice(); z.splice(i, 0, g.map(c => swapWord(c, known(x), y))); base(right ? write(lg, z) : write(z, rg), 0.57 + 0.4 * rest, 'For example  [ ' + g.map(c => swapWord(c, known(x), y)).join(' | ') + ' ] .', { text }); }
							if (right) base(write(lg, e), 0.5 + 0.35 * score(e), 'For something that goes away, write an empty [ ] there.', { text });
						});
					} else lg.forEach((a, i) => {
						const b = rg[i];
						if (a.length === b.length) return;
						const [long, short, right] = a.length > b.length ? [a, b, true] : [b, a, false], v = z => right ? write(lg, rg.map((g, j) => j === i ? z : g)) : write(lg.map((g, j) => j === i ? z : g), rg);
						const where = right ? 'on the right side' : 'on the left side', text = 'The | separates the squares. The left side has ' + plural(a.length, 'square') + ' and the right side has ' + b.length + ', and they have to match.';
						const dots = long.indexOf('...');
						if (long.length - short.length === 1 || dots >= 0 && !short.includes('...')) {
							if (dots >= 0 && !short.includes('...')) { const z = short.slice(); z.splice(dots, 0, '...'); if (z.length === long.length) base(v(z), 0.99, 'Write | ... | ' + where + ' too.', { title: 'The three dots are missing on one side', text: 'The dots mean "any number of squares in between", and both sides need them in the same place.' }); }
							short.forEach((c, j) => {
								const tk = c.match(/(?:(?:no|[<>^]|v|up|down|left|right|moving|stationary|action|random)\s+)?[\p{L}\p{N}_]+/giu) || [];
								for (let q = 1; q < tk.length; q++) { const z = short.slice(); z.splice(j, 1, tk.slice(0, q).join(' '), tk.slice(q).join(' ')); if (z.length === long.length) base(v(z), 0.5 + 0.48 * fit(z, long), 'Put a | between ' + tk[q - 1].replace(/^\S+\s+/, '') + ' and ' + tk[q].replace(/^\S+\s+/, '') + ' ' + where + '.', { text }); }
							});
							const gone1 = j => /^[\p{L}\p{N}_]+$/u.test(long[j] || '') && names(long[j]).length === 1 && !short.some(c => names(c).includes(low(long[j])));
							for (let j = 0; j <= short.length; j++) {
								const z = short.slice(); z.splice(j, 0, ''); if (z.length !== long.length) continue;
								const will = right && gone1(j) ? fate(long, short, long[j]) : undefined, tilt = will === 'away' ? 0.15 : will === 'stays' ? -0.2 : 0, open = will === null ? { open: known(long[j]) } : null;
								const gone = names(long[j]), there = gone.length && short.some((c, q) => names(c).includes(gone[0]) && names(c).join() !== names(long[q] || '').join()) ? 0.14 : 0; // it only changed places
								// a new thing comes where the one it replaces was
								const swap = z.some((c, q) => names(c).some(a => !long.some(w => names(w).includes(a)) && names(long[q]).some(b => (m.meaning(a) || { objs: [] }).objs.some(o => (m.meaning(b) || { objs: [] }).objs.some(p => p.layer === o.layer))))) ? 0.2 : 0;
								base(v(z), 0.42 + 0.48 * fit(z, long) + there + tilt + swap - (gone.length && !right ? 0.1 : 0), gone.length && right ? 'For a square that ends up empty, keep the | and leave the space blank. If ' + known(gone[0]) + ' should still be there, write it again.' : 'For an empty square, keep the | and leave the space blank.', Object.assign({ text, fate: will }, open));
								const arrow = (long.join('|').match(/(?:^|\|)([<>])\s*[^|]+/) || [])[1]; const push = gone.length === 1 && right && /^[\p{L}\p{N}_]+$/u.test(long[j]) && arrow ? pushable(long, long[j]) : 0; if (push) { const y = short.slice(); y.splice(j, 0, arrow + ' ' + long[j]); base(v(y), 0.445 + 0.48 * fit(y, long) + (/push|move|shov|kick/i.test(near) ? 0.05 : 0) - there - (push < 1 ? 0.2 : 0), 'Write ' + arrow + ' ' + long[j] + ' ' + where + ' as well, so that it moves along.', { text }); }
								if (gone.length) { const y = short.slice(); y.splice(j, 0, long[j]); base(v(y), 0.44 + 0.4 * fit(y, long) + (saysName(near, known(gone[0])) && /push|move/i.test(near) ? 0.05 : 0) - there - tilt, 'Write ' + long[j] + ' ' + where + ' as well.', Object.assign({ text, fate: will }, open)); }
							}
							const cut = long.slice(); cut.splice(dots >= 0 && !short.includes('...') ? dots : long.length - 1, 1);
							if (cut.length === short.length) base(right ? write(lg.map((g, j) => j === i ? cut : g), rg) : write(lg, rg.map((g, j) => j === i ? cut : g)), 0.45 + 0.2 * fit(cut, short), 'Or leave the extra square out.', { text });
						}
					});
					// an arrow or a "no" with no name after it
					[[lg, rg, true], [rg, lg, false]].forEach(([g, o, left]) => g.forEach((cells, i) => cells.forEach((c, j) => {
						const e = c.match(/^(.*?)(?:^|\s)(no|[<>^]|v|up|down|left|right|moving|stationary|action)$/i);
						if (!e) return;
						if (/^no$/i.test(e[2])) for (const x of all.filter(z => WALLISH.test(low(z)) || /solid|block/i.test(z))) { const z = g.map((q, a) => a === i ? q.map((y, b) => b === j ? c + ' ' + x : y) : q); base(left ? write(z, rg) : write(lg, z), /solid|block/i.test(x) ? 0.99 : 0.98, 'Write the name of what must not be there, for example  no ' + x + ' .', { title: 'The name after no is missing', text: 'The word no has to be in front of the name of a thing, and here there is nothing after it.' }); }
						const same = names((o[i] || [])[j] || ''), here = names(c);
						for (const x of (same.filter(z => !here.includes(z)).length ? same.filter(z => !here.includes(z)) : all.map(low).slice(0, 8))) { const z = g.map((q, a) => a === i ? q.map((y, b) => b === j ? c + ' ' + known(x) : y) : q); base(left ? write(z, rg) : write(lg, z), same.includes(x) ? 0.97 : names(o.flat().join(' ')).includes(x) && !names(g.flat().join(' ')).includes(x) ? 0.95 : 0.4, 'Write ' + known(x) + ' after it.', { title: 'The name after ' + e[2] + ' is missing', text: 'The ' + e[2] + ' has to be in front of the name of a thing, and here there is nothing after it.' }); }
					})));
					// late rules have no arrows
					if (/\blate\b/i.test(pre) && /[<>^]|\b(moving|stationary|up|down|left|right|action)\b/i.test(lg.concat(rg).flat().join(' '))) {
						const leftMovers = [...lg.flat().join(' ').matchAll(/([<>^]|\b(?:moving|up|down|left|right|action))\s+([\p{L}\p{N}_]+)/giu)].map(q => q[2]);
						const given = new Set(m.rules.filter(r => r.line !== at).flatMap(r => r.rhs.flat(2)).filter(x => x.dir && x.dir !== 'no' && x.name).map(x => low(x.name)));
						const moves = leftMovers.length ? leftMovers.some(x => isPlayerName(m, x) || given.has(low(x))) : true;
						lateWays(m, lg, rg, moves, near).forEach((w, k) => base((w.late ? write(lg, rg).replace(/\blate\s+/i, '') : write(w.lhs, w.rhs)).replace(/ {2,}/g, ' '), k ? 0.6 : 0.95, w.say));
					}
					// a list on the right side: the game can't choose
					for (const x of new Set(rg.flat().flatMap(names))) {
						const e = m.legend.find(q => low(q.key) === x && q.op !== 'and' && q.names.length > 1);
						if (!e) continue;
						rg.forEach((g, i) => g.forEach((c, j) => { if (names(c).includes(x) && lg[i] && lg[i][j] === '') base(write(lg.map((q, a) => a === i ? q.map((y, b) => b === j ? known(x) : y) : q), rg), 0.96, 'Write ' + known(x) + ' in the empty square on the left side.', { title: known(x) + ' is missing on the left side', text: 'The square on the left is empty, so the game doesn\'t know which ' + known(x) + ' you mean.' }); }));
						const made = m.rules.filter(r => r.line !== at).flatMap(r => r.rhs.flat(2)).map(z => low(z.name || ''));
						for (const y of e.names) if (known(y)) base(s.slice(0, k + 2) + R.replace(new RegExp('(^|[^\\p{L}\\p{N}_])' + esc(x) + '(?![\\p{L}\\p{N}_])', 'iu'), (z, a) => a + known(y)), 0.75 + (saysName(near, y) ? 0.2 : 0) + (made.includes(low(y)) ? 0 : 0.03), 'Write the exact object instead, like ' + known(y) + '.', { name: true });
					}
				}
			}
			// "Box or Rock" with the list already there
			for (const q of body.matchAll(/([\p{L}\p{N}_]+)((?:\s+or\s+[\p{L}\p{N}_]+)+)/giu)) {
				const N = q[0].split(/\s+or\s+/i).map(low), e = m.legend.find(z => z.op === 'or' && z.key.length > 1 && N.every(x => z.names.map(low).includes(x)) && z.names.length === N.length);
				const L2 = body.slice(0, body.indexOf('->')), name = e ? e.shown : null;
				if (e) base(N.reduce((z, x) => swapWord(z, x, name), body.replace(q[0], name)), 0.95, 'You have a name for them already: write ' + name + '.');
				if (!e && N.every(known)) {
					const name2 = /[>]/.test(body.slice(body.indexOf('->') + 2)) && !known('Pushable') ? 'Pushable' : N.map(x => cap(known(x))).join('Or'), end = Math.max(m.sectionLine.legend, ...m.legend.map(z => z.line || 0));
					const full = N.reduce((z, x) => swapWord(z, known(x), name2), body.replace(q[0], name2)) + tail, line = name2 + ' = ' + N.map(known).join(' or ');
					add(src.flatMap((t, i) => i === at - 1 ? [full] : i === end - 1 ? [t, line] : [t]), 0.975, 'Make a list there and use its name here:  ' + line, { title: 'A rule can\'t say "or"', text: 'The word "or" only works in the LEGEND.' });
				}
				if (N.length === 2) for (const x of N) base(body.replace(q[0], q[0].split(/\s+or\s+/i).find(z => low(z) === x)), L2.includes(q[0]) && new RegExp('\\b' + x + '\\b', 'i').test(body.slice(body.indexOf('->'))) ? 0.7 : 0.4, 'Write a rule for each of them.');
			}
		}
		// something used in several places that was never made
		if (/^name(-missing)?$/.test(n.kind)) {
			const u = m.unknown.find(q => n.title.includes(q.name) || n.text.includes('"' + q.name + '"')), head = m.sectionLine.legend;
			if (u && head) {
				let i = head - 1;
				while (i > 0 && (/^\s*=+\s*$/.test(src[i - 1]) || !src[i - 1].trim())) i--;
				const g = COLOURS.find(q => low(u.name).includes(q)) || (/wall|rock|stone|brick/i.test(u.name) ? 'gray' : /tree|grass|bush/i.test(u.name) ? 'green' : /water|sea|lake/i.test(u.name) ? 'blue' : 'orange');
				add([...src.slice(0, i), '', cap(u.name), cap(g), ...src.slice(i)], new Set((u.uses || []).map(x => x.where)).size > 1 ? 0.93 : 0.3, 'Add it at the end of OBJECTS: a line with its name, a line under it with a colour, and if you like a picture.');
			}
		}
		return out;
	}

	// Gives a note about a compiler complaint a correction that was tried: the game
	// compiles, nothing new is wrong, and if possible the levels can be won.
	function mend(m, n, bench, compiled) {
		const list = mendings(m, n).filter(c => c.p > 0).sort((a, b) => b.p - a.p).slice(0, 30), errs = (compiled.errors || []).length, count = errs + (compiled.warnings || []).length;
		if (!bench.compile || !list.length) return;
		// what the note offers itself takes part as well
		let own = null;
		if (n.edit) { try { own = n.edit(m.raw); } catch (e) { own = null; } } else if (n.fix) own = withFix(m.raw, n.fix);
		if (own) { const k = own.join('\n'), i = list.findIndex(c => c.lines.join('\n') === k); if (i >= 0) { const p = /^rule-(cells|groups)$/.test(n.kind) ? 0.88 : n.kind === 'legend-joiner' && /stops/.test(n.title) || n.kind === 'late-movement' ? 0.6 : 0.96; list[i].p = Math.max(list[i].p, p); list[i].own = !list[i].title; } else list.unshift({ lines: own, p: /^rule-(cells|groups)$/.test(n.kind) ? 0.88 : n.kind === 'legend-joiner' && /stops/.test(n.title) || n.kind === 'late-movement' ? 0.6 : 0.96, own: true }); }
		if (own && n.kind === 'rule-cells' && list.some(c => c.fate !== undefined)) list.splice(0, list.length, ...list.filter(c => !c.own)); // the words decide
		let best = null;
		for (const c of list) {
			if (best && !best.left && best.score >= c.p + 0.17) break;
			if (bench.spent()) break;
			const v = bench.open(c.lines);
			if (v.errors === null || v.errors.length > errs || v.errors.length + v.warnings.length >= count) continue;
			let score = c.p;
			if (v.errors.length) { if (v.errors.some(e => e.line === n.line) || best && !best.left) continue; score -= 0.3; }
			else {
				if (v.warnings.length) score -= 0.25;
				const s = standing(bench, v);
				score += s === 'W' ? 0.12 : s === 'S' ? 0.05 : s === 'L' ? -0.12 : 0;
				if (score > (best ? best.score : 0) && score < 1.05 || c.name || c.letter) {
					const more = explain(c.lines.join('\n'), { errors: [], warnings: v.warnings, state: null }, { again: true });
					if (more.some(e => e.confidence >= 0.6)) score -= 0.12;
				}
			}
			if (!best || best.left && !v.errors.length || score > best.score + 1e-9) best = Object.assign({ score, left: v.errors.length }, c);
		}
		if (!best) return;
		n.mended = true;
		if (best.open) { // both would do, and only the maker knows
			delete n.fix; delete n.edit;
			n.text = best.text + ' Write ' + best.open + ' on the right side again if it stays there, or leave its space blank, with the |, if this rule takes it away.';
			return;
		}
		if (!best.left) n.confidence = Math.max(n.confidence, 0.98);
		if (best.own) return;
		delete n.fix;
		n.edit = () => best.lines;
		if (best.line) n.line = best.line;
		if (best.title) n.title = best.title;
		const because = best.text || plain(n.text, false);
		const other = best.letter && list.filter(c => c.letter && c.letter !== best.letter && c.p > best.p - 0.35 && !/ for background$/i.test(c.letter) && !WALLISH.test(c.letter.toLowerCase()))[0];
		n.text = because + ' ' + (best.say || '') + (other ? ' If you meant something else, it could be ' + other.letter + '.' : '');
	}

	// "Nothing ever removes Coin": finds the plain rule that would, and offers it if
	// the levels can be won with it.
	function offerRule(m, n, bench) {
		if (n.fix || n.edit || m.exercise || !/^(win-never|win-wrong-thing)$/.test(n.kind) || n.kind === 'win-wrong-thing' && !/^Neither /.test(n.title)) return;
		const w = m.wins.find(q => q.line === n.line), base = bench.open(m.raw), P = 'Player';
		if (!w || !base.sim || standing(bench, base) === 'W') return;
		const objs = x => (x && m.meaning(x) || { objs: [] }).objs, solid = x => objs(x).length && objs(x).every(o => [...m.players].some(p => p.layer === o.layer) && !m.players.has(o) && o !== m.wall);
		const tries = [];
		if (n.kind === 'win-never') tries.push(solid(w.a) ? '[ > ' + P + ' | ' + w.a + ' ] -> [ > ' + P + ' | ]' : 'late [ ' + P + ' ' + w.a + ' ] -> [ ' + P + ' ]');
		else for (const x of [w.b, w.a]) if (solid(x)) tries.push('[ > ' + P + ' | ' + x + ' ] -> [ > ' + P + ' | > ' + x + ' ]');
		const rules = rules2(m);
		let at = rules.length ? Math.max(...rules.map(r => r.line)) : m.sectionLine.rules;
		if (!at) return;
		if (!rules.length && /^\s*=+\s*$/.test(m.raw[at] || '')) at++;
		for (const t of tries) {
			const lines = m.raw.slice();
			lines.splice(at, 0, t);
			const v = bench.open(lines);
			if (!v.sim || !/^[WS]$/.test(standing(bench, v))) continue;
			n.edit = () => lines;
			n.text = n.text.split(/(?<=[.!?])\s+(?=[A-Z"])/).filter((q, i) => !i || !ADVICE.test(q)).join(' ') + ' Add a rule that does, like:  ' + t;
			n.confidence = Math.max(n.confidence, 0.93);
			return;
		}
	}
	// How sure to be of a note once its advice has been tried. was: can the levels be
	// won now (W all, S some, L none, U not known); then: and after the change.
	const NEVER = /^(no-push-rule|win-never|win-absent|goal-blocked|level-stuck|level-count|win-reversed|same-layer|no-arrow-right|goal-no-effect)$/;
	const ADVICE = /^(Write|Put|Add|Change|Take|Move|Did you mean|Draw|Swap|Let|To |Turn|Give|Use|Either|Open|For |Make|Choose|If |Do the same )/;
	function weigh(n) {
		if (n.weighed) return;
		n.weighed = true;
		const was = n.was, then = n.then;
		if (n.gain && then[0] !== 'x') { n.confidence = Math.max(n.confidence, 0.85); return; } // a promise is broken now and kept with the correction
		if (n.promise !== undefined && !n.fix) n.confidence *= 0.55; // read from a sentence, and nothing tried bears it out
		if (was === 'W' && NEVER.test(n.kind)) n.confidence *= 0.3;
		else if (was === 'W' && n.kind === 'never-moving') n.confidence *= 0.6;
		else if (was === 'S' && NEVER.test(n.kind) && !/^level/.test(n.kind)) n.confidence *= 0.5;
		if (was === 'L' && n.kind === 'level-stuck' && then !== 'W') n.confidence *= 0.75; // no level can be won: look at the rules
		if (was === 'W' && /^Neither /.test(n.title)) n.confidence *= 0.3;
		if (was === 'W' && n.kind === 'rule-nothing' && !n.fix && !n.only) n.confidence *= 0.5; // true, but it does no harm
		if (was === 'U' && n.kind === 'no-push-rule') n.confidence *= 0.65;
		if (was === 'U' && /^win-(reversed|wrong-word)$/.test(n.kind)) n.confidence *= 0.6; // nobody knows yet whether the levels can be won as they are
		if (was !== 'L' && then !== 'W' && /to win it is/.test(n.text) || was === 'W' && /to win it is/.test(n.text)) n.confidence *= 0.3;
		if (was === 'W' && /^thing-(left|gone)$/.test(n.kind)) n.confidence *= 0.7;
		if (then[0] === 'x') n.confidence *= then === 'xU' && /^no-(thing|player)-left$/.test(n.kind) ? 0.9 : n.intent || then === 'xL' ? 0.5 : 0.8;
		if (was === 'L' && then === 'L') n.confidence *= 0.75;
		if (then[0] === 'x' || was === 'L' && then === 'L') { delete n.fix; n.text = plain(n.text, false); }
		else if (then === '-') n.text = plain(n.text, true);
	}
	// Leaves out advice that was tried and didn't work, or a rule that wasn't tried.
	function plain(text, onlyRules) {
		const parts = text.split(/(?<=[.!?])\s+(?=[A-Z"])/), kept = parts.filter((q, i) => !i || !ADVICE.test(q) || onlyRules && !/\[.*\]/.test(q));
		return kept.join(' ');
	}
	function standing(bench, v) {
		if (!v || !v.sim) return 'U';
		const list = bench.levels(v);
		if (!list || !list.length) return 'U';
		const good = list.filter(r => r.status === 'won' && r.moves > 1).length, bad = list.filter(r => r.status === 'impossible' || r.status === 'already' || r.status === 'won' && r.moves < 2).length;
		return good === list.length ? 'W' : good && bad ? 'S' : bad === list.length ? 'L' : 'U';
	}

	// Does the correction change anything that happens after a key press?
	function adds(m, bench, base, v, n) {
		const r = m.rules.find(q => q.line === n.line);
		if (!r || !r.rhs.length || r.rhs.flat(2).some(x => x.dir && !['no', 'stationary'].includes(x.dir))) return true;
		const seen = differ(base, base, v);
		return seen === null || seen;
	}
	// Do two versions of the game ever play differently? Null when it can't be told.
	function differ(base, one, other) {
		try {
			for (const l of base.m.maps.filter(q => q.rows.length > 1).slice(0, 3)) for (const p of [...base.sim.explore(l, 80), ...base.sim.explore(base.sim.openRoom(l, base.m.wall), 60)]) {
				const a = one.sim.look(p), b = other.sim.look(p);
				if (a.some((t, i) => t !== b[i])) return true;
			}
		} catch (e) { if (/stopped|levels differ/.test(e.message)) return null; throw e; }
		return false;
	}
	// Said before the line to write, which has no full stop of its own.
	const alsoOn = (text, more) => { const at = text.search(/ Write:  \S/); return at < 0 ? text + more : text.slice(0, at) + more + text.slice(at); };
	// Tries out the correction of each note before anyone is offered it. One that
	// doesn't compile, spoils a level, or leaves the same complaint standing goes.
	function settleFixes(m, notes, bench, compiled) {
		const base = bench.open(m.raw), complained = (compiled.errors || []).length > 0;
		const texts = list => list.map(e => e.text);
		for (const n of notes) {
			let now = null;
			if (n.then) continue; // done already
			n.was = complained ? 'E' : standing(bench, base); n.then = '-';
			if (n.edit) { try { now = n.edit(m.raw); } catch (e) { now = null; } }
			else if (n.fix) now = withFix(m.raw, n.fix);
			if (!now) { delete n.fix; continue; }
			n.fix = fixBetween(m.raw, now, n.line);
			if (!n.fix) { delete n.fix; continue; }
			let v = null;
			const both = e => { // one correction for two lines, if the game is no worse for it
				if (!e.fix || e.fix.more || e.fix.after === null || /\n/.test(e.fix.after)) return false;
				const next = withFix(now, e.fix), w = bench.open(next);
				if (w.late || !w.errors || w.errors.length || w.warnings.length > v.warnings.length) return false;
				const g = base.sim && w.sim ? levelGain(bench, v, w) : 0;
				if (g !== null && g < 0) return false;
				const fix = fixBetween(m.raw, next, n.line);
				if (!fix) return false;
				now = next; v = w; n.fix = fix;
				n.text = alsoOn(n.text, ' It is the same on line ' + e.line + '.');
				return true;
			};
			// Rules in one block that are the same but for a direction or a name: a word missing in one is
			// missing in all of them.
			const alike = () => {
				if (n.fix.more || n.fix.after === null || /\n/.test(n.fix.after)) return;
				const word = /^(again|late|\+)$/, was = m.raw[n.fix.line - 1].trim(), is = n.fix.after.trim();
				const end = is.startsWith(was) && is.slice(was.length).trim(), start = is.endsWith(was) && is.slice(0, is.length - was.length).trim(), put = word.test(end) ? end : word.test(start) ? start : null;
				const real = m.rules.filter(q => !q.special && q.line), at = real.findIndex(q => q.line === n.fix.line);
				if (!put || at < 0) return;
				const shape = q => { const seen = new Map(); return ruleText(q).toLowerCase().replace(/^\+ /, '').replace(/\b(up|down|left|right|horizontal|vertical)\b/g, '@').replace(/[\p{L}_][\p{L}\p{N}_]*/gu, w => /^(late|again|no|stationary|moving|action|cancel|restart|win)$/.test(w) ? w : (seen.has(w) || seen.set(w, seen.size), 'n' + seen.get(w))); };
				const group = [real[at]];
				for (let i = at - 1; i >= 0 && real[i + 1].line - real[i].line === 1 && shape(real[i]) === shape(real[at]); i--) group.push(real[i]);
				for (let i = at + 1; i < real.length && real[i].line - real[i - 1].line === 1 && shape(real[i]) === shape(real[at]); i++) group.push(real[i]);
				// A + ties a rule to the one above it, so the first rule of a group has none.
				const first = Math.min(...group.map(q => q.line));
				let rest = group.filter(q => q !== real[at] && now[q.line - 1] === m.raw[q.line - 1] && !(put === '+' && (q.plus || q.line === first)));
				if (!rest.length || now.length !== m.raw.length) return;
				const withWord = list => { const next = now.slice(); for (const q of list) { const t = next[q.line - 1], tail = (t.match(/\s*(\/\/.*|\([^()]*\))\s*$/) || [''])[0]; next[q.line - 1] = put === end ? t.slice(0, t.length - tail.length).replace(/\s+$/, '') + ' ' + put + tail : t.replace(/^\s*/, x => x + put + ' '); } return next; };
				// again and late: only the lines where it is seen to make a difference in play
				if (put !== '+') {
					const all = bench.open(withWord(rest));
					if (!all.sim || !base.sim) return;
					rest = rest.filter(q => { const but = bench.open(withWord(rest.filter(z => z !== q))); return but.sim && differ(base, all, but) === true; });
					if (!rest.length) return;
				}
				const next = withWord(rest), w = bench.open(next);
				if (w.late || !w.errors || w.errors.length || w.warnings.length > v.warnings.length) return;
				const g = base.sim && w.sim ? levelGain(bench, v, w) : 0, fix = g !== null && g < 0 ? null : fixBetween(m.raw, next, n.line);
				if (!fix) return;
				now = next; v = w; n.fix = fix;
				n.text = alsoOn(n.text, ' Do the same on line' + (rest.length > 1 ? 's ' : ' ') + rest.map(q => q.line).sort((a, b) => a - b).join(' and ') + '.');
			};
			if (!bench.compile) { delete n.fix; continue; } // never offer what wasn't tried
			if (n.mended && bench.spent()) { n.then = 'M'; continue; } // tried in mend() already
			if (bench.spent()) { delete n.fix; continue; }
			v = bench.open(now);
			let good = true;
			if (v.late) { delete n.fix; continue; }
			if (v.errors === null) good = false;
			else if (v.errors.length) {
				const old = texts(compiled.errors || []);
				good = complained && v.errors.length < old.length && texts(v.errors).every(t => old.includes(t));
			} else if (!complained) {
				if (v.warnings.length > (compiled.warnings || []).length) good = false;
				const gain = good && base.sim && v.sim ? levelGain(bench, base, v) : 0;
				if (gain !== null && gain < 0 && (n.was === 'W' || !/^(already|win-|level)/.test(n.kind))) good = false;
			}
			if (n.mended && !v.errors.length) good = true; // tried in mend()
			else if (good && !v.errors.length) {
				// does the same complaint come back?
				const again = explain(now.join('\n'), { errors: v.errors, warnings: v.warnings, state: null }, { again: true });
				if (again.some(e => e.kind === n.kind && e.confidence >= 0.5 && Math.abs(e.line - n.line) <= 1)) {
					// the same slip on the line next to it: put both right at once
					const twin = again.find(e => e.kind === n.kind && e.confidence >= 0.5 && Math.abs(e.line - n.line) === 1 && e.title.replace(/\d+/g, '') === n.title.replace(/\d+/g, ''));
					if (!twin || now.length !== m.raw.length || !both(twin)) good = false;
				}
				else for (let k = 0; k < 3 && good && now.length === m.raw.length; k++) { // and further down
					const more = (k ? explain(now.join('\n'), { errors: [], warnings: [], state: null }, { again: true }) : again).find(e => e.kind === n.kind && e.confidence >= 0.7 && e.fix && !e.fix.more && e.line !== n.line && notes.some(q => q.kind === n.kind && q.line === e.line && q.confidence >= 0.5));
					if (!more || !both(more)) break;
				}
			}
			n.then = v.errors === null || v.errors.length ? 'E' : standing(bench, v);
			if (good && !complained && v.sim && base.sim) {
				// what the notes and messages promise: kept before, kept after?
				let a = null, b = null;
				try { a = promisesKept(m, base); b = promisesKept(m, v); } catch (e) { if (!/stopped/.test(e.message)) throw e; }
				if (a && b) {
					n.gain = b.filter((k, i) => k === true && a[i] === false).length;
					// (a rule that now also asks for the key still opens the door, once the key is there)
					const with2 = Object.assign(Object.create(m), { rules: v.m.rules });
					if (b.some((k, i) => k === false && a[i] === true && !onItsOwnTerms(with2, v.sim, m.promises[i], true)) && !/^(win-|level|already)/.test(n.kind)) good = false;
				}
			}
			// "again" on a rule that already repeats by itself within the turn: play both, and see whether it adds anything
			if (good && n.kind === 'again-missing' && v.sim && base.sim && !adds(m, bench, base, v, n)) { good = false; n.confidence *= 0.4; }
			if (good && !complained && n.fix) alike();
			if (!good) { delete n.fix; n.unproved = true; n.then = 'x' + n.then; }
		}
	}

	// ---------------------------------------------- trying it out

	// Plays the levels as they are, then with each suggested correction. A
	// correction that turns an unwinnable level into a winnable one is very likely
	// the real mistake.
	function tryOut(m, book, options) {
		const until = options.until;
		const sim = makeSim(m, options.state);
		if (!sim) return;
		m.sim = sim;
		checkByPlaying(m, book, sim, options.compile);
		try { structureFindings(m, book, options.bench); } catch (e) { if (options.debug && !/stopped|levels differ/.test(e.message)) throw e; }
		try { promiseFindings(m, book, options.bench); } catch (e) { if (options.debug && !/stopped|levels differ/.test(e.message)) throw e; }
		if (!unwritten(m)) walledOff(m, book);
		const maps = m.maps.filter(l => l.rows.length > 1).slice(0, 3);
		if (!maps.length) return;
		try { playFindings(m, book, sim, options.bench); } catch (e) { if (options.debug && !/stopped|levels differ/.test(e.message)) throw e; }
		const run = (s, levels) => levels.map(l => s.solve(l, 20000, Math.min(until, spentSoFar() + 120)));
		let now;
		try { now = run(sim, maps); } catch (e) { return; }
		m.results = now;
		behaviourFindings(m, book, sim, now, maps, options.compile);
		const bad = r => r.status === 'impossible' || r.status === 'already' || r.status === 'won' && r.moves === 0;
		const winnable = now.some(r => r.status === 'won' && r.moves > 0);
		// A level can be impossible because of how it is drawn. The rules are only
		// suspect when no level can be won, and an empty room with the same pieces
		// can't be won either.
		let sound = winnable;
		if (!sound && now.every(r => r.status === 'impossible'))
			sound = maps.some(l => ['won', 'unknown'].includes(sim.solve(sim.openRoom(l, m.wall), 5000, Math.min(until, spentSoFar() + 120)).status));
		const broken = !sound && now.every(bad);
		m.sound = sound;
		const bench = options.bench;
		const judge = lines => {
			const v = bench.open(lines);
			return v.sim ? bench.levels(v) : null;
		};
		const linesWith = note => {
			if (note.edit) return note.edit(m.raw);
			if (!note.fix) return null;
			const out = m.raw.slice();
			out.splice(note.fix.line - 1, 1, ...note.fix.after.split('\n'));
			return out;
		};
		const improves = after => after && after.length && after.every(r => r.status === 'won' && r.moves > 0);
		for (const note of book.notes) {
			if (note.family !== 'silent' || spentSoFar() >= until) continue;
			const lines = linesWith(note);
			if (!lines) continue;
			let after = null;
			try { after = judge(lines); } catch (e) { continue; }
			if (!after) continue;
			if (note.confidence < 0.35 || note.noProof) continue;
			if (broken && improves(after)) { note.confidence = Math.min(0.98, note.confidence + (1 - note.confidence) * 0.7); note.proved = true; }
			else if (!broken && now.every(r => r.status === 'won') && ['one-direction', 'pull-not-push', 'legend-swapped', 'win-reversed', 'no-arrow-right'].includes(note.kind)) note.confidence *= 0.6;
			else if (broken && !improves(after) && !after.some((r, i) => r.status !== (now[i] || {}).status)) note.confidence *= 0.9;
		}
		try { hangFindings(m, book, sim, maps, options.bench); } catch (e) { /* can't tell */ }
		if (!m.rules.length || unwritten(m)) return; // not finished yet
		if (sound && now.some(r => r.status === 'impossible')) stuckLevels(m, book, now, maps);
		// An open room lets the player walk round a pit, so it says little about a
		// rule that was meant to fill it.
		if (book.notes.some(n => n.confidence >= 0.8)) return;
		const r = searchRepairs(m, book, bench);
		if (!r) return;
		const near = r.found.filter(t => t.score > r.found[0].score - 0.06), spots = new Set(near.map(t => t.line)).size;
		const shown = new Set();
		for (const t of r.found) {
			if (shown.has(t.line) || shown.size === 3) continue;
			shown.add(t.line);
			const bare = m.maps.length < 2 && !m.levels.some(l => l.kind === 'message') && !(m.notesAt || []).some((q, i) => q && i >= (m.sectionLine.rules || 0)); // a sketch: little to go by
			const conf = (bare ? 0.65 : 1) * Math.min(0.9, r.lost ? t.score : t.score - 0.4) * (spots > 2 ? 0.65 : spots > 1 ? 0.85 : 1);
			book.add('silent', t.kind, t.line, conf, t.title, t.text(t.after || ''), Object.assign({ related: t.related, edit: () => t.now }));
		}
		for (const q of r.idle) {
			const f = q.lhs.length === 1 && q.lhs[0].length === 2 && q.rhs.length === 1 && q.rhs[0].length === 2 && !q.commands.length ? [q.lhs[0][0], q.lhs[0][1], q.rhs[0][0], q.rhs[0][1]] : null;
			if (!f || f.some(c => c.length !== 1) || f[0][0].dir !== '>' || !isPlayerName(m, f[0][0].name) || f[1][0].dir || f[2][0].dir || f[3][0].dir || f[1][0].name !== f[3][0].name || f[0][0].name !== f[2][0].name) continue;
			const X = f[1][0].name, o = (m.meaning(X) || { objs: [] }).objs[0];
			if (!o || o === m.wall || WALLISH.test(o.key) || ![...m.players].some(p => p.layer === o.layer) || m.exercise || /\b(stop|block|can'?t|cannot|not|never|stay|heavy|stuck|solid|leave)\b/i.test(m.noteFor ? m.noteFor(q.line) : '')) continue;
			if (!m.wins.some(w => [w.a, w.b].some(n => n && m.meaning(n) && m.meaning(n).objs.includes(o))) && !SAYS.push.test(m.notesAt.join(' ').toLowerCase()) && !SAYS.push.test(m.headTalk + m.levelTalk.map(l => l.text).join(' '))) continue;
			shown.add(q.line);
			book.add('silent', 'no-arrow-right', q.line, 0.84, 'This rule doesn\'t push ' + X, 'There are no arrows on the right side, so ' + X + ' stays where it is and the player stops. Put a > in front of both names there.', { after: m.raw[q.line - 1].replace(/(->.*)$/, z => z.replace(/(\[\s*|\|\s*)(?=[^\s\]|])/g, '$1> ')) });
		}
		for (const q of r.idle) if (!shown.has(q.line)) book.add('silent', 'rule-idle', q.line, 0.4, 'This rule never does anything', 'In your levels, playing without this rule comes out exactly the same.');
	}

	// Some findings say what ought to go wrong. Set up a few squares, press a key,
	// and drop the ones where it doesn't.
	function checkByPlaying(m, book, sim, compile) {
		// the same game with one rule taken out, to see what that rule does
		const without = line => {
			const made = compile && compile(m.raw.map((t, i) => i === line - 1 ? '' : t).join('\n'));
			return made && !made.errors.length ? makeSim(m, made.state) : null;
		};
		for (const n of book.notes) {
			const c = n.check;
			if (!c) continue;
			try {
				if (c.walk) { if (sim.scene([c.walk]).player !== 1) n.confidence *= 0.3; }
				else if (c.push) { const r = sim.scene([c.push, c.wall]); if (r.things[0] !== 2) n.confidence *= 0.3; }
				else if (c.gone || c.late) {
					if (!m.rules.some(r => r.line === n.line)) continue;
					const things = [c.late || (c.gone === true ? null : c.gone)], r = sim.scene(things, true), other = without(n.line);
					const does = !other || other.scene(things, true).board !== r.board;
					if (c.late) { if (other && does) n.confidence *= 0.3; continue; }
					if (!r.alive && does) n.confidence = Math.max(n.confidence, 0.92);
					else if (r.alive) n.confidence *= other && does ? 0.35 : r.player !== 0 ? 0.7 : 0.95;
				}
			} catch (e) { /* no evidence either way */ }
		}
	}


	// The rules work, but a level can't be won: say what is wrong with the drawing,
	// if it is something plain to see.
	function stuckLevels(m, book, now, maps) {
		if (book.notes.some(n => n.kind === 'level-count' || n.kind === 'win-reversed')) return;
		const solidLayer = [...m.players][0].layer;
		const fixed = o => o.layer === solidLayer && !m.moved.has(o) && !m.removed.has(o) && !m.madeByRules.has(o);
		const pulls = m.rules.some(r => !r.special && r.lhs.flat(2).some(x => x.dir === '<') );
		maps.forEach((l, i) => {
			if (now[i].status !== 'impossible') return;
			const name = m.maps.length > 1 ? 'level ' + l.number : 'this level';
			const at = (x, y) => { const row = l.rows[y]; if (!row || x < 0 || x >= row.length) return null; return (m.glyph(row[x]) || { objs: [] }).objs; };
			const wallAt = (x, y) => { const o = at(x, y); return !o || o.some(fixed); };
			const say = (y, title, text) => book.add('silent', 'level-stuck', l.lines[y], 0.62, title, text + ' The rules are fine; it is only this drawing that needs a change.');
			if (!pulls) for (const w of m.wins) {
				if (w.kind !== 'all' || !w.b) continue;
				for (const [n, other] of [[w.a, w.b], [w.b, w.a]]) {
					const g = m.meaning(n);
					if (!g || !g.objs.every(o => m.moved.has(o) && !m.players.has(o))) continue;
					const spare = l.count(n) - l.count(other);
					const stuck = [];
					l.rows.forEach((row, y) => [...row].forEach((ch, x) => {
						const here = at(x, y);
						if (!here.some(o => g.objs.includes(o)) || here.some(o => m.meaning(other).objs.includes(o))) return;
						if ((wallAt(x - 1, y) || wallAt(x + 1, y)) && (wallAt(x, y - 1) || wallAt(x, y + 1))) stuck.push([x, y]);
					}));
					if (stuck.length > Math.max(0, n === w.b ? spare : 0)) { say(stuck[0][1], 'A ' + n + ' in ' + name + ' is stuck in a corner', 'In this row a ' + n + ' has walls on two sides, so the player can never get behind it to push it out, and the level can\'t be won. Move it away from the corner.'); return; }
				}
			}
			if (m.rules.some(r => !r.special && r.lhs.length > 1 && r.rhs.some((g, k) => g.flat().some(x => isPlayerName(m, x.name)) && !r.lhs[k].flat().some(x => isPlayerName(m, x.name))))) return; // it may jump
			// can the player get there at all?
			const seen = new Set(), todo = [];
			l.rows.forEach((row, y) => [...row].forEach((ch, x) => { if (at(x, y).some(o => m.players.has(o))) todo.push([x, y]); }));
			while (todo.length) {
				const [x, y] = todo.pop(), k = x + ',' + y;
				if (seen.has(k) || wallAt(x, y)) continue;
				seen.add(k);
				todo.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
			}
			for (const w of m.wins) for (const n of [w.a, w.b]) {
				const g = n && m.meaning(n);
				if (!g || g.objs.some(o => m.players.has(o))) continue;
				for (let y = 0; y < l.rows.length; y++) for (let x = 0; x < l.rows[y].length; x++)
					if (at(x, y).some(o => g.objs.includes(o)) && !seen.has(x + ',' + y)) { say(y, 'The player can\'t reach a ' + n + ' in ' + name, 'There are walls all the way round, so the player can never get to the ' + n + ' in this row, and the level can\'t be won. Open a way through.'); return; }
			}
		});
	}

	// A target with walls all the way round, and nothing in there with it: nothing can get to it.
	// The drawing alone shows that, however big the level is.
	function walledOff(m, book) {
		if (!m.players || !m.players.size || !m.wins.length || m.rules.length > 14) return;
		const objsOf = n => (m.meaning(n) || { objs: [] }).objs, solid = [...m.players][0].layer, real = m.rules.filter(r => !r.special);
		const fixed = o => o.layer === solid && !m.moved.has(o) && !m.removed.has(o) && !m.madeByRules.has(o) && !m.players.has(o);
		const maps = m.maps.filter(l => l.rows.length > 1);
		for (const w of m.wins) {
			if (w.kind === 'some' || w.kind === 'no' && w.b) continue;
			for (const n of [w.a, w.b].filter(Boolean)) {
				const X = objsOf(n);
				if (!X.length || X.some(o => m.players.has(o) || m.floor.has(o) || m.moved.has(o))) continue;
				if (w.b && n === w.b && !maps.every(l => l.count(w.a) >= l.count(w.b))) continue; // one to spare
				// something could act from afar: a jump, a beam, a switch
				if (real.some(r => (r.lhs.length > 1 || r.lhs.flat(2).some(x => x.name === '...')) && r.rhs.flat(2).concat(r.lhs.flat(2)).some(x => objsOf(x.name).some(o => X.includes(o))))) continue;
				if (real.some(r => r.rhs.some((g, i) => g.flat().some(x => isPlayerName(m, x.name)) && !(r.lhs[i] || []).flat().some(x => isPlayerName(m, x.name))))) continue;
				// taken away only by somebody who is there
				const takes = real.filter(r => r.lhs.flat(2).some(x => x.dir !== 'no' && objsOf(x.name).some(o => X.includes(o))) && !r.commands.some(c => c[0] === 'cancel'));
				if (w.kind === 'no' && (!X.every(o => m.removed.has(o)) || !takes.every(r => r.lhs.flat(2).some(x => isPlayerName(m, x.name) || objsOf(x.name).some(o => m.moved.has(o)))))) continue;
				const shut = [];
				for (const l of maps) {
					const at = (x, y) => { const row = l.rows[y]; return !row || x < 0 || x >= [...row].length ? null : (m.glyph([...row][x]) || { objs: [] }).objs; };
					let spot = null;
					l.rows.forEach((row, y) => [...row].forEach((ch, x) => {
						if (spot || !at(x, y).some(o => X.includes(o))) return;
						const seen = new Set(), todo = [[x, y]]; let open = false;
						while (todo.length && !open) {
							const [i, j] = todo.pop(), k = i + ',' + j, o = at(i, j);
							if (!o || seen.has(k) || o.some(fixed) && !o.some(q => X.includes(q))) continue;
							seen.add(k);
							if (o.some(q => !X.includes(q) && !m.floor.has(q))) open = true; // something else in there
							todo.push([i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]);
						}
						if (!open && seen.size < 40) spot = [x, y];
					}));
					if (spot) shut.push([l, spot]);
				}
				if (!shut.length || shut.length === maps.length && maps.length > 1) continue; // in every level: the rules must do it some other way
				const [l, spot] = shut[0];
				if (book.notes.some(q => /^level-/.test(q.kind) && q.line === l.lines[spot[1]] && q.confidence >= 0.6)) continue;
				const e = book.add('silent', 'level-stuck', l.lines[spot[1]], 0.88, 'Nothing can reach a ' + n + ' in ' + (maps.length > 1 ? 'level ' + l.number : 'this level'), 'In this row there is a ' + n + ' with walls all the way round. Nobody can get in there, so the level can\'t be won. Open a way through. The rules are fine; it is only this drawing that needs a change.');
				e.sure = true;
				return;
			}
		}
	}

	// What really happens, seen by playing.
	function behaviourFindings(m, book, sim, now, maps, compile) {
		const S = (...a) => book.add('silent', ...a);
		const has = kinds => book.notes.some(n => kinds.includes(n.kind) && n.confidence >= 0.5);
		if (compile && !m.emptyWin && !has(['player-gone']) && !sim.scene([null]).alive) {
			const r = rules2(m).filter(q => q.lhs.flat(2).some(x => isPlayerName(m, x.name))).slice(0, 8).find(q => {
				const made = compile(m.raw.map((t, i) => i === q.line - 1 ? '' : t).join('\n')), other = made && !made.errors.length && makeSim(m, made.state);
				return other && other.scene([null]).alive;
			});
			if (r) S('player-gone', r.line, 0.92, 'The player disappears when it moves', 'As soon as you press an arrow key this rule removes the player: it is on the left side of the rule but not on the right. Write it on the right side too.');
		}
		// won before you start, or on the first key
		const first = now.findIndex(r => r.status === 'already');
		if (first >= 0 && !m.rules.some(r => r.commands.some(c => c[0] === 'win'))) {
			const l = maps[first], every = now.every(r => r.status === 'already');
			const why = m.wins.map(w => {
				const n = w.a, k = l.count(n);
				if (w.kind === 'no' && !w.b) return 'there is no ' + n + ' in it';
				if (w.kind === 'all') return k === 0 ? 'there is no ' + n + ' in it' : 'every ' + n + ' is already on ' + w.b;
				if (w.kind === 'some') return w.b ? 'a ' + n + ' is already on ' + w.b : 'there is a ' + n;
				return 'no ' + n + ' is on ' + w.b;
			});
			const w = m.wins[0], noA = w.kind !== 'some' && l.count(w.a) === 0;
			const about = m.wins.map(q => book.quote(q.line)).join(' and ');
			if (!has(['win-absent', 'win-same', 'win-already', 'win-wrong-thing', 'win-short', 'legend-wrong']))
				S('already-won', every && !noA && maps.length > 1 || every && w.kind === 'no' && w.b ? w.line : l.line, 0.9, (maps.length > 1 ? 'Level ' + l.number : 'The level') + ' is already won when it starts', 'You win when this is true: ' + about + '. It is true before the first move, because ' + why.join(', and ') + '. ' + (noA ? 'Draw at least one ' + w.a + ' in the level.' : 'Move something so there is work left to do' + (w.kind === 'no' && w.b ? ', or change "No" to "All"' : '') + '.'), { related: [{ line: w.line, text: 'the win condition' }] });
		}
	}

	// ------------------------------------------------------------------ all of it

	function explain(source, compiled, options = {}) {
		source = String(source === undefined || source === null ? '' : source);
		compiled = compiled || { errors: [], warnings: [], state: null };
		const about = w => !/\btween/i.test(w.text || ''); // how a picture glides says nothing about the rules
		if ((compiled.warnings || []).some(w => !about(w))) compiled = Object.assign({}, compiled, { warnings: compiled.warnings.filter(about) });
		if (options.compile && !options.again) { const plainly = options.compile; options = Object.assign({}, options, { compile: t => { const k = plainly(t); if (k && k.warnings) k.warnings = k.warnings.filter(about); return k; } }); }
		const errors = compiled.errors || [], warnings = compiled.warnings || [];
		if (!source.trim()) return [{ line: 1, kind: 'empty', title: 'There is no game yet', text: 'The page is empty. Open one of the example games, or paste your game in.', confidence: 0.6 }];
		const m = readGame(source);
		nameThings(m);
		const book = makeNotebook(m, compiled);
		const complained = errors.length > 0;
		const began = options.again ? clock.work : 0; let budget = WORK;
		if (!options.again) { clock.work = 0; clock.late = false; clock.rules = sizeOf(compiled.state); WORK = options.work || workFor(options.budget || 1000); clock.most = WORK; clock.end = Date.now() + Math.max(300, (options.budget || 1000) * 1.8); budget = WORK; }
		options = Object.assign({}, options, { state: compiled.state, until: options.again ? 0 : began + budget * 0.75 });
		const bench = options.bench = makeLab(m, compiled, options);
		const { notes } = book;

		if (complained || warnings.length) { try { errorFindings(m, book, compiled); } catch (e) { if (options.debug && e.message !== 'stopped') throw e; } }
		else levelFindings(m, book, () => { });
		if (m.advanced) for (const n of notes) n.confidence *= 0.7;
		m.mouse = Object.keys(m.prelude).some(k => /^mouse_/.test(k)); // not played by walking about
		// hundreds of rules: no beginner's game, and too long to go through. The compiler's complaints are still explained.
		if (m.rules.length <= 200 && !m.advanced && !m.mouse) {
			studyGame(m);
			try { silentFindings(m, book); } catch (e) { if (options.debug && e.message !== 'stopped') throw e; }
			const surest = Math.max(0, ...notes.filter(n => n.family === 'error').map(n => n.confidence));
			if (!complained || surest < 0.5) { try { if (!options.again) tryOut(m, book, options); } catch (e) { if (options.debug && e.message !== 'stopped') throw e; } }
		}

		// Several levels that can be won: this game is finished and works, whatever
		// looks odd about it.
		if (!complained && m.rules.length <= 200 && m.maps && m.maps.length > 2 && !options.again && notes.some(n => n.confidence >= 0.5 && !n.proved)) {
			const doubt = () => { for (const n of notes) if (!n.proved && !n.sure && !/^level-/.test(n.kind)) n.confidence *= 0.5; };
			try {
				if (!m.players) studyGame(m);
				const sim = m.sim || makeSim(m, compiled.state);
				const inPlay = new Set(notes.filter(n => /^level-/.test(n.kind)).map(n => n.line));
				if (sim && sim.winnable(m.maps.filter(l => !inPlay.has(l.line)), Math.max(options.until, spentSoFar() + budget * 0.2)) >= 3)
					doubt();
				else if (spentSoFar() === Infinity && m.raw.length > 200) doubt(); // a big game, and no time left to check
			} catch (e) { if (e.message === 'stopped') { if (m.raw.length > 200) doubt(); } else if (options.debug) throw e; }
		}

		// An exercise: no guesses at what is still to be written, and never a
		// change to what the game asks for.
		if (unwritten(m) || m.exercise) {
			// "work out why": the mistake is there on purpose, and finding it is the exercise
			const puzzle = /\b(work out|find out|figure out|find) (why|what('s| is) wrong|the (bug|mistake|error)s?)\b|\bdebug|\b(then|and) fix (it|them|the rules?)\b/i.test(m.comments.map(c => m.raw.slice(c.from - 1, c.to).join(' ')).join(' ').replace(/\s+/g, ' '));
			if (puzzle) for (const n of notes) if (/^(undo-each-other|rule-order|rule-idle)$/.test(n.kind)) n.confidence = 0;
			for (const n of notes) if (n.family === 'silent' && (n.confidence < 0.5 || unwritten(m) && /^(win-|no-win|no-push-rule|thing-idle)/.test(n.kind))) n.confidence = 0;
			if (!complained && !m.rules.length) book.add('silent', 'unwritten', m.sectionLine.rules, 0.45, 'There are no rules yet', 'So the player can walk about, but nothing else happens. The notes in this file say what rule to write here.');
		}

		// Does the compiler agree with what was found?
		const lineSaid = new Set([...errors, ...warnings].map(e => e.line));
		for (const n of notes) if (n.family === 'error') {
			if (!complained && !warnings.length && n.kind !== 'no-colour' || !complained && n.kind === 'reserved') n.confidence *= 0.4;
			else if (!complained && n.kind === 'no-colour') n.confidence *= 0.7;
			else if (!complained && (!lineSaid.has(n.line) || n.kind === 'rule-command-inside')) n.confidence *= 0.4;
		} else if (!n.proved) {
			if (n.kind === 'wall-layer' && notes.some(q => /^legend-(wrong|swapped)$/.test(q.kind) && q.confidence >= 0.8)) n.confidence *= 0.9; // the wrong letter explains it
			// Experts bend these habits on purpose; a long game is seldom a beginner's.
			const size = m.rules.length;
			if (m.rules.some(r => r.prefix && r.prefix.includes('rigid'))) n.confidence *= 0.6;
			n.confidence *= size > 22 ? 0.5 : size > 14 && !n.sure ? 0.9 : 1;
		}
		if (notes.some(n => n.kind === 'prelude' && n.confidence >= 0.5 && n.fix)) for (const n of notes) if (/^switch-/.test(n.kind)) n.confidence *= 0.5; // that line was meant to be it
		const inRule = notes.some(n => n.family === 'silent' && n.confidence >= 0.8 && /^(thing-gone|wrong-object|no-arrow-right|arrow-wrong|rule-nothing|swapped)$/.test(n.kind));
		if (inRule) for (const n of notes) if (/^Neither /.test(n.title)) n.confidence *= 0.85;
		const solid = notes.filter(n => n.family === 'error' && n.confidence >= 0.5);
		// the compiler fell over without naming a line, on a file full of things only experts use: anyone's guess
		if (complained && m.advanced && errors.every(e => !e.line)) for (const n of notes) n.confidence *= 0.5;
		if (complained && !solid.length) translate(m, compiled, book);
		// While the game doesn't even start, what it does wrong can wait.
		if (complained) for (const n of notes) if (n.family === 'silent') n.confidence *= solid.length ? 0.45 : 0.75;

		// A complaint of the compiler: find a correction that makes it go away.
		if (!options.again && (complained || warnings.length) && bench) {
			bench.until = Math.max(began + budget * 0.8, clock.work + budget * 0.1);
			const top = notes.filter(n => (n.family === 'error' || lineSaid.has(n.line)) && n.confidence >= 0.4).sort((a, b) => b.confidence - a.confidence || (a.line || 0) - (b.line || 0)).slice(0, 3);
			for (const n of top) try { mend(m, n, bench, compiled); } catch (e) { if (options.debug && e.message !== 'stopped') throw e; }
			if (top.some(n => n.kind === 'reserved' && n.mended)) for (const n of notes) if (n.kind !== 'reserved' && n.family === 'error') n.confidence *= 0.8;
			if (top.some(n => n.mended)) for (const n of top) if (!n.mended) n.confidence *= 0.9;
		}
		// Try the advice of the likeliest ones before deciding which comes first.
		if (!options.again && !complained && bench) {
			const top = notes.filter(n => n.confidence >= 0.4).sort((a, b) => b.confidence - a.confidence || (a.line || 0) - (b.line || 0)).slice(0, 8);
			bench.until = Math.max(began + budget * 0.85, spentSoFar() + budget * 0.1);
			for (const n of top.slice(0, 3)) try { offerRule(m, n, bench); } catch (e) { if (options.debug && e.message !== 'stopped') throw e; }
			settleFixes(m, top, bench, compiled);
			for (const n of top) weigh(n);
			for (const n of notes) if (n.kind === 'thing-gone' && n.confidence < 0.5 && !n.intent && /\b(open|unlock|key|dig|break|smash|cut|chop|eat|pick|collect|take|pop|melt|gone|away|disappear|vanish|use)/i.test(m.noteFor ? m.noteFor(n.line) : '')) n.confidence *= 0.3; // the note says it should go
			for (const n of top) if (n.kind === 'arrow-wrong' && top.some(q => q.kind === 'push-not-pull' && q.line === n.line && q.confidence > 0.6 && q.then === 'W')) n.confidence *= 0.6; // the notes say which of the two it is
		}
		for (let i = notes.length; i--;) if (!notes[i].confidence || complained && notes[i].kind === 'no-way-back') notes.splice(i, 1);
		notes.sort((a, b) => b.confidence - a.confidence || (a.line || 0) - (b.line || 0));
		const seen = new Set(), out = [];
		if (bench) bench.until = Math.max(began + budget * 0.9, spentSoFar() + budget * 0.05);
		for (const n of notes) {
			const key = n.kind + ':' + n.line;
			if (seen.has(key)) continue;
			seen.add(key);
			if (!options.again) settleFixes(m, [n], bench, compiled);
			// every level can be won as it is: a mere doubt is no reason to change the game
			if (n.was === 'W' && n.confidence < (n.intent || n.proved ? 0.5 : 0.7)) { delete n.fix; n.text = plain(n.text, false); }
			const e = { line: n.line, kind: n.kind, title: n.title, text: n.text.replace(/\s+$/, ''), confidence: Math.round(n.confidence * 100) / 100 };
			if (n.fix && (n.fix.more || n.fix.after !== n.fix.before)) e.fix = n.fix;
			if (n.related && n.related.length) e.related = n.related;
			if (options.trace) Object.assign(e, { was: n.was, then: n.then, proved: !!n.proved, family: n.family });
			out.push(e);
			if (out.length === (options.most || 6)) break;
		}
		return out;
	}

	return { explain, clock, readGame, nameThings, studyGame, makeSim, readPromises, promisesKept };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = LiveExplain;
