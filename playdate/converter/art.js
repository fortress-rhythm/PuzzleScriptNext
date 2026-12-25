// Black and white sprites. If the game has an art file (drawn by its author),
// that is used. Everything else gets a mechanical stand-in made from the game's
// own colour sprite, so the game can be tried before it is drawn: each colour
// becomes black, white or a dot pattern, and nothing is redrawn. Which one is
// picked by a small search that wants every object to show on the ground and to
// differ from the objects it could be taken for, and large areas to stay plain.
'use strict';
const { look, fits } = require('./look.js');

// --- patterns: share of white, and what a pixel is ---
const TONE = [0, 0.25, 0.5, 0.75, 1, 0.5, 0.5, 0.5];
const PIXEL = [() => 0, (x, y) => x & 1 | y & 1 ? 0 : 1, (x, y) => (x + y) & 1, (x, y) => x & 1 && y & 1 ? 0 : 1, () => 1, (x, y) => (x + y & 3) < 2 ? 1 : 0, (x, y) => (y & 3) < 2 ? 1 : 0, (x, y) => (x & 3) < 2 ? 1 : 0];
const BUSY = [0, 0.6, 0.8, 0.6, 0, 2, 2, 2]; // how loud each is over a large area
const RIM = 8, KINDS = 16; // pattern + RIM: the same with its edge in the tone the ground is not
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]; // order in which a see-through colour's dots fill in
const SEE_THROUGH = 0.92;

// how different two patterns look side by side, 0 to 1
function distances(ground) {
	const tone = k => k < RIM ? TONE[k] : (TONE[k - RIM] + 1 - ground) / 2, tex = k => k < RIM ? k == 0 || k == 4 ? 0 : k : 20 + k;
	return Array.from({ length: KINDS }, (_, a) => Float64Array.from({ length: KINDS }, (_, b) => a == b ? 0 : Math.min(1, Math.abs(tone(a) - tone(b)) + (tex(a) != tex(b) ? 0.2 : 0))));
}
const wanted = t => Math.max(0, Math.min(1, (t - 0.3) / 0.5)); // lightness to share of white
const short = (v, need) => v >= need ? 0 : (need - v) / need;
const apart = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / 441;

// Each sprite reduced to at most 10x10 samples of the cell, and its colours to
// groups that look different, darkest first.
function samples(L) {
	const W = Math.min(10, L.S), H = Math.min(10, L.CH), area = L.levels.reduce((k, l) => k + l.w * l.h, 0) || 1;
	return L.objs.map(g => {
		if (g.kind != 'pixels' || !g.seen) return null;
		const at = new Int8Array(W * H).fill(-1), solid = g.cols.map(c => c && c.a >= SEE_THROUGH), used = new Map();
		for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const sx = Math.floor((x + 0.5) * L.S / W) - g.ox, sy = Math.floor((y + 0.5) * L.CH / H) - g.oy; if (sx >= 0 && sy >= 0 && sx < g.w && sy < g.h) { const c = g.px[sy * g.w + sx]; if (c >= 0 && solid[c]) at[y * W + x] = c; } }
		for (const c of g.px) if (c >= 0 && solid[c]) used.set(c, (used.get(c) || 0) + 1);
		const cols = [...used.keys()].sort((a, b) => g.cols[a].t - g.cols[b].t || a - b), group = new Int8Array(g.cols.length).fill(-1), tones = [];
		for (const c of cols) { let k = tones.findIndex(q => apart(q.rgba, g.cols[c].rgba) < 0.05); if (k < 0) k = tones.push({ rgba: g.cols[c].rgba, t: g.cols[c].t, n: 0 }) - 1; group[c] = k; tones[k].n += used.get(c); }
		let n = 0, borders = 0; const mask = at.map(c => c >= 0 ? 1 : 0), edge = new Uint8Array(W * H), cross = [];
		for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
			const k = y * W + x; if (!mask[k]) continue; n++;
			edge[k] = x && y && x < W - 1 && y < H - 1 && mask[k - 1] && mask[k + 1] && mask[k - W] && mask[k + W] ? 0 : 1;
			for (const q of [x < W - 1 ? k + 1 : -1, y < H - 1 ? k + W : -1]) if (q >= 0 && mask[q] && group[at[q]] != group[at[k]]) { cross.push(group[at[k]], group[at[q]]); borders++; }
		}
		return { at: at.map(c => c >= 0 ? group[c] : -1), group, tones, n, edge, cross, borders, part: n / (W * H), cover: Math.min(1, L.count[g.id] / area) * n / (W * H) };
	});
}

// Ways to give k tones a pattern each, darkest first.
function maps(tones) {
	const k = tones.length, out = new Map(), add = m => out.set(m.join(), m);
	if (k <= 3) { const pats = k == 1 ? [0, 1, 2, 3, 4, 5, 6, 7] : [0, 1, 2, 3, 4, 5, 6]; const go = m => { if (m.length == k) add(m); else for (const p of pats) go([...m, p]); }; if (k) go([]); }
	else for (const rank of [0, 0.5, 1]) for (const gain of [1, 1.6, 3]) for (const off of [-0.5, -0.3, -0.15, 0, 0.15, 0.3, 0.5]) for (const flip of [0, 1]) add(tones.map((t, i) => { let v = (1 - rank) * wanted(t.t) + rank * i / (k - 1); v = Math.max(0, Math.min(1, (v - 0.5) * gain + 0.5 + off)); return Math.round((flip ? 1 - v : v) * 4); }));
	return [...out.values()];
}

// Pick patterns for all sprites on a black (0) or white (1) ground. fine is how
// much worse than usual dots are, for when a sprite pixel is only a screen pixel.
function choose(L, sm, pairs, ground, fine) {
	const dist = distances(ground), G = ground * 4, W = Math.min(10, L.S);
	// a mid tone goes to the side of the ground it is on, if the ground keeps its own side
	const kept = Math.abs(ground - wanted(L.groundTone)) < 0.5, aim = t => kept ? (wanted(t) + Math.max(0, Math.min(1, 0.5 + (t - L.groundTone) * 2.5))) / 2 : wanted(t);
	const opts = sm.map((s, i) => {
		if (!s || !s.n || i == L.ground) return null;
		// cannot be seen in colour either, so it is meant to pass for ground
		let odd = 0; const f = sm[L.ground]; if (f) for (let q = 0; q < s.at.length; q++) if (s.at[q] >= 0) odd += f.at[q] < 0 ? 1 : apart(s.tones[s.at[q]].rgba, f.tones[f.at[q]].rgba);
		if (f && odd < 0.03 * s.n) return [{ m: s.tones.map(() => G), rim: false, d: new Uint8Array(s.at.length).fill(G), cost: 0 }];
		const list = [], back = L.objs[i].layer == L.objs[L.ground]?.layer && L.objs[i].full;
		for (const m of maps(s.tones)) for (const rim of back ? [0] : [0, RIM]) {
			let fid = 0, busy = 0, lost = 0, see = 0, line = 0, gone = 0, off = 0;
			s.tones.forEach((t, k) => { fid += t.n * Math.abs(TONE[m[k]] - aim(t.t)); busy += t.n * BUSY[m[k]]; off += t.n * Math.max(0, Math.abs(TONE[m[k]] - ground) - 3 * Math.abs(t.t - L.groundTone)); }); // a floor much like the main floor stays much like it
			const all = s.tones.reduce((a, t) => a + t.n, 0); fid /= all; busy *= fine / all;
			for (let q = 0; q < s.cross.length; q += 2) if (m[s.cross[q]] == m[s.cross[q + 1]]) lost++;
			const d = new Uint8Array(s.at.length).fill(G); let used = 0;
			for (let q = 0; q < d.length; q++) if (s.at[q] >= 0) { const p = m[s.at[q]], r = rim && s.edge[q] && Math.abs(TONE[p] - ground) < 0.6; if (r) used = 1; d[q] = p + (r ? RIM : 0); see += dist[d[q]][G]; if (s.edge[q]) { line++; if (dist[d[q]][G] < 0.3) gone++; } }
			if (rim && !used) continue; // the edge shows already
			const cost = fid + 0.5 * (s.borders ? lost / s.borders : 0) + (back ? 3 * Math.max(0, off / all - 0.1) : 1.2 * gone / line) + busy * ((L.player.includes(i) ? 0.5 : 0.1) + 4 * s.cover) + (rim ? 0.12 + 2 * s.cover : 0) + (back ? 2.5 : 6) * short(see / s.n, back ? 0.2 : s.part < 0.25 ? 0.8 : s.part < 0.6 ? 0.65 : 0.5);
			list.push({ m, rim: !!rim, d, cost });
		}
		return list.sort((a, b) => a.cost - b.cost).slice(0, 20);
	});
	const cur = opts.map(o => o ? o[0] : null), flat = { d: new Uint8Array(sm.length && W * Math.min(10, L.CH)).fill(G) };
	const clash = (a, b, p) => { let d = 0; for (let q = 0; q < a.length; q++) if (p.union[q]) d += dist[a[q]][b[q]]; return p.w * short(d / p.n, p.need); };
	const order = opts.map((o, i) => i).filter(i => opts[i]).sort((a, b) => sm[b].cover - sm[a].cover || a - b), total = (i, o) => { let c = o.cost; for (const p of pairs[i]) c += clash(o.d, (cur[p.j] || flat).d, p); return c; };
	for (let pass = 0, moved = true; pass < 4 && moved; pass++) { moved = false; for (const i of order) { if (!pairs[i].length) continue; let best = cur[i], bc = total(i, best); for (const o of opts[i]) { const c = o.cost < bc ? total(i, o) : Infinity; if (c < bc - 1e-9) { best = o; bc = c; } } if (best != cur[i]) { cur[i] = best; moved = true; } } }
	let sum = 0, n = 0; for (const i of order) if (L.can[i]) { sum += total(i, cur[i]); n++; }
	// see-through darkness cannot show on black, nor a see-through glow on white
	for (const g of L.objs) if (L.can[g.id] && g.clear && g.alpha < SEE_THROUGH) { n++; sum += (tint(g, L) > 0 ? 1 : 0) == ground ? 1.5 : 0; }
	return { cur, score: (n ? 2.5 * sum / n : 0) + 0.8 * Math.abs(ground - wanted(L.groundTone)) };
}
const tint = (g, L) => { let t = 0, n = 0; if (g.px) for (const c of g.px) if (c >= 0 && g.cols[c].a < SEE_THROUGH) { t += g.cols[c].t; n++; } return n ? t / n - L.groundTone : 0; }; // above 0: makes things lighter

// Objects of much the same outline that can share a level and differ in colour.
function lookalikes(L, sm) {
	const out = sm.map(() => []), col = (i, q) => sm[i].at[q] < 0 ? L.groundRgb : sm[i].tones[sm[i].at[q]].rgba;
	for (let i = 0; i < sm.length; i++) if (sm[i] && sm[i].n && i != L.ground) for (let j = 0; j < i; j++) {
		if (!sm[j] || !sm[j].n || j == L.ground) continue;
		let both = 0, any = 0; const a = sm[i].at, b = sm[j].at; for (let q = 0; q < a.length; q++) { const x = a[q] >= 0, y = b[q] >= 0; if (x || y) any++; if (x && y) both++; }
		if (both < any * 0.6 && !(both && L.objs[i].layer != L.objs[j].layer) || !L.share(i, j)) continue;
		// one on top of the other: what they cover together must differ too
		const [hi, lo] = L.objs[i].layer > L.objs[j].layer ? [i, j] : [j, i];
		if (L.objs[hi].layer != L.objs[lo].layer && sm[lo].part > 0.3 && sm[hi].part < 0.95 && both > sm[hi].n * 0.5) {
			const union = a.map((v, q) => v >= 0 && b[q] >= 0 ? 1 : 0); let diff = 0; for (let q = 0; q < a.length; q++) if (union[q]) diff += apart(col(i, q), col(j, q));
			if (diff / both > 0.08) { const w = L.sits[hi].has(lo) ? 1.5 : 0.7; out[i].push({ j, union, n: both, w, need: 0.5 }); out[j].push({ j: i, union, n: both, w, need: 0.5 }); }
		}
		if (both < any * 0.6) continue;
		const union = a.map((v, q) => v >= 0 || b[q] >= 0 ? 1 : 0); let diff = 0; for (let q = 0; q < a.length; q++) if (union[q]) diff += apart(col(i, q), col(j, q));
		if (diff / any < 0.04) continue; // alike in colour too, so meant to be
		// objects seen next to each other matter most, and the player more than anything
		const w = (L.near(i, j) ? 3 : 2) * (L.player.includes(i) || L.player.includes(j) ? 1.5 : 1);
		out[i].push({ j, union, n: any, w, need: 0.3 }); out[j].push({ j: i, union, n: any, w, need: 0.3 });
	}
	// games with hundreds of alike sprites: the most pressing pairs decide
	return out.map(l => l.length > 40 ? l.sort((a, b) => b.w - a.w || a.j - b.j).slice(0, 40) : l);
}

function auto(ctx, state, cellW, cellH) {
	const L = look(ctx, state), sm = samples(L), main = L.objs[L.ground], mainCol = main && main.px && main.cols[main.px.find(c => c >= 0)];
	cellH = cellH || Math.round(cellW * L.CH / L.S); L.groundRgb = mainCol ? mainCol.rgba : [0, 0, 0];
	const pairs = lookalikes(L, sm), [b, w] = [0, 1].map(g => choose(L, sm, pairs, g, cellW < 2 * L.S ? 3 : 1)), ground = w.score < b.score ? 1 : 0, pick = ground ? w.cur : b.cur;
	const px = cellW / L.S, py = cellH / L.CH, font = L.objs.some(g => g.kind == 'text') && ctx.run('font');
	const step = new Map(); // see-through objects: at most half the dots, and no two strengths alike
	[...new Set(L.objs.flatMap(g => g.cols.filter(c => c && c.a < SEE_THROUGH).map(c => Math.round(c.a * 100))))].sort((x, y) => x - y).forEach((a, i, all) => { const last = i ? step.get(all[i - 1]) : 0; step.set(a, Math.min(8, Math.max(last + 1, 2 * Math.round(a * 6 / 100)))); });
	const sprites = L.objs.map((g, i) => {
		const w = Math.max(1, Math.round(g.w * px)), h = Math.max(1, Math.round(g.h * py)), s = { name: g.name, w, h, ox: Math.round(g.ox * px), oy: Math.round(g.oy * py), mask: new Uint8Array(w * h), white: new Uint8Array(w * h) };
		if (!g.seen) return s;
		if (g.kind == 'text') return letters(s, g, font, cellW, cellH);
		if (g.kind == 'vector') { // drawn by code we do not run: a hollow box until the author draws one
			const fill = PIXEL[[1, 2, 5, 6, 7][i % 5]], t = Math.max(1, Math.round(px));
			for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const e = Math.min(x, y, w - 1 - x, h - 1 - y); if (e == t || e > t + 1 && fill(x, y)) { s.mask[y * w + x] = 1; s.white[y * w + x] = 1 - ground; } }
			s.placeholder = true; return s;
		}
		const p = pick[i], q = sm[i], pat = g.cols.map((c, k) => !c || c.a < SEE_THROUGH || q.group[k] < 0 ? -1 : i == L.ground ? ground * 4 : p ? p.m[q.group[k]] : 2);
		const src = (x, y) => g.px[Math.floor((y + 0.5) * g.h / h) * g.w + Math.floor((x + 0.5) * g.w / w)];
		const dark = ground ? 0 : 1; // a see-through colour only shows in the tone the ground is not
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
			const c = src(x, y); if (c < 0) continue; const k = y * w + x;
			if (pat[c] >= 0) { s.mask[k] = 1; s.white[k] = PIXEL[pat[c]](x, y); }
			else if (BAYER[(y & 3) * 4 + (x & 3)] < step.get(Math.round(g.cols[c].a * 100))) { s.mask[k] = 1; s.white[k] = dark; }
		}
		if (p && p.rim) {
			const at = (x, y) => x >= 0 && y >= 0 && x < w && y < h && s.mask[y * w + x], t = Math.max(1, Math.round(Math.min(cellW, cellH) / 30)), hit = [];
			for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (at(x, y) && pat[src(x, y)] >= 0 && Math.abs(TONE[pat[src(x, y)]] - ground) < 0.6 && !(at(x - t, y) && at(x + t, y) && at(x, y - t) && at(x, y + t))) hit.push(y * w + x);
			for (const k of hit) s.white[k] = 1 - ground;
		}
		return s;
	});
	if (px >= 2 && py >= 2) halos(L, sm, pick, sprites, ground);
	return { cellW, cellH, sprites, bgWhite: !!ground, paperWhite: L.paper > 0.6, drawn: 0 };
}

// A sprite that would melt into something it stands on gets a line of ground
// colour round it, unless the two are the same colour and meant to join up.
function halos(L, sm, pick, sprites, ground) {
	const dist = distances(ground);
	for (const g of L.objs) {
		const a = pick[g.id], sa = sm[g.id]; if (!a || !sa || sa.part > 0.9 || !L.can[g.id]) continue;
		const melts = L.objs.some(o => {
			const b = pick[o.id], sb = sm[o.id]; if (!b || !sb || o.layer >= g.layer || sb.part < 0.15 || !L.share(g.id, o.id)) return false;
			let d = 0, c = 0, n = 0, weak = 0; for (let q = 0; q < sa.at.length; q++) if (sa.at[q] >= 0 && sb.at[q] >= 0) { const v = dist[a.d[q]][b.d[q]]; n++; d += v; if (v < 0.3) weak++; c += apart(sa.tones[sa.at[q]].rgba, sb.tones[sb.at[q]].rgba); }
			return n > sa.n * 0.3 && (d / n < 0.45 || weak > n * 0.3) && c / n > 0.08;
		});
		if (melts) ring(sprites[g.id], ground);
	}
}
function ring(s, tone) {
	const { w, h, mask, white } = s, add = [];
	for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!mask[y * w + x] && (x && mask[y * w + x - 1] || x < w - 1 && mask[y * w + x + 1] || y && mask[(y - 1) * w + x] || y < h - 1 && mask[(y + 1) * w + x])) add.push(y * w + x);
	for (const k of add) { mask[k] = 1; white[k] = tone; }
}
// A sprite made of text: the same letters in the engine's own font, on a
// plain plate so that they can be read on anything.
function letters(s, g, font, cellW, cellH) {
	const gl = [...g.text].map(ch => (font[ch] || font[ch.toLowerCase()] || font['?'] || '').split('\n').slice(1).map(l => l.trim())), k = Math.max(1, Math.min(Math.floor((cellW - 2) / (gl.length * 6 - 1)), Math.floor(cellH * Math.min(1, g.scale * 1.3) / 8)));
	const rows = gl.flatMap(r => r.map((l, y) => /1/.test(l) ? y : -1)).filter(y => y >= 0), y0 = rows.length ? Math.min(...rows) : 0, y1 = rows.length ? Math.max(...rows) + 1 : 1;
	s.w = (gl.length * 6 - 1) * k + 2; s.h = (y1 - y0) * k + 2; s.ox += Math.round((cellW - s.w) / 2); s.oy += Math.round((cellH - s.h) / 2); s.mask = new Uint8Array(s.w * s.h); s.white = new Uint8Array(s.w * s.h);
	const ink = g.cols[0].t > 0.55 ? 1 : 0; s.mask.fill(1); s.white.fill(1 - ink);
	gl.forEach((r, n) => r.forEach((l, y) => [...l].forEach((c, x) => { if (c == '1' && x < 5) for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) { const q = (1 + (y - y0) * k + j) * s.w + 1 + (n * 6 + x) * k + i; s.white[q] = ink; } })));
	s.placeholder = true; return s;
}

// How many screen pixels a sprite pixel gets. The runtime enlarges a level by
// whole numbers but has to squeeze one that does not fit, which ruins dots, so
// this looks for the size that serves the levels best.
function bestScale(ctx, state) {
	const L = look(ctx, state), ks = fits(state, L).map(f => Math.min(f.w / L.S, f.h / L.CH)); let best = 1, top = -1;
	for (let s = 1; s <= 8; s++) { let v = 0; for (const k of ks) v += k >= s ? s * Math.floor(k / s) / k * (s == 1 && k >= 2 ? 0.7 : 1) : 0.45 * Math.min(1, k); if (v > top + 1e-9 || v > top - 1e-9 && s > best) { top = v; best = s; } }
	return best;
}

// An art file is plain text: a "cell WxH" line, then one block per object: its
// name, then rows of  . (see-through)  0 (black)  1 (white).
function parseArt(text) {
	const art = { cellW: 0, cellH: 0, sprites: new Map() }; let cur = null, m;
	for (const line of text.replace(/\r/g, '').split('\n')) {
		if (/^\s*(#|$)/.test(line)) continue;
		if ((m = line.match(/^cell (\d+)x(\d+)$/i))) { art.cellW = +m[1]; art.cellH = +m[2]; }
		else if ((m = line.match(/^sprite (\S+)(?:\s+(-?\d+)\s+(-?\d+))?$/i))) { cur = { rows: [], ox: +(m[2] || 0), oy: +(m[3] || 0) }; art.sprites.set(m[1].toLowerCase(), cur); }
		else if (cur && /^[.01]+$/.test(line)) cur.rows.push(line);
		else throw new Error('art file: cannot read line "' + line + '"');
	}
	if (!art.cellW) throw new Error('art file: no "cell WxH" line');
	return art;
}
function toSprite(name, a) {
	const h = a.rows.length, w = Math.max(...a.rows.map(r => r.length)), mask = new Uint8Array(w * h), white = new Uint8Array(w * h);
	a.rows.forEach((r, y) => [...r].forEach((c, x) => { if (c != '.') { mask[y * w + x] = 1; white[y * w + x] = c == '1' ? 1 : 0; } }));
	return { name, w, h, ox: a.ox, oy: a.oy, mask, white, drawn: true };
}
function build(ctx, state, artText) {
	const S = state.sprite_size || 5, CH = state.cell_height || S;
	if (!artText) { const k = bestScale(ctx, state); return auto(ctx, state, k * S, k * CH); }
	const a = parseArt(artText), base = auto(ctx, state, a.cellW, a.cellH);
	let drawn = 0;
	const sprites = base.sprites.map(s => { const d = a.sprites.get(String(s.name).toLowerCase()); if (d && d.rows.length) { drawn++; return toSprite(s.name, d); } return s; });
	return { cellW: a.cellW, cellH: a.cellH, sprites, bgWhite: base.bgWhite, paperWhite: base.paperWhite, drawn };
}
function formatArt(art) {
	return `cell ${art.cellW}x${art.cellH}\n` + art.sprites.map(s => `\nsprite ${s.name}${s.ox || s.oy ? ` ${s.ox} ${s.oy}` : ''}\n` + Array.from({ length: s.h }, (_, y) => Array.from({ length: s.w }, (_, x) => s.mask[y * s.w + x] ? s.white[y * s.w + x] ? '1' : '0' : '.').join('')).join('\n') + '\n').join('');
}
module.exports = { build, auto, parseArt, formatArt, bestScale };
