// Black and white sprites. If the game has an art file (drawn by its author),
// that is used. Otherwise each colour sprite is reduced mechanically to black,
// white and a checker, so the game can be tried before it is drawn.
'use strict';

function rgba(hex) {
	let h = String(hex || '').replace('#', '');
	if (!h || h == 'transparent') return null;
	if (h.length == 3 || h.length == 4) h = [...h].map(c => c + c).join('');
	const n = [0, 2, 4, 6].map(i => parseInt(h.slice(i, i + 2), 16));
	return [n[0] || 0, n[1] || 0, n[2] || 0, isNaN(n[3]) ? 255 : n[3]];
}
const lum = c => { const f = v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; const y = 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); return Math.cbrt(y); };

const CONTRAST = 0.17; // how far apart two lightnesses must be to count as different

function auto(ctx, state, scale) {
	const toHex = ctx.run('colorToHex'), pal = state.metadata.color_palette;
	const S = state.sprite_size || 5, CH = state.cell_height || S;
	const objs = []; for (let i = 0; i < state.objectCount; i++) objs.push(state.objects[state.idDict[i]]);
	const grids = objs.map(o => {
		if (o.vector || o.spritetext || !o.spritematrix) return null;
		const cols = (o.colors || []).map(c => { try { const r = rgba(toHex(pal, c)); return r && r[3] > 40 ? lum(r) : null; } catch (e) { return null; } });
		const h = o.spritematrix.length, w = Math.max(1, ...o.spritematrix.map(r => r.length));
		return { w, h, px: o.spritematrix.map(r => Array.from({ length: w }, (_, x) => { const c = r[x]; return c >= 0 && cols[c] !== undefined ? cols[c] : null; })) };
	});
	// the background layer decides the ground: black for a dark game, white for a light one
	const bgIds = objs.map((o, i) => i).filter(i => objs[i].layer === state.backgroundlayer);
	const seen = new Map();
	for (const l of state.levels) if (l.objects) for (let i = 0; i < l.n_tiles; i++) for (const b of bgIds) if (l.objects[i * state.STRIDE_OBJ + (b >> 5)] >>> (b & 31) & 1) seen.set(b, (seen.get(b) || 0) + 1);
	const main = [...seen].sort((a, b) => b[1] - a[1])[0];
	const flat = g => g ? g.px.flat().filter(v => v !== null) : [];
	const bgVals = flat(grids[main ? main[0] : bgIds[0]]);
	const bg = bgVals.length ? bgVals.reduce((a, b) => a + b, 0) / bgVals.length : 0;
	const bgWhite = bg > 0.6;
	const ground = bgWhite ? 1 : 0;

	const sprites = objs.map((o, i) => {
		const g = grids[i], ow = (g ? g.w : S) * scale, oh = (g ? g.h : CH) * scale;
		const mask = new Uint8Array(ow * oh), white = new Uint8Array(ow * oh);
		const off = o.spriteoffset || { x: 0, y: 0 };
		const s = { name: state.idDict[i], w: ow, h: oh, ox: Math.round(off.x * scale), oy: Math.round((off.y + CH - (g ? g.h : CH)) * scale), mask, white };
		if (!g) { // text and vector sprites: a hollow box until the author draws one
			for (let y = 0; y < oh; y++) for (let x = 0; x < ow; x++) { const e = Math.min(x, y, ow - 1 - x, oh - 1 - y); if (e == scale || (x + y) % 7 == 0 && e > scale) { mask[y * ow + x] = 1; white[y * ow + x] = bgWhite ? 0 : 1; } }
			s.placeholder = true; return s;
		}
		const isBg = bgIds.includes(i), vals = flat(g);
		const tones = [...new Set(vals)].sort((a, b) => a - b);
		const mean = vals.reduce((a, b) => a + b, 0) / (vals.length || 1);
		// level per tone: 0 black, 1 checker, 2 white
		const level = new Map();
		if (isBg) for (const t of tones) level.set(t, Math.abs(mean - bg) < CONTRAST || i == (main && main[0]) ? ground * 2 : mean > bg ? (bgWhite ? 2 : 1) : (bgWhite ? 1 : 0));
		else {
			for (const t of tones) level.set(t, t > 0.72 ? 2 : t < 0.36 ? 0 : Math.abs(t - bg) < CONTRAST ? 1 : t > bg ? 2 : 0);
			// a sprite that would vanish into the ground is redrawn in the opposite tone
			const shows = vals.some(v => level.get(v) !== ground * 2);
			if (!shows) { const far = tones.reduce((a, b) => Math.abs(b - bg) > Math.abs(a - bg) ? b : a, tones[0]); level.set(far, Math.abs(far - bg) < 0.08 ? 1 : ground ? 0 : 2); }
		}
		for (let y = 0; y < oh; y++) for (let x = 0; x < ow; x++) {
			const v = g.px[y / scale | 0][x / scale | 0]; if (v === null) continue;
			const l = level.get(v); mask[y * ow + x] = 1; white[y * ow + x] = l == 2 ? 1 : l == 0 ? 0 : (x + y) & 1;
		}
		// a mostly ground-coloured sprite gets a thin outline, or it could not be seen
		if (!isBg) {
			let n = 0, seen = 0; for (let k = 0; k < mask.length; k++) if (mask[k]) { n++; if (white[k] != ground) seen++; }
			if (n && seen < n * 0.3) for (let y = 0; y < oh; y++) for (let x = 0; x < ow; x++) { const at = (a, b) => a >= 0 && b >= 0 && a < ow && b < oh && mask[b * ow + a]; if (mask[y * ow + x] && !(at(x - 1, y) && at(x + 1, y) && at(x, y - 1) && at(x, y + 1))) white[y * ow + x] = 1 - ground; }
		}
		return s;
	});
	let paper = 0; try { const c = state.metadata.background_color && rgba(toHex(pal, state.metadata.background_color)); if (c) paper = lum(c); } catch (e) { /* black */ }
	return { cellW: S * scale, cellH: CH * scale, sprites, bgWhite, paperWhite: paper > 0.6, drawn: 0 };
}

// The largest whole multiple at which each level fits the 400x240 screen.
function bestScale(state) {
	const S = state.sprite_size || 5, CH = state.cell_height || S, md = state.metadata, ks = [];
	for (const l of state.levels) if (l.objects) {
		const [w, h] = md.flickscreen || md.zoomscreen || (md.smoothscreen ? [md.smoothscreen.screenSize.width, md.smoothscreen.screenSize.height] : [l.width, l.height]);
		ks.push(Math.max(1, Math.min(Math.floor(400 / (w * S)), Math.floor((md.status_line ? 222 : 240) / (h * CH)))));
	}
	ks.sort((a, b) => a - b);
	return Math.max(1, Math.min(8, ks[ks.length >> 2] || 1));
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
	if (!artText) return auto(ctx, state, bestScale(state));
	const a = parseArt(artText), S = state.sprite_size || 5;
	const base = auto(ctx, state, Math.max(1, Math.round(a.cellW / S)));
	let drawn = 0;
	const sprites = base.sprites.map(s => { const d = a.sprites.get(String(s.name).toLowerCase()); if (d && d.rows.length) { drawn++; return toSprite(s.name, d); } return s; });
	return { cellW: a.cellW, cellH: a.cellH, sprites, bgWhite: base.bgWhite, paperWhite: base.paperWhite, drawn };
}
function formatArt(art) {
	return `cell ${art.cellW}x${art.cellH}\n` + art.sprites.map(s => `\nsprite ${s.name}${s.ox || s.oy ? ` ${s.ox} ${s.oy}` : ''}\n` + Array.from({ length: s.h }, (_, y) => Array.from({ length: s.w }, (_, x) => s.mask[y * s.w + x] ? s.white[y * s.w + x] ? '1' : '0' : '.').join('')).join('\n') + '\n').join('');
}
module.exports = { build, auto, parseArt, formatArt, bestScale };
