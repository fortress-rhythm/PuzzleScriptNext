// Turns the engine's compiled state into the binary the runtime reads.
// Layout is documented in runtime/format.h. Everything is little-endian u32
// except the string pool and the sound data, which are bytes at the end.
'use strict';

const { usesMouse } = require('./mouse.js');
const META = ['noundo', 'norestart', 'again', 'realtime', 'repeat', 'flick', 'zoom', 'smooth', 'smoothBound', 'smoothSpeed', 'smoothFlick',
	'runOnStart', 'requireMove', 'noaction', 'norepeatAction', 'throttle', 'localRadius', 'allowUndoLevel', 'levelSelect', 'levelSelectLock',
	'unlockAhead', 'unlockRollover', 'continueIsSelect', 'skipTitle', 'pause', 'tween', 'animate', 'align', 'statusLine', 'minCell', 'mouse',
	'easing', 'snap', 'twiddle', 'mouseLeft', 'mouseRight', 'mouseDrag', 'mouseRdrag', 'mouseUp', 'mouseRup'];
const M = Object.fromEntries(META.map((k, i) => [k, i]));
const EVENTS = ['titlescreen', 'startgame', 'cancel', 'endgame', 'startlevel', 'undo', 'restart', 'endlevel', 'showmessage', 'closemessage'];
for (let i = 0; i <= 100; i++) EVENTS.push('sfx' + i);
const CMD = { cancel: 1, restart: 2, win: 3, again: 4, undo: 5, checkpoint: 6, quit: 7, link: 8, nosave: 9, message: 10, goto: 11, status: 12, gosub: 13, sfx: 14, twiddle: 15, other: 16 };
const EASE = ['linear', 'easeinquad', 'easeoutquad', 'easeinoutquad', 'easeincubic', 'easeoutcubic', 'easeinoutcubic', 'easeinquart', 'easeoutquart', 'easeinoutquart', 'easeinquint', 'easeoutquint', 'easeinoutquint'];
const NONE = 0xffffffff;

class Unsupported extends Error {}

class Blob32 {
	constructor() { this.w = []; this.seen = new Map(); this.str = []; this.strAt = new Map(); this.strLen = 1; this.str.push(Buffer.from([0])); }
	reserve(n) { const o = this.w.length; for (let i = 0; i < n; i++) this.w.push(0); return o; }
	put(a) { const o = this.w.length; for (const x of a) this.w.push(x >>> 0); return o; }
	// identical arrays are stored once
	intern(a) { const k = a.map(x => x >>> 0).join(); let o = this.seen.get(k); if (o === undefined) { o = this.put(a); this.seen.set(k, o); } return o; }
	// Every string is padded to 7 bytes, so that a finished file can have a word
	// replaced in place by a pointer to a new one (see ps_str in runtime/engine.h).
	string(s, own) { let o = own ? undefined : this.strAt.get(s); if (o === undefined) { o = this.strLen; const b0 = Buffer.from(s + '\0', 'utf8'); const b = Buffer.alloc(Math.max(7, b0.length)); b0.copy(b); this.str.push(b); this.strLen += b.length; this.strAt.set(s, o); } return o; }
}

function metaValues(m) {
	const v = new Array(META.length).fill(NONE), flag = (k, n) => { if (m[n] !== undefined) v[M[k]] = 1; }, truthy = (k, n) => { if (m[n]) v[M[k]] = 1; };
	const ms = x => Math.max(0, Math.round(parseFloat(x) * 1000)) || 0, dims = (w, h) => w & 0xffff && h & 0xffff ? ((w & 0xffff) << 16 | (h & 0xffff)) >>> 0 : NONE;
	flag('noundo', 'noundo'); flag('norestart', 'norestart'); flag('runOnStart', 'run_rules_on_level_start'); flag('requireMove', 'require_player_movement');
	flag('noaction', 'noaction'); flag('norepeatAction', 'norepeat_action'); flag('throttle', 'throttle_movement');
	truthy('allowUndoLevel', 'allow_undo_level'); truthy('levelSelect', 'level_select'); truthy('levelSelectLock', 'level_select_lock');
	truthy('continueIsSelect', 'continue_is_level_select'); truthy('skipTitle', 'skip_title_screen'); truthy('pause', 'enable_pause'); truthy('statusLine', 'status_line');
	if (m.again_interval) v[M.again] = ms(m.again_interval);
	if (m.realtime_interval) v[M.realtime] = ms(m.realtime_interval);
	if (m.key_repeat_interval) v[M.repeat] = ms(m.key_repeat_interval);
	if (m.tween_length) v[M.tween] = ms(m.tween_length);
	if (m.animate_interval) v[M.animate] = ms(m.animate_interval);
	if (m.flickscreen) v[M.flick] = dims(...m.flickscreen);
	if (m.zoomscreen) v[M.zoom] = dims(...m.zoomscreen);
	if (m.smoothscreen) {
		const s = m.smoothscreen;
		v[M.smooth] = dims(s.screenSize.width, s.screenSize.height); v[M.smoothBound] = dims(s.boundarySize.width, s.boundarySize.height);
		v[M.smoothSpeed] = Math.round(s.cameraSpeed * 2 ** 30); v[M.smoothFlick] = s.flick ? 1 : 0;
	}
	if (m.local_radius !== undefined) { const r = parseInt(m.local_radius); if (!isNaN(r)) v[M.localRadius] = r; }
	if (m.level_select_unlocked_ahead !== undefined) v[M.unlockAhead] = parseInt(m.level_select_unlocked_ahead) || 0;
	if (m.level_select_unlocked_rollover !== undefined) v[M.unlockRollover] = parseInt(m.level_select_unlocked_rollover) || 0;
	v[M.align] = m.message_text_align == 'left' ? 1 : m.message_text_align == 'right' ? 2 : 0;
	if (m.min_cell_size !== undefined) v[M.minCell] = parseInt(m.min_cell_size) || 0;
	if (usesMouse(m)) v[M.mouse] = 1;
	v[M.easing] = Math.max(0, EASE.indexOf(m.tween_easing));
	if (m.tween_snap) v[M.snap] = m.tween_snap;
	if (m.runtime_metadata_twiddling !== undefined) v[M.twiddle] = 1;
	return v;
}
// which slots a twiddle command can change
const TWIDDLE = { key_repeat_interval: ['repeat'], realtime_interval: ['realtime'], again_interval: ['again'], flickscreen: ['flick'], zoomscreen: ['zoom'],
	smoothscreen: ['smooth', 'smoothBound', 'smoothSpeed', 'smoothFlick'], noundo: ['noundo'], norestart: ['norestart'], message_text_align: ['align'],
	background_color: [], text_color: [], color_palette: [] };

const mix = (h, x) => { h = Math.imul(h ^ x, 16777619); return h ^ h >>> 15; }; // same as mix() in engine.c

function emit(ctx, state, art, words, opt = {}) {
	if (state.STRIDE_OBJ + state.STRIDE_MOV > 64) throw new Unsupported('too many objects or layers');
	if (state.rigidGroupIndex_to_GroupIndex.length > 255) throw new Unsupported('more than 255 rigid rule groups');
	for (const l of state.levels) if (l.objects && l.width * l.height > 65535) throw new Unsupported('level of more than 65535 cells');
	const B = new Blob32(), warn = [];
	const SO = state.STRIDE_OBJ, SM = state.STRIDE_MOV, NL = state.collisionLayers.length;
	const vec = (b, n) => { const a = []; for (let i = 0; i < n; i++) a.push((b && b.data[i]) >>> 0); return a; };
	const defaults = metaValues(state.default_metadata), md0 = state.default_metadata, clicks = md0.mouse_clicks;
	if (defaults[M.mouse] == 1) {
		const put = (slot, key, id, other) => { if (key in md0 && id != null) defaults[M[slot]] = id; else if (other) defaults[M[slot]] = other; };
		put('mouseLeft', 'mouse_left', state.lmbID, clicks && 0xfffffffe); put('mouseRight', 'mouse_right', state.rmbID, clicks && 0xfffffffd);
		put('mouseDrag', 'mouse_drag', state.dragID); put('mouseRdrag', 'mouse_rdrag', state.rdragID); put('mouseUp', 'mouse_up', state.lmbupID); put('mouseRup', 'mouse_rup', state.rmbupID);
		if (opt.keysPlay) defaults[M.mouse] = 0;
	}
	const events = [...EVENTS, ...new Set([...state.rules, ...state.lateRules].flat().flatMap(r => r.commands.map(c => c[0])).filter(c => /^sfx\d+$/.test(c) && !EVENTS.includes(c)))];
	const sounds = [], soundId = s => { const k = String(s); let i = sounds.indexOf(k); if (i < 0) i = sounds.push(k) - 1; return i; };
	ctx.__ww = null; const wordwrap = ctx.run('wordwrap'), centerText = ctx.run('centerText');
	const wrap = (s, n, nl) => (wordwrap(s, n, nl) || []).map(x => x == null ? '' : x); // an empty line comes back as null
	const W = words || {}, texts = [], seen = new Map(), counts = {};
	// Every word the player can read goes through here. It gets a name ("message 3")
	// under which the game's words file can replace it.
	const word = (kind, s, fit) => {
		s = String(s == null ? '' : s); const key = kind + '\0' + s; if (seen.has(key)) return seen.get(key);
		const one = /^[a-z]+$/.test(kind), id = one ? kind : kind.trim() + ' ' + (counts[kind] = (counts[kind] || 0) + 1);
		const at = B.string(fit(W[id] !== undefined ? W[id].replace(/\\n/g, '\n') : s), true); seen.set(key, at);
		texts.push({ id, text: s, at }); return at;
	};
	const message = s => !s ? 0 : word('message ', s, t => wrap(t, 34, true).join('\n')); // the runtime pages what does not fit

	const H = B.reserve(64); // header, filled at the end
	const h = i => v => { B.w[H + i] = v >>> 0; };

	// --- rules ---
	const isEll = c => Array.isArray(c) || !c.objectsPresent;
	const bitsOf = (a, base) => { const r = []; a.forEach((w, i) => { for (let b = 0; b < 32; b++) if (w >>> b & 1) r.push((base + i) * 32 + b); }); return r; };

	function replacement(q, rigid) {
		if (!q) return 0;
		const words = [], oc = vec(q.objectsClear, SO), os = vec(q.objectsSet, SO), mc = vec(q.movementsClear, SM), ms = vec(q.movementsSet, SM), ml = vec(q.movementsLayerMask, SM);
		const ents = bitsOf(vec(q.randomEntityMask, SO), 0), dirs = [];
		for (let l = 0; l < NL; l++) if (q.randomDirMask.get(8 * l)) dirs.push(l);
		for (let i = 0; i < SO; i++) if (oc[i] | os[i]) words.push(i, oc[i], os[i]);
		for (let i = 0; i < SM; i++) if (mc[i] | ml[i] | ms[i]) words.push(SO + i, mc[i] | ml[i], ms[i]);
		return B.intern([words.length / 3, ents.length, dirs.length, rigid ? 1 : 0, ...words, ...ents, ...dirs, ...(rigid ? ml : [])]);
	}
	function cell(p, rigid) {
		const terms = [], anys = [];
		const op = vec(p.objectsPresent, SO), om = vec(p.objectsMissing, SO), mp = vec(p.movementsPresent, SM), mm = vec(p.movementsMissing, SM);
		// movements first: they are the rarest, so a miss is found soonest
		for (let i = 0; i < SM; i++) if (mp[i] | mm[i]) terms.push(SO + i, mp[i] | mm[i], mp[i] & mm[i] ? NONE : mp[i]);
		for (let i = 0; i < SO; i++) if (op[i] | om[i]) terms.push(i, op[i] | om[i], op[i]);
		// a word that is asked to be both present and missing can never match
		for (let i = 0; i < SO; i++) if (op[i] & om[i]) terms.unshift(0, 0, 1);
		for (let i = 0; i < SM; i++) if (mp[i] & mm[i]) terms.unshift(0, 0, 1);
		for (const a of p.anyObjectsPresent) { const s = []; vec(a, SO).forEach((w, i) => { if (w) s.push(i, w); }); anys.push(s.length / 2, ...s); }
		return B.intern([terms.length / 3 | p.anyObjectsPresent.length << 8, replacement(p.replacement, rigid), ...terms, ...anys]);
	}
	function row(cells, rigid, ell) {
		const pats = [], gaps = [];
		for (const c of cells) if (isEll(c)) gaps.push(pats.length); else pats.push(c);
		if (gaps.length != ell) throw new Unsupported('ellipsis count');
		// boards that must be occupied: [offset or NONE for "somewhere", n, boards...]
		const and = [], exist = [];
		pats.forEach((p, j) => {
			const fixed = j < (gaps.length ? gaps[0] : Infinity), one = [...bitsOf(vec(p.movementsPresent, SM), SO), ...bitsOf(vec(p.objectsPresent, SO), 0)];
			for (const b of one) (fixed ? and : exist).push([fixed ? j : NONE, 1, b]);
			for (const a of p.anyObjectsPresent) { const bs = bitsOf(vec(a, SO), 0); (fixed && bs.length <= 8 ? and : exist).push([fixed && bs.length <= 8 ? j : NONE, bs.length, ...bs]); }
		});
		and.sort((a, b) => (a[1] - b[1]) || (b[2] >= SO * 32) - (a[2] >= SO * 32));
		const filter = B.intern([and.length + exist.length, ...[...exist, ...and].flat()]);
		return B.intern([pats.length | gaps.length << 8 | (gaps[0] || 0) << 16 | (gaps[1] || 0) << 24, filter, ...pats.map(p => cell(p, rigid))]);
	}
	function commands(rule) {
		const out = [];
		for (const [name, arg] of rule.commands) {
			if (name == 'log') continue;
			if (/^sfx\d+$/.test(name)) out.push(CMD.sfx, events.indexOf(name));
			else if (/^afx/.test(name)) out.push(CMD.other, B.string(name));
			else if (name == 'message') out.push(CMD.message, message(arg));
			else if (name == 'status') out.push(CMD.status, word('status ', arg, t => t));
			else if (name == 'goto') { const i = +arg; out.push(CMD.goto, i == -9999 ? NONE : i >= 0 ? state.sections[i].firstLevel : -1 - i); }
			else if (name == 'gosub') out.push(CMD.gosub, typeof arg == 'number' && arg >= 0 ? arg : NONE);
			else if (name in TWIDDLE) {
				let list = [];
				if (state.metadata.runtime_metadata_twiddling) {
					let vals = null;
					if (arg == 'wipe') vals = metaValues({});
					else if (arg == 'default') { if (state.default_metadata[name] != null) vals = defaults; }
					else if (name == 'zoomscreen' || name == 'flickscreen' || name == 'smoothscreen') {
						ctx.__cmd = [name, arg]; const keep = state.metadata; ctx.__tmp = Object.assign(Object.create(null), state, { metadata: {} });
						ctx.run('twiddleMetaData(__tmp,__cmd)'); vals = metaValues(ctx.__tmp.metadata); state.metadata = keep;
					} else vals = metaValues({ [name]: arg });
					if (vals) list = TWIDDLE[name].flatMap(s => [M[s], vals[M[s]]]);
				}
				const id = 1000 + Object.keys(TWIDDLE).indexOf(name);
				out.push(CMD.twiddle, B.intern([id, list.length / 2, ...list]));
			} else if (name in CMD) out.push(CMD[name], 0);
			else throw new Unsupported('command ' + name);
		}
		return out.length ? B.intern([out.length / 2, ...out]) : 0;
	}
	function ruleset(groups, loopPoint, late) {
		const n = groups.length, gt = [];
		for (const g of groups) {
			const rs = g.map(r => {
				const rigid = r.isRigid ? state.groupNumber_to_RigidGroupIndex[r.groupNumber] + 1 : 0;
				const rows = r.patterns.map((p, i) => row(p, !!r.isRigid, r.ellipsisCount[i]));
				if (rows.length > 15) throw new Unsupported('more than 15 cell rows in a rule');
				return B.put([r.direction | ((r.isOnce ? 1 : 0) | (r.hasReplacements ? 2 : 0) | (r.isGlobal ? 4 : 0)) << 8 | rigid << 16 | rows.length << 24, commands(r), r.lineNumber, ...rows]);
			});
			gt.push(g[0].isRandom ? 1 : 0, rs.length, B.put(rs));
		}
		const loops = [], ends = [];
		for (let i = 0; i <= n; i++) {
			loops.push(loopPoint[i] >= 0 ? loopPoint[i] : NONE);
			let e = -1;
			if (i < n) { const x = state.subroutines.findIndex(s => s.lineNumber > groups[i][0].lineNumber); if (x != -1) e = groups.findIndex(r => r[0].lineNumber >= state.subroutines[x].lineNumber); }
			ends.push(e == -1 ? n : e);
		}
		return B.put([n, B.put(gt), B.put(loops), B.put(ends)]);
	}
	const early = ruleset(state.rules, state.loopPoint, false), late = ruleset(state.lateRules, state.lateLoopPoint, true);

	// --- win conditions, layers, objects ---
	const wins = B.put(state.winconditions.flatMap(w => [w[0] + 1, (w[4] ? 1 : 0) | (w[5] ? 2 : 0), ...vec(w[1], SO), ...vec(w[2], SO)]));
	const layers = B.put(state.layerMasks.flatMap(l => vec(l, SO)));
	const objs = []; for (let i = 0; i < state.objectCount; i++) objs[i] = state.objects[state.idDict[i]];
	const objLayer = B.put(objs.map(o => o.layer));
	const rigidGroups = B.put(state.rigidGroupIndex_to_GroupIndex);

	// --- sounds ---
	const evs = B.put(events.map(e => state.sfx_Events[e] === undefined ? NONE : soundId(state.sfx_Events[e])));
	const dirByte = o => { for (let b = 0; b < 8 * NL; b += 8) { const v = o.directionMask.getshiftor(255, b); if (v) return v; } return 0; };
	const sfx = (list, dir) => B.put([list.length, ...list.flatMap(o => [o.objId, o.layer, dir ? dirByte(o) : 0, (soundId(o.seed) | (String(o.seed).startsWith('afx') ? 0x80000000 : 0)) >>> 0])]); // top bit: an animation, not a sound
	const moveSfx = B.put(state.sfx_MovementMasks.map(l => sfx(l, true)));
	const cantSfx = sfx(state.sfx_MovementFailureMasks, true), makeSfx = sfx(state.sfx_CreationMasks), killSfx = sfx(state.sfx_DestructionMasks);

	// --- levels, sections, links ---
	const names = state.sections.map(s => s.name), secId = n => n == null ? NONE : names.indexOf(n) >= 0 ? names.indexOf(n) : names.length;
	const levels = state.levels.map(l => {
		if (l.message !== undefined) return B.put([1, message(l.message), secId(l.section)]);
		if (l.target !== undefined) return B.put([2, l.target >= 0 ? state.sections[l.target].firstLevel : -1 - l.target, secId(l.section)]);
		return B.put([0, l.width, l.height, secId(l.section), l.linksTop || 0, B.string(String(l.title || '')), ...Array.from(l.objects)]);
	});
	const levelTab = B.put(levels);
	// INPUT lines: what the engine's processLevelInput plays when the level is entered
	const dirNames = ctx.run('dirNames'), inputs = state.levels.flatMap((l, i) => { if (!l.input) return []; const a = l.input.split(',').map(v => { if (v == 'undo') return 6; if (v == 'restart') return 7; const d = dirNames.indexOf(v); return d >= 0 && d <= 4 ? d : 5; }); return [[i, a.length, ...a]]; });
	const inputTab = inputs.length ? B.put([inputs.length, ...inputs.flat()]) : 0;
	// What a saved board and saved progress mean depends on this and on nothing else, so
	// new sprites, words or rules keep the saves of a game, and moved objects or maps do not.
	const idText = JSON.stringify([state.idDict, objs.map(o => o.layer), SO, SM, state.sections.map(s => s.firstLevel), state.levels.map(l => l.message !== undefined ? 1 : l.target !== undefined ? 2 : [l.width, l.height, Array.from(l.objects)])]);
	let gameId = 0x811c9dc5; for (let i = 0; i < idText.length; i++) gameId = mix(gameId, idText.charCodeAt(i));
	const sections = B.put(state.sections.flatMap(s => [word('section ', s.name, t => t), s.firstLevel]));
	const links = B.put((state.links || []).flatMap(l => [state.objects[l.object] ? state.objects[l.object].id : NONE, l.targetNo == -9999 ? NONE : l.targetNo >= 0 ? state.sections[l.targetNo] ? state.sections[l.targetNo].firstLevel : NONE : -1 - l.targetNo]));

	// --- text ---
	const md = state.metadata, lines = n => t => wrap(t, 34).slice(0, n).map(s => s.trim()).join('\n');
	const title = word('title', md.title || 'PuzzleScript Next Game', lines(md.author ? 2 : 4));
	const author = word('author', md.author ? 'by ' + md.author : '', lines(2));
	const controls = word('controls', '', t => wrap(t, 34, true).slice(0, 3).join('\n'));
	// The menu words below are the ones PuzzleScript's own title, pause and level
	// select screens use. A game's words file replaces any of them.
	const D = { start: 'Start Game', continue: 'Continue', newgame: 'New Game', levelselect: 'Level Select', next: '', paused: '-< GAME PAUSED >-', resume: 'resume game', replay: 'replay level from the start', toselect: 'go to level select screen', totitle: 'exit to title screen', solved: String(md.level_select_solve_symbol || 'X'), restart: 'restart' };
	const text = B.put([title, author, controls, ...Object.keys(D).map(k => word(k, k == 'next' && md.text_message_continue ? md.text_message_continue : D[k], t => t))]);

	// --- art ---
	const spr = B.put(art.sprites.flatMap(s => { const wpr = (s.w + 31) >> 5; const rows = [];
		for (const plane of [s.mask, s.white]) for (let y = 0; y < s.h; y++) for (let k = 0; k < wpr; k++) { let v = 0; for (let x = 0; x < 32; x++) if (plane[y * s.w + k * 32 + x] && k * 32 + x < s.w) v |= 0x80000000 >>> x; rows.push(v >>> 0); }
		return [s.w, s.h, s.ox | 0, s.oy | 0, B.intern(rows)]; }));
	const DIR = ['down', 'up', 'right', 'left'];
	const groups = B.put([state.collisionLayerGroups.length, ...state.collisionLayerGroups.flatMap(g => [g.firstObjectNo, g.numObjects, DIR.indexOf(g.dirFirst), DIR.indexOf(g.dirSecond)])]);
	const font = ctx.run('font'), glyphs = [];
	for (const ch of [...new Set([...Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i)), ...Buffer.concat(B.str).toString('utf8').replace(/[\0\n]/g, '')])].sort((a, b) => a.codePointAt(0) - b.codePointAt(0))) {
		const g = font[ch] || font[ch.toLowerCase()]; if (!g || ch == ' ') continue;
		const r = g.split('\n').slice(1).map(l => parseInt(l.trim().padEnd(5, '0').slice(0, 5), 2) || 0);
		while (r.length < 12) r.push(0);
		glyphs.push([ch.codePointAt(0), ...r.slice(0, 12)]);
	}
	const fontOff = B.put([glyphs.length, ...glyphs.flatMap(g => [g[0], g[1] | g[2] << 5 | g[3] << 10 | g[4] << 15 | g[5] << 20 | g[6] << 25, g[7] | g[8] << 5 | g[9] << 10 | g[10] << 15 | g[11] << 20 | g[12] << 25])]);
	const metaOff = B.put(defaults);
	// Object animations are named in the sounds section: afx:slide, afx:turn=.25,0 ...
	const AFX = ['slide', 'zoom', 'fade', 'turn', 'ease'], aliases = ['', ...EASE];
	const afx = B.put(sounds.map(s => {
		if (!String(s).startsWith('afx')) return 0;
		const f = String(s).split(':').slice(1).map(x => x.split('=')).filter(x => AFX.includes(x[0]) && (x[0] != 'ease' || x[1]));
		return B.put([f.length, ...f.flatMap(([n, v]) => { const a = !v ? [] : n == 'ease' ? [Math.max(0, EASE.indexOf(aliases[v] || v))] : v.split(',').map(p => Math.round((parseFloat(p) || 0) * 65536)); return [AFX.indexOf(n), a.length, ...a]; })]);
	}));
	const hasRandom = [...state.rules, ...state.lateRules].some(g => g[0].isRandom || g.some(r => r.patterns.some(p => p.some(c => !isEll(c) && c.replacement && !(c.replacement.randomEntityMask.iszero() && c.replacement.randomDirMask.iszero())))));
	const win = state.winSection ? state.winSection.firstLevel : NONE;
	const nextIsWin = names; void nextIsWin;

	const head = [0x44505350, 2, B.w.length, 0, state.objectCount, SO, SM, NL, B.put(vec(state.playerMask, SO)), layers, objLayer, early, late, rigidGroups, state.rigidGroupIndex_to_GroupIndex.length,
		wins, state.winconditions.length, evs, moveSfx, cantSfx, makeSfx, killSfx, levelTab, levels.length, sections, state.sections.length, win, links, (state.links || []).length,
		text, spr, art.cellW, art.cellH, groups, fontOff, metaOff, hasRandom ? 1 : 0, sounds.length, 0, art.bgWhite ? 1 : 0, art.paperWhite ? 1 : 0, afx, state.sprite_size || 5, state.cell_height || state.sprite_size || 5, gameId, inputTab, 0]; // the check stays last
	// the sound table is filled in by pack()
	const soundTab = B.reserve(sounds.length * 3); head[38] = soundTab;
	head[2] = B.w.length; head[3] = B.strLen;
	head.forEach((v, i) => h(i)(v));
	return { B, sounds, soundTab, check: head.length - 1, gameId: gameId >>> 0, texts, events, warn };
}

// Join words, strings and sound samples into the final file.
function pack(e, samples) {
	const strs = Buffer.concat(e.B.str), strPad = Buffer.alloc((4 - strs.length % 4) % 4);
	let at = e.B.w.length * 4 + strs.length + strPad.length; const bufs = [];
	samples.forEach((s, i) => { e.B.w[e.soundTab + i * 3] = at; e.B.w[e.soundTab + i * 3 + 1] = s.data.length; e.B.w[e.soundTab + i * 3 + 2] = s.rate; const p = Buffer.alloc((4 - s.data.length % 4) % 4); bufs.push(s.data, p); at += s.data.length + p.length; });
	// The sprite table and the strings are left out of the check: patchGame in web/player.js may change them.
	const W = e.B.w, spr = W[30], sprEnd = spr + W[4] * 5; let x = 0x811c9dc5; W.forEach((v, i) => { if (i != e.check && (i < spr || i >= sprEnd)) x = mix(x, v | 0); }); W[e.check] = x >>> 0;
	const w = Buffer.alloc(e.B.w.length * 4); e.B.w.forEach((x, i) => w.writeUInt32LE(x >>> 0, i * 4));
	return Buffer.concat([w, strs, strPad, ...bufs]);
}
module.exports = { emit, pack, Unsupported, META, EVENTS };
