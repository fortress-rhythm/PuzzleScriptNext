// Turns a compiled PuzzleScript game into fast code that behaves exactly like
// engine.js. The interface is described in README.md in this folder.
//
// How it works. Next to the usual board (some words of object bits per cell)
// it keeps the board turned on its side: for every object, one bit per cell
// saying where it is, and the same for every movement. A rule then finds all the
// places where it matches with a handful of ANDs, 32 cells at a time, instead of
// looking at each cell. The order in which matches are applied, the re-checks,
// the draws from the random generator and the oddities of engine.js are kept.
//
// The code is written out in a tiny subset of JavaScript in which every value
// is a 32-bit integer and all data sits in one Int32Array called M. That text
// runs as it is through new Function, and the small compiler at the end of this
// file can also turn it into WebAssembly. One text, two ways to run it, so each
// can check the other.
'use strict';

const FastEngine = (function () {

const F = {
	CHANGED: 1, WIN: 2, AGAIN: 4, CANCEL: 8, RESTART: 16, CHECKPOINT: 32, UNDO: 64, GOTO: 128,
	LINK: 256, QUIT: 512, MESSAGE: 1024, LOOPED: 2048,
	CRASH: 4096,		// engine.js throws an error here (a movement in two directions at once)
	NOSAVE: 8192,		// the turn asked not to be kept for undo
};
const COMMAND_FLAGS = {
	win: F.WIN, again: F.AGAIN, cancel: F.CANCEL, restart: F.RESTART, checkpoint: F.CHECKPOINT, undo: F.UNDO,
	goto: F.GOTO, link: F.LINK, quit: F.QUIT, message: F.MESSAGE, nosave: F.NOSAVE,
};
const MOVE_LIMIT = 500;		// ticks of AGAIN before move() gives up
// dirMasksDelta of engine.js: 0 stays put, 1 to 4 step up, down, left, right.
const STEP = { 1: 1, 2: 2, 4: 3, 8: 4, 3: 0, 15: 0, 16: 0, 18: 0, 32: 0, 64: 0 };

const bits = vec => {		// the numbers of the bits set in a BitVec
	const out = [];
	for (let k = 0; k < vec.data.length; k++)
		for (let d = vec.data[k]; d; d &= d - 1) out.push(k * 32 + 31 - Math.clz32(d & -d));
	return out;
};
const isZero = vec => {
	for (let k = 0; k < vec.data.length; k++) if (vec.data[k]) return false;
	return true;
};
const isEllipsis = cell => Array.isArray(cell);

// ---------------------------------------------------------------- analysis

function analyse(state) {
	if (!state || !state.rules || !state.lateRules || !state.collisionLayers || !state.winconditions || !state.playerMask || !state.loopPoint)
		return { problem: 'The game did not compile.', meta: {} };
	const S = state.STRIDE_OBJ, SM = state.STRIDE_MOV, layerCount = state.collisionLayers.length;
	const meta = state.default_metadata || state.metadata;
	const allRules = [].concat(...state.rules, ...state.lateRules);
	const g = { state, S, SM, layerCount, meta, problem: null, usesRandom: false, plans: new Map(), ruleCount: allRules.length, longestRow: 1 };
	const fail = text => { g.problem = g.problem || text; };

	g.objectCount = state.objectCount;
	g.layerOf = [];
	for (let i = 0; i < g.objectCount; i++) g.layerOf[i] = state.objects[state.idDict[i]].layer | 0;
	g.playerObjects = bits(state.playerMask).filter(o => o < g.objectCount);
	g.clicks = !!meta.mouse_clicks;
	g.requirePlayerMove = meta.require_player_movement !== undefined;
	g.radius = meta.local_radius === undefined ? null : parseInt(meta.local_radius);
	g.hasRigid = state.rigidGroups.some(x => x);

	// How many levels each object starts in: rules that need a rare one are skipped soonest.
	g.commonness = new Array(S * 32).fill(0);
	for (const level of state.levels) {
		if (!level.objects) continue;
		const seen = new Int32Array(S);
		for (let i = 0; i < level.objects.length; i++) seen[i % S] |= level.objects[i];
		for (const o of bits({ data: seen })) g.commonness[o]++;
	}
	for (const rule of allRules) {
		if (rule.isRandom) g.usesRandom = true;
		rule.patterns.forEach((row, r) => {
			const dots = row.filter(isEllipsis).length;
			g.longestRow = Math.max(g.longestRow, row.length);
			if (dots > 2) fail(`The rule on line ${rule.lineNumber} has more than two ellipses in one row.`);
			for (let c = 0; c + 1 < row.length; c++)
				if (isEllipsis(row[c]) && isEllipsis(row[c + 1])) fail(`The rule on line ${rule.lineNumber} has two ellipses in a row.`);
			if (isEllipsis(row[0]) || isEllipsis(row[row.length - 1])) fail(`The rule on line ${rule.lineNumber} has an ellipsis at its edge.`);
			for (const cell of row) {
				if (isEllipsis(cell)) continue;
				if (cell.movementsPresent.data.some(d => d & 0x60606060)) g.clicks = true;
				const to = cell.replacement;
				if (to && (!isZero(to.randomEntityMask) || !isZero(to.randomDirMask))) g.usesRandom = true;
			}
		});
	}
	// A late rule can say RANDOMDIR. engine.js then carries that movement over into the next turn.
	g.carries = state.lateRules.some(group => group.some(rule => rule.patterns.some(row => row.some(cell =>
		!isEllipsis(cell) && cell.replacement && !(isZero(cell.replacement.movementsSet) && isZero(cell.replacement.randomDirMask))))));
	return g;
}

// ---------------------------------------------------------------- code generation

// Writing the code happens in two steps. plan() does the slow part once per game:
// text in which everything that depends on the board size is left open, as $NAME or
// as a numbered blank «12«. fillIn() then settles those for one size.
//
// Small games get code of their own for each rule. A game with thousands of rules
// would take seconds to compile that way, so there the rules share functions: rules
// that differ only in their numbers use the same one and read the numbers from a
// table. That is `tables` below.
//
// `wide` is for big boards: there each row of bits also has the first and last word that
// may have a bit set ($LOW, $HIGH), so that a search can start and stop near what it looks for.
function plan(g, tables, H, wide) {
	const { state, S, SM, layerCount } = g;
	const OB = S * 32, MR = SM * 32;
	const out = [], globals = [];
	const G = name => { globals.push(name); return name; };
	const range = n => Array.from({ length: n }, (_, i) => i);
	const Sr = range(S), SMr = range(SM);

	// -------- blanks
	const blanks = [], blankOf = new Map();
	const blank = (key, value) => {		// value: size => number
		let b = blankOf.get(key);
		if (!b) { blankOf.set(key, b = '«' + blanks.length + '«'); blanks.push(value); }		// the same mark on both sides: quick to split at
		return b;
	};
	const numbers = new Map();
	const fixed = v => {
		let b = numbers.get(v);
		if (!b) numbers.set(v, b = blank('n' + v, () => v));
		return b;
	};		// a number that differs from rule to rule, not from size to size
	const stepOf = (dir, z) => ({ 1: -1, 2: 1, 4: -z.H, 8: z.H })[dir];
	const move = (dir, steps) => steps === 0 ? '0' : blank(`d${dir},${steps}`, z => steps * stepOf(dir, z));
	const cellAt = (i, dir, steps) => steps === 0 ? i : `${i}+${move(dir, steps)}`;
	const word = (base, i, dir, steps, stride, s) => {
		const at = steps === 0 ? `$${base}+${s}` : blank(`w${base},${dir},${steps},${s}`, z => z[base] + steps * stepOf(dir, z) * stride + s);
		return `M[${at}+${stride === 1 ? i : `${i}*${stride}`}]`;
	};
	const statics = [], staticOf = new Map();		// tables that are the same for every size
	const table = values => {
		const key = values.join();
		if (!staticOf.has(key)) { staticOf.set(key, statics.length); statics.push(values); }
		const n = staticOf.get(key);
		return blank('t' + n, z => z.statics[n]);
	};
	const startMasks = new Map();		// cells where a row of this length fits, as bits
	const startMask = (dir, len) => {
		const key = dir + ',' + len;
		startMasks.set(key, [dir, len]);
		return blank('s' + key, z => z.starts.get(key));
	};
	const horizontal = dir => dir > 2;

	// -------- functions, reused when the same one comes up again
	// With `tables`, two functions that differ only in their blanks are the same one, and p says where the numbers are.
	const cache = new Map(), instances = [], instanceOf = new Map(), callable = [];
	function shared(prefix, params, body, hoist) {
		if (!tables) {
			const key = params + '|' + body;
			if (!cache.has(key)) { cache.set(key, prefix + cache.size); out.push(`function ${cache.get(key)}(${params}){${body}}`); }
			const name = cache.get(key);
			return { name, ptr: '0', call: args => `${name}(${args})` };
		}
		const ids = [], pieces = body.split('«');		// every second piece is the number of a blank
		for (let i = 1; i < pieces.length; i += 2) {
			let k = ids.indexOf(+pieces[i]);
			if (k < 0) { k = ids.length; ids.push(+pieces[i]); }
			pieces[i] = hoist ? 'p' + k : 'M[p+' + k + ']';
		}
		const text = pieces.join('');
		const key = prefix + params + '|' + text;
		if (!cache.has(key)) {
			const name = prefix + cache.size;
			cache.set(key, name);
			out.push(`function ${name}(${params ? params + ',' : ''}p){${hoist ? ids.map((_, k) => `let p${k}=M[p+${k}]; `).join('') : ''}${text}}`);
		}
		const name = cache.get(key), list = ids.join();
		let ptr = '0';
		if (ids.length) {
			if (!instanceOf.has(list)) { instanceOf.set(list, instances.length); instances.push(ids); }
			const n = instanceOf.get(list);
			ptr = blank('i' + n, z => z.instances[n]);
		}
		return { name, ptr, call: args => `${name}(${args ? args + ',' : ''}${ptr})` };
	}

	// $HAVE: a word of bits per word of movements that are, or were this turn, on the board; then the objects that are
	const GM = s => `M[$HAVE+${s}]`, GO = s => `M[$HAVE+${SM + s}]`;

	// -------- values that live outside the functions
	G('CQ');		// commands queued, as flags
	G('CC');		// a cancel came with other commands
	G('LO');		// gave up on a loop
	G('GS');		// where a GOSUB wants to go, plus 1
	G('GT');		// which GOTO, plus 1
	G('ER');		// engine.js would have thrown
	G('QC');		// sounds looked at while moving, see repo()
	G('PRE'); G('PQ'); G('PR'); G('PE');	// the result of the trial tick, kept for the real one
	G('RC');		// random numbers drawn
	G('SV');		// engine.js saved an undo step for this turn
	if (wide) G('AGE');
	if (g.radius !== null) { G('px0'); G('px1'); G('py0'); G('py1'); }

	// -------- changing one word of one cell
	const stretch = first => `r=ctz(t)+${first}; if((i>>5)<M[$LOW+r])M[$LOW+r]=i>>5; if((i>>5)>M[$HIGH+r])M[$HIGH+r]=i>>5; `;
	for (const s of Sr) out.push(`function wrO${s}(i,u){
		let t=M[$O+${s}+i*${S}]^u; let b=1<<(i&31); let w=$BB+${s * 32}*$WN+(i>>5); let k=0; let n=0;${wide ? ' let r=0;' : ''}
		M[$O+${s}+i*${S}]=u; ${GO(s)}|=u;
		while(t){
			${wide ? stretch(MR + s * 32) : ''}k=ctz(t); M[w+k*$WN]^=b; t&=t-1;
			n=M[$COUNT+${s * 32}+k];		// how many of this object there are
			if((u>>>k)&1){ n+=1; }else{ n-=1; if(!n)${GO(s)}&=~(1<<k); }
			M[$COUNT+${s * 32}+k]=n;
		}
	}`);
	for (const s of SMr) out.push(`function wrM${s}(i,u){
		let t=M[$V+${s}+i*${SM}]^u; let b=1<<(i&31); let w=i>>5;${wide ? ' let r=0;' : ''}
		M[$V+${s}+i*${SM}]=u; ${GM(s)}=${GM(s)}|u; M[$MA+w]|=b; w=w+$MB+${s * 32}*$WN;
		while(t){ ${wide ? stretch(s * 32) : ''}M[w+ctz(t)*$WN]^=b; t&=t-1; }
	}`);
	// Whole boards: four words at a time.
	out.push(`function firstDiff(p,q,k,n){
		let m=0;
		while(k+4<=n){ m=diff4(p+k,q+k); if(m)return k+ctz(m); k+=4; }
		while(k<n){ if(M[p+k]!=M[q+k])return k; k+=1; }
		return n; }`);
	out.push(`function copyWords(to,from,n){
		let k=0;
		while(k+4<=n){ copy4(to+k,from+k); k+=4; }
		while(k<n){ M[to+k]=M[from+k]; k+=1; }
		return 0; }`);
	// Matches along a row are applied row by row, but the bits come column by column.
	out.push(`function sortL(L,n){
		let a=0; let b=0; let v=0; let k=0;
		if(n>16){
			while(a<n){ M[$MARK+M[L+a]]=1; a+=1; }
			a=0;
			while(k<$N){ v=M[$UNKEY+k]; if(M[$MARK+v]){ M[$MARK+v]=0; M[L+a]=v; a+=1; } k+=1; }
			return n;
		}
		a=1;
		while(a<n){
			v=M[L+a]; k=M[$KEY+v]; b=a;
			while(b>0){ if(M[$KEY+M[L+b-1]]<k)break; M[L+b]=M[L+b-1]; b-=1; }
			M[L+b]=v; a+=1;
		}
		return n;
	}`);

	// -------- does a cell match: straight from the board
	function cellTests(cell, i, dir, steps) {
		const t = [];
		const hit = (base, stride, s, mask) => { const w = word(base, i, dir, steps, stride, s), m = fixed(mask); t.push(mask & (mask - 1) ? `(${w}&${m})==${m}` : `${w}&${m}`); };
		for (const s of SMr) if (cell.movementsPresent.data[s]) hit('V', SM, s, cell.movementsPresent.data[s]);
		for (const s of Sr) if (cell.objectsPresent.data[s]) hit('O', S, s, cell.objectsPresent.data[s]);
		return t.concat(looseTests(cell, i, dir, steps, () => true));
	}
	function looseTests(cell, i, dir, steps, want) {
		const t = [];
		for (const any of cell.anyObjectsPresent) if (want('any', any))
			t.push(Sr.filter(s => any.data[s]).map(s => `${word('O', i, dir, steps, S, s)}&${fixed(any.data[s])}`).join('||') || '0');
		if (want('missing', cell.objectsMissing))
			for (const s of Sr) if (cell.objectsMissing.data[s]) t.push(`!(${word('O', i, dir, steps, S, s)}&${fixed(cell.objectsMissing.data[s])})`);
		for (const s of SMr) if (cell.movementsMissing.data[s]) t.push(`!(${word('V', i, dir, steps, SM, s)}&${fixed(cell.movementsMissing.data[s])})`);
		return t;
	}
	const all = tests => tests.length ? tests.map(t => `(${t})`).join('&&') : '1';

	// -------- does a cell match: 32 cells at once
	// The part of a cell's conditions that is quick to test on whole words. Rows of bits are named O5 or M12.
	function bitTerms(cell, desperate) {
		const small = desperate ? 1000 : 6;
		const f = { need: [], any: [], not: [], any_done: new Set(), missing_done: false };
		for (const b of bits(cell.movementsPresent)) f.need.push('M' + b);
		for (const o of bits(cell.objectsPresent)) f.need.push('O' + o);
		for (const any of cell.anyObjectsPresent) {
			const list = bits(any);
			if (list.length && list.length <= small) { f.any.push(list.map(o => 'O' + o)); f.any_done.add(any); }
		}
		const not = bits(cell.objectsMissing).filter(o => o < g.objectCount);
		if (not.length <= 3) { f.not = not.map(o => 'O' + o); f.missing_done = true; }
		return f;
	}
	const rowOfBits = (name, z) => (name[0] === 'M' ? z.MB : z.BB) + name.slice(1) * z.WN;
	function bitExpr(f, dir, steps) {
		if (!f.need.length && !f.any.length && !f.not.length) return null;
		const parts = more => {
			const at = name => `M[${steps === 0 ? blank('r' + name, z => rowOfBits(name, z)) : blank(`r${name},${dir},${steps}`, z => rowOfBits(name, z) + Math.floor(steps * stepOf(dir, z) / 32))}${more}+w]`;
			return f.need.map(at).concat(f.any.map(a => '(' + a.map(at).join('|') + ')'), f.not.map(b => '~' + at(b))).join('&');
		};
		// Bit b of the result is about the cell `steps` further on, so shift that far, across words.
		if (((steps * stepOf(dir, { H })) & 31) === 0) return parts('');
		const r = z => (steps * stepOf(dir, z)) & 31;
		return `(((${parts('')})>>>${blank(`a${dir},${steps}`, r)})|((${parts('+1')})<<${blank(`b${dir},${steps}`, z => 32 - r(z))}))`;
	}
	const rank = cell => {		// lower: rarer, so test it first
		if (!isZero(cell.movementsPresent)) return 0;
		const o = bits(cell.objectsPresent).map(x => g.commonness[x]);
		if (o.length) return 1 + Math.min(...o);
		return cell.anyObjectsPresent.length ? 5000 : 9000;
	};

	// Collects the cells where `cells` ([{cell, at}], at = steps from the start) match.
	// len is the number of cells that must fit on the board. Leaves them in M[L...], returns how many.
	function gatherBody(cells, dir, len, local, justOne) {
		const sorted = cells.slice().sort((a, b) => rank(a.cell) - rank(b.cell));
		const desperate = sorted.every(c => rank(c.cell) >= 5000);
		let loose = [], close = '';
		let code = 'let n=0; let w=0; let c=0; let i=0; ';
		if (wide) {
			code += 'let e=$WN; let v=0; ';
			const anchors = sorted.map(({ cell, at }) => ({ at, row: bitTerms(cell, false).need[0] })).filter(a => a.row).slice(0, 3);
			for (const { at, row } of anchors) {
				const r = (row[0] === 'M' ? 0 : MR) + +row.slice(1), q = z => Math.floor(at * stepOf(dir, z) / 32);
				// word w of the search reads words w+q and w+q+1 of the row
				code += `v=M[${blank('lo' + r, z => z.LOW + r)}]-${blank(`q${dir},${at}`, z => q(z) + (at ? 1 : 0))}; if(v>w)w=v; `
					+ `v=M[${blank('hi' + r, z => z.HIGH + r)}]+${blank(`Q${dir},${at}`, z => 1 - q(z))}; if(v<e)e=v; `;
			}
		}
		code += `while(w<${wide ? 'e' : '$WN'}){ `;
		const steps = [];
		for (const { cell, at } of sorted) {
			const f = bitTerms(cell, desperate);
			const e = bitExpr(f, dir, at);
			if (e) steps.push(e);
			loose = loose.concat(looseTests(cell, 'i', dir, at, (kind, x) => kind === 'any' ? !f.any_done.has(x) : !f.missing_done));
		}
		code += `c=M[${startMask(dir, len)}+w]${steps.length ? '&' + steps[0] : ''}; `;
		for (const e of steps.slice(1)) { code += `if(c){ c=c&${e}; `; close += '}'; }
		if (local) {		// LOCAL_RADIUS: only near the player
			const e = len - 1;
			loose.unshift(`M[$XX+i]>=px0${dir === 4 ? '+' + e : ''}`, `M[$XX+i]<px1${dir === 8 ? '-' + e : ''}`,
				`M[$YY+i]>=py0${dir === 1 ? '+' + e : ''}`, `M[$YY+i]<py1${dir === 2 ? '-' + e : ''}`);
		}
		const add = justOne ? 'return 1;' : 'M[L+n]=i; n+=1;';
		if (justOne && !loose.length) code += 'if(c)return 1; ';
		else code += `while(c){ i=(w<<5)+ctz(c); c&=c-1; ${loose.length ? `if(${all(loose)}){${add}}` : add} } `;
		code += close + ' w+=1; } ';
		if (justOne) return code + 'return 0;';
		if (horizontal(dir)) code += 'if(n>1)sortL(L,n); ';
		return code + 'return n;';
	}

	// One row [ a | b | ... | c ] of a rule: how to find it, how to check it again, where its cells are.
	function makeRow(rule, k, justOne) {
		const row = rule.patterns[k], dir = rule.direction;
		const dots = row.map((c, j) => isEllipsis(c) ? j : -1).filter(j => j >= 0);
		const len = row.length - dots.length;
		const r = { stride: 1 + dots.length, cells: [], cap: z => z.N };
		// Each cell sits at i + steps*d + (gap lengths so far)*d.
		row.forEach((cell, j) => { if (!isEllipsis(cell)) { const gaps = dots.filter(x => x < j).length; r.cells.push({ cell, at: j - gaps, gaps }); } });
		if (!dots.length) {
			const local = g.radius !== null && !rule.isGlobal;
			r.gather = shared('G', 'L', gatherBody(r.cells, dir, len, local, justOne), true);
			return r;
		}
		const first = r.cells.filter(c => c.gaps === 0), mid = r.cells.filter(c => c.gaps === 1), end = r.cells.filter(c => c.gaps === 2);
		const find = shared('G', 'L', gatherBody(first, dir, len, false, false), true);
		r.cap = z => { const span = Math.max(1, (horizontal(dir) ? z.W : z.H) - len + 1); return dots.length === 1 ? z.N * span : z.N * (span * (span + 1) / 2); };
		const kmax = { 1: `M[$YY+i]-(${len - 2})`, 2: `$H-${len - 1}-M[$YY+i]`, 4: `M[$XX+i]-(${len - 2})`, 8: `$W-${len - 1}-M[$XX+i]` }[dir];
		const tests = (cells, v) => all([].concat(...cells.map(c => cellTests(c.cell, v, dir, c.at))));
		let body = `let m=${find.call('$STARTS')}; let n=0; let a=0; let i=0; let j=0; let k=0; let kk=0; let q=0; let z=0;
			while(a<m){ i=M[$STARTS+a]; a+=1; kk=${kmax}; k=0; j=i;
			while(k<kk){ if(${tests(mid, 'j')}){ `;
		if (dots.length === 1) body += justOne ? 'return 1;' : 'M[L+n]=i; M[L+n+1]=k; n+=2;';
		else body += `q=0; z=j; while(k+q<kk){ if(${tests(end, 'z')}){ ${justOne ? 'return 1;' : 'M[L+n]=i; M[L+n+1]=k; M[L+n+2]=q; n+=3;'} } q+=1; z=z+${move(dir, 1)}; }`;
		body += ` } k+=1; j=j+${move(dir, 1)}; } } return ${justOne ? '0' : dots.length === 1 ? 'n>>1' : '(n/3)'};`;
		r.gather = shared('G', 'L', body);
		return r;
	}

	// -------- can the rule match at all, judging by what is on the board
	const needsOf = new Map();
	function needs(rule) {
		if (needsOf.has(rule)) return needsOf.get(rule);
		const o = new Int32Array(S), m = new Int32Array(SM), any = [], seen = new Set();
		for (const row of rule.patterns) for (const cell of row) {
			if (isEllipsis(cell)) continue;
			for (const s of Sr) o[s] |= cell.objectsPresent.data[s];
			for (const s of SMr) m[s] |= cell.movementsPresent.data[s];
			for (const a of cell.anyObjectsPresent) if (!seen.has(a.data.join())) { seen.add(a.data.join()); any.push(Array.from(a.data)); }
		}
		needsOf.set(rule, { o, m, any });
		return needsOf.get(rule);
	}
	function possible(rule) {
		const { o, m, any } = needs(rule), t = [];
		for (const s of SMr) if (m[s]) t.push(m[s] & (m[s] - 1) ? `(${GM(s)}&${m[s]})==${m[s]}` : `${GM(s)}&${m[s]}`);
		for (const s of Sr) if (o[s]) t.push(o[s] & (o[s] - 1) ? `(${GO(s)}&${o[s]})==${o[s]}` : `${GO(s)}&${o[s]}`);
		for (const a of any) t.push(Sr.filter(s => a[s]).map(s => `${GO(s)}&${a[s]}`).join('||') || '0');
		return all(t);
	}

	// -------- the right-hand side
	const intsOf = vec => { const list = []; for (let i = 0; i < vec.data.length; i++) list.push(vec.data[i]); return list; };		// Array.from is slow
	function replaceCell(rule, cell, c) {
		const to = cell.replacement;
		if (!to) return '';
		let code = `c=${c}; `;
		const oClear = intsOf(to.objectsClear), oSet = intsOf(to.objectsSet);
		const mClear = intsOf(to.movementsClear).map((x, s) => x | to.movementsLayerMask.data[s]), mSet = intsOf(to.movementsSet);
		const pick = bits(to.randomEntityMask);
		const layers = range(layerCount).filter(l => to.randomDirMask.data[l >> 2] >>> ((l & 3) * 8) & 1);
		const text = v => v === 0 ? '0' : fixed(v);
		// what to keep and what to add, per word
		let oK = oClear.map(x => x === 0 ? null : fixed(~x)), oS = oSet.map(text), mK = mClear.map(x => x === 0 ? null : fixed(~x)), mS = mSet.map(text);
		if (pick.length) {
			code += `r=M[${table(pick)}+rnd(${fixed(pick.length)})]; l=M[$LAYER+r]; `;
			for (const s of Sr) code += `xs${s}=${fixed(oSet[s])}; xc${s}=${fixed(~oClear[s])}&~M[$LM+${s}+l*${S}]; `;
			for (const s of Sr) code += S === 1 ? `xs0=xs0|(1<<r); ` : `if((r>>5)==${s})xs${s}=xs${s}|(1<<(r&31)); `;
			for (const s of SMr) code += `yc${s}=${fixed(~mClear[s])}; if((l>>2)==${s})yc${s}=yc${s}&~(255<<((l&3)*8)); `;
			oK = Sr.map(s => 'xc' + s); oS = Sr.map(s => 'xs' + s); mK = SMr.map(s => 'yc' + s);
		}
		if (layers.length) {
			for (const s of SMr) code += `ys${s}=${fixed(mSet[s])}; `;
			for (const l of layers) code += `ys${l >> 2}=ys${l >> 2}|(1<<(rnd(4)+${(l & 3) * 8})); `;
			mS = SMr.map(s => 'ys' + s);
		}
		const change = (base, stride, s, keep, set, fn) => {
			if (keep === null && set === '0') return;
			code += `t=${word(base, 'c', 1, 0, stride, s)}; u=${keep === null ? 't' : `(t&${keep})`}${set === '0' ? '' : '|' + set}; if(t!=u){ ${fn}${s}(c,u); ch=1; } `;
		};
		for (const s of Sr) change('O', S, s, oK[s], oS[s], 'wrO');
		for (const s of SMr) change('V', SM, s, mK[s], mS[s], 'wrM');
		if (rule.isRigid) code += rigidMark(rule, to);
		return code;
	}
	const usesDraw = rule => rule.patterns.some(row => row.some(c => !isEllipsis(c) && c.replacement && (!isZero(c.replacement.randomEntityMask) || !isZero(c.replacement.randomDirMask))));
	const scratch = rule => 'let ch=0; let c=0; let t=0; let u=0; ' + (usesDraw(rule)
		? 'let r=0; let l=0; ' + Sr.map(s => `let xs${s}=0; let xc${s}=0; `).join('') + SMr.map(s => `let ys${s}=0; let yc${s}=0; `).join('') : '');

	// Remember which rigid group moved this, so that it can be taken back if the move fails.
	function rigidMark(rule, to) {
		const index = state.groupNumber_to_RigidGroupIndex[rule.groupNumber];
		if (index === undefined) return '';		// a late rule; engine.js does nothing here
		const layer = intsOf(to.movementsLayerMask);
		const mark = SMr.map(s => {
			let m = 0;
			for (let l = 0; l < layerCount; l++) if (l >> 2 === s) m |= (index + 1) << ((l & 3) * 8);
			return m & layer[s];
		});
		const at = (base, s) => word(base, 'c', 1, 0, SM, s);
		const lacks = (base, masks) => SMr.filter(s => masks[s]).map(s => `(${at(base, s)}&${fixed(masks[s])})!=${fixed(masks[s])}`).join('||');
		const a = lacks('RG', mark), b = lacks('RA', layer);
		if (!a || !b) return '';
		return `if((${a})&&(${b})){ ch=1; ${SMr.filter(s => layer[s]).map(s => `${at('RG', s)}|=${fixed(mark[s])}; ${at('RA', s)}|=${fixed(layer[s])}; `).join('')}} `;
	}

	const gotos = [];
	function queue(rule) {
		const cmds = rule.commands;
		if (!cmds.length) return '';
		const has = name => cmds.some(c => c[0] === name);
		let flags = 0, pushed = 0, sub = null, code = '';
		const seen = new Set();
		for (const c of cmds) {
			if (c[0] === 'log') continue;
			if (c[0] === 'gosub') { sub = c[1]; continue; }
			if (seen.has(c[0])) continue;
			if (c[0] !== 'goto') seen.add(c[0]);
			pushed++;
			flags |= COMMAND_FLAGS[c[0]] || 0;
		}
		// A cancel or restart wipes what other rules queued, and then keeps them out.
		if (has('cancel') || has('restart')) code += 'CQ=0; CC=0; ';
		if (has('goto')) { gotos.push(cmds.find(c => c[0] === 'goto')[1]); code += `if(!(CQ&${F.GOTO}))GT=${fixed(gotos.length)}; `; }
		if (flags) code += `CQ=CQ|${fixed(flags)}; `;
		if (has('cancel') && pushed > 1) code += 'CC=1; ';
		if (sub !== null) code += `GS=${fixed(Number(sub) + 1)}; `;
		return code ? `if(!(CQ&${has('cancel') ? F.CANCEL : F.CANCEL | F.RESTART})){ ${code}} ` : '';
	}

	// -------- a rule: find every match, apply them in order. Returns whether it changed anything.
	const listSizes = [];		// lists of matches; rules don't overlap in time, so they share the room
	let serial = 0;
	function placeRows(rows) {
		rows.forEach((r, k) => {
			const before = rows.slice(0, k);
			r.list = k === 0 ? '$LISTS' : before.every(b => b.stride === 1) ? blank('l' + k, z => z.LISTS + k * (z.N + 4)) : blank('L' + serial++, z => z.LISTS + before.reduce((a, b) => a + b.cap(z) * b.stride + 4, 0));
		});
		listSizes.push(z => rows.reduce((a, b) => a + b.cap(z) * b.stride + 4, 0));
	}
	const changesSomething = rule => rule.hasReplacements && rule.patterns.some(row => row.some(c => !isEllipsis(c) && c.replacement));
	const rowPlaces = (r, k) => r.cells.map(c => ({ cell: c.cell, base: [`i${k}`, `j${k}`, `z${k}`][c.gaps], at: c.at }));	// where each cell of the row is
	const readRow = (r, k, dir, index) => {
		const at = `${r.list}+${index}` + (r.stride > 1 ? `*${r.stride}` : '');
		let code = `i${k}=M[${at}]; `;
		if (r.stride > 1) code += `j${k}=i${k}+M[${at}+1]*${move(dir, 1)}; `;
		if (r.stride > 2) code += `z${k}=j${k}+M[${at}+2]*${move(dir, 1)}; `;
		return code;
	};
	const rowLocals = rows => rows.map((r, k) => `let n${k}=0; let x${k}=0; let i${k}=0; ${r.stride > 1 ? `let j${k}=0; ` : ''}${r.stride > 2 ? `let z${k}=0; ` : ''}`).join('');
	const applyRows = (rule, rows) => rows.map((r, k) => rowPlaces(r, k).map(p => replaceCell(rule, p.cell, cellAt(p.base, rule.direction, p.at))).join('')).join('');
	function recheck(rule, rows) {
		return rows.map((r, k) => {
			const names = [`i${k}`, `j${k}`, `z${k}`].slice(0, r.stride);
			const tests = [].concat(...rowPlaces(r, 9).map(p => cellTests(p.cell, p.base, rule.direction, p.at)));
			return shared('T', names.map(n => n[0] + '9').join(), `if(${all(tests)})return 1; return 0;`).call(names.join());
		}).join('&&');
	}

	function makeRule(rule) {
		const changes = changesSomething(rule);
		const rows = rule.patterns.map((_, k) => makeRow(rule, k, !changes));
		if (!changes) return shared('R', '', rows.map(r => `if(!${r.gather.call('0')})return 0; `).join('') + queue(rule) + 'return 0;');
		placeRows(rows);
		let code = scratch(rule) + rowLocals(rows) + (rows.length > 1 ? 'let first=1; ' : '');
		rows.forEach((r, k) => { code += `n${k}=${r.gather.call(r.list)}; if(!n${k})return 0; `; });
		// The last row turns slowest. Every match but the very first is checked again before use.
		let inner = `if(${rows.length > 1 ? 'first' : 'x0==0'}||${recheck(rule, rows)}){ ${applyRows(rule, rows)}} ${rows.length > 1 ? 'first=0; ' : ''}`;
		rows.forEach((r, k) => { inner = `x${k}=0; while(x${k}<n${k}){ ${readRow(r, k, rule.direction, `x${k}`)}${inner} x${k}+=1; } `; });
		return shared('R', '', code + inner + queue(rule) + 'return ch;');
	}

	// RANDOM: one of all the matches of all the rules is used.
	function makeRandomGroup(group) {
		const parts = group.map(rule => {
			const rows = rule.patterns.map((_, k) => makeRow(rule, k, false));
			placeRows(rows);
			const count = shared('C', '', `let n=1; let k=0; ` + rows.map(r => `k=${r.gather.call(r.list)}; if(!k)return 0; n=n*k; `).join('') + 'return n;');
			let use = scratch(rule) + rowLocals(rows);
			rows.forEach((r, k) => { use += `n${k}=${r.gather.call(r.list)}; x${k}=v%n${k}; v=v/n${k}; ${readRow(r, k, rule.direction, `x${k}`)}`; });
			const apply = shared('U', 'v', use + applyRows(rule, rows) + queue(rule) + 'return ch;');
			return { count, apply, cond: possible(rule) };
		});
		const name = 'g' + serial++;
		let code = 'let v=0; let n=0; ' + parts.map((p, i) => `let c${i}=0; if(${p.cond}){ c${i}=${p.count.call('')}; n=n+c${i}; } `).join('');
		code += 'if(!n)return 0; v=rnd(n); ';
		parts.forEach((p, i) => { code += `if(v<c${i})return ${p.apply.call('v')}; v=v-c${i}; `; });
		out.push(`function ${name}(${tables ? 'p' : ''}){${code} return 0;}`);
		return { name, cond: null };
	}
	// -------- a group of rules, repeated until nothing changes
	function makeGroup(group) {
		if (group[0].isRandom) return makeRandomGroup(group);
		const fns = group.map(makeRule);
		if (tables) return { fns };
		const name = 'g' + serial++, cond = group.map(possible);
		let code = 'let any=0; let k=0; ';
		if (group.length === 1) {
			// The caller has already tested `possible`.
			code += group[0].isOnce ? `${fns[0].call('')}; return 0;`
				: `while(${fns[0].call('')}){ any=1; k+=1; if(k>=200){ LO=1; break; } if(!(${cond[0]}))break; } return any;`;
			out.push(`function ${name}(){${code}}`);
			return { name, cond: cond[0] };
		}
		// n counts the rules in a row that did nothing.
		code += 'let n=-1; let p=1; while(p){ k+=1; if(k>200){ LO=1; break; } p=0; ';
		group.forEach((rule, i) => {
			code += `if((${cond[i]})&&${fns[i].call('')}){ n=0; ${rule.isOnce ? '' : 'p=1; any=1; '}}else{ n+=1; if(n==${group.length}){ if(p)continue; break; } } `;
		});
		out.push(`function ${name}(){${code}} return any;}`);
		return { name, cond: null };
	}

	// -------- all groups of the early or the late rules
	// What each rule of a group can't do without, one thing per rule: if none of it is there, skip the group.
	function guardOf(group) {
		const m = new Int32Array(SM), o = new Int32Array(S);
		for (const rule of group) {
			const need = needs(rule), mb = bits({ data: need.m }), ob = bits({ data: need.o });
			if (mb.length) m[mb[0] >> 5] |= 1 << (mb[0] & 31);
			else if (ob.length) { const r = ob.reduce((a, b) => g.commonness[b] < g.commonness[a] ? b : a); o[r >> 5] |= 1 << (r & 31); }
			else if (need.any.length) for (const s of Sr) o[s] |= need.any[0][s];
			else return null;
		}
		return { m, o };
	}
	function joinGuards(list) {
		if (list.some(x => !x)) return null;
		const m = new Int32Array(SM), o = new Int32Array(S);
		for (const x of list) { for (const s of SMr) m[s] |= x.m[s]; for (const s of Sr) o[s] |= x.o[s]; }
		return { m, o };
	}
	const guardText = x => x && (SMr.filter(s => x.m[s]).map(s => `${GM(s)}&${x.m[s]}`).concat(Sr.filter(s => x.o[s]).map(s => `${GO(s)}&${x.o[s]}`)).map(t => `(${t})`).join('||') || '0');

	// Records for `tables`: per rule, per group and per block of groups, read by step() and span().
	const records = [];		// [ints or blanks], placed one after the other
	const addRecord = list => { records.push(list); const n = records.length - 1; return blank('R' + n, z => z.records[n]); };
	// Lists of [which word of $HAVE, bits] pairs, with their number in front.
	const pairsOf = (m, o) => [].concat(...SMr.filter(s => m[s]).map(s => [[s, m[s]]]), ...Sr.filter(s => o[s]).map(s => [[SM + s, o[s]]]));
	const listOf = pairs => [pairs.length].concat(...pairs);
	const ALWAYS = [0, 0, table([-1])];
	const guardInts = x => {
		if (!x) return ALWAYS;
		const pairs = pairsOf(x.m, x.o);
		return pairs.length ? [pairs[0][0], pairs[0][1], pairs.length > 1 ? table(listOf(pairs.slice(1))) : 0] : [0, 0, 0];
	};
	const RULE = 6, GROUP = 8, PART = 3, PART_SIZE = 8, BLOCKS = 5;
	// What a rule needs: the word with the rarest thing first, then a list of the rest.
	function needInts(rule) {
		const { m, o, any } = needs(rule), pairs = pairsOf(m, o);
		const rare = ([w, mask]) => w < SM ? -1 : Math.min(...bits({ data: [mask] }).map(b => g.commonness[(w - SM) * 32 + b]));
		pairs.sort((a, b) => rare(a) - rare(b));
		const [first = [0, 0], ...rest] = pairs;
		const more = rest.length || any.length ? table([...listOf(rest), any.length].concat(...any.map(a => listOf(pairsOf(SMr.map(() => 0), a))))) : 0;
		return [first[0], first[1], more];
	}
	function fnNumber(name) { let i = callable.indexOf(name); if (i < 0) { i = callable.length; callable.push(name); } return i; }
	if (tables) {
		const guard = (at, first) => `(M[$HAVE+M[${at}+${first}]]&M[${at}+${first + 1}])||(M[${at}+${first + 2}]&&hit(M[${at}+${first + 2}]))`;
		out.push(`function hit(p){		// is any of these there
			let n=M[p]; if(n<0)return 1; p+=1;
			while(n){ if(M[$HAVE+M[p]]&M[p+1])return 1; p+=2; n-=1; }
			return 0; }`);
		out.push(`function allThere(p){		// all of the first list, and one of each list that follows
			let n=M[p]; let k=0; let ok=0; p+=1;
			while(n){ if(M[p+1]&~M[$HAVE+M[p]])return 0; p+=2; n-=1; }
			k=M[p]; p+=1;
			while(k){ n=M[p]; ok=0; p+=1; while(n){ ok=ok|(M[$HAVE+M[p]]&M[p+1]); p+=2; n-=1; } if(!ok)return 0; k-=1; }
			return 1; }`);
		// A rule: function, its numbers, ONCE, what it needs. A group: count, first rule, function of a random group, its flag for failed rigid groups, guards per 8 rules, guard
		out.push(`function group(gp){
			let c=M[gp]; let r=0; let e=0; let any=0; let k=0; let n=-1; let p=1; let a=0; let s=0; let b=0;
			if(M[gp+2]>=0)return call(M[gp+2],0);
			e=M[gp+1]+c*${RULE};
			while(p){
				k+=1; if(k>200){ LO=1; break; }
				p=0; r=M[gp+1]; s=M[gp+4]; b=0;
				while(r<e){
					if(s){ if(b==0){
						b=${PART_SIZE};
						if(!(${guard('s', 0)})){		// none of these can match
							s+=${PART}; b=0; a=e-r; a=(a/${RULE}); if(a>${PART_SIZE})a=${PART_SIZE};
							r+=a*${RULE}; n+=a; if(n>=c)break; continue;
						}
						s+=${PART};
					} b-=1; }
					a=0;
					if((M[r+4]&~M[$HAVE+M[r+3]])==0){ if(M[r+5]==0||allThere(M[r+5]))a=call(M[r],M[r+1]); }
					if(a){ n=0; if(!M[r+2]){ p=1; any=1; } }
					else{ n+=1; if(n==c)break; }
					r+=${RULE};
				}
			}
			return any; }`);
		out.push(`function one(gp){
			if(!(${guard('gp', 5)}))return 0;
			${g.hasRigid ? 'if(M[gp+3]){ if(M[M[gp+3]])return 0; }' : ''}
			return group(gp); }`);
		// Blocks: first group, number of groups, guard
		out.push(`function span(b,e){
			let P=0; let i=0; let n=0;
			while(b<e){
				if(${guard('b', 2)}){ i=M[b]; n=M[b+1]; while(n){ P=P|one(i); i+=${GROUP}; n-=1; } }
				b+=${BLOCKS};
			}
			return P; }`);
	}

	function makePass(name, groups, loopPoint, early) {
		const made = groups.map(makeGroup), guards = groups.map(guardOf);
		const canBan = i => early && g.hasRigid && state.rigidGroups[i];
		let call, blocks;
		if (tables) {
			const rules = addRecord([].concat(...groups.map((group, i) => group[0].isRandom ? [] : [].concat(...group.map((rule, k) => {
				const f = made[i].fns[k];
				return [fnNumber(f.name), f.ptr, rule.isOnce ? 1 : 0, ...needInts(rule)];
			})))));
			let at = 0;
			const id = +rules.slice(1, -1);
			const first = addRecord([].concat(...groups.map((group, i) => {
				const random = group[0].isRandom, from = at;
				if (!random) at += group.length * RULE;
				return [group.length, blank(`${name}r${from}`, z => blanks[id](z) + from), random ? fnNumber(made[i].name) : -1, canBan(i) ? blank('ban' + i, z => z.BAN + i) : 0,
					!random && group.length > 2 * PART_SIZE ? addRecord([].concat(...range(Math.ceil(group.length / PART_SIZE)).map(k => guardInts(guardOf(group.slice(k * PART_SIZE, (k + 1) * PART_SIZE)))))) : 0, ...guardInts(guards[i])];
			})));
			const gid = +first.slice(1, -1);
			call = i => `P=P|one(${blank(`${name}g${i}`, z => blanks[gid](z) + i * GROUP)}); `;
			blocks = (a, b) => {
				if (a >= b) return '';
				const BLOCK = 12, list = [];
				for (let i = a; i < b; i += BLOCK) {
					const e = Math.min(b, i + BLOCK);
					list.push(blank(`${name}g${i}`, z => blanks[gid](z) + i * GROUP), e - i, ...guardInts(joinGuards(guards.slice(i, e))));
				}
				const from = addRecord(list);
				return `P=P|span(${from},${from}+${list.length}); `;
			};
		} else {
			call = i => {
				const cond = made[i].cond || guardText(guards[i]);
				return `if(${canBan(i) ? `!M[$BAN+${i}]&&` : ''}${cond ? `(${cond})` : '1'})P=P|${made[i].name}(); `;
			};
			// Groups from a to b, in blocks that are skipped whole when nothing in them can match.
			blocks = (a, b) => {
				const BLOCK = 12;
				let code = '';
				for (let i = a; i < b; i += BLOCK) {
					const e = Math.min(b, i + BLOCK), fn = 's' + serial++, t = guardText(joinGuards(guards.slice(i, e)));
					out.push(`function ${fn}(){let P=0; ${range(e - i).map(j => call(i + j)).join('')}return P;}`);
					code += `${t ? `if(${t})` : ''}P=P|${fn}(); `;
				}
				return code;
			};
		}
		const radius = g.radius === null ? '' : 'near(); ';
		const n = groups.length, jumps = Object.keys(loopPoint).map(Number).filter(k => loopPoint[k] >= 0 && k <= n).sort((a, b) => a - b);
		const usesSub = groups.some(group => group.some(rule => rule.commands.some(c => c[0] === 'gosub')));
		// Loops written as loops, when they are as tidy as the language wants them.
		let tidy = !usesSub && !state.subroutines.length, from = 0;
		const spans = jumps.map(k => [loopPoint[k], Math.min(k + 1, n)]);
		for (const [a, b] of spans) { if (a < from || b <= a) tidy = false; from = b; }
		if (tidy) {
			let code = 'let P=0; let k=0; ', at = 0;
			for (const [a, b] of spans) {
				code += blocks(at, a) + `while(1){ ${blocks(a, b)} if(!P)break; P=0; k+=1; if(k>200){ LO=1; return 0; } } `;
				at = b;
			}
			out.push(`function ${name}(){${radius}${code}${blocks(at, n)} return 0;}`);
			return;
		}
		// Otherwise step from group to group the way engine.js does.
		const lines = groups.map(group => group[0].lineNumber);
		const findEnd = start => {
			if (start >= n) return n;
			const x = state.subroutines.findIndex(s => s.lineNumber > lines[start]);
			const r = x < 0 ? -1 : lines.findIndex(l => l >= state.subroutines[x].lineNumber);
			return r < 0 ? n : r;
		};
		const END = table(range(n + 1).map(findEnd));
		const JUMP = table(range(n + 1).map(k => loopPoint[k] >= 0 ? loopPoint[k] : -1));
		const pick = (a, b) => b - a === 1 ? `{ let P=0; ${call(a)} return P; }` : `if(i<${(a + b) >> 1})${pick(a, (a + b) >> 1)}else ${pick((a + b) >> 1, b)}`;
		out.push(`function ${name}_do(i){${n ? pick(0, n) : ''} return 0;}`);
		out.push(`function ${name}(){${radius}
			let P=0; let k=0; let i=0; let e=M[${END}]; let sp=0;
			while(i<e){
				P=P|${name}_do(i);
				if(P&&M[${JUMP}+i]>=0){
					i=M[${JUMP}+i]; P=0; k+=1; if(k>200){ LO=1; return 0; }
				}else{
					if(GS>0){
						if(sp>=${GOSUB_DEPTH}){ ER=1; GS=0; return 0; }
						M[$STACK+sp]=i; sp+=1; i=GS-1; e=M[${END}+i]; GS=0;
					}else{
						i+=1;
						if(i==e&&P&&M[${JUMP}+i]>=0){ i=M[${JUMP}+i]; P=0; k+=1; if(k>200){ LO=1; return 0; } }
						while(i==e&&sp>0){ sp-=1; i=M[$STACK+sp]; e=M[${END}+i]; i+=1; }
					}
				}
			}
			return 0;}`);
	}

	const objectRow = (o, w) => `M[$BB+${o}*$WN+${w}]`;
	const anyOf = (list, w) => list.length ? list.map(o => objectRow(o, w)).join('|') : '0';
	const eachBit = (words, body) => `w=0; while(w<$WN){ c=${words}; while(c){ i=(w<<5)+ctz(c); c&=c-1; ${body} } w+=1; } `;

	if (g.radius !== null) out.push(`function near(){
		let w=0; let c=0;
		px0=0; px1=0; py0=0; py1=0;
		while(w<$WN){ c=${anyOf(g.playerObjects, 'w')}; if(c){ c=(w<<5)+ctz(c);
			${Number.isNaN(g.radius) ? '' : `px0=M[$XX+c]-${g.radius}; if(px0<0)px0=0; px1=M[$XX+c]+${g.radius + 1}; if(px1>$W)px1=$W;
			py0=M[$YY+c]-${g.radius}; if(py0<0)py0=0; py1=M[$YY+c]+${g.radius + 1}; if(py1>$H)py1=$H;`} return 0; } w+=1; }
		return 0;}`);

	makePass('early', state.rules, state.loopPoint, true);
	makePass('late', state.lateRules, state.lateLoopPoint, false);

	// -------- carrying out the movements
	// Sounds: engine.js keeps a cell's movements in one of three buffers used in turn, and
	// asks for a fresh one per movement sound. The third time it gets the buffer back that it
	// was still using, which undoes the layers already moved in this cell. SOUNDS counts those.
	const soundCount = range(OB).map(() => 0);
	state.sfx_MovementMasks.forEach(list => list.forEach(fx => { soundCount[fx.objId]++; }));
	const quirk = soundCount.reduce((a, b) => a + b, 0) > 2;
	const SOUNDS = table(soundCount);
	const STEPS = table(range(256).map(d => d in STEP ? STEP[d] : -1));
	out.push(`function moveOne(i,lay,dm){
		let k=M[${STEPS}+dm]; let j=0; let a=0;
		if(k<0){ ER=1; return 0; }
		if(k==1){ if(M[$YY+i]==0)return 0; }
		if(k==2){ if(M[$YY+i]==$H-1)return 0; }
		if(k==3){ if(i<$H)return 0; }
		if(k==4){ if(i>=$N-$H)return 0; }
		j=i+M[$DELTA+k];
		if(dm<16){ if(${Sr.map(s => `(M[$O+${s}+j*${S}]&M[$LM+${s}+lay*${S}])`).join('||')})return 0; }
		${Sr.map(s => `a=M[$O+${s}+i*${S}]&M[$LM+${s}+lay*${S}]; if(a){
			${quirk ? `k=a; while(k){ QC=QC+M[${SOUNDS}+${s * 32}+ctz(k)]; k&=k-1; }` : ''}
			if(i!=j){ wrO${s}(i,M[$O+${s}+i*${S}]&~a); wrO${s}(j,M[$O+${s}+j*${S}]|a); } }`).join('\n')}
		return 1;}`);
	const narrow = SMr.map(s => `c=${GM(s)}; while(c){ i=ctz(c)+${s * 32}; M[$LOW+i]=$WN; M[$HIGH+i]=-1; c&=c-1; } `).join('');		// no movement anywhere
	const mv = s => word('V', 'i', 1, 0, SM, s);
	out.push(`function repo(i){
		let moved=0; let t=0; let l=0; let dm=0; let q=0; ${SMr.map(s => `let m${s}=${mv(s)}; `).join('')}
		QC=0;
		${SMr.map(s => `t=m${s}; while(t){ l=ctz(t)&24; dm=(t>>>l)&255; t&=~(255<<l);
			${quirk ? 'q=QC; ' : ''}if(moveOne(i,${s * 4}+(l>>3),dm)){
				${quirk ? `if((QC/3)!=(q/3)){ ${SMr.map(x => `m${x}=${mv(x)}; `).join('')}}` : ''}
				m${s}&=~(dm<<l); moved=1; } }`).join('\n')}
		if(moved){ ${SMr.map(s => `if(m${s}!=${mv(s)})wrM${s}(i,m${s}); `).join('')} if(!(${SMr.map(s => 'm' + s).join('|')}))M[$MA+(i>>5)]&=~(1<<(i&31)); }
		return moved;}`);
	const rigidGroups = g.hasRigid ? table(range(256).map(i => i > 0 && state.rigidGroupIndex_to_GroupIndex[i - 1] !== undefined ? state.rigidGroupIndex_to_GroupIndex[i - 1] : state.rules.length)) : '0';
	out.push(`function resolve(){
		let moved=1; let w=0; let c=0; let i=0; let undo=0; let j=0; let z=0;
		while(moved){ moved=0; ${eachBit(`M[$MA+w]`, 'moved=moved|repo(i);')}}
		if(ER)return 0;
		${eachBit(`M[$MA+w]`, (g.hasRigid ? `z=0; ${SMr.map(s => `if(!z){ j=${mv(s)}&${word('RA', 'i', 1, 0, SM, s)}; if(j){ z=1;
			j=(${word('RG', 'i', 1, 0, SM, s)}>>>(ctz(j)&24))&255; j=M[${rigidGroups}+j];
			if(!M[$BAN+j]){ M[$BAN+j]=1; undo=1; if(j==${state.rules.length})ER=1; } } } `).join('')}` : '')
			+ SMr.map(s => `if(${mv(s)})wrM${s}(i,0); `).join(''))}
		${wide ? narrow : ''}
		w=0; while(w<$WN){ M[$MA+w]=0; w+=1; }
		${g.hasRigid ? `w=0; while(w<$N*${SM}){ M[$RA+w]=0; M[$RG+w]=0; w+=1; }` : ''}
		${SMr.map(s => `${GM(s)}=0; `).join('')}
		return undo;}`);

	// -------- the input: give the player, or whatever was clicked, a movement
	const push = (i, o, d) => `${Sr.map(s => `t=${o(s)}; while(t){ l=M[$LAYER+${s * 32}+ctz(t)]; t&=t-1; ${SM === 1 ? `u0=u0|(${d}<<(l*8)); ` : SMr.map(x => `if((l>>2)==${x})u${x}=u${x}|(${d}<<((l&3)*8)); `).join('')}} `).join('')}
		${SMr.map(s => `if(u${s})wrM${s}(${i},u${s}|${word('V', i, 1, 0, SM, s)}); `).join('')}`;
	const pm = intsOf(state.playerMask);
	out.push(`function begin(dir,coord,obj){
		let w=0; let c=0; let i=0; let t=0; let l=0; let d=0; ${SMr.map(s => `let u${s}=0; `).join('')}
		if(obj>=0){ ${Sr.map(s => `if((obj>>5)==${s})wrO${s}(coord,${word('O', 'coord', 1, 0, S, s)}|(1<<(obj&31))); `).join('')}}
		if(dir>=0&&dir<5){
			d=dir==0?1:dir==1?4:dir==2?2:dir==3?8:16;
			${eachBit(anyOf(g.playerObjects, 'w'), `${SMr.map(s => `u${s}=0; `).join('')}${push('i', s => pm[s] ? `${word('O', 'i', 1, 0, S, s)}&${pm[s]}` : '0', 'd')}`)}
		}
		${g.clicks ? `if(dir==6||dir==7){ d=dir==6?32:64; ${push('coord', s => word('O', 'coord', 1, 0, S, s), 'd')} }` : ''}
		return 0;}`);

	// -------- one turn's worth of rules. Returns 1 if it gave up on failing rigid groups. back: where the start of the turn is kept.
	out.push(`function wipe(){		// forget all movements
		let w=0; let c=0; let i=0;
		${eachBit(`M[$MA+w]`, SMr.map(s => `if(${mv(s)})wrM${s}(i,0); `).join(''))}
		${wide ? narrow : ''}
		w=0; while(w<$WN){ M[$MA+w]=0; w+=1; }
		return 0;}`);
	const eachWord = body => `k=0; while(k<$N){ ${Sr.map(body).join('')}k+=1; } `;
	const at = (base, s, k = 'k', stride = S) => `M[${base}+${s}+${stride === 1 ? k : k + '*' + stride}]`;
	out.push(`function run(dir,coord,obj,back){
		let n=0; let undo=0; let k=0;
		CQ=0; CC=0; ${SMr.map(s => `${GM(s)}=0; `).join('')}
		${g.carries ? `while(k<$N){ ${SMr.map(s => `${GM(s)}=${GM(s)}|${at('$V', s, 'k', SM)}; ${at('$VS', s, 'k', SM)}=${at('$V', s, 'k', SM)}; `).join('')}k+=1; } k=0;` : ''}
		${g.hasRigid ? `while(k<${state.rules.length + 1}){ M[$BAN+k]=0; k+=1; }` : ''}
		begin(dir,coord,obj);
		while(1){
			n+=1; early(); undo=resolve();
			if(ER){ wipe(); return 0; }
			${g.hasRigid ? `if(undo){
				${eachWord(s => `if(${at('$O', s)}!=${at('back', s)})wrO${s}(k,${at('back', s)}); `)}
				${g.carries ? `k=0; while(k<$N){ ${SMr.map(s => `if(${at('$V', s, 'k', SM)}!=${at('$VS', s, 'k', SM)})wrM${s}(k,${at('$VS', s, 'k', SM)}); `).join('')}k+=1; }` : ''}
				begin(dir,coord,obj); CQ=0; CC=0;
				if(n<250)continue;
			}else{ late(); }
			if(n>=250){ late(); ${g.carries ? '' : 'wipe(); '}return 1; }` : 'late(); '}
			break;
		}
		return 0;}`);

	// -------- win conditions
	const tests = state.winconditions.map(wc => {
		const [kind, a, b, , aggrA, aggrB] = wc;
		// For each side: the cells that have it. "all cells" is everything that isn't empty.
		const side = (mask, aggr) => {
			const list = bits(mask);
			if (!aggr && list.length === OB) return 'all';
			if (aggr) return list.length ? '(' + list.map(o => objectRow(o, 'w')).join('&') + ')' : '-1';
			const real = list.filter(o => o < g.objectCount);
			return real.length ? '(' + anyOf(real, 'w') + ')' : '0';
		};
		let x = side(a, aggrA), y = side(b, aggrB);
		const filled = '(' + anyOf(range(g.objectCount), 'w') + ')';
		if (x === 'all' || x === '-1') { x = x === 'all' ? filled : x; y = y === 'all' ? filled : y; }
		// anything in x has an object in it, so "all cells" adds nothing
		const hit = kind === 1 ? (y === 'all' ? '0' : `${x}&~${y}`) : (y === 'all' ? x : `${x}&${y}`);
		const inside = x === '-1' ? `M[${startMask(1, 1)}+w]&` : '';
		return `w=0; c=0; while(w<$WN){ c=c|(${inside}${hit}); w+=1; } if(${kind === 0 ? '!c' : 'c'})return 0; `;
	});
	out.push(`function wonNow(){ let w=0; let c=0; ${tests.length ? tests.join('') + 'return 1;' : 'return 0;'}}`);

	// -------- a whole turn, as procInp does it
	out.push(`function syncIn(){		// work from what the caller left in b.objects
		let k=0; let a=0; let i=0;
		k=firstDiff($X,$O,0,$N*${S});
		while(k<$N*${S}){
			a=M[$X+k]; ${S === 1 ? 'wrO0(k,a);' : `i=(k/${S}); ${Sr.map(s => `if(k-i*${S}==${s})wrO${s}(i,a); `).join('')}`}
			k=firstDiff($X,$O,k+1,$N*${S});
		}
		${wide ? `AGE+=1; if(AGE>64){		// the ranges only ever grow, so measure them afresh now and then
			AGE=0; k=0;
			while(k<${OB}){
				a=0; while(a<$WN){ if(M[$BB+k*$WN+a])break; a+=1; } M[$LOW+${MR}+k]=a;
				a=$WN-1; while(a>=0){ if(M[$BB+k*$WN+a])break; a-=1; } M[$HIGH+${MR}+k]=a;
				k+=1;
			}
		}` : ''}
		return 0;}`);
	// restoreLevel clears only the first N words of the movements, however many words a cell has.
	const back = g.carries ? 'drop(); ' : '';
	if (g.carries) out.push(`function drop(){ let k=0; while(k<$N){ if(M[$V+k]){ ${SMr.map(s => `if(k%${SM}==${s})wrM${s}((k/${SM}),0); `).join('')}} k+=1; } return 0; }`);
	const same = (p, q) => `k=firstDiff(${p},${q},0,$N*${S}); `;
	const copy = (to, from) => `copyWords(${to},${from},$N*${S}); `;
	out.push(`function wonBoard(){ syncIn(); PRE=0; return wonNow(); }`);
	// mode 1: a win doesn't count; 2: a restart is ignored (both while a level is starting)
	out.push(`function turn(dir,coord,obj,mode){
		let k=0; let q=0; let fl=0; let gave=0; let again=0; let c=0; let changed=0; let draws=0; let sub=0;
		ER=0; SV=0; k=1;
		if(PRE&&dir==-1){ ${same('$X', '$SH')} k=k!=$N*${S}?1:0; }
		if(k){
			GT=0; LO=0; syncIn();
			${g.requirePlayerMove ? `k=0; while(k<$WN){ M[$PS+k]=${anyOf(g.playerObjects, 'k')}; k+=1; }` : ''}
			gave=run(dir,coord,obj,$X); q=CQ; c=CC;
		}else{ gave=PR; q=PQ; c=PE; }
		PRE=0; fl=LO?${F.LOOPED}:0;
		if(ER){ GS=0; return ${F.CRASH}; }
		if(gave){ ${back}return ${F.LOOPED}; }
		if(q&${F.UNDO}){ ${back}return fl|${F.UNDO}; }
		if(q&${F.GOTO})return fl|${F.GOTO};
		if(q&${F.LINK})return fl|${F.LINK};
		${g.requirePlayerMove ? `if(dir>=0){		// REQUIRE_PLAYER_MOVEMENT: some cell must have lost its player
			k=0; again=0; changed=0;
			while(k<$WN){ again=again|M[$PS+k]; changed=changed|(M[$PS+k]&~(${anyOf(g.playerObjects, 'k')})); k+=1; }
			if(again&&!changed){ ${back}return fl; }
			again=0;
		}` : ''}
		fl=fl|(q&${F.MESSAGE});
		if(q&${F.CANCEL}){ ${back}return fl|${F.CANCEL}; }
		if(q&${F.RESTART}){ if(!(mode&2))return fl|${F.RESTART}; }
		if(q&${F.QUIT})return ${F.QUIT}|(fl&${F.LOOPED});
		fl=fl|(q&${F.NOSAVE});
		${same('$X', '$O')} changed=k!=$N*${S}?1:0;
		if(changed&&dir!=-1&&!(q&${F.NOSAVE}))SV=1;
		if((q&${F.RESTART})==0){
			if(!(mode&1)){ if(q&${F.WIN})fl=fl|${F.WIN}; else if(wonNow())fl=fl|${F.WIN}; }
			if(!(fl&${F.WIN})){
				fl=fl|(q&${F.CHECKPOINT});
				if((q&${F.AGAIN})&&changed){
					// AGAIN only counts if another tick would do something, so engine.js tries it out.
					${copy('$SH', '$O')}
					draws=RC; sub=LO; LO=0; k=GT; GT=0;
					gave=run(-1,0,-1,$SH);
					if(ER){ GS=0; return ${F.CRASH}; }
					if(gave){ ${back}again=0; }
					else if(CQ&${F.UNDO}){
						${back}
						GT=0; LO=sub;
						// It really does undo: what comes back is the start of this turn, if that was saved.
						if(SV)return fl|${F.AGAIN};
						return fl|${F.AGAIN | F.UNDO};
					}
					else if(CQ&${F.GOTO})return fl|${F.GOTO};
					else if(CQ&${F.LINK})return fl|${F.LINK};
					else if(CQ&${F.CANCEL}){ ${back}again=CC; }
					else if(CQ&${F.QUIT})return fl|${F.QUIT};
					else { ${same('$SH', '$O')} again=k!=$N*${S}?1:0; if(again){ ${back}} if(CQ&${F.WIN | F.RESTART})again=1; }
					// With no random numbers drawn the next tick will come out the same: keep it.
					if(RC==draws&&GS==0${g.carries ? '&&0' : ''}){ PRE=1; PQ=CQ; PR=gave; PE=CC; }
					${copy('$X', '$SH')}
					return fl|${F.CHANGED}|(again?${F.AGAIN}:0);
				}
			}
		}
		if(changed){ ${copy('$X', '$O')} }
		return fl|changed;}`);
	const commands = new Set([].concat(...[].concat(...state.rules, ...state.lateRules).map(r => r.commands.map(c => c[0]))));
	const undoes = commands.has('undo') && commands.has('again');
	out.push(`function move(dir,coord,obj){
		let f=0; let all=0; let n=0; let k=0; let saved=0;
		${undoes ? copy('$MS', '$X') : ''}
		f=turn(dir,coord,obj,0); all=f; saved=SV;
		while(f&${F.AGAIN}){
			if(n>=${MOVE_LIMIT}){ all=all|${F.LOOPED}; break; }
			n+=1; f=turn(-1,0,-1,0); all=all|f;
			${undoes ? `if((f&${F.UNDO})&&saved){		// undoes the move that these ticks belong to
				${copy('$X', '$MS')}
				all=all&~${F.UNDO | F.CHANGED}; saved=0;
			}` : ''}
		}
		return all&~${F.AGAIN};}`);

	return { source: out.join('\n'), globals, gotos, blanks, statics, startMasks, instances, records, listSizes, callable, tables, undoes };
}
const GOSUB_DEPTH = 10000;

// Decides where everything sits in M for one size, and fills in the blanks.
function fillIn(g, p, W, H) {
	const { state, S, SM } = g;
	const N = W * H, WN = Math.ceil(N / 32), OB = S * 32, MR = SM * 32;
	const cells = f => Array.from({ length: N }, (_, i) => f(i));
	const z = { W, H, N, WN };
	const init = [];		// [offset, values] written once when the board is made
	let top = 64;
	const alloc = n => { const at = top; top += n; return at; };
	const table = values => { const at = alloc(values.length); init.push([at, values]); return at; };
	z.HAVE = alloc(SM + S);
	z.COUNT = alloc(OB);
	z.X = alloc(N * S);			// b.objects: what the caller sees, and the start of the turn while one runs
	z.O = alloc(N * S);			// the board being worked on
	z.V = alloc(N * SM);		// movements per cell
	z.SH = alloc(N * S);		// the board before the trial tick that decides about AGAIN
	z.MS = p.undoes ? alloc(N * S) : 0;
	z.VS = g.carries ? alloc(N * SM) : 0;
	z.MA = alloc(WN);			// cells that may have a movement
	z.PS = alloc(WN);			// where the player was at the start
	const reach = 2 * H + 8;	// shifted reads may touch words next to a row of bits; what they find there is masked out
	alloc(reach);
	z.BB = alloc(OB * WN);		// per object, one bit per cell
	alloc(reach);
	z.MB = alloc(MR * WN);		// per movement bit, one bit per cell
	alloc(reach);
	z.RA = g.hasRigid ? alloc(N * SM) : 0;		// movements that rigid rules gave
	z.RG = g.hasRigid ? alloc(N * SM) : 0;		// and which group did
	z.BAN = alloc(state.rules.length + 1);
	z.KEY = table(cells(i => (i % H) * W + (i / H | 0)));	// place in reading order, row by row
	z.UNKEY = table(cells(k => (k % W) * H + (k / W | 0)));
	z.MARK = alloc(N);
	z.XX = table(cells(i => i / H | 0));
	z.YY = table(cells(i => i % H));
	z.LM = table([].concat(...state.layerMasks.map(m => Array.from(m.data))));
	z.LAYER = table(Array.from({ length: OB }, (_, o) => g.layerOf[o] | 0));
	z.DELTA = table([0, -1, 1, -H, H]);
	z.STARTS = alloc(N);
	z.STACK = alloc(state.subroutines.length ? GOSUB_DEPTH + 4 : 4);
	z.statics = p.statics.map(table);
	z.LOW = table(new Array(MR + OB).fill(WN));
	z.HIGH = table(new Array(MR + OB).fill(-1));
	z.starts = new Map();
	for (const [key, [dir, len]] of p.startMasks) {
		const m = new Int32Array(WN);
		for (let x = 0; x < W; x++) for (let y = 0; y < H; y++)
			if (dir === 1 ? y >= len - 1 : dir === 2 ? y < H - (len - 1) : dir === 4 ? x >= len - 1 : x < W - (len - 1))
				m[(x * H + y) >> 5] |= 1 << ((x * H + y) & 31);
		z.starts.set(key, table(m));
	}
	z.instances = p.instances.map(ids => alloc(ids.length));
	z.records = p.records.map(list => alloc(list.length));
	z.LISTS = alloc(16 + reach + p.listSizes.reduce((a, f) => Math.max(a, f(z)), 0));
	const values = new Int32Array(p.blanks.length);
	p.blanks.forEach((f, i) => { values[i] = f(z); });
	p.instances.forEach((ids, n) => init.push([z.instances[n], ids.map(id => values[id])]));
	p.records.forEach((list, n) => init.push([z.records[n], list.map(x => typeof x === 'string' ? values[x.slice(1, -1)] : x)]));
	const text = v => v < 0 ? ' ' + v : v;		// a-«3« must not become a--1
	const settled = () => p.source.replace(/«(\d+)«|\$([A-Z]+)/g, (_, id, name) => text(id !== undefined ? values[id] : z[name]));
	return { plan: p, values, sizes: z, get source() { return settled(); }, globals: p.globals, callable: p.callable, init, words: top + 8, X: z.X, O: z.O, S, N, gotos: p.gotos };
}

// ---------------------------------------------------------------- running the text as JavaScript

function runAsJS(code, draw) {
	const buffer = new ArrayBuffer(code.words * 4);
	const make = new Function('M', 'draw', `"use strict";
		let ${code.globals.map(n => n + '=0').join(',')};
		function ctz(x){ return 31-Math.clz32(x&-x); }
		function rnd(n){ RC=(RC+1)|0; return draw(n); }
		function diff4(p,q){ return (M[p]!==M[q]?1:0)|(M[p+1]!==M[q+1]?2:0)|(M[p+2]!==M[q+2]?4:0)|(M[p+3]!==M[q+3]?8:0); }
		function copy4(p,q){ M[p]=M[q]; M[p+1]=M[q+1]; M[p+2]=M[q+2]; M[p+3]=M[q+3]; return 0; }
		${jsDivision(code.source)}
		const T=[${code.callable.join()}];
		function call(f,p){ return T[f](p); }
		return { turn, move, wonBoard, wipe, get GT(){return GT;}, set GS(v){GS=v;} };`);
	const M = new Int32Array(buffer);
	return { M, fns: make(M, draw) };
}
// a/b in the subset means whole-number division
function jsDivision(text) {
	return text.replace(/\((\w+)\/(\w+)\)/g, '(($1/$2)|0)').replace(/=(\w+)\/(\w+);/g, '=($1/$2)|0;');
}

// ---------------------------------------------------------------- the same text as WebAssembly

const num = v => ({ k: 'num', v: v | 0, cons: true });		// cons: a constant, known once the size is
const FOLD = { '+': (a, b) => a + b, '-': (a, b) => a - b, '*': Math.imul, '|': (a, b) => a | b, '&': (a, b) => a & b, '^': (a, b) => a ^ b, '<<': (a, b) => a << b };

// Reads the subset: functions of ints; let, =, op=, if, while, break, continue, return; M[...]; ctz() and calls.
function parse(source) {
	const toks = [], end = source.length;
	const isWord = c => c >= 97 && c <= 122 || c >= 65 && c <= 90 || c >= 48 && c <= 57 || c === 95;
	for (let i = 0; i < end;) {
		const c = source.charCodeAt(i), from = i;
		if (c <= 32) { i++; continue; }
		if (c >= 48 && c <= 57) {
			let v = 0, d;
			while ((d = source.charCodeAt(i)) >= 48 && d <= 57) { v = v * 10 + d - 48; i++; }
			toks.push(v);
		} else if (c === 171) {		// «12«
			i = source.indexOf('«', i + 1) + 1;
			toks.push({ k: 'blank', id: +source.slice(from + 1, i - 1), cons: true });
		} else if (c === 36) {		// $NAME
			i++;
			while (isWord(source.charCodeAt(i))) i++;
			toks.push({ k: 'size', name: source.slice(from + 1, i), cons: true });
		} else if (isWord(c)) {
			while (isWord(source.charCodeAt(i))) i++;
			toks.push(source.slice(from, i));
		} else if (c === 47 && source.charCodeAt(i + 1) === 47) {
			i = source.indexOf('\n', i);
			if (i < 0) i = end;
		} else {
			// signs of more than one character: >>>, a repeated sign, or a sign and =
			i++;
			if (source.startsWith('>>>', from)) i += 2;
			else if ('<>&|'.includes(source[from]) && source[i] === source[from]) i++;
			else if (source[i] === '=' && '=!<>+-&|^'.includes(source[from])) i++;
			toks.push(source.slice(from, i));
		}
	}
	let p = 0;
	const next = () => toks[p++];
	const eat = t => { if (toks[p] === t) { p++; return true; } return false; };
	const want = t => { if (toks[p++] !== t) throw new Error(`FastEngine: expected ${t}, found ${toks.slice(p - 4, p + 4).join(' ')}`); };
	const LEVEL = { '||': 1, '&&': 2, '|': 3, '^': 4, '&': 5, '==': 6, '!=': 6, '<': 7, '>': 7, '<=': 7, '>=': 7, '<<': 8, '>>': 8, '>>>': 8, '+': 9, '-': 9, '*': 10, '/': 10, '%': 10 };
	function expr() {
		const c = binary(1);
		if (!eat('?')) return c;
		const a = expr(); want(':');
		return { k: 'sel', c, a, b: expr() };
	}
	function binary(level) {
		let a = unary();
		for (;;) {
			const op = toks[p], l = LEVEL[op];
			if (typeof op !== 'string' || !l || l < level) return a;
			p++;
			const b = binary(l + 1);
			a = { k: 'bin', op, a, b, cons: a.cons && b.cons && op in FOLD };
		}
	}
	function unary() {
		if (eat('-')) { const a = unary(); return a.k === 'num' ? num(-a.v) : { k: 'bin', op: '-', a: num(0), b: a, cons: a.cons }; }
		if (eat('~')) { const a = unary(); return a.k === 'num' ? num(~a.v) : { k: 'bin', op: '^', a, b: num(-1), cons: a.cons }; }
		if (eat('!')) return { k: 'not', a: unary() };
		if (eat('(')) { const a = expr(); want(')'); return a; }
		const t = next();
		if (typeof t === 'number') return num(t);
		if (typeof t === 'object') return t;
		if (t === 'M') { want('['); const at = expr(); want(']'); return { k: 'mem', at }; }
		if (eat('(')) {
			const args = [];
			if (!eat(')')) { do args.push(expr()); while (eat(',')); want(')'); }
			return { k: 'call', name: t, args };
		}
		return { k: 'var', name: t };
	}
	function block() {
		const list = [];
		while (!eat('}')) list.push(statement());
		return { k: 'block', list };
	}
	function statement() {
		if (eat('{')) return block();
		if (eat(';')) return { k: 'block', list: [] };
		if (eat('let')) { const name = next(); want('='); const e = expr(); want(';'); return { k: 'let', name, e }; }
		if (eat('if')) { want('('); const c = expr(); want(')'); const a = statement(); return { k: 'if', c, a, b: eat('else') ? statement() : null }; }
		if (eat('while')) { want('('); const c = expr(); want(')'); return { k: 'while', c, body: statement() }; }
		if (eat('break')) { want(';'); return { k: 'break' }; }
		if (eat('continue')) { want(';'); return { k: 'continue' }; }
		if (eat('return')) { const e = expr(); want(';'); return { k: 'return', e }; }
		const target = unary(), op = next();
		if (op === ';') return { k: 'do', e: target };
		const e = expr(); want(';');
		return { k: 'set', target, e: op === '=' ? e : { k: 'bin', op: op.slice(0, -1), a: target, b: e } };
	}
	const fns = [];
	while (p < toks.length) {
		want('function');
		const name = next(), params = [];
		want('(');
		if (!eat(')')) { do params.push(next()); while (eat(',')); want(')'); }
		want('{');
		fns.push({ name, params, body: block() });
	}
	return fns;
}

const OPCODE = { '+': 0x6a, '-': 0x6b, '*': 0x6c, '/': 0x6d, '%': 0x6f, '&': 0x71, '|': 0x72, '^': 0x73, '<<': 0x74, '>>': 0x75, '>>>': 0x76,
	'==': 0x46, '!=': 0x47, '<': 0x48, '>': 0x4a, '<=': 0x4c, '>=': 0x4e };
const I32 = 0x7f;
// Can this machine compare and copy four words in one go? A tiny module that does it tells.
const SIMD = typeof WebAssembly !== 'undefined' && WebAssembly.validate(new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 4, 1, 0x60, 0, 0, 3, 2, 1, 0, 10, 9, 1, 7, 0, 0x41, 0, 0xfd, 15, 0x1a, 0x0b]));

// The bytes of a module that takes its memory and draw() from outside.
function toWasm(code, exported) {
	const fns = code.plan.parsed || (code.plan.parsed = parse(code.plan.source));		// the same for every size
	const known = e => e.k === 'num' ? e.v : e.k === 'blank' ? code.values[e.id] : e.k === 'size' ? code.sizes[e.name] : FOLD[e.op](known(e.a), known(e.b)) | 0;
	let buf = new Uint8Array(1 << 16), n = 0;
	const byte = b => { if (n === buf.length) { const big = new Uint8Array(n * 2); big.set(buf); buf = big; } buf[n++] = b; };
	const u = v => { v >>>= 0; while (v > 127) { byte(v & 127 | 128); v >>>= 7; } byte(v); };
	const s = v => { for (;;) { const b = v & 127; v >>= 7; if (v === 0 && !(b & 64) || v === -1 && (b & 64)) { byte(b); return; } byte(b | 128); } };
	const str = t => { u(t.length); for (let i = 0; i < t.length; i++) byte(t.charCodeAt(i)); };
	// Sizes come before contents, so the contents are written first and moved up.
	const sized = f => {
		const at = n; f();
		const body = buf.slice(at, n); n = at; u(body.length);
		while (n + body.length > buf.length) { const big = new Uint8Array(buf.length * 2); big.set(buf); buf = big; }
		buf.set(body, n); n += body.length;
	};
	const section = (id, f) => { byte(id); sized(f); };

	const fnIndex = new Map([['draw', 0], ['rnd', 1]]), arity = fns.map(f => f.params.length);
	fns.forEach((f, i) => fnIndex.set(f.name, i + 2));
	const globalIndex = new Map(code.globals.map((name, i) => [name, i]));
	const most = Math.max(1, ...arity);

	for (const b of [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]) byte(b);
	section(1, () => { u(most + 1); for (let i = 0; i <= most; i++) { byte(0x60); u(i); for (let j = 0; j < i; j++) byte(I32); u(1); byte(I32); } });
	section(2, () => { u(2); str('e'); str('draw'); byte(0); u(1); str('e'); str('mem'); byte(2); byte(0); u(1); });
	section(3, () => { u(fns.length + 1); u(1); for (const a of arity) u(a); });
	section(4, () => { u(1); byte(0x70); byte(0); u(code.callable.length); });
	section(6, () => { u(code.globals.length); for (let i = 0; i < code.globals.length; i++) { byte(I32); byte(1); byte(0x41); byte(0); byte(0x0b); } });
	section(7, () => {
		u(exported.length + 2);
		for (const name of exported) { str(name); byte(0); u(fnIndex.get(name)); }
		for (const name of ['GS', 'GT']) { str(name); byte(3); u(globalIndex.get(name)); }
	});

	function emitFn(f) {
		const locals = new Map(f.params.map((name, i) => [name, i]));
		(function find(x) {
			if (!x) return;
			if (x.k === 'let' && !locals.has(x.name)) locals.set(x.name, locals.size);
			if (x.k === 'block') x.list.forEach(find);
			if (x.k === 'if') { find(x.a); find(x.b); }
			if (x.k === 'while') find(x.body);
		})(f.body);
		let depth = 0;
		const loops = [];
		const get = name => {
			if (locals.has(name)) { byte(0x20); u(locals.get(name)); } else if (globalIndex.has(name)) { byte(0x23); u(globalIndex.get(name)); } else throw new Error('FastEngine: unknown name ' + name);
		};
		const set = name => {
			if (locals.has(name)) { byte(0x21); u(locals.get(name)); } else if (globalIndex.has(name)) { byte(0x24); u(globalIndex.get(name)); } else throw new Error('FastEngine: unknown name ' + name);
		};
		// M[a+b+5]: the constant part goes into the instruction. The rest is never negative.
		const address = e => {
			let fixed = 0;
			const rest = [];
			(function split(x, sign) {
				if (x.cons) fixed += sign * known(x);
				else if (x.k === 'bin' && x.op === '+') { split(x.a, sign); split(x.b, sign); }
				else if (x.k === 'bin' && x.op === '-' && x.b.cons) { split(x.a, sign); split(x.b, -sign); }
				else rest.push(x);
			})(e, 1);
			if (fixed < 0) { rest.push(num(fixed)); fixed = 0; }		// an offset can't be negative, a term can
			if (!rest.length) { byte(0x41); byte(0); } else {
				rest.forEach((x, i) => { value(x); if (i) byte(0x6a); });
				byte(0x41); byte(2); byte(0x74);
			}
			return fixed * 4;
		};
		function value(e) {
			if (e.cons) { byte(0x41); s(known(e)); return; }
			switch (e.k) {
				case 'var': get(e.name); return;
				case 'not': test(e.a); byte(0x45); return;
				case 'mem': { const off = address(e.at); byte(0x28); u(2); u(off); return; }
				case 'call':
					if (e.name === 'diff4' || e.name === 'copy4') {
						const diff = e.name === 'diff4';
						if (!SIMD) {
							// the same thing one word at a time
							for (let i = 0; i < 4; i++) {
								const [p, q] = e.args.map(a => ({ k: 'bin', op: '+', a, b: num(i) }));
								if (diff) { value({ k: 'bin', op: '!=', a: { k: 'mem', at: p }, b: { k: 'mem', at: q } }); if (i) { byte(0x41); s(i); byte(0x74); byte(0x72); } }
								else { const off = address(p); value({ k: 'mem', at: q }); byte(0x36); u(2); u(off); }
							}
							if (!diff) { byte(0x41); byte(0); }
							return;
						}
						const load = x => { const off = address(x); byte(0xfd); u(0); u(2); u(off); };
						if (diff) { load(e.args[0]); load(e.args[1]); byte(0xfd); u(0x38); byte(0xfd); u(0xa4); return; }
						const off = address(e.args[0]);
						load(e.args[1]); byte(0xfd); u(0x0b); u(2); u(off); byte(0x41); byte(0);
						return;
					}
					if (e.name === 'call') { value(e.args[1]); value(e.args[0]); byte(0x11); u(1); byte(0); return; }
					e.args.forEach(value);
					if (e.name === 'ctz') { byte(0x68); return; }
					if (!fnIndex.has(e.name)) throw new Error('FastEngine: unknown function ' + e.name);
					byte(0x10); u(fnIndex.get(e.name)); return;
				case 'sel': test(e.c); byte(0x04); byte(I32); value(e.a); byte(0x05); value(e.b); byte(0x0b); return;
				case 'bin':
					if (e.op === '&&') { test(e.a); byte(0x04); byte(I32); test(e.b); byte(0x05); byte(0x41); byte(0); byte(0x0b); return; }
					if (e.op === '||') { test(e.a); byte(0x04); byte(I32); byte(0x41); byte(1); byte(0x05); test(e.b); byte(0x0b); return; }
					if (e.op === '*' && e.b.cons && known(e.b) > 0 && !(known(e.b) & (known(e.b) - 1))) {
						value(e.a);
						if (known(e.b) > 1) { byte(0x41); s(31 - Math.clz32(known(e.b))); byte(0x74); }
						return;
					}
					value(e.a); value(e.b); byte(OPCODE[e.op]); return;
			}
			throw new Error('FastEngine: cannot emit ' + e.k);
		}
		const test = value;		// any value but 0 counts as true, for if and br_if too
		function unless(c) { if (c.k === 'not') test(c.a); else { test(c); byte(0x45); } }
		function run(x) {
			switch (x.k) {
				case 'block': x.list.forEach(run); return;
				case 'let': value(x.e); set(x.name); return;
				case 'do': value(x.e); byte(0x1a); return;
				case 'set':
					if (x.target.k === 'var') { value(x.e); set(x.target.name); return; }
					{ const off = address(x.target.at); value(x.e); byte(0x36); u(2); u(off); } return;
				case 'if':
					test(x.c); byte(0x04); byte(0x40); depth++;
					run(x.a);
					if (x.b) { byte(0x05); run(x.b); }
					byte(0x0b); depth--; return;
				case 'while':
					byte(0x02); byte(0x40); byte(0x03); byte(0x40); depth += 2;
					loops.push(depth);
					if (!(x.c.k === 'num' && x.c.v)) { unless(x.c); byte(0x0d); u(1); }
					run(x.body);
					byte(0x0c); u(depth - loops[loops.length - 1]);
					byte(0x0b); byte(0x0b); depth -= 2; loops.pop(); return;
				case 'break': byte(0x0c); u(depth - loops[loops.length - 1] + 1); return;
				case 'continue': byte(0x0c); u(depth - loops[loops.length - 1]); return;
				case 'return': value(x.e); byte(0x0f); return;
			}
			throw new Error('FastEngine: cannot emit ' + x.k);
		}
		sized(() => {
			const extra = locals.size - f.params.length;
			if (extra) { u(1); u(extra); byte(I32); } else u(0);
			run(f.body);
			byte(0x41); byte(0); byte(0x0b);
		});
	}
	if (code.callable.length) section(9, () => { u(1); u(0); byte(0x41); byte(0); byte(0x0b); u(code.callable.length); for (const name of code.callable) u(fnIndex.get(name)); });
	section(10, () => {
		u(fns.length + 1);
		const rc = globalIndex.get('RC');		// rnd(n): count the draw, then make it
		sized(() => { u(0); byte(0x23); u(rc); byte(0x41); byte(1); byte(0x6a); byte(0x24); u(rc); byte(0x20); u(0); byte(0x10); u(0); byte(0x0b); });
		fns.forEach(emitFn);
	});
	return buf.slice(0, n);
}

function runAsWasm(code, draw) {
	const memory = new WebAssembly.Memory({ initial: Math.ceil(code.words * 4 / 65536) });
	const module = new WebAssembly.Module(toWasm(code, ['turn', 'move', 'wonBoard', 'wipe']));
	const x = new WebAssembly.Instance(module, { e: { draw, mem: memory } }).exports;
	return {
		M: new Int32Array(memory.buffer),
		fns: { turn: x.turn, move: x.move, wonBoard: x.wonBoard, wipe: x.wipe, get GT() { return x.GT.value; }, set GS(v) { x.GS.value = v; } },
	};
}

// ---------------------------------------------------------------- the public face

function compile(state) {
	const g = analyse(state);
	const inputs = 'noaction' in g.meta ? [0, 1, 2, 3] : [0, 1, 2, 3, 4];
	const boards = new Map();
	const program = {
		unsupported: g.problem, inputs, state, F,
		usesRandom: g.usesRandom,
		usesMouse: ['mouse_left', 'mouse_right', 'mouse_clicks', 'mouse_drag', 'mouse_up', 'mouse_rup', 'mouse_rdrag'].some(k => k in g.meta),
		isRealtime: !!g.meta.realtime_interval,
		runsRulesOnLevelStart: 'run_rules_on_level_start' in g.meta,
		board(width, height) {
			if (g.problem) throw new Error(g.problem);
			const key = [width, height, program.backend, program.tables, program.wide].join();
			if (!boards.has(key)) boards.set(key, makeBoard(g, width, height, program.backend, program.tables, program.wide));
			return boards.get(key);
		},
		backend: typeof WebAssembly === 'undefined' ? 'js' : 'wasm',		// may be set before board() to compare them
		tables: null,		// true or false to force how rules are written, see plan()
		wide: null,			// the same for how big boards are searched
	};
	return program;
}

// Above this many rules they share functions, see plan().
const MANY_RULES = 150;
// Boards with more cells than this look only where the objects a rule needs are.
const WIDE = 256;
const gcd = (a, b) => b ? gcd(b, a % b) : a;
function codeFor(g, W, H, tables, wide) {
	if (tables === undefined || tables === null) tables = g.ruleCount > MANY_RULES;
	// Shifts by a whole number of words are written differently, so sizes where those differ need a plan each.
	if (wide === undefined || wide === null) wide = W * H > WIDE;
	const every = 32 / gcd(H, 32), key = [tables, wide, every > g.longestRow ? 0 : every].join();
	if (!g.plans.has(key)) g.plans.set(key, plan(g, tables, H, wide));
	return fillIn(g, g.plans.get(key), W, H);
}

function makeBoard(g, width, height, backend, tables, wide) {
	const code = codeFor(g, width, height, tables, wide);
	let uniform = Math.random;
	const draw = n => Math.floor(uniform() * n);
	let made = null;
	// A page may forbid WebAssembly, and some browsers refuse big modules on the main thread. Plain JS does the same, slower.
	if (backend !== 'js' && typeof WebAssembly !== 'undefined') try { made = runAsWasm(code, draw); } catch (e) { made = null; }
	const usedBackend = made ? 'wasm' : 'js';
	const { M, fns } = made || runAsJS(code, draw);
	for (const [at, values] of code.init) M.set(values, at);
	const size = code.N * code.S;
	const objects = M.subarray(code.X, code.X + size), work = M.subarray(code.O, code.O + size);
	const b = {
		width, height, objects,
		backend: usedBackend,
		load(a) { objects.set(a); fns.GS = 0; if (g.carries) fns.wipe(); },
		setRandom(fn) { uniform = fn; },
		turn(dir, coord, object) { return fns.turn(dir, coord | 0, object === undefined ? -1 : object, 0); },
		move(dir, coord, object) { return fns.move(dir, coord | 0, object === undefined ? -1 : object); },
		won() { return fns.wonBoard() !== 0; },
		get after() { return work; },
		get gotoTarget() { return fns.GT ? code.gotos[fns.GT - 1] : undefined; },
		code,
	};
	// RUN_RULES_ON_LEVEL_START: call this after loading a level, and after a restart.
	b.start = () => {
		if (!program_runs(g)) return 0;
		const target = objects.slice();
		let f = fns.turn(-1, 0, -1, 1);
		if (f & F.RESTART) { objects.set(target); f = fns.turn(-1, 0, -1, 3); }
		return f;
	};
	return b;
}
const program_runs = g => 'run_rules_on_level_start' in g.meta;

return { compile, F };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = FastEngine;
