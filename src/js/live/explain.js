// Plain-words explanations of broken games, for people who have never programmed.
//
//   LiveExplain.explain(source, compiled, options)
//   compiled: { errors: [{line, text}], warnings: [{line, text}], state }
//   options (all optional): { budget: ms allowed for trying the rules out, default 600;
//                             all: true to keep the doubtful notes, default true }
//   -> [{ line, kind, title, text, fix, confidence, related }] most likely cause first
//
// How it works. The game text is read a second time here by a forgiving reader
// (readGame) that recovers from mistakes: a misspelt section heading still starts
// that section, a misspelt name still means the object it was meant to be. So one
// mistake gives one finding, not the ten errors the compiler gives. Then:
//   1. findings the compiler also complains about (names, brackets, sections ...)
//   2. findings from what the rules mean (arrows, layers, win conditions ...)
//   3. a small copy of the rules engine (makeSim) plays the levels: it shows what
//      happens when the player walks into each thing, and whether a suggested
//      correction turns a level that can't be won into one that can.
// Nothing here uses the DOM or any engine global.
var LiveExplain = (function () {
	'use strict';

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
	const RESERVED = new Set([...MOVES, ...PREFIXES, ...COMMANDS, 'no', 'all', 'some', 'any', 'on', 'and', 'or', 'randomdir', ...SECTIONS]);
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
	const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');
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

		for (const s of m.sections) {
			const rows = s.lines.map(n => ({ line: n, text: lines[n - 1] })).filter(r => !/^\s*={2,}\s*$/.test(r.text));
			if (s.name === '') readPrelude(m, rows, problem);
			else if (s.name === 'objects') readObjects(m, rows, problem);
			else if (s.name === 'legend') readLegend(m, rows, problem);
			else if (s.name === 'sounds') for (const r of rows) { if (r.text.trim()) m.sounds.push({ line: r.line, words: r.text.trim().split(/\s+/) }); }
			else if (s.name === 'collisionlayers') readLayers(m, rows, problem);
			else if (s.name === 'rules') for (const r of rows) { if (r.text.trim()) m.rules.push(readRule(r.text, r.line)); }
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
			levels: t => /^[^\s\w]*#[^\s]{3,}$/.test(t) || /^message\b/i.test(t),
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
			const near = nearest(word, PRELUDE);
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
	function readRule(text, line) {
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
			if (isCommand(l) && right) { bad('rule-command-inside', { word: tok }); rule.commands.push([l]); continue; }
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
		const notes = [];
		const quote = n => n && m.raw[n - 1] !== undefined ? '"' + m.raw[n - 1].trim() + '"' : '';
		// family 'error': the compiler complains as well. 'silent': it doesn't.
		const add = (family, kind, line, confidence, title, text, more = {}) => {
			const note = { line: line || null, kind, title, text, confidence, family };
			if (more.after !== undefined && line) note.fix = { line: more.fixLine || line, before: m.raw[(more.fixLine || line) - 1], after: more.after };
			if (more.related) note.related = more.related;
			if (more.edit) note.edit = more.edit;
			if (more.check) note.check = more.check;
			if (more.noProof) note.noProof = true;
			notes.push(note);
			return note;
		};
		return { notes, add, quote };
	}

	const swapWord = (text, from, to) => text.replace(new RegExp('(^|[^\\p{L}\\p{N}_$])' + from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\p{L}\\p{N}_$])', 'giu'), (x, a) => a + to);

	const WHERE = { legend: 'the LEGEND', layers: 'COLLISIONLAYERS', rules: 'RULES', wins: 'WINCONDITIONS', sounds: 'SOUNDS' };

	function errorFindings(m, book, compiled) {
		// notes written the other way round from the rest of the game
		const upset = new Set([...(compiled && compiled.errors || []), ...(compiled && compiled.warnings || [])].map(e => e.line));
		m.raw.forEach((t, i) => {
			const n = i + 1, slashes = /^\s*\/\//.test(t), round = /^\s*\(.*\)\s*$/.test(t);
			if (!upset.has(n) || !(m.commentStyle === '()' && slashes || m.commentStyle === '//' && round) || !m.lines[i].trim()) return;
			const first = m.raw.findIndex(q => slashes ? /\(/.test(q) : /\/\//.test(q)) + 1;
			book.add('error', 'comment-style', n, 0.96, 'Notes in this game are written ' + (slashes ? '( like this )' : '// like this'), 'There are two ways to write a note: ( like this ) or // like this. The game goes by the first one it finds, and yours starts with ' + (slashes ? '( )' : '//') + ' on line ' + first + '. So this line is read as part of the game. Write it ' + (slashes ? 'inside ( ).' : 'with // in front.'), { after: slashes ? t.replace(/\/\/\s*(.*?)\s*$/, '( $1 )') : t.replace(/\(\s*(.*?)\s*\)\s*$/, '// $1'), related: [{ line: first, text: 'the first note' }] });
		});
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
					'This line says ' + quote(p.line) + '. The heading has to be exactly ' + good + ', as one word. Without it the game can\'t tell where that part starts, so it complains about many of the lines that follow. Change it to ' + good + '.',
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
						'In a picture, 0 means the first colour, 1 the second, and so on. ' + o.name + ' has ' + plural(n, 'colour') + (n ? ' (' + o.colours.join(', ') + ')' : '') + ', so its picture can only use ' + (n > 1 ? 'the numbers 0 to ' + (n - 1) : 'the number 0') + ', but this row has a ' + p.ch + '. Add another colour on line ' + (o.colourLine || o.line + 1) + ', or change the ' + p.ch + '.',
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
			case 'win-on': E('win-on', p.line, 0.94, 'The word "on" is missing', p.swap ? 'This line says "' + p.word + '" where the game only knows "on".' : 'The game needs the word "on" between the two names.', { after: p.swap ? raw(p.line).replace(new RegExp('(\\S+\\s+\\S+\\s+)' + p.word, 'i'), '$1on').replace(/\bon\s+on\b/i, 'on') : raw(p.line).replace(/^(\s*\S+\s+\S+)\s+/, '$1 on ') }); break;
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
		let solid = player && player.objs.includes(o) || WALLISH.test(o.key);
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
			if (/^\/(?!\/)/.test(r.text)) { say('comment-slash', 0.95, 'This line starts with one slash', 'A line that starts with // is switched off. This one has only one /, so the game tries to read it and can\'t. Delete the / to switch the rule on, or put the second one back to switch it off.', { after: raw(r.line).replace(/^(\s*)\/\s*/, '$1') }); continue; }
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
					say('rule-cells', 0.95, 'The two sides have different numbers of squares', 'The | separates squares. The left side has ' + plural(p.left, 'square') + which + ' and the right side has ' + p.right + '. They must match, because the rule says what each square turns into.' + (p.right < p.left ? ' If a square should end up empty, still put the | there and leave the space blank: [ > Player | ]' : ''), cellFix(m, r, p));
					break;
				}
			}
			if (r.special || p && !/rule-(command|prefix)/.test(p.kind)) continue;
			// movement in a late rule
			if (r.late) {
				const mv = [...r.lhs, ...r.rhs].flat(2).find(c => c.dir && !['no', 'random', '...', 'randomdir'].includes(c.dir));
				if (mv) {
					say('late-movement', 0.95, '"late" rules can\'t use ' + (ARROWS.includes(mv.dir) ? 'arrows' : '"' + mv.dir + '"'), 'A late rule runs after everything has finished moving, so there is no movement left to look at or to give. This rule uses "' + mv.dir + ' ' + mv.name + '". Take out the word "late".', { after: raw(r.line).replace(/\blate\s+/i, '') });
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
		const idle = m.wins.filter(w => !w.b && w.kind === 'no').flatMap(w => (m.meaning(w.a) || { objs: [] }).objs).find(o => m.maps.some(l => [...l.rows.join('')].some(ch => { const g = m.glyph(ch); return g && g.op !== 'or' && g.objs.includes(o); })) && !m.rules.some(q => q.lhs.flat(2).some(x => (m.meaning(x.name) || { objs: [] }).objs.includes(o))));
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
				E('overlap', l.line, 0.93, A + ' and ' + B + ' can\'t be in the same square', 'The rule on line ' + r.line + ' has ' + A + ' and ' + B + ' together in one square. But they are both on this line of COLLISIONLAYERS, and things on the same line can never share a square, so the rule can\'t work. Move ' + floorier(m, a.g.objs[0], b.g.objs[0]).name + ' to a line of its own. (If you meant two squares side by side, put a | between them in the rule.)',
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

	// ------------------------------------------------- a small rules engine

	// Plays the game as read by readGame. Covers what beginners use; returns null
	// (and says nothing) for random rules, rigid, tags, real time and the like.
	// Directions: 0 up, 1 left, 2 down, 3 right, 4 action.
	const BIT = [1, 2, 4, 8, 16];
	const DX = [0, -1, 0, 1], DY = [-1, 0, 1, 0];
	const NAMED = { up: 1, left: 2, down: 4, right: 8, action: 16, horizontal: 10, vertical: 5, orthogonal: 15, moving: 31 };
	// for a rule facing d: what > < ^ v mean
	const FACING = [{ '>': 0, '<': 2, '^': 1, 'v': 3 }, { '>': 1, '<': 3, '^': 2, 'v': 0 }, { '>': 2, '<': 0, '^': 3, 'v': 1 }, { '>': 3, '<': 1, '^': 0, 'v': 2 }];
	function dirMask(word, facing) {
		if (word in FACING[facing]) return BIT[FACING[facing][word]];
		if (word in NAMED) return NAMED[word];
		if (word === 'parallel') return BIT[facing] | BIT[(facing + 2) % 4];
		if (word === 'perpendicular') return BIT[(facing + 1) % 4] | BIT[(facing + 3) % 4];
		return 0;
	}

	function makeSim(m) {
		if (m.advanced || !m.layers.length) return null;
		if (m.prelude.realtime_interval || Object.keys(m.prelude).some(k => /^mouse/.test(k))) return null;
		const objs = [...new Set(m.objectMap.values())].filter(o => o.layer !== null);
		const L = m.layers.length;
		const id = new Map(objs.map((o, i) => [o, i + 1]));
		const layerOf = [0, ...objs.map(o => o.layer)];
		const idsOf = name => { const g = m.meaning(name); return g ? { op: g.op, ids: g.objs.map(o => id.get(o)).filter(Boolean), full: g.objs.length } : null; };
		const bgMean = idsOf('background'), plMean = idsOf('player');
		if (!bgMean || !bgMean.ids.length || !plMean || !plMean.ids.length) return null;
		const bg = bgMean.ids[0], bgLayer = layerOf[bg];
		const players = new Set(plMean.ids);

		const early = [], late = [];
		let usesAction = false;
		for (const r of m.rules) {
			if (r.special || r.prefix.some(p => ['rigid', 'random', 'global', 'once'].includes(p))) return null;
			if (r.commands.some(c => ['goto', 'gosub', 'link', 'undo', 'quit'].includes(c[0]))) return null;
			if (r.problems.some(p => !/rule-(stuck|comma|bar|curly|round|dir-after|arrow|late-place)/.test(p.kind))) { r.skipped = true; continue; }
			const variants = compileRule(r);
			if (!variants) return null;
			const into = r.late ? late : early;
			if (r.plus && into.length) into[into.length - 1].push(...variants);
			else into.push(variants);
		}

		function compileRule(r) {
			const dirs = [];
			for (const p of r.prefix) if (['up', 'left', 'down', 'right'].includes(p)) dirs.push(['up', 'left', 'down', 'right'].indexOf(p)); else if (p === 'horizontal') dirs.push(1, 3); else if (p === 'vertical') dirs.push(0, 2); else if (p === 'orthogonal') dirs.push(0, 2, 1, 3);
			const all = [...r.lhs, ...r.rhs].flat(2);
			if (all.some(c => c.dir === 'random' || c.dir === 'randomdir' || /click/.test(c.dir))) return null;
			if (all.some(c => c.dir === 'action')) usesAction = true;
			const directional = r.lhs.some(row => row.length > 1) || all.some(c => ARROWS.includes(c.dir) || /parallel|perpendicular/.test(c.dir));
			const facing = dirs.length ? (directional ? dirs : dirs.slice(0, 1)) : directional ? [0, 2, 1, 3] : [0];
			// lists are spelled out: one copy of the rule for each member
			const slots = [];
			for (let g = 0; g < r.lhs.length; g++) for (let c = 0; c < r.lhs[g].length; c++) for (const x of r.lhs[g][c]) {
				if (x.name === '...' || x.dir === 'no') continue;
				const mean = idsOf(x.name);
				if (!mean) return null;
				if (mean.op === 'or') slots.push({ g, c, x, ids: mean.ids });
			}
			let total = 1;
			for (const s of slots) total *= s.ids.length;
			if (total > 150 || total === 0) return total === 0 ? [] : null;
			const out = [];
			for (const d of facing) for (let k = 0; k < total; k++) {
				let q = k;
				const pick = new Map();
				for (const s of slots) { pick.set(s.x, s.ids[q % s.ids.length]); q = Math.floor(q / s.ids.length); }
				const v = concrete(r, d, pick, slots);
				if (v === null) return null;
				if (v) out.push(v);
			}
			return out;
		}

		function concrete(r, d, pick, slots) {
			const rows = [];
			for (let g = 0; g < r.lhs.length; g++) {
				const cells = [];
				let gap = -1;
				for (let c = 0; c < r.lhs[g].length; c++) {
					const cell = r.lhs[g][c], rcell = r.rhs.length ? r.rhs[g][c] : null;
					if (cell.some(x => x.name === '...')) { if (gap >= 0) return null; gap = cells.length; continue; }
					const need = [], no = [], act = [];
					const used = new Map(); // layer -> what was matched there
					for (const x of cell) {
						const mean = idsOf(x.name);
						if (!mean) return null;
						if (x.dir === 'no') { no.push(...mean.ids); continue; }
						const ids = mean.op === 'or' ? [pick.get(x)] : mean.ids;
						if (ids.length < mean.full && mean.op !== 'or') return false;
						for (const i of ids) {
							const ly = layerOf[i];
							if (used.has(ly)) return false; // two things on one layer: never matches
							const still = x.dir === 'stationary', mask = x.dir && !still ? dirMask(x.dir, d) : 0;
							used.set(ly, { i, mask, still, x });
							need.push([ly, i, mask, still ? 1 : 0]);
						}
					}
					if (rcell) {
						const right = new Set();
						for (const x of rcell) {
							const mean = idsOf(x.name);
							if (!mean) return null;
							if (x.dir === 'no') { for (const i of mean.ids) act.push([3, layerOf[i], i, 0]); continue; }
							let ids = mean.ids;
							if (mean.op === 'or') {
								const key = m.low(x.name);
								const here = slots.find(s => s.g === g && s.c === c && m.low(s.x.name) === key) || slots.find(s => m.low(s.x.name) === key);
								if (!here) return null;
								ids = [pick.get(here.x)];
							}
							for (const i of ids) {
								const ly = layerOf[i], was = used.get(ly);
								right.add(ly);
								let mv = 0; // 0 leave, 1 clear, or 2 + mask set
								if (x.dir === 'stationary') mv = 1;
								else if (x.dir) {
									const mask = dirMask(x.dir, d);
									if (was && was.mask === mask) mv = 0;
									else if (mask & (mask - 1)) { if (!was) return null; mv = 0; }
									else mv = 2 + mask;
								} else if (was && was.mask) mv = 1;
								act.push([1, ly, i, mv]);
							}
						}
						for (const [ly] of used) if (!right.has(ly)) act.push([2, ly, 0, 1]);
					}
					cells.push({ need, no, act });
				}
				rows.push({ cells, gap });
			}
			return { rows, d, rule: r };
		}

		let w = 0, h = 0, n = 0, obj = null, mov = null, start = null;
		const fired = new Set();
		function fits(cell, at) {
			const base = at * L;
			for (const [ly, i, mask, still] of cell.need) {
				if (obj[base + ly] !== i) return false;
				if (mask && !(mov[base + ly] & mask)) return false;
				if (still && mov[base + ly]) return false;
			}
			for (const i of cell.no) if (obj[base + layerOf[i]] === i) return false;
			return true;
		}
		function rowMatches(row, d) {
			const { cells, gap } = row, out = [], len = cells.length;
			for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) {
				if (!fits(cells[0], x + y * w)) continue;
				const try1 = (k, cx, cy, got) => {
					for (; k < len; k++) {
						if (k === gap) {
							for (let e = 0; ; e++) {
								const ex = cx + DX[d] * e, ey = cy + DY[d] * e;
								if (ex < 0 || ey < 0 || ex >= w || ey >= h) return;
								if (fits(cells[k], ex + ey * w)) try2(k + 1, ex + DX[d], ey + DY[d], [...got, ex + ey * w]);
							}
						}
						if (cx < 0 || cy < 0 || cx >= w || cy >= h || !fits(cells[k], cx + cy * w)) return;
						got.push(cx + cy * w); cx += DX[d]; cy += DY[d];
					}
					out.push(got);
				};
				const try2 = (k, cx, cy, got) => {
					for (; k < len; k++) {
						if (cx < 0 || cy < 0 || cx >= w || cy >= h || !fits(cells[k], cx + cy * w)) return;
						got.push(cx + cy * w); cx += DX[d]; cy += DY[d];
					}
					out.push(got);
				};
				try1(1, x + DX[d], y + DY[d], [x + y * w]);
			}
			return out;
		}
		function applyCell(cell, at) {
			const base = at * L;
			let changed = false;
			for (const [what, ly, i, mv] of cell.act) {
				const p = base + ly;
				if (what === 1) {
					if (obj[p] !== i) { obj[p] = i; changed = true; }
					if (mv === 1) { if (mov[p]) { mov[p] = 0; changed = true; } } else if (mv > 1 && mov[p] !== mv - 2) { mov[p] = mv - 2; changed = true; }
				} else if (what === 2) { if (obj[p] || mov[p]) { obj[p] = 0; mov[p] = 0; changed = true; } }
				else if (obj[p] === i) { obj[p] = 0; mov[p] = 0; changed = true; }
			}
			return changed;
		}
		let cmds = null;
		function runGroups(groups) {
			let any = false;
			for (const group of groups) {
				for (let loop = 0; loop < 200; loop++) {
					let changed = false;
					for (const v of group) {
						const found = v.rows.map(r => rowMatches(r, v.d));
						if (found.some(f => !f.length)) continue;
						fired.add(v.rule);
						for (const c of v.rule.commands) cmds.add(c[0]);
						if (!v.rule.rhs.length) continue;
						const spots = found.map(() => 0);
						let count = 0;
						for (; count < 4000; count++) {
							const at = spots.map((s, i) => found[i][s]);
							if (count === 0 || v.rows.every((r, i) => r.cells.every((c, k) => fits(c, at[i][k]))))
								v.rows.forEach((r, i) => r.cells.forEach((c, k) => { if (applyCell(c, at[i][k])) changed = true; }));
							let g = 0;
							while (g < spots.length && ++spots[g] === found[g].length) spots[g++] = 0;
							if (g === spots.length) break;
						}
					}
					if (!changed) break;
					any = true;
				}
			}
			return any;
		}
		function moveAll() {
			let going = true, any = false;
			while (going) {
				going = false;
				for (let p = 0; p < mov.length; p++) {
					const mask = mov[p];
					if (!mask || !obj[p]) continue;
					const d = mask & 1 ? 0 : mask & 4 ? 2 : mask & 2 ? 1 : mask & 8 ? 3 : -1;
					if (d < 0) { mov[p] = 0; continue; }
					const ly = p % L, at = (p - ly) / L, x = at % w + DX[d], y = Math.floor(at / w) + DY[d];
					if (x < 0 || y < 0 || x >= w || y >= h) continue;
					const q = (x + y * w) * L + ly;
					if (obj[q]) continue;
					obj[q] = obj[p]; obj[p] = 0; mov[p] = 0; going = any = true;
				}
			}
			mov.fill(0);
			return any;
		}
		// Has each win condition been met? Returns one true/false per line.
		const wins = m.wins.map(c => ({ line: c.line, kind: c.kind, a: idsOf(c.a), b: c.b ? idsOf(c.b) : null, needsB: !!c.b }));
		const cellHas = (at, s) => { if (!s) return false; const f = i => obj[at * L + layerOf[i]] === i; return s.op === 'and' ? s.ids.every(f) : s.ids.some(f); };
		function winStatus() {
			return wins.map(c => {
				let some = false, all = true;
				for (let at = 0; at < n; at++) {
					if (!cellHas(at, c.a)) continue;
					const on = !c.needsB || cellHas(at, c.b);
					if (on) some = true; else all = false;
				}
				return c.kind === 'all' ? all : c.kind === 'some' ? some : !some;
			});
		}
		const won = () => wins.length > 0 && winStatus().every(Boolean);

		// One key press, with any "again" turns after it.
		function press(d) {
			let win = false, changedAny = false;
			for (let t = 0; t < 60; t++) {
				const before = obj.slice();
				mov.fill(0);
				if (t === 0 && d >= 0) for (let p = 0; p < obj.length; p++) if (players.has(obj[p])) mov[p] = BIT[d];
				cmds = new Set();
				runGroups(early);
				moveAll();
				runGroups(late);
				mov.fill(0);
				if (cmds.has('cancel')) { obj.set(before); return { changed: changedAny, win }; }
				if (cmds.has('restart')) { obj.set(start); return { changed: true, win: false, restart: true }; }
				if (m.prelude.require_player_movement && t === 0 && d >= 0) {
					let moved = false, had = false;
					for (let p = 0; p < obj.length; p++) if (players.has(before[p])) { had = true; if (!players.has(obj[p])) moved = true; }
					if (had && !moved) { obj.set(before); return { changed: false, win }; }
				}
				let changed = false;
				for (let p = 0; p < obj.length; p++) if (obj[p] !== before[p]) { changed = true; break; }
				changedAny = changedAny || changed;
				if (cmds.has('win') || won()) { win = true; break; }
				if (!cmds.has('again') || !changed) break;
			}
			return { changed: changedAny, win };
		}

		function set(width, height, cells) { // cells[at] = list of ids
			w = width; h = height; n = w * h;
			obj = new Uint8Array(n * L); mov = new Uint8Array(n * L);
			let floor = bg;
			for (const c of cells) for (const i of c) if (layerOf[i] === bgLayer) { floor = i; break; }
			cells.forEach((c, at) => { for (const i of c) obj[at * L + layerOf[i]] = i; if (!obj[at * L + bgLayer]) obj[at * L + bgLayer] = floor; });
			if (m.prelude.run_rules_on_level_start) { start = obj.slice(); press(-1); }
			start = obj.slice();
		}
		function setLevel(l) {
			const width = l.rows[0].length;
			set(width, l.rows.length, l.rows.flatMap(row => Array.from({ length: width }, (_, x) => {
				const g = m.glyph(row[x] || row[row.length - 1]);
				return g ? g.objs.map(o => id.get(o)).filter(Boolean) : [];
			})));
		}

		// Can this level be won? Tries every position, nearest first.
		function solve(l, limit, until) {
			if (typeof l === 'function') l(); else setLevel(l);
			if (won()) return { status: 'already', moves: 0 };
			const keys = usesAction && !m.prelude.noaction ? [0, 1, 2, 3, 4] : [0, 1, 2, 3];
			const seen = new Set([String.fromCharCode.apply(null, obj)]);
			let front = [obj.slice()], depth = 0;
			while (front.length) {
				depth++;
				const next = [];
				for (const pos of front) {
					for (const d of keys) {
						obj.set(pos);
						const r = press(d);
						if (r.win) return { status: 'won', moves: depth, positions: seen.size };
						if (!r.changed) continue;
						const key = String.fromCharCode.apply(null, obj);
						if (seen.has(key)) continue;
						seen.add(key);
						if (seen.size > limit || (seen.size & 63) === 0 && Date.now() > until) return { status: 'unknown', positions: seen.size };
						next.push(obj.slice());
					}
				}
				front = next;
			}
			return { status: 'impossible', positions: seen.size };
		}

		// The same pieces in a big empty room: inner walls gone, floor all round. If the
		// game can be won here, the rules work, and a level that can't be won is a
		// matter of how it is drawn.
		function openRoom(l, wall) {
			const cells = l.rows.map(row => [...row].map(ch => { const g = m.glyph(ch); return g ? g.objs.map(o => id.get(o)).filter(Boolean) : []; }));
			const wid = wall && id.get(wall);
			let inner = cells.map(row => row.map(c => c.filter(i => i !== wid)));
			const bare = c => c.every(i => layerOf[i] === bgLayer);
			while (inner.length && inner[0].every(bare)) inner.shift();
			while (inner.length && inner[inner.length - 1].every(bare)) inner.pop();
			if (!inner.length) return () => setLevel(l);
			const width = Math.max(...inner.map(r => r.length)) + 4, height = inner.length + 4;
			const out = [];
			for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
				const edge = x === 0 || y === 0 || x === width - 1 || y === height - 1;
				out.push(edge ? (wid ? [wid] : []) : ((inner[y - 2] || [])[x - 2] || []));
			}
			return () => set(width, height, out);
		}

		// What happens when the player walks right into `thing` with open floor behind it?
		function walkInto(thing, dir = 3) {
			const t = id.get(thing), p = plMean.ids[0];
			if (!t || !p) return null;
			const W = 7, at = { 3: [2 + 7 * 3, 3 + 7 * 3], 1: [4 + 7 * 3, 3 + 7 * 3], 0: [3 + 7 * 4, 3 + 7 * 3], 2: [3 + 7 * 2, 3 + 7 * 3] }[dir];
			const cells = Array.from({ length: W * W }, () => []);
			cells[at[0]] = [p]; cells[at[1]] = [t];
			set(W, W, cells);
			const find = i => { const out = []; for (let a = 0; a < n; a++) if (obj[a * L + layerOf[i]] === i) out.push(a); return out; };
			fired.clear();
			press(dir);
			const pl = find(p), th = find(t);
			return { player: pl.length ? pl[0] - at[0] : null, thing: th.length ? th[0] - at[1] : null, step: at[1] - at[0], fired: [...fired], players: pl.length, things: th.length };
		}
		// Puts things in a row from the player rightwards and presses right. A second
		// copy of each stands in the far corner, for rules that need another one.
		// Returns where the first of each is afterwards, counted in squares.
		function scene(things, spare) {
			const p = plMean.ids[0], cells = Array.from({ length: 81 }, () => []);
			cells[9 * 4 + 1] = [p];
			things.forEach((t, i) => { if (t) cells[9 * 4 + 2 + i] = [id.get(t)]; });
			if (spare) things.forEach((t, i) => { if (t) cells[9 * 7 + 1 + 2 * i] = [id.get(t)]; });
			set(9, 9, cells);
			fired.clear();
			press(3);
			const row = i => { for (let x = 0; x < 9; x++) if (obj[(9 * 4 + x) * L + layerOf[i]] === i) return x - 1; return null; };
			let alive = false;
			for (let q = 0; q < obj.length; q++) if (players.has(obj[q])) alive = true;
			return { alive, player: row(p), things: things.map(t => t ? row(id.get(t)) : null), fired: new Set(fired) };
		}
		function walkAlone(dir = 3) {
			const p = plMean.ids[0];
			const cells = Array.from({ length: 49 }, () => []);
			cells[24] = [p];
			set(7, 7, cells);
			press(dir);
			for (let a = 0; a < n; a++) if (obj[a * L + layerOf[p]] === p) return a - 24;
			return null;
		}
		return { setLevel, set, press, solve, openRoom, won, winStatus, walkInto, walkAlone, scene, id, layerOf, cells: () => obj, L, objs, size: () => [w, h], fired };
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
	const rules2 = m => m.rules.filter(r => !r.special && r.lhs.length);
	const isPlayerName = (m, name) => { const g = m.meaning(name); return !!g && g.op !== 'and' && g.objs.every(o => m.players.has(o)); };
	const sameObjs = (m, a, b) => { const x = m.meaning(a), y = m.meaning(b); return !!x && !!y && x.objs.length === y.objs.length && x.objs.every(o => y.objs.includes(o)); };

	function silentFindings(m, book) {
		const { add, quote } = book;
		const S = (...a) => add('silent', ...a);
		const raw = n => m.raw[n - 1];
		const rules = m.rules.filter(r => !r.special && r.lhs.length);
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
					else if (a === away && b === away && c === toward) say('arrow-wrong', 0.9, 'The arrows don\'t agree', 'Here ' + p + ' walks away from ' + x + ' (' + a + ') while ' + x + ' goes the other way (' + c + '). To push, use ' + toward + ' everywhere. To pull, use ' + away + ' everywhere.', setBoth(toward, toward, toward));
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
				} else if (rp && rx && !P.dir && (rx.dir === toward || rp.dir === toward) && !r.late && !r.prefix.some(q => q !== 'late') && !X.dir) {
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
					say('player-gone', becomes && !enemy ? 0.6 : deadly ? 0.35 : enemy ? 0.9 : 0.94, 'The player disappears', x.name + ' is on the left side of this rule but not on the right. Whatever isn\'t on the right side is removed, so ' + (enemy ? 'the player vanishes as soon as it meets ' + enemy.name : 'the player vanishes as soon as this rule happens') + '. Write ' + x.name + ' on the right side as well.', r.rhs[g] && r.rhs[g][c] ? edited(r, k => { k.rhs[g][c].unshift({ dir: x.dir, name: x.name }); }) : {}).check = { gone: enemy && m.meaning(enemy.name) ? m.meaning(enemy.name).objs[0] : true };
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
				if (w && P.dir && rp && !rp.dir && r.lhs.length === 1 && r.lhs[0].length === 2 && !x.dir && flatR.every(y => !y.dir) && !flatL.some(y => y.dir === 'no')) say('goal-blocked', 0.93, 'This rule keeps the player off the ' + x.name, 'It takes the arrow away from ' + P.name + ' next to ' + x.name + ', so the player stops there and can never step on it. But that is how you win: ' + quote(w.line) + '. Is ' + x.name + ' the thing you meant here? If not, change it to the thing that should stop the player.');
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
				if (gone.length === 1 && come.length === 1) out.push({ from: gone[0].name, to: come[0].name, no: (r.lhs[g][c] || []).filter(x => x.dir === 'no').map(x => m.low(x.name)) });
			}));
			return out;
		};
		const info = rules.map(r => ({ r, ch: change(r) }));
		const cond = r => r.lhs.flat(2).filter(x => x.dir === 'action' || x.dir === '>' || x.dir === '<').map(x => x.dir + m.low(x.name)).sort().join();
		for (let i = 0; i < info.length; i++) for (let j = i + 1; j < info.length; j++) {
			const a = info[i], b = info[j];
			if (a.r.late !== b.r.late) continue;
			for (const x of a.ch) for (const y of b.ch) if (sameObjs(m, x.from, y.to) && sameObjs(m, x.to, y.from) && cond(a.r) === cond(b.r) && !y.no.length) {
				// is there anything in the second rule that the first one's result doesn't have?
				const extraB = b.r.lhs.flat(2).filter(z => !['no', '...'].includes(z.dir) && !sameObjs(m, z.name, y.from) && !a.r.rhs.flat(2).some(q => sameObjs(m, q.name, z.name)));
				if (extraB.length) continue;
				const all = [...a.r.lhs, ...a.r.rhs].flat(2).filter(q => q.dir !== 'no');
				if (b.r.lhs.flat(2).some(z => z.dir === 'no' && all.some(q => sameObjs(m, q.name, z.name)))) continue;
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
			S('wall-layer', lineOf(wall), m.wall || !m.layers[player.layer].objs.some(o => WALLISH.test(o.key)) ? 0.94 : 0.4, 'The player can walk through ' + wall.name, 'Things only bump into each other when they are on the same line of COLLISIONLAYERS. ' + wall.name + ' is on this line, and ' + player.name + ' is on line ' + target.line + ', so ' + player.name + ' walks straight through. Put them on the same line: ' + (raw(target.line).trim().replace(/[\s,]*$/, '') + ', ' + wall.name) + '.', Object.assign({ fixLine: target.line, related: [{ line: target.line, text: player.name + ' is here' }], check: { walk: wall } }, joinLayer(wall, target)));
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
			if (winSection && !byRule && m.maps.length && !m.levels.some(l => l.kind === 'goto')) S('no-win', winSection, empty ? 0.3 : 0.45, 'There is no way to win', 'WINCONDITIONS is empty, so a level never ends. Add a line such as  All Target on Crate , Some Player on Exit , or  No Coin .');
			return;
		}
		const present = o => m.drawnAnywhere.has(o) || m.madeByRules.has(o);
		const mentioned = new Set([...m.wins.flatMap(w => [w.a, w.b]), ...m.rules.filter(r => !r.special).flatMap(r => [...r.lhs, ...r.rhs].flat(2).map(x => x.name))].filter(Boolean).flatMap(n => (m.meaning(n) || { objs: [] }).objs));
		const idleGoal = m.maps.length && [...m.objectMap.values()].find(o => !mentioned.has(o) && /target|goal|exit|flag|portal|finish|stairs|home|house|basket|trophy|treasure|nest/.test(o.key) && m.maps.filter(l => l.rows.length > 1).every(l => l.has.has(o)));
		if (idleGoal && !byRule) {
			const w = m.wins.find(q => !q.b && q.kind !== 'no' && isPlayerName(m, q.a)) || m.wins.find(q => q.b) || m.wins[0];
			const odd = [w.b, w.a].find(n => n && !isPlayerName(m, n) && !m.meaning(n).objs.some(o => m.moved.has(o))) || w.b;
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
				if (w.kind === 'all') S('win-short', w.line, 0.75, 'All ' + w.a + ' ... where?', text + ' doesn\'t say what every ' + w.a + ' has to be on, so it is always true. ' + (A.every(o => m.removed.has(o)) ? 'Your rules take ' + w.a + ' away, so you probably want:  No ' + w.a : 'Write something like  All ' + w.a + ' on ' + (m.objects.find(o => goalish(m, o)) || { name: 'Target' }).name + '.'), A.every(o => m.removed.has(o)) ? { after: raw(w.line).replace(/\S.*$/, 'No ' + w.a) } : {});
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
					S('win-wrong-thing', w.line, 0.95, 'The player can\'t be on every ' + w.a, text + ' means the player has to stand on every ' + w.a + ' at once, and there are more of them than players. ' + (gone ? 'Your rules take ' + w.a + ' away, so you probably want:  No ' + w.a : mover ? 'Did you mean ' + mover.name + ' instead of ' + w.b + '?' : 'Say what else has to be there.'), { after: gone ? raw(w.line).replace(/\S.*$/, 'No ' + w.a) : mover ? swapWord(raw(w.line), w.b, mover.name) : raw(w.line) });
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

	// ---------------------------------------------- trying it out

	// Plays the levels as they are, then with each suggested correction. A
	// correction that turns an unwinnable level into a winnable one is very likely
	// the real mistake.
	function tryOut(m, book, options) {
		const until = Date.now() + (options.budget || 600);
		const sim = makeSim(m);
		if (!sim) return;
		m.sim = sim;
		checkByPlaying(m, book, sim);
		const maps = m.maps.filter(l => l.rows.length > 1).slice(0, 3);
		if (!maps.length) return;
		const run = (s, levels) => levels.map(l => s.solve(l, 6000, Math.min(until, Date.now() + 120)));
		let now;
		try { now = run(sim, maps); } catch (e) { return; }
		m.results = now;
		behaviourFindings(m, book, sim, now, maps);
		const bad = r => r.status === 'impossible' || r.status === 'already' || r.status === 'won' && r.moves === 0;
		const winnable = now.some(r => r.status === 'won' && r.moves > 0);
		// A level can be impossible because of how it is drawn. The rules are only
		// suspect when no level can be won, and an empty room with the same pieces
		// can't be won either.
		let sound = winnable;
		if (!sound && now.every(r => r.status === 'impossible'))
			sound = maps.some(l => ['won', 'unknown'].includes(sim.solve(sim.openRoom(l, m.wall), 5000, Math.min(until, Date.now() + 120)).status));
		const broken = !sound && now.every(bad);
		m.sound = sound;
		const judge = lines => {
			const q = readGame(lines.join('\n'));
			nameThings(q);
			if (q.unknown.length || q.problems.some(p => p.kind !== 'level-space')) return null;
			const s = makeSim(q);
			if (!s) return null;
			const levels = q.maps.filter(l => l.rows.length > 1).slice(0, 3);
			return run(s, levels);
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
			if (note.family !== 'silent' || Date.now() > until) continue;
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
		if (!m.rules.length || /\(\s*write your (own )?rule/i.test(m.raw.join('\n'))) return; // not finished yet
		if (sound && now.some(r => r.status === 'impossible')) stuckLevels(m, book, now, maps);
		// An open room lets the player walk round a pit, so it says little about a
		// rule that was meant to fill it.
		if (sound && now.every(r => r.status === 'impossible') && !book.notes.some(n => n.confidence >= 0.6) && Date.now() < until) repairs(m, book, judge, improves, until, ['thing-left', 'next-to']);
		if (!broken || Date.now() > until) return;
		if (book.notes.some(n => n.confidence >= 0.8)) return;
		repairs(m, book, judge, improves, until);
	}

	// Some findings say what ought to go wrong. Set up a few squares, press a key,
	// and drop the ones where it doesn't.
	function checkByPlaying(m, book, sim) {
		for (const n of book.notes) {
			const c = n.check;
			if (!c) continue;
			try {
				if (c.walk) { if (sim.scene([c.walk]).player !== 1) n.confidence *= 0.3; }
				else if (c.push) { const r = sim.scene([c.push, c.wall]); if (r.things[0] !== 2) n.confidence *= 0.3; }
				else if (c.gone) {
					if (!m.rules.some(r => r.line === n.line)) continue;
					const r = sim.scene([c.gone === true ? null : c.gone], true);
					if (r.alive) n.confidence *= r.fired.size && [...r.fired].some(q => q.line === n.line) ? 0.35 : r.fired.size && r.player !== 0 ? 0.7 : 0.95;
					else n.confidence = Math.max(n.confidence, 0.92);
				} else if (c.late) { const r = sim.scene([c.late], true); if ([...r.fired].some(q => q.line === n.line)) n.confidence *= 0.3; }
			} catch (e) { /* no evidence either way */ }
		}
	}

	// Small changes that would make every level winnable, when nothing better was found.
	function repairs(m, book, judge, improves, until, only) {
		const raw = n => m.raw[n - 1];
		const tries = [];
		const lineTry = (kind, line, conf, after, title, text) => { if (after !== raw(line)) tries.push({ kind, line, conf, after, title, text }); };
		const rules = m.rules.filter(r => !r.special && r.lhs.length);
		const indent = r => raw(r.line).match(/^\s*/)[0];
		for (const w of m.wins) {
			if (w.b) lineTry('win-reversed', w.line, 0.8, raw(w.line).replace(/^(\s*\S+\s+)(\S+)(\s+on\s+)(\S+)/i, '$1$4$3$2'), 'The win condition may be the wrong way round', a => book.quote(w.line) + ' can never come true in your levels. Turned round, ' + '"' + a.trim() + '", it can.');
			const things = [...m.drawnAnywhere].filter(o => !m.floor.has(o));
			for (const o of things) for (const n of [w.a, w.b].filter(Boolean)) if (!m.meaning(n).objs.includes(o) && o !== m.wall)
				lineTry('win-wrong-thing', w.line, 0.72, swapWord(raw(w.line), n, o.name), 'The win condition may name the wrong thing', () => 'With ' + book.quote(w.line) + ' the levels can\'t be won. With ' + o.name + ' in place of ' + n + ' they can.');
		}
		for (const r of rules) {
			for (const side of ['lhs', 'rhs']) r[side].forEach((row, g) => row.forEach((cell, c) => cell.forEach((x, k) => {
				if (x.name === '...' || x.dir === 'no') return;
				for (const d of ['>', '<', '']) if (d !== x.dir && !r.late) {
					const q = copyRule(r); q[side][g][c][k].dir = d;
					lineTry('arrow-wrong', r.line, 0.75, indent(r) + ruleText(q), 'Check the arrow on ' + x.name, a => 'As it is, ' + (m.maps.length > 1 ? 'a level' : 'the level') + ' can\'t be won. With ' + (d ? '"' + d + ' ' + x.name + '"' : 'no arrow on ' + x.name) + ' on the ' + (side === 'lhs' ? 'left' : 'right') + ' side it can:  ' + a.trim());
				}
			})));
			const q = copyRule(r);
			if (r.late) q.prefix = q.prefix.filter(p => p !== 'late'); else q.prefix.unshift('late');
			if (!(q.prefix.includes('late') && [...q.lhs, ...q.rhs].flat(2).some(x => x.dir && x.dir !== 'no')))
				lineTry(r.late ? 'late-extra' : 'late-missing', r.line, 0.75, indent(r) + ruleText(q), r.late ? 'This rule may not want "late"' : 'This rule needs the word "late"', () => r.late ? 'A late rule runs after everything has moved. Without the word "late" the levels can be won.' : 'Rules normally run before things move. With "late" in front, this one runs after, and the levels can be won.');
			if (r.rhs.length && r.lhs.length === r.rhs.length) r.rhs.forEach((row, g) => row.forEach((cell, c) => cell.forEach((x, k) => {
				if (!r.lhs[g] || !r.lhs[g][c] || isPlayerName(m, x.name) || !r.lhs[g][c].some(y => m.low(y.name) === m.low(x.name))) return;
				const g0 = m.meaning(x.name);
				if (only && (!r.late || !g0 || m.wins.some(w => [w.a, w.b].some(n => n && (m.meaning(n) || { objs: [] }).objs.some(o => g0.objs.includes(o)))))) return;
				const q = copyRule(r); q.rhs[g][c].splice(k, 1);
				lineTry('thing-left', r.line, 0.74, indent(r) + ruleText(q), x.name + ' is still there after this rule', a => 'Whatever is on the right side stays, so ' + x.name + ' is left where it was, and the levels can\'t be won. If it should be gone, take it out of the right side:  ' + a.trim());
			})));
			if (r.late && r.lhs.length === 1 && r.lhs[0].length === 2 && (!r.rhs.length || r.rhs[0] && r.rhs[0].length === 2)) {
				const q = copyRule(r); q.lhs[0] = [q.lhs[0].flat()]; if (q.rhs.length) q.rhs[0] = [q.rhs[0].flat()];
				lineTry('next-to', r.line, 0.78, indent(r) + ruleText(q), 'This happens next door, not on the same square', a => 'The | means "the square next door". For two things on the same square, write both names with no | between them:  ' + a.trim());
			}
			const p = copyRule(r);
			if (r.prefix.some(x => x !== 'late')) { p.prefix = p.prefix.filter(x => x === 'late'); lineTry('one-direction', r.line, 0.72, indent(r) + ruleText(p), 'This rule only works in one direction', () => 'The word "' + r.prefix.filter(x => x !== 'late').join(' ') + '" at the start limits the rule. Without it the levels can be won.'); }
		}
		for (let i = 0; i + 1 < rules.length; i++) {
			const a = rules[i], b = rules[i + 1];
			if (a.late !== b.late) continue;
			tries.push({ kind: 'rule-order', line: b.line, conf: 0.78, title: 'These two rules may be in the wrong order', text: () => 'Rules run from top to bottom. If this rule comes before the one on line ' + a.line + ', the levels can be won. Swap the two lines.', related: [{ line: a.line, text: 'the other rule' }], edit: lines => { const out = lines.slice(); [out[a.line - 1], out[b.line - 1]] = [out[b.line - 1], out[a.line - 1]]; return out; } });
		}
		const found = [];
		for (const t of tries) {
			if (only && !only.includes(t.kind)) continue;
			if (Date.now() > until) break;
			let lines;
			if (t.edit) lines = t.edit(m.raw); else { lines = m.raw.slice(); lines.splice(t.line - 1, 1, ...t.after.split('\n')); }
			let after = null;
			try { after = judge(lines); } catch (e) { continue; }
			if (improves(after)) found.push(t);
		}
		found.sort((a, b) => b.conf - a.conf);
		const kinds = new Set(found.map(t => t.line));
		for (const t of found.slice(0, 3)) book.add('silent', t.kind, t.line, t.conf * (kinds.size > 2 ? 0.65 : kinds.size > 1 ? 0.85 : 1), t.title, t.text(t.after || ''), Object.assign({ related: t.related, edit: t.edit }, t.after ? { after: t.after } : {}));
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

	// What really happens, seen by playing.
	function behaviourFindings(m, book, sim, now, maps) {
		const S = (...a) => book.add('silent', ...a);
		const has = kinds => book.notes.some(n => kinds.includes(n.kind) && n.confidence >= 0.5);
		const alone = sim.walkAlone(3);
		if (alone === null && !has(['player-gone'])) {
			const r = [...sim.fired][0];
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
		const errors = compiled.errors || [], warnings = compiled.warnings || [];
		if (!source.trim()) return [{ line: 1, kind: 'empty', title: 'There is no game yet', text: 'The page is empty. Open one of the example games, or paste your game in.', confidence: 0.6 }];
		const m = readGame(source);
		nameThings(m);
		const book = makeNotebook(m, compiled);
		const complained = errors.length > 0;
		const { notes } = book;

		if (complained || warnings.length) { try { errorFindings(m, book, compiled); } catch (e) { if (options.debug) throw e; } }
		else levelFindings(m, book, () => { });
		if (m.advanced) for (const n of notes) n.confidence *= 0.7;
		m.mouse = Object.keys(m.prelude).some(k => /^mouse_/.test(k)); // not played by walking about
		if (!m.advanced && !m.mouse) {
			studyGame(m);
			try { silentFindings(m, book); } catch (e) { if (options.debug) throw e; }
			const surest = Math.max(0, ...notes.filter(n => n.family === 'error').map(n => n.confidence));
			if (!complained || surest < 0.5) { try { tryOut(m, book, options); } catch (e) { if (options.debug) throw e; } }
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
			n.confidence *= size > 40 ? 0.5 : size > 22 ? 0.65 : size > 14 ? 0.9 : 1;
		}
		const inRule = notes.some(n => n.family === 'silent' && n.confidence >= 0.8 && /^(thing-gone|wrong-object|no-arrow-right|arrow-wrong|rule-nothing|swapped)$/.test(n.kind));
		if (inRule) for (const n of notes) if (/^Neither /.test(n.title)) n.confidence *= 0.85;
		const solid = notes.filter(n => n.family === 'error' && n.confidence >= 0.5);
		if (complained && !solid.length) translate(m, compiled, book);
		// While the game doesn't even start, what it does wrong can wait.
		if (complained) for (const n of notes) if (n.family === 'silent') n.confidence *= solid.length ? 0.45 : 0.75;

		notes.sort((a, b) => b.confidence - a.confidence || (a.line || 0) - (b.line || 0));
		const seen = new Set(), out = [];
		for (const n of notes) {
			const key = n.kind + ':' + n.line;
			if (seen.has(key)) continue;
			seen.add(key);
			const e = { line: n.line, kind: n.kind, title: n.title, text: n.text.replace(/\s+$/, ''), confidence: Math.round(n.confidence * 100) / 100 };
			if (n.fix && n.fix.after !== n.fix.before) e.fix = n.fix;
			if (n.related && n.related.length) e.related = n.related;
			out.push(e);
			if (out.length === 6) break;
		}
		return out;
	}

	return { explain, readGame, nameThings, makeSim };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = LiveExplain;
