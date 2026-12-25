// Searches a level: can it be won, can it not, or is that not known yet.
// See README.md in this folder. No globals, no DOM: runs in a worker and in node.
'use strict';
var LiveSolver = (function () {
	const F = { CHANGED: 1, WIN: 2, AGAIN: 4, CANCEL: 8, RESTART: 16, CHECKPOINT: 32, UNDO: 64, GOTO: 128, LINK: 256, QUIT: 512, MESSAGE: 1024, LOOPED: 2048 };
	const LEAVES = F.RESTART | F.UNDO | F.GOTO | F.LINK | F.QUIT;
	const LETTERS = 'uldrx';
	const MOV_BITS = 8;
	let now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

	// ---- sets of objects, as arrays of 32-bit words -------------------------
	const has = (a, i) => (a[i >> 5] >>> (i & 31)) & 1;
	const add = (a, i) => { a[i >> 5] |= 1 << (i & 31); };
	const orInto = (a, b) => { let ch = false; for (let i = 0; i < a.length; i++) { const v = a[i] | b[i]; if (v !== a[i]) { a[i] = v; ch = true; } } return ch; };
	const meets = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] & b[i]) return true; return false; };
	const within = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] & ~b[i]) return false; return true; };
	const isEmpty = a => { for (let i = 0; i < a.length; i++) if (a[i]) return false; return true; };
	const and = (a, b) => a.map((v, i) => v & b[i]);
	const minus = (a, b) => a.map((v, i) => v & ~b[i]);
	const words = m => new Int32Array(m.data || m);
	const moveOf = (data, layer) => { const b = layer * MOV_BITS; return (data[b >> 5] >>> (b & 31)) & 255; };

	// ---- what the rules read and write, once per game ------------------------
	const gameCache = new WeakMap();
	function readGame(state) {
		let g = gameCache.get(state);
		if (g) return g;
		const S = state.layerMasks[0].data.length, layers = state.layerMasks.length;
		const layerMask = state.layerMasks.map(words);
		const rules = [];
		let rigid = false, once = false;
		const take = (groups, late) => groups.forEach(group => group.forEach(r => {
			if (r.isRigid) rigid = true;
			if (r.isOnce) once = true;
			const cells = [];
			let random = r.isRandom;
			for (const row of r.patterns) for (const c of row) {
				if (!c.objectsPresent) continue; // an ellipsis
				const present = words(c.objectsPresent), missing = words(c.objectsMissing), any = c.anyObjectsPresent.map(words);
				const cell = { present, missing, any, needs: [], reads: [], writes: null };
				const mp = c.movementsPresent.data, mm = c.movementsMissing.data;
				if (!isEmpty(mp) || !isEmpty(mm)) for (let l = 0; l < layers; l++) {
					const p = moveOf(mp, l);
					if (p) cell.needs.push([l, p]);
					if (p || moveOf(mm, l)) cell.reads.push(l);
				}
				const x = c.replacement;
				if (x) {
					const set = words(x.objectsSet), clear = words(x.objectsClear), pick = x.randomEntityMask.data;
					const w = { set, clear, moves: [], layers: [], before: null };
					const ms = x.movementsSet.data, mr = x.randomDirMask.data, mc = x.movementsClear.data, ml = x.movementsLayerMask.data;
					const picks = !isEmpty(pick);
					if (picks || !isEmpty(mr)) random = true;
					if (picks) { orInto(set, pick); for (const lm of layerMask) if (meets(pick, lm)) orInto(clear, lm); }
					if (!isEmpty(ms) || !isEmpty(mr) || !isEmpty(mc) || !isEmpty(ml)) for (let l = 0; l < layers; l++) {
						let v = moveOf(ms, l);
						if (moveOf(mr, l)) v |= 15;
						if (v) w.moves.push([l, v]);
						if (v || moveOf(mc, l) || moveOf(ml, l)) w.layers.push(l);
					}
					// what was on each layer before, as far as the pattern says
					const before = w.before = new Int32Array(S);
					for (let l = 0; l < layers; l++) {
						const lm = layerMask[l];
						if (meets(present, lm)) for (let k = 0; k < S; k++) before[k] |= present[k] & lm[k];
						else {
							const only = any.filter(a => within(a, lm));
							for (let k = 0; k < S; k++) if (lm[k]) { let v = lm[k] & ~missing[k]; for (const a of only) v &= a[k]; before[k] |= v; }
						}
					}
					w.gone = new Int32Array(S); w.made = new Int32Array(S);
					for (let k = 0; k < S; k++) { w.gone[k] = clear[k] & before[k] & ~(set[k] & present[k]); w.made[k] = set[k] & ~present[k]; }
					cell.writes = w;
				}
				cells.push(cell);
			}
			rules.push({ source: r, cells, late, line: r.lineNumber, commands: r.commands.map(c => c[0]), random });
		}));
		take(state.rules, false);
		take(state.lateRules, true);
		const meta = state.default_metadata || state.metadata;
		const layerOf = new Int32Array(state.objectCount);
		for (let l = 0; l < layers; l++) for (let o = 0; o < state.objectCount; o++) if (has(layerMask[l], o)) layerOf[o] = l;
		g = {
			S, layers, layerMask, layerOf, rules, rigid, once, meta, count: state.objectCount,
			player: words(state.playerMask),
			wins: (state.winconditions || []).map(w => ({ kind: w[0], a: words(w[1]), b: words(w[2]), allA: !!w[4], allB: !!w[5] })),
			startTick: 'run_rules_on_level_start' in meta,
			mouse: { left: 'mouse_left' in meta ? state.lmbID : undefined, right: 'mouse_right' in meta ? state.rmbID : undefined,
				up: 'mouse_up' in meta ? state.lmbupID : undefined, rup: 'mouse_rup' in meta ? state.rmbupID : undefined,
				drag: 'mouse_drag' in meta ? state.dragID : undefined, rdrag: 'mouse_rdrag' in meta ? state.rdragID : undefined, clicks: !!meta.mouse_clicks },
		};
		gameCache.set(state, g);
		return g;
	}

	// ---- what can happen in this level ---------------------------------------
	const STEERS = new Set(['win', 'cancel', 'restart', 'undo', 'goto', 'link', 'quit', 'again', 'gosub', 'checkpoint']);
	function readLevel(g, objects, inputs) {
		const S = g.S, possible = new Int32Array(S), movers = new Int32Array(S);
		for (let i = 0; i < objects.length; i++) possible[i % S] |= objects[i];
		for (const k of ['left', 'right', 'up', 'rup', 'drag', 'rdrag']) if (g.mouse[k] !== undefined) add(possible, g.mouse[k]);
		const mayMove = new Int32Array(g.layers);
		const steer = inputs.reduce((m, d) => m | [1, 4, 2, 8, 16][d], 0);
		const live = new Set();
		let changed = true;
		const gone = new Int32Array(S), made = new Int32Array(S);
		while (changed) {
			changed = false;
			for (let l = 0; l < g.layers; l++) {
				let m = mayMove[l];
				if (meets(and(g.player, possible), g.layerMask[l])) m |= steer;
				if (g.mouse.clicks) m |= 96;
				if (m !== mayMove[l]) { mayMove[l] = m; changed = true; }
			}
			for (const r of g.rules) {
				if (!live.has(r)) {
					let ok = true;
					for (const c of r.cells) {
						if (!within(c.present, possible) || c.any.some(a => !meets(a, possible)) || c.needs.some(([l, p]) => p & ~mayMove[l])) { ok = false; break; }
					}
					if (!ok) continue;
					live.add(r); changed = true;
				}
				for (const c of r.cells) {
					const w = c.writes;
					if (!w) continue;
					if (orInto(possible, w.set)) changed = true;
					orInto(gone, and(w.gone, possible)); orInto(made, w.made);
					for (const [l, s] of w.moves) {
						if ((mayMove[l] | s) !== mayMove[l]) { mayMove[l] |= s; changed = true; }
						if (s & 15) {
							const set = and(w.set, g.layerMask[l]);
							if (orInto(movers, isEmpty(set) ? and(and(w.before, g.layerMask[l]), possible) : set)) changed = true;
						}
					}
				}
			}
		}
		if (steer & 15) orInto(movers, and(g.player, possible));
		const live1 = g.rules.filter(r => live.has(r));
		const varying = new Int32Array(S);
		orInto(varying, movers); orInto(varying, gone); orInto(varying, made);
		for (const k of ['left', 'right', 'up', 'rup', 'drag', 'rdrag']) if (g.mouse[k] !== undefined) add(varying, g.mouse[k]);

		// Which objects can matter: read by a win condition or by a rule that can matter.
		const matter = new Int32Array(S), moveMatters = new Uint8Array(g.layers);
		const again = live1.some(r => r.commands.includes('again'));
		orInto(matter, g.player);
		for (const w of g.wins) { orInto(matter, w.a); if (w.b.some((v, i) => possible[i] & ~v)) orInto(matter, w.b); }
		if (g.rigid) matter.fill(-1);
		const used = new Set();
		changed = true;
		while (changed) {
			changed = false;
			for (let l = 0; l < g.layers; l++) {
				const here = and(g.layerMask[l], possible);
				if (!meets(here, movers)) continue;
				if (!moveMatters[l] && meets(and(here, matter), movers)) { moveMatters[l] = 1; changed = true; }
				if (moveMatters[l] && orInto(matter, here)) changed = true;
			}
			for (const r of live1) {
				if (used.has(r)) continue;
				let on = r.commands.some(c => STEERS.has(c));
				for (const c of r.cells) {
					if (on) break;
					const w = c.writes;
					if (w && (meets(and(w.gone, possible), matter) || meets(w.made, matter) || w.layers.some(l => moveMatters[l]))) on = true;
				}
				if (!on) continue;
				used.add(r); changed = true;
				for (const c of r.cells) {
					orInto(matter, c.present); orInto(matter, c.missing); c.any.forEach(a => orInto(matter, a));
					for (const l of c.reads) moveMatters[l] = 1;
				}
			}
		}
		const dropped = minus(and(varying, possible), matter);
		return { possible, varying, movers, gone, made, matter, live: live1, used: [...used], again,
			exact: isEmpty(dropped) || !(again || g.once), commands: new Set([].concat(...live1.map(r => r.commands))) };
	}

	// The game with only the rules that can matter in this level: the same
	// outcome for everything that counts, in less time. null when not worth it.
	const slices = new WeakMap();
	function slice(state, g, rules, engine) {
		if (g.rigid || (state.subroutines && state.subroutines.length)) return null;
		const keep = new Set(rules.map(r => r.source));
		let cache = slices.get(state);
		if (!cache) slices.set(state, cache = new Map());
		const name = g.rules.map(r => (keep.has(r.source) ? 1 : 0)).join('');
		if (cache.has(name)) return cache.get(name);
		const cut = (groups, loops) => {
			const out = [], at = [], points = {};
			groups.forEach((group, i) => { at[i] = out.length; const left = group.filter(r => keep.has(r)); if (left.length) out.push(left); });
			at[groups.length] = out.length;
			// A loop that ends at group e goes back to group b.
			for (const e in loops) if (loops[e] >= 0) {
				const b = at[loops[e]], end = +e >= groups.length ? out.length : at[+e + 1] - 1;
				if (b < out.length && end >= b) points[end] = b;
			}
			return { out, points };
		};
		const early = cut(state.rules, state.loopPoint), late = cut(state.lateRules, state.lateLoopPoint);
		let program = null;
		{
			const small = Object.assign(Object.create(Object.getPrototypeOf(state)), state, { rules: early.out, loopPoint: early.points, lateRules: late.out, lateLoopPoint: late.points });
			try { program = engine.compile(small); if (program.unsupported) program = null; } catch (e) { program = null; }
		}
		cache.set(name, program);
		return program;
	}

	// ---- answers that need no search -----------------------------------------
	function quickNo(g, info, objects) {
		const S = g.S, cells = objects.length / S;
		const canCommand = info.commands.has('win');
		if (!g.wins.length && !canCommand) return info.commands.has('goto') || info.commands.has('link') ? null : 'no-win-condition';
		if (canCommand) return null;
		const count = (mask, all) => { let n = 0; for (let i = 0; i < cells; i++) { let any = false, every = true; for (let w = 0; w < S; w++) { const v = objects[i * S + w] & mask[w]; if (v) any = true; if (v !== mask[w]) every = false; } if (all ? every : any) n++; } return n; };
		for (const w of g.wins) {
			const okA = w.allA ? within(w.a, info.possible) : meets(w.a, info.possible);
			const okB = w.allB ? within(w.b, info.possible) : meets(w.b, info.possible);
			if (w.kind === 0 && !(okA && okB)) return 'needed-object-missing';
			if (w.allA || w.allB) continue;
			const layersA = new Set();
			for (let o = 0; o < g.count; o++) if (has(w.a, o)) layersA.add(g.layerOf[o]);
			if (layersA.size !== 1) continue;
			const nA = count(w.a), stays = !meets(info.gone, w.a) || !losesClass(info, w.a);
			if (w.kind === 1 && nA > 0 && stays) {
				if (!okB) return 'needed-object-missing';
				if (!gainsClass(info, w.b) && nA > count(w.b)) return 'too-few-targets';
			}
			// No A on B, where neither A nor B can ever change.
			if (w.kind === -1 && nA > 0 && stays && !meets(info.movers, w.a) && !meets(info.movers, w.b) && !losesClass(info, w.b)) {
				let both = 0;
				for (let i = 0; i < cells; i++) { let a = false, b = false; for (let k = 0; k < S; k++) { if (objects[i * S + k] & w.a[k]) a = true; if (objects[i * S + k] & w.b[k]) b = true; } if (a && b) both++; }
				if (both) return 'needed-object-missing';
			}
		}
		return null;
	}
	// Can any rule leave fewer (more) objects of this kind than before?
	// A cell that swaps one of the kind for another of the kind doesn't count.
	function losesClass(info, mask) {
		for (const r of info.live) for (const c of r.cells) {
			const w = c.writes;
			if (w && meets(and(w.gone, info.possible), mask) && !(meets(w.set, mask))) {
				return true;
			}
		}
		return false;
	}
	function gainsClass(info, mask) {
		for (const r of info.live) for (const c of r.cells) {
			const w = c.writes;
			if (w && meets(w.made, mask) && !meets(c.present, mask)) return true;
		}
		return false;
	}

	// ---- positions, packed into as few bits as the level allows ----------------
	function makePacker(g, info, base, cells) {
		const S = g.S, fields = [];
		let bit = 0, word = 0;
		for (let i = 0; i < cells; i++) for (let l = 0; l < g.layers; l++) {
			// A layer that holds something unchangeable in this cell never changes here.
			let fixed = false;
			for (let w = 0; w < S; w++) if (base[i * S + w] & g.layerMask[l][w]) fixed = true;
			if (fixed) continue;
			for (let w = 0; w < S; w++) {
				const m = g.layerMask[l][w] & info.varying[w] & info.matter[w] & info.possible[w];
				if (!m) continue;
				const low = 31 - Math.clz32(m & -m), high = 31 - Math.clz32(m);
				const size = 32 - Math.clz32(high - low + 1);
				if (bit + size > 32) { word++; bit = 0; }
				fields.push(i * S + w, m, low, word, bit, (2 ** size - 1) | 0);
				bit += size;
			}
		}
		const f = Int32Array.from(fields), n = f.length, W = word + 1;
		return {
			words: W, fields: f,
			pack(objects, out) {
				out.fill(0);
				for (let k = 0; k < n; k += 6) {
					const v = objects[f[k]] & f[k + 1];
					if (v) out[f[k + 3]] |= (32 - Math.clz32(v) - f[k + 2]) << f[k + 4];
				}
			},
			unpack(keys, at, objects) {
				objects.set(base);
				for (let k = 0; k < n; k += 6) {
					const v = (keys[at + f[k + 3]] >>> f[k + 4]) & f[k + 5];
					if (v) objects[f[k]] |= 1 << (v - 1 + f[k + 2]);
				}
			},
		};
	}

	// Every position met, with how it was reached. Compared word for word.
	class Store {
		constructor(W, limitBytes) {
			this.W = W; this.n = 0; this.size = 1024;
			this.max = Math.max(256, Math.floor(limitBytes / (W * 4 + 40)));
			this.keys = new Int32Array(this.size * W);
			this.hash = new Int32Array(this.size);
			this.parent = new Int32Array(this.size);
			this.move = new Int32Array(this.size);
			this.depth = new Int32Array(this.size);
			this.table = new Int32Array(4096);
		}
		grow() {
			const size = Math.min(this.size * 2, Math.max(this.max + 4096, this.size + 1024));
			for (const k of ['keys', 'hash', 'parent', 'move', 'depth']) {
				const a = new Int32Array(k === 'keys' ? size * this.W : size);
				a.set(this[k]); this[k] = a;
			}
			this.size = size;
			const t = new Int32Array(1 << (33 - Math.clz32(size))), mask = t.length - 1;
			for (let i = 0; i < this.n; i++) { let h = this.hash[i] & mask; while (t[h]) h = (h + 1) & mask; t[h] = i + 1; }
			this.table = t;
		}
		// index of the position, or -1 - index when it was already there
		add(key, parent, move, depth) {
			const W = this.W;
			let h = 0x9e3779b9 | 0;
			for (let i = 0; i < W; i++) { h = Math.imul(h ^ key[i], 0x85ebca6b); h ^= h >>> 15; }
			h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
			if (this.n === this.size) this.grow();
			const mask = this.table.length - 1, keys = this.keys;
			let p = h & mask, e;
			while ((e = this.table[p])) {
				if (this.hash[e - 1] === h) {
					const at = (e - 1) * W;
					let i = 0;
					while (i < W && keys[at + i] === key[i]) i++;
					if (i === W) return -e;
				}
				p = (p + 1) & mask;
			}
			const n = this.n++;
			this.table[p] = n + 1;
			this.hash[n] = h; this.parent[n] = parent; this.move[n] = move; this.depth[n] = depth;
			keys.set(key, n * W);
			return n;
		}
		get full() { return this.n >= this.max; }
	}

	// Numbers for random rules, repeatable from the position and the move.
	function makeRandom() {
		const r = { draws: 0, x: 1, seed(s) { r.x = (Math.imul(s, 0x9e3779b1) ^ 0x5bd1e995) | 1; }, next() {
			r.draws++;
			r.x ^= r.x << 13; r.x ^= r.x >>> 17; r.x ^= r.x << 5;
			return (r.x >>> 0) / 4294967296;
		} };
		return r;
	}

	// ---- how far from won, as a guide only -------------------------------------
	function makeGuide(g, info, base, start, width, height) {
		const S = g.S, cells = width * height, FAR = width + height;
		const lookup = (mask, all) => all
			? (o, i) => { for (let w = 0; w < S; w++) if ((o[i * S + w] & mask[w]) !== mask[w]) return false; return true; }
			: S === 1 ? (o, i) => (o[i] & mask[0]) !== 0
				: (o, i) => { for (let w = 0; w < S; w++) if (o[i * S + w] & mask[w]) return true; return false; };
		const dist = (i, j) => Math.abs(((i / height) | 0) - ((j / height) | 0)) + Math.abs(i % height - j % height);
		const player = lookup(g.player);
		// the cells where something of this kind can be: not those taken for good by something else
		const spots = (mask, all) => {
			const out = [], is = lookup(mask, all);
			for (let i = 0; i < cells; i++) {
				let open = is(base, i);
				for (let l = 0; l < g.layers && !open; l++) {
					let mine = false, taken = false;
					for (let k = 0; k < S; k++) { if (mask[k] & g.layerMask[l][k] & info.varying[k] & info.possible[k]) mine = true; if (base[i * S + k] & g.layerMask[l][k]) taken = true; }
					if (mine && !taken) open = true;
				}
				if (open) out.push(i);
			}
			return Int32Array.from(out);
		};
		const playerSpots = spots(g.player);
		const wins = g.wins.filter(w => w.kind === 0 || (meets(w.a, info.possible) && (w.kind === 1 || meets(w.b, info.possible)))).map(w => {
			const fixedB = !meets(and(w.b, info.possible), info.varying);
			const inA = lookup(w.a, w.allA), inB = lookup(w.b, w.allB);
			let field = null;
			if (fixedB && w.kind !== -1) {
				// steps to the nearest target, going round what never moves on the layers of A
				const block = new Int32Array(S);
				for (let o = 0; o < g.count; o++) if (has(w.a, o) && has(info.movers, o)) orInto(block, g.layerMask[g.layerOf[o]]);
				field = new Int32Array(cells).fill(FAR * 2);
				const queue = [];
				for (let i = 0; i < cells; i++) if (inB(start, i)) { field[i] = 0; queue.push(i); }
				for (let q = 0; q < queue.length; q++) {
					const i = queue[q], x = (i / height) | 0, y = i % height;
					for (const j of [x > 0 ? i - height : -1, x < width - 1 ? i + height : -1, y > 0 ? i - 1 : -1, y < height - 1 ? i + 1 : -1]) {
						if (j < 0 || field[j] <= field[i] + 1) continue;
						let shut = false;
						for (let k = 0; k < S; k++) if (base[j * S + k] & block[k]) shut = true;
						if (!shut) { field[j] = field[i] + 1; queue.push(j); }
					}
				}
			}
			return { kind: w.kind, inA, inB, field, spotsA: spots(w.a, w.allA), spotsB: spots(w.b, w.allB), playerA: meets(w.a, g.player) };
		});
		const players = [], as = [], bs = [];
		const guide = function (o) {
			let total = 0, open = 0;
			players.length = 0;
			for (let q = 0; q < playerSpots.length; q++) { const i = playerSpots[q]; if (player(o, i)) players.push(i); }
			for (const w of wins) {
				as.length = 0;
				let near = FAR;
				if (w.kind === -1) {
					for (const i of w.spotsA) if (w.inA(o, i) && w.inB(o, i)) { total += 8; open++; for (const p of players) near = Math.min(near, dist(p, i)); }
					if (near < FAR) total += near;
					continue;
				}
				for (let q = 0; q < w.spotsA.length; q++) { const i = w.spotsA[q]; if (w.inA(o, i)) as.push(i); }
				if (!w.field) { bs.length = 0; for (let q = 0; q < w.spotsB.length; q++) { const i = w.spotsB[q]; if (w.inB(o, i)) bs.push(i); } }
				let best = FAR * 2;
				for (const i of as) {
					let d;
					if (w.field) d = w.field[i]; else { d = FAR; for (const j of bs) d = Math.min(d, dist(i, j)); }
					if (d < best) best = d;
					if (w.kind === 1 && d) { open++; total += d * 2 + 4; for (const p of players) near = Math.min(near, dist(p, i)); }
				}
				if (w.kind === 0) { total += best * 2; if (best) open++; }
				else if (near < FAR && !w.playerA) total += near;
			}
			guide.open = open;
			return total;
		};
		guide.open = 0;
		return guide;
	}

	// Which cells a click can matter in. `now` asks about the board as it stands
	// (a guess: a rule may change the cell first); otherwise only what never changes counts.
	function clickFilter(g, info, base, id) {
		const S = g.S, tests = [], seenTests = new Set();
		for (const r of info.used) for (const c of r.cells) {
			let hit = has(c.present, id);
			if (!hit) hit = c.any.some(a => has(a, id));
			if (!hit) continue;
			const own = new Int32Array(S); add(own, id);
			const t = { present: minus(c.present, own), missing: c.missing, any: c.any.filter(a => !has(a, id)) };
			const k = [t.present, t.missing, ...t.any].join('|');
			if (!seenTests.has(k)) { seenTests.add(k); tests.push(t); }
		}
		const still = info.varying.map(v => ~v);
		// Rules that react to a click anywhere (moving a cursor away) are no reason to try every cell.
		const telling = tests.filter(t => !isEmpty(t.present) || t.any.length);
		const close = telling.length ? telling : tests;
		return {
			ever(i) {
				return tests.some(t => {
					for (let w = 0; w < S; w++) {
						if (t.present[w] & still[w] & ~base[i * S + w]) return false;
						if (t.missing[w] & still[w] & base[i * S + w]) return false;
					}
					return t.any.every(a => { for (let w = 0; w < S; w++) if (a[w] & (~still[w] | base[i * S + w])) return true; return false; });
				});
			},
			now(o, i) {
				for (const t of close) {
					let ok = true;
					for (let w = 0; w < S && ok; w++) if ((t.present[w] & ~o[i * S + w]) || (t.missing[w] & o[i * S + w])) ok = false;
					for (let k = 0; k < t.any.length && ok; k++) { ok = false; for (let w = 0; w < S; w++) if (t.any[k][w] & o[i * S + w]) ok = true; }
					if (ok) return true;
				}
				return false;
			},
		};
	}

	// How new a position is: 1 when some object is somewhere it has never been,
	// 2 when some two objects are for the first time in their two places together,
	// 3 otherwise. Judged among positions with the same number of goals still open.
	class Novelty {
		constructor(packer) {
			const f = this.f = packer.fields;
			this.first = new Int32Array(f.length / 6);
			let n = 0;
			for (let k = 0, q = 0; k < f.length; k += 6) { this.first[q++] = n; n += f[k + 5]; }
			this.atoms = n; this.groups = new Map();
			this.pairs = n <= 6000 ? 1 : 0;
			this.now = new Int32Array(f.length / 6); this.size = 0; this.room = 48 * 1048576;
		}
		rate(objects, before, group) {
			const f = this.f, first = this.first, now = this.now;
			let g = this.groups.get(group);
			if (!g) {
				const bytes = this.pairs ? (this.atoms * this.atoms) >> 3 : 0;
				this.size += bytes;
				g = { one: new Uint8Array(this.atoms + 1), two: bytes && this.size < this.room ? new Uint8Array(bytes + 1) : null, fresh: true };
				this.groups.set(group, g);
			}
			let n = 0, changed = 0, w = 3;
			for (let k = 0, q = 0; k < f.length; k += 6, q++) {
				const v = objects[f[k]] & f[k + 1];
				if (!v) continue;
				const a = first[q] + 31 - Math.clz32(v) - f[k + 2];
				if (!g.fresh && (before[f[k]] & f[k + 1]) === v) now[n++] = a;
				else { now[n++] = now[changed]; now[changed++] = a; }
			}
			g.fresh = false;
			for (let i = 0; i < changed; i++) if (!g.one[now[i]]) { g.one[now[i]] = 1; w = 1; }
			if (g.two) for (let i = 0; i < changed; i++) {
				const a = now[i];
				for (let j = 0; j < n; j++) {
					const b = now[j], bit = a < b ? a * this.atoms + b : b * this.atoms + a;
					if (!(g.two[bit >> 3] & (1 << (bit & 7)))) { g.two[bit >> 3] |= 1 << (bit & 7); if (w > 2) w = 2; }
				}
			}
			return w;
		}
	}

	// Several orders in which to open the same positions, taken in turns. A position
	// opened by one is skipped by the others, so no turn is ever played twice.
	class Queues {
		constructor(count) {
			this.q = [];
			for (let i = 0; i < count; i++) this.q.push({ heads: [], links: new Int32Array(1024), low: 0, waiting: 0 });
			this.opened = new Uint8Array(1024); this.turn = 0;
		}
		push(k, node, score) {
			const q = this.q[k];
			score = score < 0 ? 0 : score > 4999 ? 4999 : score | 0;
			if (node >= q.links.length) { const a = new Int32Array(Math.max(q.links.length * 2, node + 1)); a.set(q.links); q.links = a; }
			if (node >= this.opened.length) { const a = new Uint8Array(Math.max(this.opened.length * 2, node + 1)); a.set(this.opened); this.opened = a; }
			while (q.heads.length <= score) q.heads.push(-1);
			q.links[node] = q.heads[score]; q.heads[score] = node;
			if (score < q.low) q.low = score;
			q.waiting++;
		}
		pop() {
			for (let tries = 0; tries < this.q.length; tries++) {
				const q = this.q[this.turn++ % this.q.length];
				while (q.waiting) {
					while (q.heads[q.low] < 0) q.low++;
					const n = q.heads[q.low];
					q.heads[q.low] = q.links[n]; q.waiting--;
					if (!this.opened[n]) { this.opened[n] = 1; return n; }
				}
			}
			return -1;
		}
	}

	// ---- one search -------------------------------------------------------------
	// Lower is opened sooner. w: 0 to 2, how new the position is; h: the estimate.
	const ORDERS = {
		guided: ['novel', 'greedy', 'spread', 'star'], keys: ['novel', 'greedy', 'spread'],
		novel: ['novel'], greedy: ['greedy'], star: ['star'], spread: ['spread'],
	};
	function rank(order, w, h, depth) {
		switch (order) {
			case 'novel': return w * 600 + Math.min(h, 599);
			case 'spread': return w * 1000 + Math.min(depth, 999);
			case 'greedy': return h * 4 + (depth >> 1);
			default: return h + depth;
		}
	}
	class Search {
		constructor(job, kind, limitBytes) {
			this.job = job; this.kind = kind;
			this.store = new Store(job.packer.words + (job.drags ? 1 : 0), limitBytes);
			this.next = 0;                // breadth first: the next position to open
			this.done = false; this.end = null; this.win = null;
			const extra = job.drags ? 1 : 0, W = this.W = job.packer.words + extra;
			this.key = new Int32Array(W);
			this.from = new Int32Array(job.start.length);
			job.packer.pack(job.start, this.key);
			this.store.add(this.key, -1, -1, 0);
			this.guided = kind !== 'breadth';
			if (this.guided) {
				this.orders = ORDERS[kind];
				this.queues = new Queues(this.orders.length);
				if (this.orders.some(o => o !== 'greedy' && o !== 'star')) this.novelty = new Novelty(job.packer);
				for (let k = 0; k < this.orders.length; k++) this.queues.push(k, 0, 0);
			}
		}
		pop() {
			if (!this.guided) return this.next < this.store.n ? this.next++ : -1;
			return this.queues.pop();
		}
		line(id, objects, from, depth) {
			const { job, orders } = this, h = job.guide(objects);
			const w = this.novelty ? this.novelty.rate(objects, from, job.guide.open) - 1 : 0;
			for (let k = 0; k < orders.length; k++) this.queues.push(k, id, rank(orders[k], w, h, depth));
		}
		run(until) {
			const { job, store, key, from } = this, { board, packer, inputs, random } = job;
			while (!this.done) {
				if (now() >= until) return;
				const node = this.pop();
				if (node < 0) { this.done = true; this.end = 'all'; return; }
				const depth = store.depth[node] + 1;
				if (job.best && depth >= job.best.length) {
					// Nothing left that is shorter than the answer already found.
					if (this.kind === 'breadth') { this.done = true; this.end = 'shortest'; return; }
					continue;
				}
				packer.unpack(store.keys, node * store.W, from);
				const held = job.drags ? store.keys[node * store.W + store.W - 1] : 0;
				for (let m = 0; m < inputs.length; m++) {
					const input = inputs[m];
					if (this.guided && job.hasMouse && this.kind !== 'keys' && input.dir >= 0 && input.dir < 5) continue; // the mouse alone may do
					if (input.dir > 4 && !job.allowed(input, held, from, this.guided)) continue;
					board.load(from);
					job.held = held;
					random.seed(node * 131 + m + 1);
					const flags = job.play(board, input);
					if (flags & F.WIN) {
						this.win = this.path(node, m);
						if (this.kind === 'breadth') { this.done = true; this.end = 'won'; }
						return;
					}
					if (flags & LEAVES) { job.seen |= flags; continue; }
					job.seen |= flags;
					packer.pack(board.objects, key);
					if (job.drags) key[store.W - 1] = job.held;
					const id = store.add(key, node, m, depth);
					if (id < 0) continue;
					if (this.guided) this.line(id, board.objects, from, depth);
				}
				if (store.full) { this.done = true; this.end = 'memory'; return; }
			}
		}
		path(node, last) {
			const s = this.store, out = [{ m: last, seed: node * 131 + last + 1 }];
			for (let n = node; s.parent[n] >= 0; n = s.parent[n]) out.push({ m: s.move[n], seed: s.parent[n] * 131 + s.move[n] + 1 });
			return out.reverse();
		}
	}

	// ---- searching by pushes instead of steps ------------------------------------
	// For games with one player: every place the player can walk to without changing
	// anything counts as one position. What a step does is learnt from the engine and
	// remembered by what surrounds the player, so that known walking costs no turns.
	// That is a guess (something far away might react), so answers from here are
	// replayed like all others and running out of positions proves nothing.
	const NOTHING = 1, EVENT = 2, WALK = 16;
	class Walker {
		constructor(job) {
			const { g, info, level } = job, S = this.S = g.S;
			this.job = job; this.h = level.height; this.w = level.width; this.cells = this.h * this.w;
			this.player = g.player.map((v, i) => v & info.possible[i]);
			this.kinds = new Map(); this.kindBits = [];
			this.ids = new Int32Array(this.cells + 1);
			this.ids[this.cells] = 0x5bd1e995;
			// neighbours: the eight around, then two steps along each direction
			this.near = new Int32Array(this.cells * 12);
			const DX = [-1, 0, 1, -1, 1, -1, 0, 1, 0, -2, 0, 2], DY = [-1, -1, -1, 0, 0, 1, 1, 1, -2, 0, 2, 0];
			for (let i = 0; i < this.cells; i++) for (let k = 0; k < 12; k++) {
				const x = ((i / this.h) | 0) + DX[k], y = i % this.h + DY[k];
				this.near[i * 12 + k] = x < 0 || y < 0 || x >= this.w || y >= this.h ? this.cells : x * this.h + y;
			}
			this.known = new Map();
			this.dirs = job.program.inputs.slice();
			this.seen = new Int32Array(this.cells * 8); this.stamp = 0;
			this.stack = new Int32Array(this.cells * 8);
			this.back = new Int32Array(this.cells * 8);
			this.events = []; this.turns = 0;
			this.scratch = new Int32Array(this.cells * S);
		}
		// Takes the player off the board; returns place * 8 + kind, or -1 when there isn't exactly one.
		lift(o) {
			const S = this.S, p = this.player;
			let at = -1;
			for (let i = 0; i < this.cells; i++) for (let w = 0; w < S; w++) if (o[i * S + w] & p[w]) { if (at >= 0 && at !== i) return -1; at = i; }
			if (at < 0) return -1;
			const bits = [];
			for (let w = 0; w < S; w++) { bits.push(o[at * S + w] & p[w]); o[at * S + w] &= ~p[w]; }
			const k = bits.join();
			let kind = this.kinds.get(k);
			if (kind === undefined) { kind = this.kindBits.length; if (kind === 8) return -1; this.kinds.set(k, kind); this.kindBits.push(bits); }
			return at * 8 + kind;
		}
		put(o, place) { const S = this.S, at = place >> 3, b = this.kindBits[place & 7]; for (let w = 0; w < S; w++) o[at * S + w] |= b[w]; }
		same(a, b) { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; }
		learn(o, place, dir) {
			const { board, random } = this.job;
			this.turns++;
			board.load(o); this.put(board.objects, place);
			random.seed(1);
			const f = board.move(dir);
			if (f & (F.WIN | LEAVES)) return EVENT;
			const r = this.scratch; r.set(board.objects);
			const to = this.lift(r);
			if (to < 0 || !this.same(r, o)) return EVENT;
			if (to === place) return NOTHING;
			const from = place >> 3, d = (to >> 3) - from, step = [-1, -this.h, 1, this.h, 0][dir];
			if (d === 0) return WALK + (to & 7);
			return d === step ? WALK + 8 + (to & 7) : EVENT;
		}
		// Everywhere the player can walk from here. Leaves the steps that do something in this.events.
		// Returns two numbers that identify the area.
		flood(o, place) {
			const S = this.S, ids = this.ids, near = this.near, { seen, stack, back, known } = this;
			for (let i = 0; i < this.cells; i++) { let h = o[i * S]; for (let w = 1; w < S; w++) h = Math.imul(h, 0x01000193) ^ o[i * S + w]; ids[i] = h; }
			const stamp = ++this.stamp, events = this.events;
			events.length = 0;
			let top = 0, h1 = 0, h2 = 0;
			stack[top++] = place; seen[place] = stamp; back[place] = -1;
			while (top) {
				const p = stack[--top], c = p >> 3;
				let a = Math.imul(p + 1, 0x9e3779b1); a ^= a >>> 15; a = Math.imul(a, 0x85ebca6b); a ^= a >>> 13;
				h1 = (h1 + a) | 0; h2 = (h2 + Math.imul(a ^ (a >>> 7), 0xc2b2ae35)) | 0;
				let u = ids[c] ^ (p & 7), v = Math.imul(ids[c], 31) + (p & 7);
				const at = c * 12;
				for (let k = 0; k < 8; k++) { const id = ids[near[at + k]]; u = Math.imul(u ^ id, 0x01000193); u ^= u >>> 15; v = Math.imul(v, 0x5bd1e995) + id | 0; v ^= v >>> 13; }
				for (let q = 0; q < this.dirs.length; q++) {
					const dir = this.dirs[q];
					const far = dir < 4 ? ids[near[at + 8 + dir]] : 0;
					let x = Math.imul(u ^ far ^ dir, 0x85ebca6b); x ^= x >>> 14;
					const y = (Math.imul(v ^ (far + dir * 77), 0x9e3779b1) >>> 0) % 2097152;
					const key = (x >>> 0) * 2097152 + y;
					let r = known.get(key);
					if (r === undefined) { r = this.learn(o, p, dir); known.set(key, r); }
					if (r === NOTHING) continue;
					if (r === EVENT) { events.push(p * 8 + dir); continue; }
					const to = ((r & 8 ? c + (dir === 0 ? -1 : dir === 1 ? -this.h : dir === 2 ? 1 : this.h) : c) << 3) | (r & 7);
					if (seen[to] !== stamp) { seen[to] = stamp; back[to] = p * 8 + dir; stack[top++] = to; }
				}
			}
			this.h1 = h1; this.h2 = h2;
		}
		// The steps from one place to another, breadth first through known walking.
		walk(o, from, to) {
			this.flood(o, from);
			const S = this.S, prev = new Map([[from, null]]), queue = [from];
			for (let q = 0; q < queue.length && !prev.has(to); q++) {
				const p = queue[q];
				for (const dir of this.dirs) {
					const r = this.learn(o, p, dir);
					if (r < WALK) continue;
					const c = p >> 3, n = ((r & 8 ? c + [-1, -this.h, 1, this.h, 0][dir] : c) << 3) | (r & 7);
					if (!prev.has(n)) { prev.set(n, [p, dir]); queue.push(n); }
				}
			}
			if (!prev.has(to)) return null;
			const out = [];
			for (let p = to; prev.get(p); p = prev.get(p)[0]) out.push(prev.get(p)[1]);
			return out.reverse();
		}
	}

	// How many pushes from each cell to each target for one crate alone on the board,
	// learnt by moving it about with the engine. Targets must be things that stay put.
	function learnDistances(job, walker, until) {
		const { g, info, packer } = job, S = g.S, cells = walker.cells, out = [];
		const count = (mask, o) => { const l = []; for (let i = 0; i < cells; i++) for (let w = 0; w < S; w++) if (o[i * S + w] & mask[w]) { l.push(i); break; } return l; };
		for (const w of g.wins) {
			if (w.allA || w.allB || w.kind === -1) continue;
			const flip = !meets(and(w.a, info.possible), info.varying);
			const mask = flip ? w.b : w.a, goal = flip ? w.a : w.b;       // mask: what moves; goal: where to
			if (flip && w.kind === 1 && false) continue;
			if (meets(and(goal, info.possible), info.varying) || meets(mask, g.player) || !meets(and(mask, info.possible), info.movers)) continue;
			const goals = count(goal, job.start), pieces = count(mask, job.start);
			if (!goals.length || !pieces.length || goals.length > 60) continue;
			const alone = Int32Array.from(job.start);
			const place = walker.lift(alone);
			for (const i of pieces) for (let k = 0; k < S; k++) alone[i * S + k] &= ~mask[k];
			// one search for all pieces of the same kind
			const kinds = new Map();
			for (const i of pieces) { const bits = []; for (let k = 0; k < S; k++) bits.push(job.start[i * S + k] & mask[k]); const k = bits.join(); if (!kinds.has(k)) kinds.set(k, { bits, at: [] }); kinds.get(k).at.push(i); }
			const table = { w, mask, goals, kinds: [], flip };
			for (const { bits, at } of kinds.values()) {
				const boards = [], cellOf = [], places = [], from = [], ids = new Map();
				const reach = (o, p) => {
					const c = count(mask, o);
					if (c.length !== 1) return -2;
					walker.flood(o, p);
					const id = c[0] + ',' + walker.h1 + ',' + walker.h2;
					if (ids.has(id)) return ids.get(id);
					const n = boards.length; ids.set(id, n);
					boards.push(Int32Array.from(o)); cellOf.push(c[0]); places.push(p); from.push([]);
					return n;
				};
				const o = new Int32Array(alone.length);
				for (const i of at) { o.set(alone); for (let k = 0; k < S; k++) o[i * S + k] |= bits[k]; reach(o, place); }
				let odd = false;
				for (let n = 0; n < boards.length; n++) {
					if (now() > until) return null;
					walker.flood(boards[n], places[n]);
					for (const e of walker.events.slice()) {
						const b = job.board;
						b.load(boards[n]); walker.put(b.objects, e >> 3);
						const f = b.move(e & 7);
						if (f & LEAVES) continue;
						o.set(b.objects);
						const p = walker.lift(o);
						if (p < 0) { odd = odd || (f & F.WIN) !== 0; continue; }
						const to = reach(o, p);
						if (to === -2) { odd = true; continue; }
						from[to].push(n);
					}
				}
				if (odd) return null;      // pieces that vanish or split: distances say too little
				const dist = goals.map(goalCell => {
					const d = new Int32Array(boards.length).fill(-1), best = new Int32Array(cells).fill(9999), queue = [];
					for (let n = 0; n < boards.length; n++) if (cellOf[n] === goalCell) { d[n] = 0; queue.push(n); }
					for (let q = 0; q < queue.length; q++) {
						const n = queue[q];
						if (d[n] < best[cellOf[n]]) best[cellOf[n]] = d[n];
						for (const m of from[n]) if (d[m] < 0) { d[m] = d[n] + 1; queue.push(m); }
					}
					return best;
				});
				table.kinds.push({ bits, dist });
			}
			out.push(table);
		}
		return out;
	}

	// Cheapest way to give every row its own column (Hungarian method). cost[r * m + c], n <= m.
	const U = new Float64Array(80), V = new Float64Array(80), P = new Int32Array(80), WAY = new Int32Array(80), MINV = new Float64Array(80), USED = new Uint8Array(80);
	function assign(cost, n, m) {
		U.fill(0); V.fill(0); P.fill(0);
		for (let i = 1; i <= n; i++) {
			P[0] = i;
			let j0 = 0;
			MINV.fill(Infinity); USED.fill(0);
			do {
				USED[j0] = 1;
				const i0 = P[j0];
				let delta = Infinity, j1 = 0;
				for (let j = 1; j <= m; j++) if (!USED[j]) {
					const cur = cost[(i0 - 1) * m + j - 1] - U[i0] - V[j];
					if (cur < MINV[j]) { MINV[j] = cur; WAY[j] = j0; }
					if (MINV[j] < delta) { delta = MINV[j]; j1 = j; }
				}
				for (let j = 0; j <= m; j++) if (USED[j]) { U[P[j]] += delta; V[j] -= delta; } else MINV[j] -= delta;
				j0 = j1;
			} while (P[j0] !== 0);
			do { const j1 = WAY[j0]; P[j0] = P[j1]; j0 = j1; } while (j0);
		}
		return -V[0];
	}

	class PushSearch {
		constructor(job, limitBytes, weight) {
			this.job = job; this.kind = 'push'; this.weight = weight || 3;
			this.done = false; this.end = null; this.win = null;
			const walker = this.walker = new Walker(job);
			const o = Int32Array.from(job.start);
			this.place0 = walker.lift(o);
			if (this.place0 < 0 || job.program.isRealtime || job.inputs.some(i => i.dir > 4)) { this.done = true; this.end = 'unsuitable'; this.store = { n: 0 }; return; }
			const { g, info } = job;
			const varying = minus(info.varying, g.player);
			this.packer = makePacker(g, Object.assign({}, info, { varying }), o.map((v, i) => v & ~info.varying[i % g.S]), walker.cells);
			this.W = this.packer.words + 2;
			this.store = new Store(this.W, limitBytes);
			this.key = new Int32Array(this.W);
			this.entry = new Int32Array(1024);
			this.cur = new Int32Array(o.length); this.nxt = new Int32Array(o.length);
			this.orders = ['greedy', 'novel', 'star'];
			this.queues = new Queues(3); this.novelty = new Novelty(this.packer);
			this.start0 = o; this.ready = false;
			this.stuck = new Map();
		}
		prepare() {
			this.ready = true;
			this.tables = null;
			try { this.tables = learnDistances(this.job, this.walker, now() + 250); } catch (e) { this.tables = null; }
			if (this.tables && !this.tables.length) this.tables = null;
			this.near = null;
			this.cur.set(this.start0);
			this.addPosition(this.start0, this.place0, -1, 0, 0);
		}
		// Estimate of the pushes left; -1 when some piece can never get home (on its own).
		guide(o, place) {
			const S = this.job.g.S, cells = this.walker.cells, h = this.walker.h;
			if (!this.tables) {
				this.walker.put(o, place);
				const v = this.job.guide(o);
				this.walker.lift(o);
				this.open = this.job.guide.open;
				return v;
			}
			let total = 0;
			this.open = 0;
			const px = ((place >> 3) / h) | 0, py = (place >> 3) % h;
			for (const t of this.tables) {
				const m = t.goals.length, at = [];
				let walkTo = 99;
				const cost = this.cost || (this.cost = new Float64Array(80 * 80));
				let n = 0, min = 9999;
				for (let i = 0; i < cells; i++) {
					let any = false;
					for (let w = 0; w < S; w++) if (o[i * S + w] & t.mask[w]) any = true;
					if (!any) continue;
					let kind = t.kinds[0];
					for (const k of t.kinds) { let ok = true; for (let w = 0; w < S; w++) if ((o[i * S + w] & t.mask[w]) !== k.bits[w]) ok = false; if (ok) { kind = k; break; } }
					let near = 9999;
					for (let j = 0; j < m; j++) { const d = kind.dist[j][i]; cost[n * m + j] = d; if (d < near) near = d; }
					if (near < min) min = near;
					if (near >= 9999 && t.w.kind === 1 && !t.flip) return -1;
					if (near) walkTo = Math.min(walkTo, Math.abs(((i / h) | 0) - px) + Math.abs(i % h - py));
					n++; at.push(i);
					if (n > 60) return 0;
				}
				if (t.w.kind === 0) { if (min >= 9999) return -1; total += min * 4; continue; }
				if (!n) continue;
				let v;
				if (n <= m) v = assign(cost, n, m);
				else {
					if (!t.flip) return -1;     // more pieces than places
					const c2 = this.cost2 || (this.cost2 = new Float64Array(80 * 80));
					for (let r = 0; r < n; r++) for (let j = 0; j < m; j++) c2[j * n + r] = cost[r * m + j];
					v = assign(c2, m, n);
				}
				if (v >= 9999) return -1;
				total += v * 4 + (walkTo < 99 ? walkTo * 0.25 : 0);
				if (v) { let off = 0; for (let r = 0; r < n; r++) { let z = false; for (let j = 0; j < m; j++) if (!cost[r * m + j]) z = true; if (!z) off++; } total += off * 2; this.open += off; }
			}
			return Math.round(total);
		}
		// Pieces touching each other that no longer move wherever the player stands, not all home.
		jammed(o, before) {
			const S = this.job.g.S, wk = this.walker, cells = wk.cells;
			for (const t of this.tables) {
				if (t.w.kind !== 1 || t.flip) continue;
				const is = i => { for (let w = 0; w < S; w++) if (o[i * S + w] & t.mask[w]) return true; return false; };
				for (let i = 0; i < cells; i++) {
					if (!is(i)) continue;
					let fresh = false;
					for (let w = 0; w < S; w++) if (o[i * S + w] !== before[i * S + w]) fresh = true;
					if (!fresh) continue;
					const group = [i], inside = new Set(group);
					for (let q = 0; q < group.length && group.length <= 12; q++) for (let k = 0; k < 8; k++) { const j = wk.near[group[q] * 12 + k]; if (j < cells && !inside.has(j) && is(j)) { inside.add(j); group.push(j); } }
					if (group.length > 12) continue;
					group.sort((a, b) => a - b);
					const id = group.map(c => { let r = c; for (let w = 0; w < S; w++) r += '/' + (o[c * S + w] & t.mask[w]); return r; }).join();
					let dead = this.stuck.get(id);
					if (dead === undefined) { dead = this.testJam(o, t, group); this.stuck.set(id, dead); }
					if (dead) return true;
				}
			}
			return false;
		}
		testJam(o, t, group) {
			const S = this.job.g.S, wk = this.walker, b = this.job.board, goals = new Set(t.goals);
			if (group.every(c => goals.has(c))) return false;
			const alone = Int32Array.from(this.start0);
			for (let i = 0; i < wk.cells; i++) for (let w = 0; w < S; w++) alone[i * S + w] &= ~t.mask[w];
			const free = Int32Array.from(alone);
			for (const c of group) for (let w = 0; w < S; w++) alone[c * S + w] |= o[c * S + w] & t.mask[w];
			const kind = this.place0 & 7, tried = new Set(), res = new Int32Array(alone.length);
			for (const c of group) for (let dir = 0; dir < 4; dir++) {
				const p = wk.near[c * 12 + [6, 4, 1, 3][dir]];      // the cell to push from
				if (p >= wk.cells || tried.has(p * 4 + dir)) continue;
				tried.add(p * 4 + dir);
				if (group.includes(p)) continue;
				b.load(alone);
				let solid = false;
				const pb = wk.kindBits[kind];
				for (const lm of this.job.g.layerMask) if (meets(pb, lm)) for (let w = 0; w < S; w++) if (alone[p * S + w] & lm[w]) solid = true;
				if (solid) continue;
				wk.put(b.objects, p * 8 + kind);
				this.job.random.seed(1);
				const f = b.move(dir);
				if (f & (F.WIN | LEAVES)) return false;
				res.set(b.objects);
				if (wk.lift(res) < 0 || !wk.same(res, alone)) return false;
			}
			return true;
		}
		addPosition(o, place, parent, edge, depth) {
			const wk = this.walker, key = this.key, W = this.W;
			const score = this.guide(o, place);
			if (score < 0) return;
			if (this.tables && parent >= 0 && this.jammed(o, this.cur)) return;
			wk.flood(o, place);
			this.packer.pack(o, key.subarray(0, W - 2));
			key[W - 2] = wk.h1; key[W - 1] = wk.h2;
			const id = this.store.add(key, parent, edge, depth);
			if (id < 0) return;
			if (id >= this.entry.length) { const a = new Int32Array(this.entry.length * 2); a.set(this.entry); this.entry = a; }
			this.entry[id] = place;
			const w = this.novelty.rate(o, this.cur, this.open || 0) - 1;
			this.queues.push(0, id, score * this.weight + depth);
			this.queues.push(1, id, w * 600 + Math.min(score, 599));
			this.queues.push(2, id, score + depth);
		}
		run(until) {
			const { job, walker } = this, { board, random } = job;
			if (!this.ready) this.prepare();
			while (!this.done) {
				if (now() >= until) return;
				const node = this.queues.pop();
				if (node < 0) { this.done = true; this.end = 'none-left'; return; }
				this.packer.unpack(this.store.keys, node * this.W, this.cur);
				walker.flood(this.cur, this.entry[node]);
				const events = walker.events.slice(), depth = this.store.depth[node] + 1;
				for (const e of events) {
					board.load(this.cur); walker.put(board.objects, e >> 3);
					random.seed(1);
					const f = board.move(e & 7);
					if (f & F.WIN) { this.win = this.path(node, e); if (this.win) return; continue; }
					if (f & LEAVES) { job.seen |= f; continue; }
					job.seen |= f;
					this.nxt.set(board.objects);
					const place = walker.lift(this.nxt);
					if (place < 0) continue;
					this.addPosition(this.nxt, place, node, e, depth);
				}
				if (this.store.full) { this.done = true; this.end = 'memory'; }
			}
		}
		path(node, e) {
			const chain = [[node, e]];
			for (let n = node; this.store.parent[n] >= 0; n = this.store.parent[n]) chain.push([this.store.parent[n], this.store.move[n]]);
			const out = [], { inputs } = this.job;
			for (const [n, edge] of chain.reverse()) {
				this.packer.unpack(this.store.keys, n * this.W, this.cur);
				const steps = this.walker.walk(this.cur, this.entry[n], edge >> 3);
				if (!steps) return null;
				for (const d of steps.concat(edge & 7)) out.push({ m: inputs.findIndex(i => i.dir === d), seed: 1 });
			}
			return out;
		}
	}

	// How one worker divides its time.
	const SHARES = { breadth: 1, push: 2, guided: 3, keys: 0.5 };

	// ---- the job ------------------------------------------------------------------
	class Job {
		constructor(program, level, options) {
			this.t0 = now(); this.spent = 0;
			this.options = options = options || {};
			const state = options.state || program.state;
			this.program = program; this.level = level;
			this.answer = null; this.best = null; this.finished = false; this.seen = 0;
			const g = this.g = readGame(state);
			const engine = options.engine || (typeof FastEngine !== 'undefined' ? FastEngine : null);
			this.random = makeRandom();
			this.first = new Int32Array(level.objects);
			this.inputs = this.listInputs(g, level.width * level.height);
			// Leave out rules that need something this level can never have.
			let info = this.info = readLevel(g, this.first, program.inputs);
			let no = quickNo(g, info, this.first);
			if (no) { this.finish('impossible', no); return; }
			if (engine && info.live.length < g.rules.length * 0.7) program = slice(state, g, info.live, engine) || program;
			this.board = program.board(level.width, level.height);
			this.board.setRandom(this.random.next);
			if (g.startTick) {
				// The level's own start-up turn, as the game plays it before the first move.
				this.random.seed(1);
				this.board.load(this.first);
				let f = this.board.turn(-1), n = 0;
				while ((f & F.AGAIN) && n++ < 500) {
					f = this.board.turn(-1);
					if (f & F.WIN) { this.best = []; this.finish('won', null, true); return; }
				}
				this.first = new Int32Array(this.board.objects);
				info = this.info = readLevel(g, this.first, program.inputs);
				no = quickNo(g, info, this.first);
				if (no) { this.finish('impossible', no); return; }
			}
			if (!this.inputs.length) { this.finish('impossible', 'no-moves'); return; }
			const S = g.S;
			this.dragging();
			this.start = this.first.map((v, i) => v & info.matter[i % S]);
			const base = this.start.map((v, i) => v & ~info.varying[i % S]);
			this.packer = makePacker(g, info, base, level.width * level.height);
			this.guide = makeGuide(g, info, base, this.start, level.width, level.height);
			this.hasMouse = this.inputs.some(i => i.dir > 4);
			this.filters = {};
			for (const i of this.inputs) if (i.id !== undefined && !this.filters[i.id]) this.filters[i.id] = clickFilter(g, info, base, i.id);
			if (!g.rigid) this.inputs = this.inputs.filter(i => i.id === undefined || i.up !== undefined || i.kind || this.filters[i.id].ever(i.coord));
			this.fullBoard = this.board;
			const less = engine && info.exact && !info.used.some(r => r.random) && info.used.length < info.live.length * 0.7 && slice(state, g, info.used, engine);
			if (less) { this.board = less.board(level.width, level.height); this.board.setRandom(this.random.next); }
			const bytes = (options.maxMB || 256) * 1048576;
			const wanted = options.strategy ? [].concat(options.strategy) : this.hasMouse ? ['breadth', 'guided', 'keys'] : ['breadth', 'push', 'guided'];
			this.searches = wanted.map(k => k === 'push' ? new PushSearch(this, bytes / wanted.length) : new Search(this, k, bytes / wanted.length));
			for (const s of this.searches) { s.used = 0; s.share = SHARES[s.kind] || 1; }
		}
		listInputs(g, cells) {
			const list = this.program.inputs.map(dir => ({ dir }));
			if (this.program.isRealtime) list.push({ dir: -1 });
			const m = g.mouse;
			this.drags = m.drag !== undefined;
			for (let c = 0; c < cells; c++) {
				if (m.left !== undefined) list.push(this.drags ? { dir: 5, coord: c, id: m.left, button: 'left', kind: 'press' } : { dir: 5, coord: c, id: m.left, up: m.up, button: 'left' });
				else if (m.clicks) list.push({ dir: 6, coord: c, button: 'left' });
				if (m.right !== undefined) list.push({ dir: 5, coord: c, id: m.right, up: m.rup, button: 'right' });
				else if (m.clicks) list.push({ dir: 7, coord: c, button: 'right' });
			}
			if (this.drags) {
				for (let step = 0; step < 4; step++) list.push({ dir: 5, id: m.drag, button: 'left', kind: 'drag', step });
				if (m.up !== undefined) list.push({ dir: 5, id: m.up, button: 'left', kind: 'release' });
			}
			return list;
		}
		dragging() { this.held = 0; }
		// Is this mouse input possible, and worth trying, here? held is the cell under the held mouse + 1.
		allowed(input, held, objects, guess) {
			if (input.kind === 'press') {
				if (held && this.g.mouse.up !== undefined) return false;
			} else if (input.kind === 'release') return held > 0;
			else if (input.kind === 'drag') {
				if (!held) return false;
				const h = this.level.height, x = ((held - 1) / h) | 0, y = (held - 1) % h;
				return [y > 0, x > 0, y < h - 1, x < this.level.width - 1][input.step];
			}
			return !guess || input.id === undefined || input.up !== undefined || this.filters[input.id].now(objects, input.coord);
		}
		// Plays one input. Keeps this.held, the cell the mouse is held down on.
		play(board, input) {
			if (input.dir !== 5) return board.move(input.dir, input.coord);
			const S = this.g.S;
			let coord = input.coord, all = 0;
			if (input.kind === 'drag') coord = this.held - 1 + [-1, -this.level.height, 1, this.level.height][input.step];
			else if (input.kind === 'release') coord = this.held - 1;
			this.coord = coord;
			for (const id of [input.id, input.up]) {
				if (id === undefined) continue;
				const before = this.spare || (this.spare = new Int32Array(board.objects.length));
				before.set(board.objects);
				board.objects[coord * S + (id >> 5)] |= 1 << (id & 31);
				let f = board.turn(5, coord), n = 0;
				all |= f;
				if (f & (F.CANCEL | LEAVES)) board.load(before);
				while ((f & F.AGAIN) && n++ < 500) all |= f = board.turn(-1);
				if (all & (F.WIN | LEAVES)) break;
			}
			if (this.drags) this.held = input.kind === 'release' ? 0 : coord + 1;
			return all & ~F.AGAIN;
		}
		// Plays an answer from the real start with nothing left out.
		check(path) {
			const b = this.fullBoard, drew = this.random.draws;
			let f = 0, found = null;
			b.load(this.first);
			this.held = 0;
			for (let i = 0; i < path.length; i++) {
				this.random.seed(path[i].seed);
				f = this.play(b, this.inputs[path[i].m]);
				path[i].coord = this.coord;
				if (f & F.WIN) { found = path.slice(0, i + 1); break; }
				if (f & LEAVES) break;
			}
			if (found) this.luck = this.random.draws !== drew && this.info.used.some(r => r.random);
			this.random.draws = drew;
			return found;
		}
		step(ms) {
			if (this.finished) return true;
			const t = now(), end = t + ms;
			while (!this.finished && now() < end) {
				const open = this.searches.filter(s => !s.done);
				if (!open.length) { this.finish(this.best ? 'won' : 'unknown', this.best ? null : this.why || 'memory'); break; }
				const s = open.reduce((a, b) => (b.used / b.share < a.used / a.share ? b : a)), t1 = now();
				s.run(Math.min(end, t1 + 20));
				s.used += now() - t1;
				if (s.win) {
					const path = this.check(s.win);
					s.win = null;
					if (path && (!this.best || path.length < this.best.length)) this.best = path;
					if (!path) { this.wrong = (this.wrong || 0) + 1; if (s.kind === 'push') s.misses = (s.misses || 0) + 1; if (s.misses > 3) s.done = true; }
					else if (s.kind === 'breadth') { this.finish('won', null, this.exact()); break; }
				}
				if (s.done && s.end === 'shortest') { this.finish('won', null, this.exact()); break; }
				if (s.done && s.end === 'all') {
					if (this.best) { if (s.kind === 'breadth') this.finish('won', null, this.exact()); }
					else if (this.exact() && !this.wrong) this.finish('impossible', 'all-positions-tried');
					else { this.why = this.seen & (F.GOTO | F.LINK) ? 'leaves-level' : this.random.draws ? 'random' : 'inexact'; if (s.kind === 'breadth') this.finish('unknown', this.why); }
				}
			}
			this.spent += now() - t;
			return this.finished;
		}
		// Has every outcome of every move been looked at, with nothing guessed?
		exact() {
			return this.info.exact && !this.random.draws && !(this.seen & (F.GOTO | F.LINK | F.LOOPED))
				&& !((this.seen & F.RESTART) && (this.seen & F.CHECKPOINT))
				&& this.g.mouse.drag === undefined && this.g.mouse.rdrag === undefined;
		}
		finish(status, reason, shortest) { this.finished = true; this.status = status; this.reason = reason || undefined; this.shortest = !!shortest; }
		result() {
			const status = this.finished ? this.status : this.best ? 'won' : 'unknown';
			const r = { status, shortest: !!this.shortest, positions: this.searches ? this.searches.reduce((n, s) => n + s.store.n, 0) : 0, ms: this.spent, luck: !!this.luck };
			if (status === 'won') {
				const h = this.level.height;
				r.movesDetail = this.best.map(p => { const i = this.inputs[p.m]; const c = i.coord === undefined ? p.coord : i.coord; return i.button ? { x: (c / h) | 0, y: c % h, button: i.button, kind: i.kind, dir: i.dir, seed: p.seed } : { dir: i.dir, seed: p.seed }; });
				r.moves = this.best.map(p => { const i = this.inputs[p.m]; return i.button ? (i.kind === 'drag' ? '-' : i.kind === 'release' ? '^' : '*') : i.dir < 0 ? '.' : LETTERS[i.dir]; }).join('');
			} else r.reason = this.finished ? this.reason : 'time';
			return r;
		}
	}
	return { start: (program, level, options) => new Job(program, level, options), readGame, readLevel, setClock(f) { now = f; } };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = LiveSolver;
