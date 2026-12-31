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
		const mouseLayers = layerMask.map(lm => ['lmbID', 'rmbID', 'lmbupID', 'rmbupID', 'dragID', 'rdragID'].some(k => state[k] !== undefined && has(lm, state[k])));
		const rules = [];
		let rigid = false, once = false;
		const take = (groups, late) => groups.forEach(group => group.forEach(r => {
			if (r.isRigid) rigid = true;
			if (r.isOnce) once = true;
			const cells = [];
			let random = r.isRandom;
			let gap = false;
			for (let ri = 0; ri < r.patterns.length; ri++) for (let at = 0; at < r.patterns[ri].length; at++) {
				const c = r.patterns[ri][at];
				if (!c.objectsPresent) { gap = true; continue; } // an ellipsis
				const present = words(c.objectsPresent), missing = words(c.objectsMissing), any = c.anyObjectsPresent.map(words);
				const cell = { row: ri, at, present, missing, any, needs: [], reads: [], writes: null };
				const mp = c.movementsPresent.data, mm = c.movementsMissing.data;
				if (!isEmpty(mp) || !isEmpty(mm)) for (let l = 0; l < layers; l++) {
					const p = moveOf(mp, l);
					if (p) cell.needs.push([l, p]);
					if (p || moveOf(mm, l)) cell.reads.push(l);
				}
				const x = c.replacement;
				if (x) {
					const set = words(x.objectsSet), clear = words(x.objectsClear), pick = x.randomEntityMask.data;
					const w = { set, clear, moves: [], layers: [], before: null, pick: words(pick), spins: !isEmpty(x.randomDirMask.data) };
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
						// A click object lies on top of whatever its layer holds.
						if (meets(present, lm) && !mouseLayers[l]) for (let k = 0; k < S; k++) before[k] |= present[k] & lm[k];
						else {
							const only = any.filter(a => within(a, lm));
							for (let k = 0; k < S; k++) if (lm[k]) { let v = lm[k] & ~missing[k]; for (const a of only) v &= a[k]; before[k] |= v; }
						}
					}
					w.gone = new Int32Array(S); w.made = new Int32Array(S);
					for (let k = 0; k < S; k++) { w.gone[k] = clear[k] & before[k] & ~(set[k] & ~w.pick[k] & present[k]); w.made[k] = set[k] & ~present[k]; }
					cell.writes = w;
				}
				cells.push(cell);
			}
			rules.push({ dir: r.direction, gap, source: r, cells, late, line: r.lineNumber, commands: r.commands.map(c => c[0]), random });
		}));
		take(state.rules, false);
		take(state.lateRules, true);
		const meta = state.default_metadata || state.metadata;
		const layerOf = new Int32Array(state.objectCount);
		for (let l = 0; l < layers; l++) for (let o = 0; o < state.objectCount; o++) if (has(layerMask[l], o)) layerOf[o] = l;
		g = {
			S, layers, layerMask, layerOf, rules, rigid, once, meta, subs: !!(state.subroutines && state.subroutines.length), count: state.objectCount,
			player: words(state.playerMask),
			wins: (state.winconditions || []).map(w => ({ kind: w[0], a: words(w[1]), b: words(w[2]), allA: !!w[4], allB: !!w[5] })),
			startTick: 'run_rules_on_level_start' in meta,
			mouse: { left: 'mouse_left' in meta ? state.lmbID : undefined, right: 'mouse_right' in meta ? state.rmbID : undefined,
				up: 'mouse_up' in meta ? state.lmbupID : undefined, rup: 'mouse_rup' in meta ? state.rmbupID : undefined,
				drag: 'mouse_drag' in meta ? state.dragID : undefined, rdrag: 'mouse_rdrag' in meta ? state.rdragID : undefined, clicks: !!meta.mouse_clicks },
		};
		g.anyMouse = g.mouse.clicks || Object.values(g.mouse).some(v => typeof v === 'number');
		g.loops = [state.loopPoint, state.lateLoopPoint].some(l => l && Object.keys(l).some(k => l[k] >= 0));
		gameCache.set(state, g);
		return g;
	}

	// ---- what can happen in this level ---------------------------------------
	const STEERS = new Set(['win', 'cancel', 'restart', 'undo', 'goto', 'link', 'quit', 'again', 'gosub', 'checkpoint']);
	// Look-alikes: objects on one layer that nothing that counts tells apart (which way
	// the player faces, frames of a flame). alike[o] is the one that stands for o.
	// `used` are the rules that count: each reads, or clears, all of a set or none.
	function splitAlike(g, possible, used, alike) {
		const parts = new Map();
		for (let o = 0; o < g.count; o++) if (has(possible, o)) { const l = parts.get(alike[o]); if (l) l.push(o); else parts.set(alike[o], [o]); }
		const big = [...parts.values()].filter(l => l.length > 1);
		if (!big.length) return false;
		const name = big.map(l => l.map(() => []));
		const seen = new Set();
		let n = 0;
		const by = m => {
			const k = m.join();
			if (seen.has(k)) return;
			seen.add(k); n++;
			for (let q = 0; q < big.length; q++) for (let j = 0; j < big[q].length; j++) if (has(m, big[q][j])) name[q][j].push(n);
		};
		for (const r of used) for (const c of r.cells) { by(c.present); by(c.missing); c.any.forEach(by); if (c.writes) by(c.writes.clear); }
		let changed = false;
		big.forEach((l, q) => {
			const first = new Map();
			l.forEach((o, j) => { const k = name[q][j].join(); if (!first.has(k)) first.set(k, o); if (alike[o] !== first.get(k)) { alike[o] = first.get(k); changed = true; } });
		});
		return changed;
	}
	// Does this rule only ever swap look-alikes? Then it changes nothing that counts.
	function onlySwaps(g, r, alike, mayMove) {
		if (r.source.isRandom || r.commands.some(c => STEERS.has(c))) return false;
		for (const c of r.cells) {
			const w = c.writes;
			if (!w) continue;
			for (const l of w.layers) {
				const need = c.needs.find(n => n[0] === l), set = w.moves.find(m => m[0] === l);
				if (!mayMove[l] && !set) continue;      // stops what never moves
				if (!need || !set || need[1] !== set[1] || (need[1] & (need[1] - 1))) return false;
			}
			for (let l = 0; l < g.layers; l++) {
				const lm = g.layerMask[l];
				if (!meets(w.set, lm) && !meets(w.clear, lm)) continue;
				const set = and(w.set, lm);
				let kind = -1;
				for (let o = 0; o < g.count; o++) if (has(set, o)) { if (kind < 0) kind = alike[o]; else if (kind !== alike[o]) return false; }
				// what is surely there before: one that is present, or one of a set
				const was = [and(c.present, lm), ...c.any].find(m => !isEmpty(m) && within(m, lm));
				if (!was) { if (kind < 0 && !meets(and(w.clear, w.before), lm)) continue; return false; }
				let old = -1;
				for (let o = 0; o < g.count; o++) if (has(was, o)) { if (old < 0) old = alike[o]; else if (old !== alike[o]) return false; }
				if (kind < 0) { if (meets(w.gone, lm) || meets(and(w.clear, was), lm)) return false; } else if (kind !== old) return false;
			}
		}
		return true;
	}

	function readLevel(g, objects, inputs, plain) {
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
		const again = live1.some(r => r.commands.includes('again'));
		// Begin by taking all on a layer that wins and the player don't tell apart as
		// alike, leave out the rules that then do nothing, and split them by what the
		// rest reads, until nothing more is split. What is left is safe: a rule that
		// counts can't tell two boards apart that differ in look-alikes only.
		const alike = new Int32Array(g.count);
		const fixed = new Set(Object.values(g.mouse).filter(v => typeof v === 'number'));
		{
			const first = new Map();
			for (let o = 0; o < g.count; o++) {
				alike[o] = o;
				if (plain || g.rigid || !has(possible, o) || fixed.has(o)) continue;
				const k = [g.layerOf[o], has(g.player, o), ...g.wins.map(w => has(w.a, o) + 2 * has(w.b, o))].join();
				if (first.has(k)) alike[o] = first.get(k); else first.set(k, o);
			}
		}
		let matter, used, swaps;
		do {
			swaps = new Set(plain || g.rigid ? [] : live1.filter(r => onlySwaps(g, r, alike, mayMove)));
			[matter, used] = relevant();
		} while (splitAlike(g, possible, used, alike));
		function relevant() {
			const matter = new Int32Array(S), moveMatters = new Uint8Array(g.layers);
			orInto(matter, g.player);
			for (const w of g.wins) { orInto(matter, w.a); if (w.b.some((v, i) => possible[i] & ~v)) orInto(matter, w.b); }
			if (g.rigid || plain) matter.fill(-1);
			const used = new Set();
			let changed = true;
			while (changed) {
				changed = false;
				for (let l = 0; l < g.layers; l++) {
					const here = and(g.layerMask[l], possible);
					if (!meets(here, movers)) continue;
					if (!moveMatters[l] && meets(and(here, matter), movers)) { moveMatters[l] = 1; changed = true; }
					if (moveMatters[l] && orInto(matter, here)) changed = true;
				}
				for (const r of live1) {
					if (used.has(r) || swaps.has(r)) continue;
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
			return [matter, used];
		}
		const kinds = new Map();
		for (let o = 0; o < g.count; o++) if (alike[o] !== o) { let k = kinds.get(alike[o]); if (!k) kinds.set(alike[o], k = { to: alike[o], mask: new Int32Array(S) }); add(k.mask, o); }
		// Does chance decide anything that counts? Picking one of several look-alikes doesn't.
		const chancy = [...used].some(r => r.random && (r.source.isRandom || r.cells.some(c => {
			if (!c.writes) return false;
			if (c.writes.spins) return true;
			let kind = -1;
			for (let o = 0; o < g.count; o++) if (has(c.writes.pick, o)) { if (kind >= 0 && kind !== alike[o]) return true; kind = alike[o]; }
			return false;
		})));
		// The board shows one object for all of its look-alikes: when any of them can change, so can that one.
		for (const k of kinds.values()) if (meets(k.mask, varying)) add(varying, k.to);
		const dropped = minus(and(varying, possible), matter);
		return { possible, varying, movers, gone, made, matter, live: live1, used: [...used], again, alike: [...kinds.values()], chancy, swaps: swaps.size,
			exact: ((isEmpty(dropped) && ![...kinds.values()].some(k => meets(k.mask, varying) || has(varying, k.to))) || !(again || g.once)) && !(g.loops && live1.some(r => !used.has(r) && r.cells.some(c => c.writes))), commands: new Set([].concat(...live1.map(r => r.commands))) };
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
		// A win may also come from leaving the level, and a subroutine can run its rules at other times.
		if (canCommand || g.subs || info.commands.has('goto') || info.commands.has('link')) return null;
		// A click adds an object, and can clear others from its layer, without any rule: prove nothing here.
		if (g.mouse.clicks || Object.values(g.mouse).some(v => typeof v === 'number')) return null;
		const bits = mask => { let n = 0; for (let i = 0; i < objects.length; i++) for (let v = objects[i] & mask[i % S]; v; v &= v - 1) n++; return n; };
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
				// Targets on two layers can share a cell and part later, so cells say nothing about how many there are.
				const layersB = new Set();
				for (let o = 0; o < g.count; o++) if (has(w.b, o)) layersB.add(g.layerOf[o]);
				if (layersB.size === 1 && !gainsClass(info, w.b, g) && nA > bits(w.b)) return 'too-few-targets';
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
			if (w && meets(and(w.gone, info.possible), mask) && !meets(minus(w.set, w.pick), mask)) {
				return true;
			}
		}
		return false;
	}
	// By layer: pieces on two layers may lie in one cell.
	function gainsClass(info, mask, g) {
		for (const r of info.live) for (const c of r.cells) {
			const w = c.writes;
			if (w) for (const lm of g.layerMask) { const m = and(mask, lm); if (meets(w.made, m) && !meets(c.present, m)) return true; }
		}
		return false;
	}


	// ---- positions that can't be won any more: too few pieces left ---------------
	// "All A on B" needs, for every cell with an A, a B of its own in that cell. Why too few
	// B is final:
	// 1. The number of A never falls (losesClass: no rule takes one away without putting one back,
	//    and A are on one layer or never move, so two can't end up in one cell).
	// 2. `have` holds B and everything that can still turn into B. Moving makes and destroys
	//    nothing, so only what rules write can change its number. source() goes through every rule
	//    that can ever run, part by part: each `have` object a part writes must take the place of
	//    one surely there on that cell and layer, or be matched by one the same part surely
	//    removes. What it may come from is added to `have` until nothing changes. If one can come
	//    from nothing, there is no test for this goal. Where two parts of a rule might meet
	//    in one cell, what a part removes isn't counted, and `random` counts as writing all it may choose.
	// 3. So the number of `have` never rises and the need never falls: once there are too few,
	//    every later position has too few, also between the turns of an `again`.
	// Goals whose B differ need separate pieces, so their needs add up, but only when source() holds
	// for what they draw on together. "Some A on B" needs one of each in the same way. Restart, undo
	// and leaving the level are not followed from a position, so they bring nothing back.
	// None of this is used with the mouse (a click adds objects), `win` rules or subroutines,
	// or where a rule can leave by goto or link: positions called lost are not looked into, so
	// such a way out would go unseen.
	// Returns a test of a board, true when it is lost for good, or null.
	function makeSupply(g, info) {
		const mouse = Object.values(g.mouse).filter(v => typeof v === 'number');
		if (['win', 'goto', 'link'].some(c => info.commands.has(c)) || g.subs || mouse.length || g.mouse.clicks) return null;      // not shown to hold for clicks yet
		const S = g.S, wide = m => m.reduce((n, v) => { for (let x = v; x; x &= x - 1) n++; return n; }, 0);
		// everything that can become one of `mask`, or null when there may be more of them one day
		function source(mask) {
			const have = and(mask, info.possible);
			for (let again = true; again;) {
				again = false;
				// The board holds one object in place of all its look-alikes, so all of them count.
				for (const k of info.alike) if (meets(k.mask, have) || has(have, k.to)) { orInto(have, k.mask); add(have, k.to); }
				if (mouse.some(id => has(have, id))) return null;      // a click brings these from nowhere
				for (const r of info.live) {
					let more = new Map();        // by row: made where there surely was none, minus taken away
					for (const c of r.cells) {
						const w = c.writes;
						if (!w) continue;
						for (let l = 0; l < g.layers; l++) {
							const lm = g.layerMask[l], mine = and(have, lm);
							if (isEmpty(mine)) continue;
							const was = [and(c.present, lm), ...c.any].find(m => !isEmpty(m) && within(m, lm));   // surely there before
							const sure = was && within(and(was, info.possible), mine);
							if (meets(w.set, mine)) { if (!sure) more.set(c.row, (more.get(c.row) || []).concat({ was })); }
							else if (sure && within(and(was, info.possible), w.clear)) more.set(c.row, (more.get(c.row) || []).concat({ less: true }));
						}
					}
					for (const [row, list] of more) {
						const plus = list.filter(x => !x.less);
						// Two parts of a rule may match the same cell. If another part puts something
						// back there, what this part takes away isn't surely gone.
						const back = r.cells.some(c => c.row !== row && c.writes && meets(c.writes.set, have));
						if (back && plus.length) { for (const x of plus) { if (!x.was) return null; if (orInto(have, and(x.was, info.possible))) again = true; } continue; }
						if (plus.length <= list.length - plus.length) continue;
						for (const x of plus) { if (!x.was) return null; if (orInto(have, and(x.was, info.possible))) again = true; }
					}
				}
			}
			return have;
		}
		const parts = [];
		for (const w of g.wins) {
			if (w.allA || w.allB) continue;
			if (w.kind === 1 && meets(w.a, info.possible) && !losesClass(info, w.a) && w.b.some(v => v !== -1) && !within(info.possible, w.b)) {
				const layers = new Set();
				for (let o = 0; o < g.count; o++) if (has(w.a, o) && has(info.possible, o)) layers.add(g.layerOf[o]);
				const have = layers.size > 1 && meets(w.a, info.movers) ? null : source(w.b);      // two layers: pieces may end up in one cell
				if (have) parts.push({ a: [w.a], b: w.b, have });
			}
			if (w.kind === 0) for (const m of [w.a, w.b]) if (!within(info.possible, m)) { const have = source(m); if (have) parts.push({ a: null, have }); }
		}
		// Pieces that several goals compete for: together they need the sum.
		const all = parts.slice();
		for (const p of parts.filter(p => p.a)) {
			const group = [p], have = p.have.slice();
			for (let more = true; more;) { more = false; for (const q of parts) if (q.a && !group.includes(q) && meets(q.have, have) && !group.some(x => meets(x.b, q.b))) { group.push(q); orInto(have, q.have); more = true; } }
			if (group.length > 1) {
				// Each supply alone can't grow, but one piece might turn into a piece for each
				// goal: the sum has to be shown not to grow too.
				const joint = source(have);
				if (joint) all.push({ a: group.map(q => q.a[0]), have: joint });
			}
		}
		// No use where none of them can go and no more are ever needed.
		const use = all.filter(p => meets(p.have, info.gone) || (p.a && p.a.some(a => meets(a, info.made))));
		if (!use.length) return null;
		const bits = v => { v -= (v >>> 1) & 0x55555555; v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24; };
		const list = use.map(p => ({ have: p.have, words: [...p.have.keys()].filter(w => p.have[w]), fixed: p.a && p.a.every(a => !meets(and(a, info.possible), info.varying)), need: -1, a: p.a }));
		const cellsWith = (o, m) => { let n = 0; for (let i = 0; i < o.length; i += S) for (let w = 0; w < S; w++) if (o[i + w] & m[w]) { n++; break; } return n; };
		return o => {
			for (const p of list) {
				let need = p.need;
				if (need < 0) { need = p.a ? p.a.reduce((n, a) => n + cellsWith(o, a), 0) : 1; if (!p.a || p.fixed) p.need = need; }
				let n = 0;
				for (const w of p.words) { const m = p.have[w]; for (let i = w; i < o.length && n < need; i += S) { const v = o[i] & m; if (v) n += bits(v); } }
				if (n < need) return true;
			}
			return false;
		};
	}

	// Puts the one that stands for them in place of every look-alike.
	function makeNormal(info, S) {
		const w = [], m = [], tw = [], tb = [];
		for (const k of info.alike) for (let q = 0; q < S; q++) if (k.mask[q]) { w.push(q); m.push(k.mask[q]); tw.push(k.to >> 5); tb.push(1 << (k.to & 31)); }
		if (!w.length) return null;
		return o => {
			for (let k = 0; k < w.length; k++) {
				const q = w[k], mask = m[k], a = tw[k] - q, bit = tb[k];
				for (let i = q; i < o.length; i += S) if (o[i] & mask) { o[i] &= ~mask; o[i + a] |= bit; }
			}
		};
	}

	// ---- positions, made small --------------------------------------------------
	// Two ways: every changeable layer of every cell in as few bits as it needs, or,
	// for big boards, a list of the words that differ from the start.
	function makePacker(g, info, base, start) {
		const S = g.S, cells = base.length / S, fields = [];
		const mask = info.varying.map((v, w) => v & info.matter[w] & info.possible[w]);
		const which = [];
		for (let w = 0; w < S; w++) if (mask[w]) which.push(w);
		const from = start.map((v, i) => v & mask[i % S]);
		let bit = 0, word = 0;
		for (let i = 0; i < cells && word < 64; i++) for (let l = 0; l < g.layers; l++) {
			// A layer that holds something unchangeable in this cell never changes here.
			let fixed = false;
			for (const w of which) if (base[i * S + w] & g.layerMask[l][w]) fixed = true;
			if (fixed) continue;
			for (const w of which) {
				const m = g.layerMask[l][w] & mask[w];
				if (!m) continue;
				const low = 31 - Math.clz32(m & -m), high = 31 - Math.clz32(m);
				const size = 32 - Math.clz32(high - low + 1);
				if (bit + size > 32) { word++; bit = 0; }
				fields.push(i * S + w, m, low, word, bit, (2 ** size - 1) | 0);
				bit += size;
			}
		}
		const common = { start: from, mask, which: Int32Array.from(which), S, cells };
		if (word >= 64) return Object.assign(common, {
			room: cells * which.length * 2,
			pack(o, out) {
				let n = 0;
				for (let q = 0; q < which.length; q++) {
					const w = which[q], m = mask[w];
					for (let i = w; i < o.length; i += S) { const v = o[i] & m; if (v !== from[i]) { out[n++] = i; out[n++] = v; } }
				}
				return n;
			},
			unpack(keys, at, end, o) {
				o.set(base);
				for (let q = 0; q < which.length; q++) for (let i = which[q]; i < o.length; i += S) o[i] |= from[i];
				for (let k = at; k < end; k += 2) o[keys[k]] = base[keys[k]] | keys[k + 1];
			},
		});
		const f = Int32Array.from(fields), n = f.length, W = word + 1;
		return Object.assign(common, {
			room: W,
			pack(objects, out) {
				for (let k = 0; k < W; k++) out[k] = 0;
				for (let k = 0; k < n; k += 6) {
					const v = objects[f[k]] & f[k + 1];
					if (v) out[f[k + 3]] |= (32 - Math.clz32(v) - f[k + 2]) << f[k + 4];
				}
				return W;
			},
			unpack(keys, at, end, objects) {
				objects.set(base);
				for (let k = 0; k < n; k += 6) {
					const v = (keys[at + f[k + 3]] >>> f[k + 4]) & f[k + 5];
					if (v) objects[f[k]] |= 1 << (v - 1 + f[k + 2]);
				}
			},
		});
	}

	// Every position met, with how it was reached. Compared word for word.
	class Store {
		constructor(limitBytes) {
			this.n = 0; this.size = 1024; this.limit = limitBytes;
			this.keys = new Int32Array(16384);
			this.at = new Int32Array(this.size + 1);
			this.hash = new Int32Array(this.size);
			this.parent = new Int32Array(this.size);
			this.move = new Int32Array(this.size);
			this.depth = new Int32Array(this.size);
			this.table = new Int32Array(4096);
		}
		grow() {
			const size = this.size * 2;
			for (const k of ['at', 'hash', 'parent', 'move', 'depth']) {
				const a = new Int32Array(k === 'at' ? size + 1 : size);
				a.set(this[k]); this[k] = a;
			}
			this.size = size;
			const t = new Int32Array(size * 4), mask = t.length - 1;
			for (let i = 0; i < this.n; i++) { let h = this.hash[i] & mask; while (t[h]) h = (h + 1) & mask; t[h] = i + 1; }
			this.table = t;
		}
		// index of the position, or -1 - index when it was already there
		add(key, len, parent, move, depth) {
			let h = 0x9e3779b9 | 0;
			for (let i = 0; i < len; i++) { h = Math.imul(h ^ key[i], 0x85ebca6b); h ^= h >>> 15; }
			h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
			if (this.n === this.size) this.grow();
			const mask = this.table.length - 1, at = this.at;
			let p = h & mask, e;
			while ((e = this.table[p])) {
				if (this.hash[e - 1] === h) {
					const a = at[e - 1];
					if (at[e] - a === len) {
						const keys = this.keys;
						let i = 0;
						while (i < len && keys[a + i] === key[i]) i++;
						if (i === len) return -e;
					}
				}
				p = (p + 1) & mask;
			}
			const n = this.n++, a = at[n];
			if (a + len > this.keys.length) {
				const most = Math.max(this.limit >> 2, a + len);
				const k = new Int32Array(Math.max(a + len, Math.min(this.keys.length * 2, most)));
				k.set(this.keys); this.keys = k;
			}
			this.table[p] = n + 1;
			this.hash[n] = h; this.parent[n] = parent; this.move[n] = move; this.depth[n] = depth;
			for (let i = 0; i < len; i++) this.keys[a + i] = key[i];
			at[n + 1] = a + len;
			return n;
		}
		get full() { return this.at[this.n] * 4 + this.n * 36 >= this.limit; }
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

	// Games that win by a rule with `win`: what has to be true for it, worked out
	// backwards. A marker that isn't there yet stands for whatever makes it; a rule
	// that wipes it out, or stops the winning move, must not match. Only a guide.
	// Returns ways to win: [{near: [[mask, mask...]...], none: [cell...]}]
	function winningRules(g, info, start) {
		const S = g.S, there = new Int32Array(S), LIMIT = 6;
		for (let i = 0; i < start.length; i++) there[i % S] |= start[i];
		const everywhere = new Int32Array(S).fill(-1);
		for (let i = 0; i < start.length; i += S) for (let w = 0; w < S; w++) everywhere[w] &= start[i + w];
		const single = m => { let n = 0; for (const v of m) for (let x = v; x; x &= x - 1) n++; return n; };
		const rowsOf = r => { const rows = []; for (const c of r.cells) (rows[c.row] = rows[c.row] || []).push(c); return rows.filter(Boolean); };
		const objectsOf = m => { const o = []; for (let i = 0; i < g.count; i++) if (has(m, i)) o.push(i); return o; };
		const makers = o => info.live.filter(r => r.cells.some(c => c.writes && has(c.writes.made, o)) && !r.cells.some(c => has(c.present, o)));
		const plain = m => meets(m, there) && !within(m, everywhere);
		function against(o, none) {
			for (const r of info.live) {
				if (!r.cells.some(c => c.writes && has(c.writes.gone, o) && has(c.present, o))) continue;
				for (const row of rowsOf(r)) if (row.length === 1 && !has(row[0].present, o) && (plain(row[0].present) || row[0].any.some(plain))) none.push(row[0]);
			}
		}
		function expand(r, depth, seen) {
			let ways = [{ near: [], none: [] }];
			for (const row of rowsOf(r)) {
				const sets = [];
				for (const c of row) {
					for (const o of objectsOf(c.present)) {
						const one = new Int32Array(S); add(one, o);
						if (has(everywhere, o)) continue;
						if (has(there, o)) { sets.push(one); continue; }
						if (seen.has(o) || depth > 4) continue;
						const none = []; against(o, none);
						const more = [], next = new Set(seen).add(o);
						for (const m of makers(o).slice(0, LIMIT)) for (const w of expand(m, depth + 1, next)) more.push({ near: w.near, none: w.none.concat(none) });
						if (more.length) ways = [].concat(...ways.map(a => more.slice(0, LIMIT).map(b => ({ near: a.near.concat(b.near), none: a.none.concat(b.none) })))).slice(0, LIMIT * 2);
					}
					for (const a of c.any) if (plain(a)) sets.push(a);
				}
				if (sets.length) for (const w of ways) w.near.push(sets);
			}
			return ways;
		}
		let ways = [];
		for (const r of info.live) {
			if (!r.commands.includes('win')) continue;
			const found = expand(r, 0, new Set());
			// Rules about the same things side by side that stop the move until something is done.
			for (const w of found) for (const q of info.live) {
				if (q === r || q.commands.includes('win')) continue;
				const rows = rowsOf(q);
				if (rows.length < 2 || !w.near.length) continue;
				const about = w.near[0];
				const hit = rows.find(row => about.length > 1 && about.every(m => row.some(c => meets(c.present, m) || c.any.some(a => meets(a, m)))));
				if (!hit || !(q.commands.includes('cancel') || hit.some(c => c.needs.length && c.writes && !c.writes.moves.length))) continue;
				for (const row of rows) if (row !== hit && row.length === 1 && (plain(row[0].present) || row[0].any.some(plain))) w.none.push(row[0]);
			}
			ways.push(...found);
		}
		const names = new Set();
		ways = ways.filter(w => { const k = JSON.stringify([w.near.map(n => n.map(m => [...m])), w.none.map(c => [[...c.present], [...c.missing]])]); if (names.has(k)) return false; names.add(k); return w.near.length || w.none.length; });
		for (const w of ways) {
			const k = new Set();
			w.none = w.none.filter(c => { const n = [c.present, c.missing, ...c.any].join('|'); if (k.has(n)) return false; k.add(n); return true; });
			for (const n of w.near) n.sort((a, b) => single(a) - single(b));
		}
		return ways.slice(0, 12);
	}

	// ---- how far from won, as a guide only -------------------------------------
	function makeGuide(g, info, base, start, width, height) {
		const S = g.S, cells = width * height, FAR = width + height;
		// Is any (all) of these in cell i? Looks only at the words that can hold them.
		const lookup = (mask, all) => {
			const ws = [], ms = [];
			for (let w = 0; w < S; w++) { const m = all ? mask[w] : mask[w] & info.possible[w]; if (m) { ws.push(w); ms.push(m); } }
			if (!ws.length) return () => !!all;
			const w0 = ws[0], m0 = ms[0], w1 = ws[1], m1 = ms[1];
			if (all) return (o, i) => { for (let k = 0; k < ws.length; k++) if ((o[i * S + ws[k]] & ms[k]) !== ms[k]) return false; return true; };
			if (ws.length === 1) return (o, i) => (o[i * S + w0] & m0) !== 0;
			if (ws.length === 2) return (o, i) => (o[i * S + w0] & m0) !== 0 || (o[i * S + w1] & m1) !== 0;
			return (o, i) => { for (let k = 0; k < ws.length; k++) if (o[i * S + ws[k]] & ms[k]) return true; return false; };
		};
		const dist = (i, j) => Math.abs(((i / height) | 0) - ((j / height) | 0)) + Math.abs(i % height - j % height);
		const player = lookup(g.player);
		// the cells where something of this kind can be: not those taken for good by something else
		const spots = (mask, all) => {
			const out = [], is = lookup(mask, all);
			for (let i = 0; i < cells; i++) {
				let open = is(base, i) || is(start, i);
				for (let l = 0; l < g.layers && !open; l++) {
					let mine = false, taken = false;
					for (let k = 0; k < S; k++) { if (mask[k] & g.layerMask[l][k] & (info.movers[k] | info.made[k]) & info.possible[k]) mine = true; if (base[i * S + k] & g.layerMask[l][k]) taken = true; }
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
			const goalsB = field ? [...field.keys()].filter(i => !field[i]) : null;
			return { kind: w.kind, inA, inB, field, goalsB, spotsA: spots(w.a, w.allA), spotsB: spots(w.b, w.allB), playerA: meets(w.a, g.player) };
		});
		const players = [], as = [], bs = [];
		const steps = new Map();
		// steps from a cell to the nearest thing that never moves, round what never moves
		const solid = new Int32Array(S);
		for (let o = 0; o < g.count; o++) if (has(g.player, o) && has(info.movers, o)) orInto(solid, g.layerMask[g.layerOf[o]]);
		const fieldTo = mask => {
			const k = mask.join();
			if (steps.has(k)) return steps.get(k);
			let field = null;
			if (!meets(and(mask, info.possible), info.varying)) {
				const is = lookup(mask);
				field = new Int32Array(cells).fill(FAR * 2);
				const queue = [];
				for (let i = 0; i < cells; i++) if (is(start, i)) { field[i] = 0; queue.push(i); }
				for (let q = 0; q < queue.length; q++) {
					const i = queue[q], x = (i / height) | 0, y = i % height;
					for (const j of [x > 0 ? i - height : -1, x < width - 1 ? i + height : -1, y > 0 ? i - 1 : -1, y < height - 1 ? i + 1 : -1]) {
						if (j < 0 || field[j] <= field[i] + 1) continue;
						field[j] = field[i] + 1;
						let shut = false;
						for (let w = 0; w < S; w++) if (base[j * S + w] & solid[w]) shut = true;
						if (!shut) queue.push(j);
					}
				}
			}
			steps.set(k, field);
			return field;
		};
		const ways = (info.commands.has('win') ? winningRules(g, info, start) : []).map(w => ({
			near: w.near.map(row => row.map(m => ({ is: lookup(m), spots: spots(m), field: fieldTo(m), player: meets(m, g.player) }))),
			none: w.none.map(c => {
				const want = [c.present, ...c.any].filter(m => !isEmpty(m)), miss = and(c.missing, info.possible);
				return { want: want.map(m => lookup(m)), spots: spots(want[0]), miss: isEmpty(miss) ? null : lookup(miss), missSpots: isEmpty(miss) ? [] : spots(miss) };
			}),
		}));
		// How far each cell is from the player along a path round what never moves,
		// where a thing that may move but is in the way now counts as extra steps.
		const IN_WAY = 5, far = new Int32Array(cells), nextTo = new Int32Array(cells * 4).fill(-1), shutCell = new Uint8Array(cells);
		const blocks = lookup(minus(solid, g.player));
		for (let i = 0; i < cells; i++) {
			const x = (i / height) | 0, y = i % height;
			for (let w = 0; w < S; w++) if (base[i * S + w] & solid[w] & ~g.player[w]) shutCell[i] = 1;
			if (x > 0) nextTo[i * 4] = i - height; if (x < width - 1) nextTo[i * 4 + 1] = i + height;
			if (y > 0) nextTo[i * 4 + 2] = i - 1; if (y < height - 1) nextTo[i * 4 + 3] = i + 1;
		}
		const ring = [];
		for (let k = 0; k <= IN_WAY + 1; k++) ring.push(new Int32Array(cells * 4));
		const ringN = new Int32Array(IN_WAY + 2);
		let farFor = null;
		function paths(o) {
			if (farFor) return far;
			farFor = o; far.fill(FAR * 3); ringN.fill(0);
			for (const p of players) { far[p] = 0; ring[0][ringN[0]++] = p; }
			const size = IN_WAY + 2;
			for (let d = 0, left = ringN[0]; left > 0; d++) {
				const k = d % size, r = ring[k];
				for (let q = 0; q < ringN[k]; q++) {
					const i = r[q]; left--;
					if (far[i] !== d) continue;
					for (let e = i * 4; e < i * 4 + 4; e++) {
						const j = nextTo[e];
						if (j < 0 || far[j] <= d + 1) continue;
						if (shutCell[j]) { far[j] = d + 1; continue; }      // may be reached, not crossed
						const n = d + (blocks(o, j) ? 1 + IN_WAY : 1);
						if (n < far[j]) { far[j] = n; ring[n % size][ringN[n % size]++] = j; left++; }
					}
				}
				ringN[k] = 0;
			}
			return far;
		}
		const nearest = (o, m, i) => { if (m.field) return m.field[i]; let d = FAR; for (let q = 0; q < m.spots.length; q++) { const j = m.spots[q]; if (m.is(o, j)) { const e = dist(i, j); if (e < d) d = e; } } return d; };
		function wayCost(o, w) {
			let total = 0, open = 0;
			for (const row of w.near) {
				const other = row.length === 2 && row[0].player !== row[1].player ? (row[0].player ? row[1] : row[0]) : null;
				if (other && players.length) {
					const f = paths(o);
					let d = FAR * 3;
					for (let q = 0; q < other.spots.length; q++) { const j = other.spots[q]; if (f[j] < d && other.is(o, j)) d = f[j]; }
					total += d * 2;
					continue;
				}
				const a = row[0];
				let best = FAR * row.length;
				for (let q = 0; q < a.spots.length; q++) {
					const i = a.spots[q];
					if (!a.is(o, i)) continue;
					let sum = 0;
					for (let k = 1; k < row.length; k++) sum += nearest(o, row[k], i);
					if (row.length === 1 && !a.player && players.length) { sum = FAR; for (const p of players) sum = Math.min(sum, dist(p, i)); }
					if (sum < best) best = sum;
				}
				total += best * 2;
			}
			for (const c of w.none) {
				let close = FAR * 3;
				for (let q = 0; q < c.spots.length; q++) {
					const i = c.spots[q];
					let ok = true;
					for (const is of c.want) if (!is(o, i)) { ok = false; break; }
					if (!ok || (c.miss && c.miss(o, i))) continue;
					open++; total += 10;
					if (c.miss) { let d = FAR; for (let k = 0; k < c.missSpots.length; k++) { const j = c.missSpots[k]; if (c.miss(o, j)) { const e = dist(i, j); if (e < d) d = e; } } total += d * 2; }
					if (players.length) close = Math.min(close, paths(o)[i]);
				}
				if (open && players.length) total += close;
			}
			guide.ruleOpen = open;
			return total;
		}
		const guide = function (o) {
			let total = 0, open = 0;
			players.length = 0; farFor = null;
			for (let q = 0; q < playerSpots.length; q++) { const i = playerSpots[q]; if (player(o, i)) players.push(i); }
			for (const w of wins) {
				as.length = 0;
				let near = FAR;
				if (w.kind === -1) {
					near = 1e6;
					for (const i of w.spotsA) if (w.inA(o, i) && w.inB(o, i)) { total += 8; open++; if (players.length) near = Math.min(near, paths(o)[i]); }
					if (near < 1e6) total += near;
					continue;
				}
				for (let q = 0; q < w.spotsA.length; q++) { const i = w.spotsA[q]; if (w.inA(o, i)) as.push(i); }
				if (!w.field) { bs.length = 0; for (let q = 0; q < w.spotsB.length; q++) { const i = w.spotsB[q]; if (w.inB(o, i)) bs.push(i); } }
				let best = FAR * 2;
				if (w.playerA && players.length === 1 && w.goalsB) {
					const f = paths(o);
					let d = FAR * 3;
					for (const i of w.goalsB) if (f[i] < d) d = f[i];
					if (d) { open++; total += d * 2 + 4; }
					continue;
				}
				for (const i of as) {
					let d;
					if (w.field) d = w.field[i]; else { d = FAR; for (const j of bs) d = Math.min(d, dist(i, j)); }
					if (d < best) best = d;
					if (w.kind === 1 && d) { open++; total += d * 2 + 4; for (const p of players) near = Math.min(near, dist(p, i)); }
				}
				if (w.kind === 0) { total += best * 2; if (best) open++; }
				else if (near < FAR && !w.playerA) total += near;
			}
			if (ways.length) {
				let least = Infinity, o2 = 0;
				for (const w of ways) { const v = wayCost(o, w); if (v < least) { least = v; o2 = guide.ruleOpen; } }
				if (!wins.length || least < total) { total = least; open = o2; }
			}
			guide.open = open;
			return total;
		};
		guide.open = 0; guide.ways = ways.length;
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
	// Things count by how the board differs from the start. Seen things are kept as
	// single bits found by hashing: now and then something new looks old, which is harmless.
	const PAIR_BITS = 23, ONE_BITS = 20;
	class Novelty {
		constructor(packer) { this.p = packer; this.groups = new Map(); this.now = new Int32Array(1024); }
		rate(objects, before, group) {
			const { start, mask, which, S } = this.p, now = this.now;
			let g = this.groups.get(group);
			if (!g) {
				if (this.groups.size >= 40) g = this.groups.get(-1);
				if (!g) this.groups.set(this.groups.size >= 40 ? -1 : group, g = { one: new Int32Array(1 << (ONE_BITS - 5)), two: new Int32Array(1 << (PAIR_BITS - 5)), fresh: true });
			}
			let n = 0, fresh = 0, w = 3;
			for (let q = 0; q < which.length; q++) {
				const m = mask[which[q]];
				for (let i = which[q]; i < objects.length; i += S) {
					const v = objects[i] & m, s = start[i];
					if (v === s) continue;
					const was = before[i];
					for (let d = v ^ s; d && n < 1000; d &= d - 1) {
						const b = d & -d, a = i * 64 + (31 - Math.clz32(b)) + (v & b ? 0 : 32);
						if (g.fresh || (was & b) !== (v & b)) { now[n++] = now[fresh]; now[fresh++] = a; } else now[n++] = a;
					}
				}
			}
			g.fresh = false;
			const one = g.one, two = g.two;
			for (let i = 0; i < fresh; i++) {
				const h = Math.imul(now[i], 0x9e3779b1) >>> (32 - ONE_BITS);
				if (!(one[h >> 5] & (1 << (h & 31)))) { one[h >> 5] |= 1 << (h & 31); w = 1; }
			}
			const few = Math.min(fresh, 64);
			for (let i = 0; i < few; i++) {
				const a = now[i];
				for (let j = 0; j < n; j++) {
					const b = now[j];
					let h = a < b ? Math.imul(a, 0x9e3779b1) + b : Math.imul(b, 0x9e3779b1) + a;
					h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> (32 - PAIR_BITS);
					if (!(two[h >> 5] & (1 << (h & 31)))) { two[h >> 5] |= 1 << (h & 31); if (w > 2) w = 2; }
				}
			}
			return w;
		}
	}

	// Several orders in which to open the same positions, taken in turns. A position
	// opened by one is skipped by the others, so no turn is ever played twice.
	class Queues {
		constructor(count, turns) {
			this.q = []; this.turns = turns || [...Array(count).keys()];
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
			for (let tries = 0; tries < this.turns.length; tries++) {
				const q = this.q[this.turns[this.turn++ % this.turns.length]];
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

	// Clicks that did nothing before: while everything touching the clicked thing lies as
	// it did then, the click is taken to do nothing again. A guess, looked into again now
	// and then and given up when wrong; breadth first search tries every click all the same.
	class Blocked {
		constructor(job) {
			const n = job.level.width * job.level.height;
			this.job = job; this.S = job.g.S; this.h = job.level.height; this.cells = n;
			this.group = new Int32Array(n); this.stack = new Int32Array(n); this.sum = [];
			this.known = new Set(); this.hits = 0; this.wrong = 0;
			this.moves = new Int32Array(this.S);      // what has been seen to change so far
		}
		loose(o, i) { const m = this.moves, S = this.S; for (let w = 0; w < S; w++) if (o[i * S + w] & m[w]) return true; return false; }
		// Sorts the cells of a board into groups of things that touch.
		look(o) {
			const { job, S, h, cells, group, stack, sum } = this;
			const start = job.start, moves = this.moves;
			for (let i = 0; i < o.length; i++) moves[i % S] |= o[i] ^ start[i];
			group.fill(-1); sum.length = 0;
			for (let c = 0; c < cells; c++) {
				if (group[c] >= 0 || !this.loose(o, c)) continue;
				const k = sum.length;
				let n = 0, total = 0;
				group[c] = k; stack[n++] = c;
				while (n) {
					const i = stack[--n], y = i % h;
					let v = Math.imul(i + 1, 0x9e3779b1);
					for (let w = 0; w < S; w++) { v = Math.imul(v ^ o[i * S + w], 0x85ebca6b); v ^= v >>> 15; }
					total = (total + v) | 0;
					for (const j of [y > 0 ? i - 1 : -1, y < h - 1 ? i + 1 : -1, i - h, i + h]) if (j >= 0 && j < cells && group[j] < 0 && this.loose(o, j)) { group[j] = k; stack[n++] = j; }
				}
				sum.push(total);
			}
		}
		key(input) { const k = this.group[input.coord]; return k < 0 ? null : (this.sum[k] >>> 0) * 1024 + (Math.imul(input.coord * 2 + (input.button === 'left' ? 1 : 0), 0x2545f491) >>> 22) + (input.coord * 2 + (input.button === 'left' ? 1 : 0)) * 4398046511104; }
	}

	// Clicks that come to the same: two cells side by side holding this and that have
	// always given the same new position (cells of one big piece). Learnt by watching,
	// so only a guess: breadth first search tries every click all the same.
	class SameClicks {
		constructor(job) {
			this.S = job.g.S; this.seen = new Map(); this.h = job.level.height;
			this.from = new Int32Array(job.inputs.length).fill(-1); this.above = new Int32Array(job.inputs.length).fill(-1);
			const at = new Map();
			job.inputs.forEach((i, m) => {
				if (i.dir < 5 || i.kind || i.coord === undefined) return;
				const id = i.button + ',';
				at.set(id + i.coord, m);
				if (i.coord % this.h) this.above[m] = at.has(id + (i.coord - 1)) ? at.get(id + (i.coord - 1)) : -1;
				if (at.has(id + (i.coord - this.h))) this.from[m] = at.get(id + (i.coord - this.h));
			});
			this.result = new Int32Array(job.inputs.length);
		}
		pair(o, a, b, way) {
			const S = this.S;
			let h = way;
			for (const c of [a, b]) for (let w = 0; w < S; w++) { h = Math.imul(h ^ o[c * S + w], 0x9e3779b1); h ^= h >>> 15; }
			return h;
		}
	}

	// Is it time to stop? Looks at the clock less often when positions go by quickly.
	class Pace {
		constructor() { this.wait = 0; this.gap = 1; this.last = 0; }
		over(until) {
			if (--this.wait > 0) return false;
			const t = now(), took = t - this.last;
			this.last = t;
			if (took < 0.3) this.gap = Math.min(32, this.gap * 2); else if (took > 1) this.gap = Math.max(1, this.gap >> 1);
			this.wait = this.gap;
			return t >= until;
		}
	}

	// ---- one search -------------------------------------------------------------
	// Lower is opened sooner. w: 0 to 2, how new the position is; h: the estimate.
	const ORDERS = {
		guided: ['novel', 'greedy', 'spread', 'star'], keys: ['novel', 'greedy', 'spread'],
		novel: ['novel'], greedy: ['greedy'], star: ['star'], spread: ['spread'],
		mix: ['novel', 'star', 'depth'],
	};
	// Which order takes its turn when, where they don't take equal turns.
	const TURNS = { mix: [0, 0, 1, 0, 0, 2] };
	function rank(order, w, h, depth) {
		switch (order) {
			case 'novel': return w * 600 + Math.min(h, 599);
			case 'spread': return w * 1000 + Math.min(depth, 999);
			case 'depth': return depth;
			case 'greedy': return h * 4 + (depth >> 1);
			default: return h + depth;
		}
	}
	class Search {
		constructor(job, kind, limitBytes) {
			this.job = job; this.kind = kind; this.pace = new Pace();
			this.store = new Store(limitBytes);
			this.part = 0; this.partNode = 0;
			this.shut = new Set();
			this.next = 0;                // breadth first: the next position to open
			this.done = false; this.end = null; this.win = null;
			this.key = new Int32Array(job.packer.room + 1);
			this.from = new Int32Array(job.start.length);
			let len = job.packer.pack(job.start, this.key);
			if (job.drags) this.key[len++] = 0;
			this.store.add(this.key, len, -1, -1, 0);
			this.guided = kind !== 'breadth';
			if (this.guided && job.hasMouse && !job.drags) { this.same = job.same || (job.same = new SameClicks(job)); if (!job.blocked) job.blocked = new Blocked(job); }
			if (this.guided) {
				this.orders = ORDERS[kind];
				this.queues = new Queues(this.orders.length, TURNS[kind]);
				if (this.orders.some(o => o === 'novel' || o === 'spread')) this.novelty = new Novelty(job.packer);
				for (let k = 0; k < this.orders.length; k++) this.queues.push(k, 0, 0);
			}
		}
		pop() {
			if (!this.guided) { while (this.next < this.store.n && this.shut.has(this.next)) this.next++; return this.next < this.store.n ? this.next++ : -1; }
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
				if (this.pace.over(until)) return;
				// A position with very many moves may take several turns: go on where it stopped.
				const node = this.part ? this.partNode : this.pop(), first = this.part;
				this.part = 0;
				if (node < 0) { this.done = true; this.end = 'all'; return; }
				const depth = store.depth[node] + 1;
				if (job.best && depth >= job.best.length) {
					// Nothing left that is shorter than the answer already found.
					if (this.kind === 'breadth') { this.done = true; this.end = 'shortest'; return; }
					continue;
				}
				const end = store.at[node + 1] - (job.drags ? 1 : 0);
				packer.unpack(store.keys, store.at[node], end, from);
				const held = job.drags ? store.keys[end] : 0, same = this.same;
				if (same && !first) same.result.fill(-1);
				const blocked = this.guided && job.blocked && job.blocked.wrong < 3 ? job.blocked : null;
				if (blocked) blocked.look(from);
				// With no player on the board one key is enough. A key only ever marks the player's
				// cells as moving; with none there, every key starts the same turn from the same board.
				// Ticks and clicks are still tried. A later turn may bring the player back: then all keys count again.
				const lost = job.playerless(from);
				for (let m = first; m < inputs.length; m++) {
					if ((m & 7) === 7 && m > first && now() >= until) { this.part = m; this.partNode = node; return; }
					const input = inputs[m];
					if (this.guided && job.hasMouse && this.kind !== 'keys' && input.dir >= 0 && input.dir < 5) continue; // the mouse alone may do
					if (lost && input.dir >= 0 && input.dir < 5 && input !== job.anyKey) continue;
					if (input.dir > 4 && !job.allowed(input, held, from, this.guided)) continue;
					if (same) {
						let skip = false;
						for (const n of [same.above[m], same.from[m]]) if (!skip && n >= 0 && same.result[n] >= 0 && same.result[n] !== node) {
							if (same.seen.get(same.pair(from, input.coord, inputs[n].coord, (n === same.above[m] ? 2 : 4) + (input.button === 'left' ? 1 : 0))) >= 3) { same.result[m] = same.result[n]; skip = true; }
						}
						if (skip) continue;
					}
					let still = null, sure = false;
					if (blocked && input.coord !== undefined) {
						still = blocked.key(input);
						if (still !== null && blocked.known.has(still)) { sure = true; if (++blocked.hits & 15) { if (same) same.result[m] = node; continue; } }
					}
					board.load(from);
					job.held = held;
					random.seed(node * 131 + m + 1);
					const flags = job.play(board, input);
					if (flags & F.WIN) {
						if (job.avoid && job.touches(from, board.objects)) continue;
						this.win = this.path(node, m);
						if (this.kind === 'breadth') { this.done = true; this.end = 'won'; }
						return;
					}
					if (flags & LEAVES) { job.seen |= flags; continue; }
					job.seen |= flags;
					if (job.avoid && job.touches(from, board.objects)) continue;
					if (job.normal) job.normal(board.objects);
					let len = packer.pack(board.objects, key);
					if (job.drags) key[len++] = job.held;
					const id = store.add(key, len, node, m, depth);
					if (still !== null) { if (id === -node - 1) blocked.known.add(still); else if (sure) blocked.wrong++; }
					if (same && input.coord !== undefined) {
						const r = same.result[m] = id < 0 ? -id - 1 : id;
						for (const n of [same.above[m], same.from[m]]) if (n >= 0 && same.result[n] >= 0 && (r !== node || same.result[n] !== node)) {
							const p = same.pair(from, input.coord, inputs[n].coord, (n === same.above[m] ? 2 : 4) + (input.button === 'left' ? 1 : 0));
							same.seen.set(p, same.result[n] === r ? (same.seen.get(p) || 0) + 1 : -1e9);
						}
					}
					if (id < 0) continue;
					if (job.lost && job.lost(board.objects)) { if (!this.guided) this.shut.add(id); continue; }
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

	// Turns already played, for searches that go their own way through the same positions:
	// every position any of them met, and where each move leads from it. Each search still
	// opens positions in its own order; only playing the same turn twice is saved.
	class Pool {
		constructor(job, limitBytes) {
			this.job = job; this.store = new Store(limitBytes); this.moves = job.inputs.length;
			this.next = new Int32Array(1024 * this.moves);          // 0: not played yet, WON, LEFT, or the position + 1
			this.score = new Int32Array(1024).fill(-1); this.open = new Int32Array(1024);
			this.key = new Int32Array(job.packer.room + 1);
			this.add(job.start);
		}
		add(objects) {
			const id = this.store.add(this.key, this.job.packer.pack(objects, this.key), -1, -1, 0);
			if (id >= this.score.length) {
				const n = this.score.length * 2, next = new Int32Array(n * this.moves), score = new Int32Array(n).fill(-1), open = new Int32Array(n);
				next.set(this.next); score.set(this.score); open.set(this.open);
				this.next = next; this.score = score; this.open = open;
			}
			return id < 0 ? -id - 1 : id;
		}
		read(id, o) { const s = this.store; this.job.packer.unpack(s.keys, s.at[id], s.at[id + 1], o); }
		get full() { return this.store.full; }
	}
	const WON = -1, LEFT = -2;
	class Sharing {
		constructor(job, kind, pool) {
			this.job = job; this.kind = kind; this.pool = pool; this.pace = new Pace();
			this.guided = kind !== 'breadth'; this.next = 0;
			this.done = false; this.end = null; this.win = null;
			this.from = new Int32Array(job.start.length); this.to = new Int32Array(job.start.length);
			// what this search has met, in the order it met them, and how it got there
			this.store = { n: 0, id: new Int32Array(1024), parent: new Int32Array(1024), move: new Int32Array(1024), depth: new Int32Array(1024) };
			this.met = new Uint8Array(1024);
			this.meet(0, -1, -1, 0);
			if (this.guided) {
				this.orders = ORDERS[kind]; this.queues = new Queues(this.orders.length, TURNS[kind]);
				if (this.orders.some(o => o === 'novel' || o === 'spread')) this.novelty = new Novelty(job.packer);
				for (let k = 0; k < this.orders.length; k++) this.queues.push(k, 0, 0);
			}
		}
		meet(id, parent, move, depth) {
			if (id >= this.met.length) { const a = new Uint8Array(Math.max(id + 1, this.met.length * 2)); a.set(this.met); this.met = a; }
			if (this.met[id]) return -1;
			this.met[id] = 1;
			const s = this.store, n = s.n++;
			if (n >= s.id.length) for (const k of ['id', 'parent', 'move', 'depth']) { const a = new Int32Array(n * 2); a.set(s[k]); s[k] = a; }
			s.id[n] = id; s.parent[n] = parent; s.move[n] = move; s.depth[n] = depth;
			return n;
		}
		run(until) {
			const { job, store, pool, from, to } = this, { board, inputs, random } = job;
			while (!this.done) {
				if (this.pace.over(until)) return;
				const node = this.guided ? this.queues.pop() : this.next < store.n ? this.next++ : -1;
				if (node < 0) { this.done = true; this.end = 'all'; return; }
				const depth = store.depth[node] + 1, id = store.id[node];
				if (job.best && depth >= job.best.length) {
					if (this.kind === 'breadth') { this.done = true; this.end = 'shortest'; return; }
					continue;
				}
				pool.read(id, from);
				const lost = job.playerless(from);
				for (let m = 0; m < inputs.length; m++) {
					const input = inputs[m];
					if (lost && input.dir >= 0 && input !== job.anyKey) continue;
					let r = pool.next[id * pool.moves + m], here = null;
					if (!r) {
						board.load(from);
						random.seed(id * 131 + m + 1);
						const flags = job.play(board, input);
						if (flags & F.WIN) r = WON;
						else {
							job.seen |= flags;
							if (flags & LEAVES) r = LEFT;
							else { here = board.objects; if (job.normal) job.normal(here); r = job.lost && job.lost(here) ? LEFT : pool.add(here) + 1; }
						}
						pool.next[id * pool.moves + m] = r;
					}
					if (r === LEFT) continue;
					if (r === WON) {
						this.win = this.path(node, m);
						if (this.kind === 'breadth') { this.done = true; this.end = 'won'; }
						return;
					}
					const n = this.meet(r - 1, node, m, depth);
					if (n < 0 || !this.guided) continue;
					if (!here && (this.novelty || pool.score[r - 1] < 0)) { pool.read(r - 1, to); here = to; }
					if (pool.score[r - 1] < 0) { pool.score[r - 1] = Math.max(0, job.guide(here)); pool.open[r - 1] = job.guide.open; }
					const w = this.novelty ? this.novelty.rate(here, from, pool.open[r - 1]) - 1 : 0;
					for (let k = 0; k < this.orders.length; k++) this.queues.push(k, n, rank(this.orders[k], w, pool.score[r - 1], depth));
				}
				if (pool.full) { this.done = true; this.end = 'memory'; return; }
			}
		}
		path(node, last) {
			const s = this.store, out = [{ m: last, seed: s.id[node] * 131 + last + 1 }];
			for (let n = node; s.parent[n] >= 0; n = s.parent[n]) out.push({ m: s.move[n], seed: s.id[s.parent[n]] * 131 + s.move[n] + 1 });
			return out.reverse();
		}
	}

	// What was learnt about steps: two numbers for the surroundings, one for what happens.
	class Known {
		constructor() { this.size = 0; this.a = new Int32Array(4096); this.b = new Int32Array(4096); this.v = new Int8Array(4096).fill(-1); }
		get(x, y) {
			const { a, b, v } = this, m = v.length - 1;
			for (let p = x & m; v[p] >= 0; p = (p + 1) & m) if (a[p] === x && b[p] === y) return v[p];
			return -1;
		}
		set(x, y, r) {
			if (this.size * 2 > this.v.length) {
				const { a, b, v } = this, n = v.length * 2;
				this.size = 0; this.a = new Int32Array(n); this.b = new Int32Array(n); this.v = new Int8Array(n).fill(-1);
				for (let i = 0; i < v.length; i++) if (v[i] >= 0) this.set(a[i], b[i], v[i]);
			}
			const m = this.v.length - 1;
			let p = x & m;
			while (this.v[p] >= 0) p = (p + 1) & m;
			this.a[p] = x; this.b[p] = y; this.v[p] = r; this.size++;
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
			this.playerWords = []; this.player.forEach((v, w) => { if (v) this.playerWords.push(w); });
			this.vary = []; info.varying.forEach((v, w) => { if (v & info.matter[w]) this.vary.push(w); });
			this.kinds = new Map(); this.kindBits = [];
			this.still = new Int32Array(this.cells);
			for (let i = 0; i < this.cells; i++) { let h = 0; for (let w = 0; w < S; w++) h = Math.imul(h, 0x01000193) ^ (job.start[i * S + w] & ~info.varying[w]); this.still[i] = h; }
			this.ids = new Int32Array(this.cells + 1);
			this.ids[this.cells] = 0x5bd1e995;
			this.look = job.program.inputs.map(d => this.reach(d));
			this.known = new Known();
			this.dirs = job.program.inputs.slice();
			this.seen = new Int32Array(this.cells * 8); this.stamp = 0;
			this.stack = new Int32Array(this.cells * 8);
			this.back = new Int32Array(this.cells * 8);
			this.events = []; this.turns = 0;
			this.scratch = new Int32Array(this.cells * S);
		}
		// The cells (as steps from the player's) that a step in this direction can depend on:
		// what the rules that mention the player look at, before the step and after it.
		reach(dir) {
			const { g, info } = this.job, h = this.h, w = this.w, bit = [1, 4, 2, 8, 16][dir];
			const DX = { 1: 0, 2: 0, 4: -1, 8: 1 }, DY = { 1: -1, 2: 1, 4: 0, 8: 0 };
			const ax = dir < 4 ? DX[bit] : 0, ay = dir < 4 ? DY[bit] : 0, found = new Map();
			const want = (x, y) => { if (x || y) found.set(x + ',' + y, [x, y]); };
			want(ax, ay); want(ax * 2, ay * 2);
			for (const r of info.used) {
				const rx = DX[r.dir] || 0, ry = DY[r.dir] || 0;
				for (const c of r.cells) {
					if (!meets(c.present, g.player) && !c.any.some(a => meets(a, g.player))) continue;
					if (c.needs.some(([l, m]) => meets(g.layerMask[l], g.player) && !(m & bit))) continue;
					for (const o of r.cells) if (o.row === c.row && Math.abs(o.at - c.at) < 4) {
						const x = rx * (o.at - c.at), y = ry * (o.at - c.at);
						if (!r.late) want(x, y);
						want(x + ax, y + ay);
					}
				}
			}
			const steps = [...found.values()], near = new Int32Array(this.cells * steps.length);
			for (let i = 0; i < this.cells; i++) steps.forEach(([dx, dy], k) => {
				const x = ((i / h) | 0) + dx, y = i % h + dy;
				near[i * steps.length + k] = x < 0 || y < 0 || x >= w || y >= h ? this.cells : x * h + y;
			});
			return { near, n: steps.length };
		}
		// Takes the player off the board; returns place * 8 + kind, or -1 when there isn't exactly one.
		lift(o) {
			const S = this.S, p = this.player;
			let at = -1;
			for (const w of this.playerWords) { const m = p[w]; for (let i = 0, k = w; k < o.length; i++, k += S) if (o[k] & m) { if (at >= 0 && at !== i) return -1; at = i; } }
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
		beside(i, dir) {
			const x = (i / this.h) | 0, y = i % this.h;
			return [y > 0 ? i - 1 : -1, x > 0 ? i - this.h : -1, y < this.h - 1 ? i + 1 : -1, x < this.w - 1 ? i + this.h : -1][dir];
		}
		around(i) {
			const x = (i / this.h) | 0, y = i % this.h, out = [];
			for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) if ((a || b) && x + a >= 0 && x + a < this.w && y + b >= 0 && y + b < this.h) out.push(i + a * this.h + b);
			return out;
		}
		learn(o, place, dir) {
			const { board, random } = this.job;
			this.turns++;
			board.load(o); this.put(board.objects, place);
			random.seed(1);
			const f = board.move(dir);
			if (f & (F.WIN | LEAVES)) return EVENT;
			if (this.job.normal) this.job.normal(board.objects);
			const r = this.scratch; r.set(board.objects);
			const to = this.lift(r);
			if (to < 0 || !this.same(r, o)) return EVENT;
			if (to === place) {
				// Blocked by something that might move another time: try again each time.
				const j = this.beside(place >> 3, dir), m = this.job.info.movers;
				if (dir > 3 || j < 0) return NOTHING;
				for (let w = 0; w < this.S; w++) if (o[j * this.S + w] & m[w]) return EVENT;
				return NOTHING;
			}
			const from = place >> 3, d = (to >> 3) - from, step = [-1, -this.h, 1, this.h, 0][dir];
			if (d === 0) return WALK + (to & 7);
			return d === step ? WALK + 8 + (to & 7) : EVENT;
		}
		// Everywhere the player can walk from here. Leaves the steps that do something in this.events.
		// Returns two numbers that identify the area.
		flood(o, place) {
			const S = this.S, ids = this.ids, look = this.look, { seen, stack, back, known } = this;
			const vary = this.vary, still = this.still;
			for (let i = 0; i < this.cells; i++) { let h = still[i]; for (let q = 0; q < vary.length; q++) h = Math.imul(h ^ (h >>> 15), 0x01000193) ^ o[i * S + vary[q]]; ids[i] = h; }
			const stamp = ++this.stamp, events = this.events;
			events.length = 0;
			let top = 0, h1 = 0, h2 = 0;
			stack[top++] = place; seen[place] = stamp; back[place] = -1;
			while (top) {
				const p = stack[--top], c = p >> 3;
				let a = Math.imul(p + 1, 0x9e3779b1); a ^= a >>> 15; a = Math.imul(a, 0x85ebca6b); a ^= a >>> 13;
				h1 = (h1 + a) | 0; h2 = (h2 + Math.imul(a ^ (a >>> 7), 0xc2b2ae35)) | 0;
				const u0 = ids[c] ^ (p & 7), v0 = Math.imul(ids[c], 31) + (p & 7);
				for (let q = 0; q < this.dirs.length; q++) {
					const dir = this.dirs[q], near = look[q].near, n = look[q].n;
					let u = u0, v = v0;
					for (let k = c * n, e = k + n; k < e; k++) { const id = ids[near[k]]; u = Math.imul(u ^ id, 0x01000193); u ^= u >>> 15; v = Math.imul(v, 0x5bd1e995) + id | 0; v ^= v >>> 13; }
					let x = Math.imul(u ^ dir, 0x85ebca6b); x ^= x >>> 14;
					const y = Math.imul(v ^ (dir * 77), 0x9e3779b1);
					let r = known.get(x, y);
					if (r < 0) { r = this.learn(o, p, dir); known.set(x, y, r); }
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
						if (job.normal) job.normal(b.objects);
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
		U.fill(0, 0, n + 1); V.fill(0, 0, m + 1); P.fill(0, 0, m + 1);
		for (let i = 1; i <= n; i++) {
			P[0] = i;
			let j0 = 0;
			MINV.fill(Infinity, 0, m + 1); USED.fill(0, 0, m + 1);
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

	const PUSH_ORDERS = { push: ['novel', 'greedy', 'spread', 'star'], pushnovel: ['novel'], pushgreedy: ['greedy'], pushspread: ['spread'], pushtwo: ['greedy', 'novel'] };
	class PushSearch {
		constructor(job, kind, limitBytes) {
			this.job = job; this.kind = kind; this.weight = 3; this.pace = new Pace();
			this.done = false; this.end = null; this.win = null;
			const walker = this.walker = new Walker(job);
			const o = Int32Array.from(job.start);
			this.place0 = walker.lift(o);
			if (this.place0 < 0 || job.inputs.some(i => i.dir > 4)) { this.done = true; this.end = 'unsuitable'; this.store = { n: 0 }; return; }
			const { g, info } = job;
			const varying = minus(info.varying, g.player);
			this.packer = makePacker(g, Object.assign({}, info, { varying }), o.map((v, i) => v & ~info.varying[i % g.S]), o);
			this.store = new Store(limitBytes);
			this.key = new Int32Array(this.packer.room + 2);
			this.entry = new Int32Array(1024);
			this.cur = new Int32Array(o.length); this.nxt = new Int32Array(o.length);
			this.orders = PUSH_ORDERS[kind];
			this.queues = new Queues(this.orders.length, TURNS[kind]); this.novelty = new Novelty(this.packer);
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
					for (let q = 0; q < group.length && group.length <= 12; q++) for (const j of wk.around(group[q])) { if (!inside.has(j) && is(j)) { inside.add(j); group.push(j); } }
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
		// Takes away every piece that still has a push that leaves it somewhere useful,
		// again and again. Are the ones left over, stuck for good, not all home?
		testJam(o, t, group) {
			const S = this.job.g.S, wk = this.walker, b = this.job.board, goals = new Set(t.goals);
			if (group.every(c => goals.has(c))) return false;
			const alone = this.bare || (this.bare = new Map()), T = this.tables.indexOf(t);
			if (!alone.has(T)) { const e = Int32Array.from(this.start0); for (let i = 0; i < wk.cells; i++) for (let w = 0; w < S; w++) e[i * S + w] &= ~t.mask[w]; alone.set(T, e); }
			const at = Int32Array.from(alone.get(T));
			for (const c of group) for (let w = 0; w < S; w++) at[c * S + w] |= o[c * S + w] & t.mask[w];
			const kind = this.place0 & 7, res = new Int32Array(at.length), pb = wk.kindBits[kind];
			const holds = (e, i) => { for (let w = 0; w < S; w++) if (e[i * S + w] & t.mask[w]) return true; return false; };
			let left = group.slice(), again = true;
			while (again && left.length) {
				again = false;
				for (const c of left) {
					let free = false;
					for (let dir = 0; dir < 4 && !free; dir++) {
						const p = wk.beside(c, [2, 3, 0, 1][dir]);      // the cell to push from
						if (p < 0 || left.includes(p)) continue;
						b.load(at);
						let solid = false;
						for (const lm of this.job.g.layerMask) if (meets(pb, lm)) for (let w = 0; w < S; w++) if (at[p * S + w] & lm[w]) solid = true;
						if (solid) continue;
						wk.put(b.objects, p * 8 + kind);
						this.job.random.seed(1);
						const f = b.move(dir);
						if (f & (F.WIN | LEAVES)) return false;
						if (this.job.normal) this.job.normal(b.objects);
						res.set(b.objects);
						if (wk.lift(res) < 0) return false;
						if (wk.same(res, at)) continue;
						const n = wk.beside(c, dir);
						// A plain push of just this piece onto a cell from where no target can be reached is no way out.
						if (n >= 0 && !holds(res, c) && holds(res, n) && !holds(at, n) && t.kinds.every(k => k.dist.every(d => d[n] >= 9999))) continue;
						free = true;
					}
					if (free) {
						for (let w = 0; w < S; w++) at[c * S + w] &= ~t.mask[w];
						left = left.filter(x => x !== c); again = true;
						break;
					}
				}
			}
			return left.some(c => !goals.has(c));
		}
		addPosition(o, place, parent, edge, depth) {
			const wk = this.walker, key = this.key;
			wk.flood(o, place);
			let len = this.packer.pack(o, key);
			key[len++] = wk.h1; key[len++] = wk.h2;
			const id = this.store.add(key, len, parent, edge, depth);
			if (id < 0) return;
			if (id >= this.entry.length) { const a = new Int32Array(this.entry.length * 2); a.set(this.entry); this.entry = a; }
			this.entry[id] = place;
			if (this.job.lost && this.job.lost(o)) return;
			// Positions that can't be won stay in the store, so they are judged once.
			const score = this.guide(o, place);
			if (score < 0 || (this.tables && parent >= 0 && this.jammed(o, this.cur))) return;
			const w = this.novelty.rate(o, this.cur, this.open || 0) - 1;
			for (let k = 0; k < this.orders.length; k++) {
				const o = this.orders[k];
				this.queues.push(k, id, o === 'greedy' ? score * this.weight + depth : o === 'star' ? score + depth : o === 'spread' ? w * 1000 + Math.min(depth, 999) : w * 600 + Math.min(score, 599));
			}
		}
		run(until) {
			const { job, walker } = this, { board, random } = job;
			if (!this.ready) this.prepare();
			while (!this.done) {
				if (this.pace.over(until)) return;
				const node = this.queues.pop();
				if (node < 0) { this.done = true; this.end = 'none-left'; return; }
				this.packer.unpack(this.store.keys, this.store.at[node], this.store.at[node + 1] - 2, this.cur);
				walker.flood(this.cur, this.entry[node]);
				const events = walker.events.slice();
				if (job.program.isRealtime) events.push(this.entry[node] * 8 + 7);   // waiting
				const depth = this.store.depth[node] + 1;
				for (const e of events) {
					board.load(this.cur); walker.put(board.objects, e >> 3);
					random.seed(1);
					const f = board.move((e & 7) === 7 ? -1 : e & 7);
					if (job.avoid) { this.nxt.set(this.cur); walker.put(this.nxt, e >> 3); if (job.touches(this.nxt, board.objects)) continue; }
					if (f & F.WIN) { this.win = this.path(node, e); if (this.win) return; continue; }
					if (f & LEAVES) { job.seen |= f; continue; }
					job.seen |= f;
					if (job.normal) job.normal(board.objects);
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
				this.packer.unpack(this.store.keys, this.store.at[n], this.store.at[n + 1] - 2, this.cur);
				const steps = this.walker.walk(this.cur, this.entry[n], edge >> 3);
				if (!steps) return null;
				for (const d of steps.concat((edge & 7) === 7 ? -1 : edge & 7)) out.push({ m: inputs.findIndex(i => i.dir === d), seed: 1 });
			}
			return out;
		}
	}

	// How one worker divides its time.
	const SHARES = { mix: 3, novel: 4, push: 4, breadth: 1, star: 1, spread: 1, greedy: 1, guided: 3, keys: 0.5 };

	// The same for several workers on one level: each takes its own part.
	const PARTS = {
		keys: [['novel'], ['push', 'breadth'], ['spread', 'star', 'greedy']],
		mouse: [['novel'], ['breadth', 'keys', 'star'], ['spread', 'greedy']],
	};

	// ---- the job ------------------------------------------------------------------
	class Job {
		constructor(program, level, options) {
			this.t0 = now(); this.spent = 0;
			this.options = options = options || {};
			const state = options.state || program.state;
			this.program = this.program0 = program; this.level = level;
			const g0 = readGame(state);
			this.avoid = null;
			if (options.avoid) { this.avoid = new Int32Array(g0.S); for (const o of options.avoid) add(this.avoid, o); }
			this.answer = null; this.best = null; this.finished = false; this.seen = 0;
			const g = this.g = readGame(state);
			const engine = options.engine || (typeof FastEngine !== 'undefined' ? FastEngine : null);
			this.random = makeRandom();
			this.first = new Int32Array(level.objects);
			this.inputs = this.listInputs(g, level.width * level.height);
			// Leave out rules that need something this level can never have.
			const plain = !!(options.plain || options.avoid);
			let info = this.info = readLevel(g, this.first, program.inputs, plain);
			let no = quickNo(g, info, this.first);
			if (no) { this.finish('impossible', no); return; }
			if (engine && info.live.length < g.rules.length * 0.7) program = slice(state, g, info.live, engine) || program;
			// The board with every live rule: for the start-up turn and to check an answer.
			// Making one takes time in big games, so not before it is needed.
			const board = p => { const b = p.board(level.width, level.height); b.setRandom(this.random.next); return b; };
			let full = null;
			Object.defineProperty(this, 'fullBoard', { get: () => full || (full = board(program)) });
			// Boards of one size are shared with other searches of the same game: take them back.
			this.claim = () => { this.board.setRandom(this.random.next); if (full) full.setRandom(this.random.next); };
			if (g.startTick) {
				this.board = this.fullBoard;
				// The level's own start-up turn, as the game plays it before the first move.
				this.random.seed(1);
				this.board.load(this.first);
				let f = this.board.turn(-1), n = 0;
				while ((f & F.AGAIN) && n++ < 500) {
					f = this.board.turn(-1);
					if (f & F.WIN) { this.best = []; this.finish('won', null, true); return; }
				}
				this.first = new Int32Array(this.board.objects);
				info = this.info = readLevel(g, this.first, program.inputs, plain);
				// Another draw at the start, or R from a checkpoint, may begin elsewhere.
				this.unsure = this.random.draws > 0;
				no = this.unsure ? null : quickNo(g, info, this.first);
				if (no) { this.finish('impossible', no); return; }
			}
			if (!this.inputs.length) { this.finish('impossible', 'no-moves'); return; }
			const S = g.S;
			this.dragging();
			this.start = this.first.map((v, i) => v & info.matter[i % S]);
			this.normal = makeNormal(info, S);
			if (this.normal) this.normal(this.start);
			const base = this.start.map((v, i) => v & ~info.varying[i % S]);
			this.packer = makePacker(g, info, base, this.start);
			this.clock = 'runtime_metadata_twiddling' in g.meta && info.commands.has('realtime_interval');
			this.guide = makeGuide(g, info, base, this.start, level.width, level.height);
			this.lost = plain ? null : makeSupply(g, info);
			this.changing = info.varying.slice();
			for (const k in g.mouse) if (typeof g.mouse[k] === 'number') this.changing[g.mouse[k] >> 5] &= ~(1 << (g.mouse[k] & 31));
			this.hasMouse = this.inputs.some(i => i.dir > 4);
			this.anyKey = this.inputs.find(i => i.dir >= 0 && i.dir < 5);
			this.filters = {};
			for (const i of this.inputs) if (i.id !== undefined && !this.filters[i.id]) this.filters[i.id] = clickFilter(g, info, base, i.id);
			if (!g.rigid) this.inputs = this.inputs.filter(i => i.id === undefined || i.up !== undefined || i.kind || this.filters[i.id].ever(i.coord));
			const less = engine && !plain && !info.chancy && (info.swaps || info.used.length < info.live.length * 0.7) && slice(state, g, info.used, engine);
			this.board = less ? board(less) : this.fullBoard;
			const bytes = (options.maxMB || 256) * 1048576;
			const part = options.part && options.part.of > 1 ? options.part.index % 3 : -1;
			// Many rules make turns slow: then it pays to share the turns played, and one more order costs little.
			const many = info.used.length >= 40;
			const wanted = part >= 0 ? PARTS[this.hasMouse ? 'mouse' : 'keys'][part].slice() : options.strategy ? [].concat(options.strategy) : this.hasMouse ? ['novel', 'breadth', 'spread', 'keys'] : many ? ['novel', 'push', 'mix', 'star', 'breadth'] : ['novel', 'push', 'breadth', 'star'];
const plainOnes = wanted.filter(k => !PUSH_ORDERS[k]).length;
			const pool = many && plainOnes > 1 && !this.hasMouse && !this.drags && !this.avoid ? new Pool(this, bytes * plainOnes / wanted.length) : null;
			this.searches = wanted.map(k => PUSH_ORDERS[k] ? new PushSearch(this, k, bytes / wanted.length) : pool ? new Sharing(this, k, pool) : new Search(this, k, bytes / wanted.length));
			// With the mouse, trying everything proves nothing yet and is only there for unlikely clicks.
			for (const s of this.searches) { s.used = 0; s.share = s.kind === 'breadth' && this.hasMouse ? 0.3 : s.kind === 'push' && !many ? 10 : SHARES[s.kind] || 1; }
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
		playerless(o) { const m = this.g.player, S = m.length; for (let w = 0; w < S; w++) if (m[w]) for (let i = w; i < o.length; i += S) if (o[i] & m[w]) return false; return true; }
		// Did a move change any of the things this search is to leave alone?
		touches(a, b) { const m = this.avoid, S = m.length; for (let i = 0; i < a.length; i++) if ((a[i] ^ b[i]) & m[i % S]) return true; return false; }
		// Is there something in this cell that can move or change?
		loose(o, i) { const m = this.changing, S = this.g.S; for (let w = 0; w < S; w++) if (o[i * S + w] & m[w]) return true; return false; }
		// Is this mouse input possible, and worth trying, here? held is the cell under the held mouse + 1.
		allowed(input, held, objects, guess) {
			if (input.kind === 'press') {
				if (guess && !this.loose(objects, input.coord)) return false;
				if (held && this.g.mouse.up !== undefined) return false;
			} else if (input.kind === 'release') return held > 0;
			else if (input.kind === 'drag') {
				if (!held) return false;
				const h = this.level.height, x = ((held - 1) / h) | 0, y = (held - 1) % h;
				return [y > 0, x > 0, y < h - 1, x < this.level.width - 1][input.step];
			}
			return !guess || input.id === undefined || input.kind || input.up !== undefined || this.filters[input.id].now(objects, input.coord);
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
			if (found) this.luck = this.random.draws !== drew && this.info.chancy;
			this.random.draws = drew;
			return found;
		}
		step(ms) {
			if (this.finished) return true;
			const t = now(), end = t + ms;
			this.claim();
			while (!this.finished && now() < end) {
				if (this.second) {
					const two = this.second;
					if (two.step(end - now())) { this.best = two.best; this.luck = two.luck; this.inputs = two.inputs; this.finish(two.status, two.reason, two.shortest); }
					break;
				}
				let open = this.searches.filter(s => !s.done);
				// Once there is a mix, plain breadth first is only there to find the shortest answer.
				if (!this.best && open.length > 1 && open.some(s => s.kind === 'mix')) open = open.filter(s => s.kind !== 'breadth');
				if (!open.length) { this.finish(this.best ? 'won' : 'unknown', this.best ? null : this.why || 'memory'); break; }
				const s = open.reduce((a, b) => (b.used / b.share < a.used / a.share ? b : a)), t1 = now();
				s.run(Math.min(end, t1 + 20));
				s.used += now() - t1;
				if (s.win) {
					const path = this.check(s.win);
					s.win = null;
					if (path && (!this.best || path.length < this.best.length)) this.best = path;
					if (!path) { this.wrong = (this.wrong || 0) + 1; if (s.walker) s.misses = (s.misses || 0) + 1; if (s.misses > 3) s.done = true; }
					else if (s.kind === 'breadth') { this.finish('won', null, this.exact()); break; }
				}
				if (s.done && s.end === 'shortest') { this.finish('won', null, this.exact()); break; }
				if (s.done && s.end === 'all' && (s.kind === 'breadth' || !this.hasMouse)) {   // the others leave out keys and unlikely clicks
					if (this.best) { if (s.kind === 'breadth') this.finish('won', null, this.exact()); }
					else if (this.hasMouse) this.finish('unknown', 'inexact');   // clicks can do things the shortcuts here don't know of
					else if (this.exact() && !this.wrong) this.finish('impossible', 'all-positions-tried');
					else if (!this.info.exact && !this.avoid && !this.info.chancy && !this.options.plain) {
						// Nothing found, but with `again` the shortcuts taken here prove nothing: look once more without them.
						this.second = new Job(this.program0, this.level, Object.assign({}, this.options, { plain: true, strategy: 'breadth' }));
						this.searches = [];
						break;
					}
					else { this.why = this.seen & (F.GOTO | F.LINK) ? 'leaves-level' : this.random.draws ? 'random' : 'inexact'; if (s.kind === 'breadth') this.finish('unknown', this.why); }
				}
			}
			this.spent += now() - t;
			return this.finished;
		}
		// Has every outcome of every move been looked at, with nothing guessed?
		// Not with the mouse: clicks can do things the shortcuts taken here do not know of.
		exact() {
			return !this.hasMouse && !this.unsure && !this.clock && !this.g.anyMouse && !(this.g.startTick && (this.seen & F.CHECKPOINT)) && !this.avoid && this.info.exact && !(this.random.draws && this.info.chancy) && !(this.seen & (F.GOTO | F.LINK | F.LOOPED))
				&& !((this.seen & F.RESTART) && (this.seen & F.CHECKPOINT));
		}
		finish(status, reason, shortest) { this.finished = true; this.status = status; this.reason = reason || undefined; this.shortest = !!shortest; }
		result() {
			const status = this.finished ? this.status : this.best ? 'won' : 'unknown';
			const r = { status, shortest: !!this.shortest, positions: this.searches ? this.searches.reduce((n, s) => n + s.store.n, this.second ? this.second.result().positions : 0) : 0, ms: this.spent, luck: !!this.luck };
			if (status === 'won') {
				const h = this.level.height;
				r.movesDetail = this.best.map(p => { const i = this.inputs[p.m]; const c = i.coord === undefined ? p.coord : i.coord; return i.button ? { x: (c / h) | 0, y: c % h, button: i.button, kind: i.kind, dir: i.dir, seed: p.seed } : { dir: i.dir, seed: p.seed }; });
				r.moves = this.best.map(p => { const i = this.inputs[p.m]; return i.button ? (i.kind === 'drag' ? '-' : i.kind === 'release' ? '^' : '*') : i.dir < 0 ? '.' : LETTERS[i.dir]; }).join('');
			} else r.reason = this.finished ? this.reason : 'time';
			return r;
		}
	}
	// Plays an answer again. Returns the board before the first move and after each one,
	// and whether it won. moves may be another level's or board's: it just plays them.
	function replay(program, level, movesDetail, state) {
		const g = readGame(state || program.state), h = level.height, S = g.S;
		const random = makeRandom(), board = program.board(level.width, h);
		board.setRandom(random.next);
		board.load(level.objects);
		if (g.startTick) { random.seed(1); board.move(-1); }
		const boards = [new Int32Array(board.objects)];
		const player = { g, level, held: 0, drags: g.mouse.drag !== undefined, play: Job.prototype.play };
		let won = false;
		for (const m of movesDetail) {
			random.seed(m.seed || 1);
			const right = m.button === 'right';
			const input = { dir: m.dir, coord: m.button ? m.x * h + m.y : undefined, kind: m.kind };
			if (m.dir === 5) {
				input.id = m.kind === 'release' ? g.mouse.up : m.kind === 'drag' ? g.mouse.drag : right ? g.mouse.right : g.mouse.left;
				if (!m.kind) input.up = right ? g.mouse.rup : g.mouse.up;
				if (m.kind === 'drag') { input.step = 0; player.held = input.coord + 2; }
				if (m.kind === 'release') player.held = input.coord + 1;
			}
			const f = player.play(board, input);
			boards.push(new Int32Array(board.objects));
			if (f & F.WIN) { won = true; break; }
			if (f & LEAVES) break;
		}
		return { boards, won, S };
	}
	return { winningRules, replay, start: (program, level, options) => new Job(program, level, options), readGame, readLevel, setClock(f) { now = f; } };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = LiveSolver;
