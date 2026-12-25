// What a game's objects look like and which of them can meet: the facts that
// the stand-in sprites, the legibility report and the drawing sheets share.
// No Node calls, so a web page can use it too.
'use strict';

function rgba(hex) {
	let h = String(hex || '').replace('#', '');
	if (!h || h == 'transparent') return null;
	if (h.length == 3 || h.length == 4) h = [...h].map(c => c + c).join('');
	const n = [0, 2, 4, 6].map(i => parseInt(h.slice(i, i + 2), 16));
	return [n[0] || 0, n[1] || 0, n[2] || 0, isNaN(n[3]) ? 255 : n[3]];
}
const lum = c => { const f = v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; return Math.cbrt(0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2])); };
const FAINT = 12, SOLID = 235; // alpha below FAINT cannot be seen, below SOLID shows what is under it

// The part of a level the screen shows, in cells. Must agree with view() in runtime/ui.c.
function viewSize(state, l) {
	const m = state.metadata;
	return m.flickscreen || m.zoomscreen || (m.smoothscreen ? [m.smoothscreen.screenSize.width, m.smoothscreen.screenSize.height] : [l.width, l.height]);
}
const bitsOf = b => { const r = []; if (b) for (let w = 0; w < b.data.length; w++) for (let v = b.data[w]; v; v &= v - 1) r.push(w * 32 + 31 - Math.clz32(v & -v)); return r; };

const cache = new WeakMap();
function look(ctx, state) {
	if (cache.has(state)) return cache.get(state);
	const toHex = ctx.run('colorToHex'), pal = state.metadata.color_palette, n = state.objectCount;
	const S = state.sprite_size || 5, CH = state.cell_height || S, SO = state.STRIDE_OBJ;
	const colour = c => { try { return rgba(toHex(pal, c)); } catch (e) { return null; } };
	const objs = [];
	for (let i = 0; i < n; i++) {
		const o = state.objects[state.idDict[i]], off = o.spriteoffset || { x: 0, y: 0 };
		const cols = (o.colors || []).map(c => { const r = colour(c); return r && r[3] >= FAINT ? { rgba: r, t: lum(r), a: r[3] / 255 } : null; });
		const g = { id: i, name: state.idDict[i], layer: o.layer, cols, w: S, h: CH, ox: off.x, oy: off.y, px: null, text: null, kind: 'pixels', alpha: 1, seen: true };
		// names as the author typed them, if the game is not case sensitive
		g.label = state.original_case_names && state.original_case_names[g.name] || g.name;
		if (o.spritetext) { g.kind = 'text'; g.text = String(o.spritetext); g.scale = +o.scale || 1; g.seen = !!cols[0]; g.alpha = cols[0] ? cols[0].a : 1; }
		else if (o.vector || !o.spritematrix) g.kind = 'vector';
		else {
			g.h = o.spritematrix.length; g.w = Math.max(1, ...o.spritematrix.map(r => r.length)); g.oy = off.y + CH - g.h;
			g.px = new Int8Array(g.w * g.h).fill(-1); let a = 0, k = 0;
			o.spritematrix.forEach((r, y) => { for (let x = 0; x < r.length; x++) if (r[x] >= 0 && cols[r[x]]) { g.px[y * g.w + x] = r[x]; a += cols[r[x]].a; k++; } });
			g.seen = k > 0; g.count = k; if (k) g.alpha = a / k;
			g.clear = [...g.px].some(c => c >= 0 && cols[c].rgba[3] < SOLID);
			g.full = k == g.w * g.h && g.w >= S && g.h >= CH && !g.ox && !off.y;
		}
		// an object listed in two collision layers has two numbers, and the game only uses the last
		if (o.id !== undefined && o.id != i) { g.twin = true; g.seen = false; }
		objs.push(g);
	}

	// --- which objects can turn up in which level: what the map holds, plus what
	// a rule can add once everything the rule asks for can be there ---
	const rules = [...state.rules, ...state.lateRules].flat();
	const need = [], seenRule = new Set();
	for (const r of rules) {
		const all = [], any = [], add = [];
		for (const row of r.patterns) for (const c of row) {
			if (Array.isArray(c) || !c.objectsPresent) continue; // an ellipsis
			all.push(...bitsOf(c.objectsPresent)); for (const a of c.anyObjectsPresent) any.push(bitsOf(a));
			if (c.replacement) add.push(...bitsOf(c.replacement.objectsSet), ...bitsOf(c.replacement.randomEntityMask));
		}
		if (!add.length) continue;
		const q = { all: [...new Set(all)], any, add: [...new Set(add)] }, k = JSON.stringify(q); if (!seenRule.has(k)) { seenRule.add(k); need.push(q); }
	}
	const count = new Float64Array(n), sits = Array.from({ length: n }, () => new Map()), sets = new Map(), levels = [];
	const mouse = ['lmbID', 'rmbID', 'dragID', 'rdragID', 'lmbupID', 'rmbupID'].map(k => state[k]).filter(i => i >= 0 && i < n); // put there by a click, not by a rule
	const near = new Map(), pair = (a, b) => a < b ? a * n + b : b * n + a;
	state.levels.forEach((l, li) => {
		if (!l.objects) return;
		const cells = [], has = new Uint8Array(n); for (const i of mouse) has[i] = 1;
		for (let c = 0; c < l.n_tiles; c++) {
			const here = []; for (let w = 0; w < SO; w++) for (let v = l.objects[c * SO + w]; v; v &= v - 1) { const id = w * 32 + 31 - Math.clz32(v & -v); if (id < n) { here.push(id); has[id] = 1; count[id]++; } }
			for (const a of here) for (const b of here) if (objs[a].layer > objs[b].layer) sits[a].set(b, (sits[a].get(b) || 0) + 1);
			cells.push(here);
			for (const d of [1, l.height]) if (d == 1 ? c % l.height : c >= d) for (const a of here) for (const b of cells[c - d]) if (a != b) { const k = pair(a, b); near.set(k, (near.get(k) || 0) + 1); }
		}
		const key = has.join('');
		if (!sets.has(key)) {
			let more = true; while (more) { more = false; for (const r of need) if (r.all.every(i => has[i]) && r.any.every(a => a.some(i => has[i]))) for (const i of r.add) if (!has[i]) { has[i] = 1; more = true; } }
			sets.set(key, has);
		}
		levels.push({ index: li, w: l.width, h: l.height, view: viewSize(state, l), can: sets.get(key) });
	});
	const groups = [...sets.values()], can = new Uint8Array(n); for (const g of groups) g.forEach((v, i) => { if (v) can[i] = 1; });
	const share = (a, b) => groups.some(g => g[a] && g[b]);

	// --- the ground: the topmost full, solid object under the player, or failing
	// that the commonest one of the background layer ---
	const player = bitsOf(state.playerMask), tally = new Map(), under = (list, k) => { let best = -1; for (const i of list) if (objs[i].full && !objs[i].clear && (best < 0 || objs[i].layer > objs[best].layer)) best = i; if (best >= 0) tally.set(best, (tally.get(best) || 0) + k); };
	for (const l of state.levels) if (l.objects) for (let c = 0; c < l.n_tiles; c++) {
		const here = []; for (let w = 0; w < SO; w++) for (let v = l.objects[c * SO + w]; v; v &= v - 1) here.push(w * 32 + 31 - Math.clz32(v & -v));
		const p = here.filter(i => player.includes(i)); if (p.length) { const top = Math.min(...p.map(i => objs[i].layer)); under(here.filter(i => i < n && objs[i].layer < top), 1000); }
		else under(here.filter(i => i < n && objs[i].layer == state.backgroundlayer), 1);
	}
	// what is under the player can be a special tile, so a floor must also be common
	const area = levels.reduce((k, l) => k + l.w * l.h, 0); for (const [i] of tally) if (count[i] < area * 0.15) tally.delete(i);
	const back = objs.filter(o => o.layer == state.backgroundlayer).map(o => o.id);
	const pick = [...tally].sort((a, b) => (b[1] >= 1000) - (a[1] >= 1000) || Math.floor(b[1] / 1000) - Math.floor(a[1] / 1000) || count[b[0]] - count[a[0]] || a[0] - b[0])[0];
	const ground = pick ? pick[0] : back.length ? back[0] : -1;
	const main = objs[ground], mean = o => { let t = 0, k = 0; if (o && o.px) for (const c of o.px) if (c >= 0) { t += o.cols[c].t; k++; } return k ? t / k : null; };
	const paperC = state.metadata.background_color && colour(state.metadata.background_color), paper = paperC ? lum(paperC) : 0;
	const res = { S, CH, n, objs, levels, can, share, count, sits, near: (a, b) => near.get(pair(a, b)) || 0, ground, back, player, paper, groundTone: mean(main) === null ? paper : mean(main), sameRole: roles(state, rules) };
	cache.set(state, res); return res;
}

// Do the rules and win conditions treat two objects alike? They do if swapping
// the two everywhere gives back the same set of rules.
function roles(state, rules) {
	const NL = state.collisionLayers.length, lay = i => state.objects[state.idDict[i]].layer; let uses = null;
	const field = b => { const r = []; for (let l = 0; l < NL; l++) { const v = b.getshiftor(255, 8 * l); if (v) r.push(l, v); } return r; };
	// Games can have tens of thousands of rules, so a rule is only taken apart
	// when a pair that needs it is asked about.
	const items = [...rules, ...state.winconditions.map(w => ({ win: w }))];
	const masks = c => [c.objectsPresent, c.objectsMissing, ...c.anyObjectsPresent, ...(c.replacement ? [c.replacement.objectsClear, c.replacement.objectsSet, c.replacement.randomEntityMask] : [])];
	const sig = new Map(); // how often each object stands in each kind of place: a quick no for most pairs
	const index = () => { uses = new Map(); items.forEach((r, k) => {
		const all = []; for (const m of r.win ? [r.win[1], r.win[2]] : r.patterns.flatMap(p => p.flatMap(c => Array.isArray(c) || !c.objectsPresent ? [] : masks(c)))) m.data.forEach((v, i) => { all[i] |= v; });
		if (!r.win) for (const p of r.patterns) for (const c of p) if (!Array.isArray(c) && c.objectsPresent) [[c.objectsPresent], [c.objectsMissing], c.anyObjectsPresent, ...(c.replacement ? [[c.replacement.objectsSet]] : [])].forEach((ms, j) => { for (const m of ms) for (const i of bitsOf(m)) { let q = sig.get(i); if (!q) sig.set(i, q = [0, 0, 0, 0]); q[j]++; } });
		for (const i of bitsOf({ data: all })) { if (!uses.has(i)) uses.set(i, []); uses.get(i).push(k); }
	}); };
	// a rule as a tree of lists; a list tagged 'o' holds objects, one tagged 'm' layer and value pairs
	const cell = c => Array.isArray(c) || !c.objectsPresent ? ['...'] : [['o', ...bitsOf(c.objectsPresent)], ['o', ...bitsOf(c.objectsMissing)], ['s', ...c.anyObjectsPresent.map(a => ['o', ...bitsOf(a)])], ['m', ...field(c.movementsPresent)], ['m', ...field(c.movementsMissing)],
		...(c.replacement ? [['o', ...bitsOf(c.replacement.objectsClear)], ['o', ...bitsOf(c.replacement.objectsSet)], ['m', ...field(c.replacement.movementsClear)], ['m', ...field(c.replacement.movementsSet)], ['m', ...field(c.replacement.movementsLayerMask)], ['o', ...bitsOf(c.replacement.randomEntityMask)]] : [])];
	const trees = [], tree = k => { const r = items[k]; return trees[k] || (trees[k] = r.win ? ['win', r.win[0], !!r.win[4], !!r.win[5], ['o', ...bitsOf(r.win[1])], ['o', ...bitsOf(r.win[2])]] : [r.direction, r.commands.map(c => c.join(' ')).join(), ...r.patterns.map(p => ['row', ...p.map(cell)])]); };
	const texts = [], text = k => texts[k] || (texts[k] = str(tree(k), -1, -1));
	function str(t, a, b, la, lb) {
		if (!Array.isArray(t)) return String(t);
		if (t[0] === 'o') return 'o' + t.slice(1).map(i => i == a ? b : i == b ? a : i).sort((x, y) => x - y);
		if (t[0] === 'm') { const r = []; for (let i = 1; i < t.length; i += 2) r.push((t[i] == la ? lb : t[i] == lb ? la : t[i]) + ':' + t[i + 1]); return 'm' + r.sort(); }
		if (t[0] === 's') return 's(' + t.slice(1).map(x => str(x, a, b, la, lb)).sort().join('|') + ')';
		return '(' + t.map(x => str(x, a, b, la, lb)).join(';') + ')';
	}
	const memo = new Map();
	return (a, b) => {
		const k = a < b ? a + ',' + b : b + ',' + a; if (memo.has(k)) return memo.get(k);
		if (!uses) index();
		const ua = uses.get(a) || [], ub = uses.get(b) || []; let same = ua.length == ub.length && String(sig.get(a)) == String(sig.get(b));
		if (same && ua.length) { const mine = [...new Set([...ua, ...ub])], have = new Set(); for (const i of mine) have.add(text(i)); same = mine.every(i => have.has(str(tree(i), a, b, lay(a), lay(b)))); }
		memo.set(k, same); return same;
	};
}

// Biggest whole cell, in screen pixels, at which each level fits the screen.
function fits(state, L) {
	const tall = state.metadata.status_line ? 222 : 240;
	return L.levels.map(l => ({ level: l.index, w: Math.max(1, Math.floor(400 / l.view[0])), h: Math.max(1, Math.floor(tall / l.view[1])), cols: l.view[0], rows: l.view[1] }));
}
module.exports = { look, rgba, lum, viewSize, fits, bitsOf, SOLID };
