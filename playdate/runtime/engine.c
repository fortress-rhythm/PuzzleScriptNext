// See engine.h. Function names in comments are the engine.js originals.
#include "engine.h"
#include <string.h>

Game G;
#define D G.d
#define H G.h
#define LOOP_LIMIT 200
#define APART __attribute__((cold, noinline)) // rare code, kept away from the common path

// ---------------------------------------------------------------- memory
static void *zalloc(size_t n) { void *p = pl_alloc(n ? n : 4); if (p) memset(p, 0, n); return p; }

struct Snapshot {
	Snapshot *prev;
	int w, h, level, flick[4], camX, camY, camValid;
	uint32_t meta[M_COUNT];
	uint32_t nDiff;       // NONE: dat is a whole board. Otherwise dat is {index,value} pairs against the newer snapshot
	uint32_t bytes;
	uint32_t dat[];
};
static Snapshot *undoTop, *spare; static uint32_t undoBytes;
// spare: a whole snapshot, there before each turn so that keeping an undo state cannot fail. With no undo state yet it holds the board too, see topKnown.
#define UNDO_BUDGET (3u << 20)

// per-board tables
// One bit per cell, for every object and movement bit: bw words, with an empty word either side so that
// shifted reads need no edge cases. Before them, sw words tell which of the bw are not zero.
static uint32_t *board; static uint32_t bw, sw, stride;
#define BOARD(id) (board + (id) * stride + sw + 1)
typedef struct { uint16_t n, one; uint32_t at; } Count; static Count *cnt; // for each of those bits: how many cells have it, these cells xored (so with one cell, that one), when it last changed
static uint32_t *cellAt;                     // when anything in each cell last changed
static uint32_t *wordAt, *have, *made;       // for each word of a cell: when anything in it last changed, the bits some cell has, the bits whose board was cleared for use
#define LOG 2048
typedef struct { uint16_t cell, word; uint32_t bits; } Change; static Change changes[LOG]; // the latest changes, by time
static uint32_t now = 1, forgot = 1;         // now counts changes; for forgot see Known
static uint32_t *rigidGI, *rigidMA, *startMoves; // startMoves: the movements a turn began with, for starting it again
static uint16_t *xOf, *yOf;
// The objects as they were when the turn began. "dirty" are the cells changed since, "stale" those where the
// newest undo snapshot, or else the spare one, may differ from turnStart (if topKnown), so that neither needs a look at the whole board.
typedef struct { uint32_t *bit; uint16_t *at; uint32_t n; } Cells;
static uint32_t *turnStart; static Cells dirty, stale; static int topKnown;
static inline void mark(Cells *s, uint32_t i) { uint32_t b = 1u << (i & 31); if (!(s->bit[i >> 5] & b)) { s->bit[i >> 5] |= b; s->at[s->n++] = (uint16_t)i; } }
static void unmark(Cells *s) { while (s->n) s->bit[s->at[--s->n] >> 5] = 0; }
static uint32_t *movers; static int nMovers;
typedef struct { uint32_t at[64], n; } Slides; static Slides slides[2], *shown = slides, *fresh = slides + 1; // where G.moved and newMoved are set, if there are no more than 64 such places
static uint32_t *cand; static uint16_t *playersAtStart, *near; static uint32_t *colFill, *seen, *picked;
#define BANDS 8
static struct { int y0, y1; } bands[BANDS]; static uint32_t nBands, *band; // see bandOf()
static uint8_t *banned;
static uint8_t *newMoved; static int anyNew;       // this turn's slides, shown only if the turn is finished
static Fx fxA[MAX_FX], fxB[MAX_FX], *newFx = fxB; static int nNewFx, fxOnMake, dryTurn;

typedef struct { uint16_t i, k1, k2; } Match;
static Match *arena; static uint32_t arenaCap, arenaTop; static int cutShort; // cutShort: matches were left out for want of memory, so what was learned about rules may be wrong

// ---------------------------------------------------------------- random numbers (rng.js)
static struct { uint8_t s[256], i, j; } rc4;
static void rngSeed(const char *seed) {
	int n = (int)strlen(seed), j = 0;
	for (int i = 0; i < 256; i++) rc4.s[i] = (uint8_t)i;
	rc4.i = rc4.j = 0;
	if (!n) return;
	for (int i = 0; i < 256; i++) { j = (j + rc4.s[i] + (uint8_t)seed[i % n]) & 255; uint8_t t = rc4.s[i]; rc4.s[i] = rc4.s[j]; rc4.s[j] = t; }
}
static uint32_t rngBytes(int n) {
	uint32_t i = rc4.i, j = rc4.j, v = 0; uint8_t *s = rc4.s;
	while (n--) { i = (i + 1) & 255; uint32_t a = s[i], b; j = (j + a) & 255; b = s[j]; s[i] = (uint8_t)b; s[j] = (uint8_t)a; v = v << 8 | s[(a + b) & 255]; }
	rc4.i = (uint8_t)i; rc4.j = (uint8_t)j; return v;
}
static APART uint32_t rngExact(uint32_t hi, uint32_t lo, uint32_t n) {
	double o = (double)hi * 65536.0 + (double)(lo >> 8); o *= 256.0; o += (double)(lo & 255);
	return (uint32_t)(o / 72057594037927935.0 * (double)n);
}
static uint32_t rngBelow(uint32_t n) { // floor(uniform() * n), in doubles as the original
	uint32_t hi = rngBytes(4), lo = rngBytes(3);
	// The device has no double unit. The first 32 bits settle it unless they land within a rounding error of a whole number.
	uint64_t p = (uint64_t)hi * n; uint32_t f = (uint32_t)p; if (n < 65536 && f && f < 0xffffffffu - n) return (uint32_t)(p >> 32);
	return rngExact(hi, lo, n);
}
// The same k times over, for n up to 200. The first two of the seven bytes nearly always settle it; the others only have to be passed.
static __attribute__((noinline)) void rngMany(uint32_t n, uint16_t *out, uint32_t k) {
	uint32_t i = rc4.i, j = rc4.j, a, b; uint8_t *s = rc4.s;
	#define PASS(q) (a = *(q), j = (j + a) & 255, b = s[j], *(q) = (uint8_t)b, s[j] = (uint8_t)a)
	for (; k; k--) {
		uint32_t v, was = j;
		if (i < 249) {
			uint8_t *p = s + i + 1; PASS(p); v = s[(a + b) & 255] << 8; PASS(p + 1); v = (v | s[(a + b) & 255]) * n;
			if ((v & 65535) - 1 >= 65535 - n) { b = s[j]; s[j] = p[1]; p[1] = (uint8_t)b; j = (j - b) & 255; b = s[j]; s[j] = p[0]; p[0] = (uint8_t)b; j = was; }
			else { PASS(p + 2); PASS(p + 3); PASS(p + 4); PASS(p + 5); PASS(p + 6); i += 7; *out++ = (uint16_t)(v >> 16); continue; }
		}
		rc4.i = (uint8_t)i; rc4.j = (uint8_t)j; *out++ = (uint16_t)rngBelow(n); i = rc4.i; j = rc4.j;
	}
	rc4.i = (uint8_t)i; rc4.j = (uint8_t)j;
}

// ---------------------------------------------------------------- cells
static inline void useBoard(uint32_t w, uint32_t b) { uint32_t id = w * 32 + b; if (!cnt[id].n && !(made[w] >> b & 1)) { made[w] |= 1u << b; memset(board + id * stride, 0, stride * 4); } }
static inline void setWord(uint32_t i, uint32_t w, uint32_t v) {
	uint32_t *c = &G.cell[i * G.s + w], x = *c ^ v; if (!x) return;
	uint32_t bit = 1u << (i & 31), wi = i >> 5; *c = v; cellAt[i] = wordAt[w] = ++now; changes[now % LOG].cell = (uint16_t)i; changes[now % LOG].word = (uint16_t)w; changes[now % LOG].bits = x; if (w < G.so) mark(&dirty, i);
	while (x) {
		uint32_t b = (uint32_t)__builtin_ctz(x); x &= x - 1; uint32_t id = w * 32 + b, *t = board + id * stride; useBoard(w, b);
		uint32_t left = t[sw + 1 + wi] ^= bit;
		if (v >> b & 1) { if (!cnt[id].n++) have[w] |= 1u << b; t[wi >> 5] |= 1u << (wi & 31); } else { if (!--cnt[id].n) have[w] &= ~(1u << b); if (!left) t[wi >> 5] &= ~(1u << (wi & 31)); }
		cnt[id].at = now; cnt[id].one ^= (uint16_t)i;
	}
}
static void putCells(const uint32_t *objs, const uint32_t *movs) { // the whole board, touching only what differs; no movements if movs is 0
	const uint32_t *c = G.cell;
	for (uint32_t i = 0; i < (uint32_t)G.n; i++, c += G.s) {
		for (uint32_t w = 0; w < G.so; w++, objs++) if (c[w] != *objs) setWord(i, w, *objs);
		for (uint32_t w = G.so; w < G.s; w++) { uint32_t v = movs ? *movs++ : 0; if (c[w] != v) setWord(i, w, v); }
	}
}
static void setObjects(uint32_t i, const uint32_t *o) { const uint32_t *c = G.cell + i * G.s; for (uint32_t w = 0; w < G.so; w++) if (c[w] != o[w]) setWord(i, w, o[w]); }
static int sameObjects(uint32_t i, const uint32_t *o) { const uint32_t *c = G.cell + i * G.s; for (uint32_t w = 0; w < G.so; w++) if (c[w] != o[w]) return 0; return 1; }
static void beginTurn(void) { // turnStart becomes the board as it is
	for (uint32_t k = 0; k < dirty.n; k++) { uint32_t i = dirty.at[k], *o = turnStart + i * G.so; const uint32_t *c = G.cell + i * G.s; for (uint32_t w = 0; w < G.so; w++) if (o[w] != c[w]) { o[w] = c[w]; if (topKnown) mark(&stale, i); } }
	unmark(&dirty);
}
static inline uint32_t movOf(uint32_t i, uint32_t layer) { return G.cell[i * G.s + G.so + (layer >> 2)] >> ((layer & 3) * 8) & 255u; }

// What was learned about each rule and rule group: "still" is the last time it was
// tried and nothing came of it, and until something it reads changes it can be skipped.
typedef struct { uint32_t still, reads : 31, bound : 1, first, lack, count, tried; } Known; // reads: offset in readPool of {n, {word, mask}...}; first: a group's first rule; for a rule, NOISY, MAY_IDLE, LOCAL and SINGLE.
// lack: what a rule was missing altogether the last time (a filter entry); for a group, see groupLacks(). count: matches the last time.
// tried: when a rule's matches were last looked for and then all applied (0 if never).
// bound: with local_radius, a rule also depends on where the player is, and what was learned before "forgot" does not hold
// Kept apart because it is looked at most, for each rule and each group: why the last try failed. The only cell
// with object id - 1 needed something else of "cell"; until one of them changes, it still fails. Or, if cell is
// NOWHERE, no cell has the object. id is 0 if there is no such simple reason.
typedef struct { uint32_t at; uint16_t id, cell; } Stuck;
#define NOWHERE 0xffff
static struct { Known *group, *rule, *block; Stuck *gs, *rs; } known[2]; // block: BLOCK groups in a row, with no loop among them if "first" is set
#define BLOCK 32
 static uint32_t nKnown, nStuck; static uint32_t *readPool, *signPool; // signPool: see putSigns()
static void forgetLists(void);
static void forgetAll(void) { for (uint32_t i = 0; i < nStuck; i++) if (known[0].gs[i].cell != NOWHERE) known[0].gs[i].id = 0;
	for (uint32_t i = 0; i < nKnown; i++) known[0].group[i].still = known[0].group[i].tried = 0;
	if (G.cell) { memset(wordAt, 0, G.s * 4); memset(cellAt, 0, (size_t)G.n * 4); for (uint32_t i = 0; i < G.s * 32; i++) cnt[i].at = 0; }
	now = forgot = 1; forgetLists();
}
// If every rule of a group lacks something, the group can wait until one of those things appears. They are kept after its "reads".
static inline int groupLacks(const Known *k) { const uint32_t *r = readPool + k->reads, *m; uint32_t n = *r++; for (m = r + n * 2; n; n--, r += 2) if (have[r[0]] & *m++) return 0; return 1; }
static __attribute__((noinline)) void noteLacks(Known *kg, const Known *kr, uint32_t n) {
	uint32_t *r = readPool + kg->reads, k = *r++, *m = r + k * 2; kg->lack = 0;
	for (uint32_t i = 0; i < n; i++) if (!kr[i].lack) return;
	memset(m, 0, k * 4);
	for (uint32_t i = 0; i < n; i++) { const uint32_t *f = D + kr[i].lack + 1; for (uint32_t j = *f++, w = 0; j; j--, f++) { while (r[w * 2] != *f >> 5) w = w + 1 < k ? w + 1 : 0; m[w] |= 1u << (*f & 31); } }
	kg->lack = 1;
}
static inline int stuck(const Stuck *k) { if (!k->id) return 0; const Count *c = cnt + k->id - 1; return k->cell == NOWHERE ? !c->n : c->at <= k->at && cellAt[k->cell] <= k->at; }
// What "cell" lacked then: object b - 1 (0: something else), as many cells on from the only one with object id - 1.
// If that has moved, this tells mostly why it fails now, without a look at the rule.
typedef struct { uint16_t b; int16_t on; } Lacked; static Lacked *lacked; // for each Stuck
static inline int failsYet(Stuck *k) {
	if (stuck(k)) return 1;
	const Lacked *l = lacked + (k - known[0].gs); if (!k->id || k->cell == NOWHERE || !l->b || cnt[k->id - 1].n != 1) return 0;
	uint32_t from = cnt[k->id - 1].one, c = from + (uint32_t)(int32_t)l->on, b = l->b - 1u; if (c >= (uint32_t)G.n) c = from; else if (G.cell[c * G.s + (b >> 5)] >> (b & 31) & 1) return 0;
	k->at = now; k->cell = (uint16_t)c; return 1;
}
static inline int wordsUnchanged(const Known *k) { // a quicker, coarser test for groups, which read many things
	const uint32_t *r = readPool + k->reads; if (!k->still || (k->bound && k->still < forgot)) return 0;
	for (uint32_t n = *r++; n; n--, r += 2) if (wordAt[r[0]] > k->still) return 0;
	return 1;
}
static inline int unchanged(const Known *k) {
	uint32_t t = k->still; if (!t || (k->bound && t < forgot)) return 0;
	const uint32_t *r = readPool + k->reads;
	for (uint32_t n = *r++; n; n--, r += 2) if (wordAt[r[0]] > t) for (uint32_t m = r[1]; m; m &= m - 1) if (cnt[r[0] * 32 + (uint32_t)__builtin_ctz(m)].at > t) return 0;
	return 1;
}

static void freeBoard(void) {
	if (spare) { pl_free(spare); spare = 0; }
	void *p[] = { G.cell, board, cnt, wordAt, cellAt, have, made, rigidGI, rigidMA, startMoves, xOf, yOf, turnStart, movers, cand, dirty.bit, dirty.at, stale.bit, stale.at, playersAtStart, near, seen, picked, G.moved, newMoved, colFill, band };
	for (unsigned i = 0; i < sizeof p / sizeof *p; i++) if (p[i]) pl_free(p[i]);
	G.cell = 0; board = wordAt = cellAt = have = made = rigidGI = rigidMA = startMoves = 0; cnt = 0; xOf = yOf = 0; turnStart = band = 0; movers = 0; cand = 0; playersAtStart = near = 0; colFill = seen = picked = 0; memset(&dirty, 0, sizeof dirty); memset(&stale, 0, sizeof stale); topKnown = 0;
	G.moved = newMoved = 0; G.anyMoved = anyNew = 0; G.nFx = 0; shown->n = fresh->n = 0;
}
static int lacking; static void *need(size_t n) { void *p = zalloc(n); if (!p) lacking = 1; return p; }
static int makeBoard(int w, int h) { // RebuildLevelArrays. 0 if there is no memory for it: then there is no board at all
	if (G.cell && G.w == w && G.hgt == h) return 1;
	freeBoard();
	G.w = w; G.hgt = h; G.n = w * h; bw = (uint32_t)(G.n + 31) >> 5; sw = (bw + 31) >> 5; stride = sw + bw + 2;
	size_t n = (size_t)G.n; lacking = 0;
	G.cell = need(n * G.s * 4); if (!(board = pl_alloc((size_t)G.s * 32 * stride * 4))) lacking = 1; made = need((size_t)G.s * 4); colFill = need((size_t)h * 4); cnt = need((size_t)G.s * 32 * sizeof(Count)); wordAt = need((size_t)G.s * 4); cellAt = need(n * 4); have = need((size_t)G.s * 4);
	if (H->nRigid) { rigidGI = need(n * G.sm * 4); rigidMA = need(n * G.sm * 4); startMoves = need(n * G.sm * 4); }
	xOf = need(n * 2); yOf = need(n * 2); turnStart = need(n * G.so * 4); band = need(BANDS * bw * 4); memset(bands, 0, sizeof bands);
	movers = need(n * 4); cand = need(bw * 4); dirty.bit = need(bw * 4); dirty.at = need(n * 2); stale.bit = need(bw * 4); stale.at = need(n * 2); playersAtStart = need(n * 2); near = need(n * 2); seen = need(bw * 4); picked = need(bw * 4); 
	if (D[H->meta + M_TWEEN] != NONE || D[H->meta + M_TWIDDLE] != NONE) { G.moved = need(n * H->nLayers); newMoved = need(n * H->nLayers); } // only for tweening
	if (lacking) { freeBoard(); G.w = G.hgt = G.n = 0; bw = sw = 0; G.hasBoard = 0; return 0; }
	for (int i = 0; i < G.n; i++) { xOf[i] = (uint16_t)(i / h); yOf[i] = (uint16_t)(i % h); }
	forgetAll();
	return 1;
}
static void addFx(int cell, uint32_t obj, uint32_t seed, int kind, uint32_t dir) {
	if (dryTurn) return;
	int k = 0; while (k < nNewFx && (newFx[k].cell != cell || newFx[k].obj != obj)) k++;
	if (k < MAX_FX) { Fx f = { cell, obj, seed & 0x7fffffffu, (uint8_t)kind, (uint8_t)dir }; newFx[k] = f; if (k == nNewFx) nNewFx++; }
}
static void noteMade(int cell, uint32_t w, uint32_t made, uint32_t killed) { // for games that animate objects appearing or going
	for (int kind = FX_CREATE; kind <= FX_DESTROY; kind++) {
		const uint32_t *fx = D + (kind == FX_CREATE ? H->makeSfx : H->killSfx); uint32_t bits = kind == FX_CREATE ? made : killed;
		for (uint32_t k = *fx++; k; k--, fx += 4) if (fx[3] >> 31 && fx[0] >> 5 == w && bits >> (fx[0] & 31) & 1) addFx(cell, fx[0], fx[3], kind, 0);
	}
}
static int hasPlayer(uint32_t i) { const uint32_t *p = D + H->playerMask, *c = G.cell + i * G.s; for (uint32_t w = 0; w < G.so; w++) if (c[w] & p[w]) return 1; return 0; }
// Cells with any bit of "mask" (words of a cell, from word "from"), found through the boards; returns 0 if there are none.
static int gather(uint32_t *out, uint32_t from, uint32_t words, const uint32_t *mask) {
	int any = 0; if (!G.cell) return 0;
	memset(out, 0, bw * 4);
	for (uint32_t w = 0; w < words; w++) for (uint32_t m = mask ? mask[w] : NONE; m; m &= m - 1) {
		uint32_t id = (from + w) * 32 + (uint32_t)__builtin_ctz(m); if (!cnt[id].n) continue;
		const uint32_t *b = BOARD(id), *sum = board + id * stride; any = 1;
		for (uint32_t q = 0; q < sw; q++) for (uint32_t t = sum[q]; t; t &= t - 1) { uint32_t z = q * 32 + (uint32_t)__builtin_ctz(t); out[z] |= b[z]; }
	}
	return any;
}
static void stopAll(void) { if (gather(cand, G.so, G.sm, 0)) for (uint32_t z = 0; z < bw; z++) for (uint32_t m = cand[z]; m; m &= m - 1) for (uint32_t w = G.so; w < G.s; w++) setWord(z * 32 + (uint32_t)__builtin_ctz(m), w, 0); }
int ps_player(void) { if (gather(cand, 0, G.so, D + H->playerMask)) for (uint32_t z = 0; z < bw; z++) if (cand[z]) return (int)(z * 32 + (uint32_t)__builtin_ctz(cand[z])); return -1; }

// ---------------------------------------------------------------- matching
static inline int wordsMatch(uint32_t p, const uint32_t *c) { // CellPattern.matches
	const uint32_t *q = D + p; uint32_t n = q[0] & 255, a = q[0] >> 8; q += 2;
	for (; n; n--, q += 3) if ((c[q[0]] & q[1]) != q[2]) return 0;
	for (; a; a--) { uint32_t k = *q++, hit = 0; for (; k; k--, q += 2) hit |= c[q[0]] & q[1]; if (!hit) return 0; }
	return 1;
}
static inline int cellMatches(uint32_t p, uint32_t i) { return wordsMatch(p, G.cell + i * G.s); }
static APART int growArena(void) {
	uint32_t cap = arenaCap ? arenaCap * 2 : 4096; Match *m = pl_alloc(cap * sizeof(Match)); if (!m) { cutShort = 1; return 0; }
	if (arena) { memcpy(m, arena, arenaTop * sizeof(Match)); pl_free(arena); }
	arena = m; arenaCap = cap; return 1;
}
static inline void pushMatch(uint32_t i, uint32_t k1, uint32_t k2) { if (arenaTop >= arenaCap && !growArena()) return; Match m = { (uint16_t)i, (uint16_t)k1, (uint16_t)k2 }; arena[arenaTop++] = m; }

static int firstPlayer; // playerPositions[0] as of the start of applyRules

static void setLocal(void) { // with local_radius, what a rule can match also depends on where the player is
	static uint32_t was = NONE; uint32_t r = G.meta[M_LOCAL_RADIUS]; int p = firstPlayer;
	if (r != NONE) firstPlayer = ps_player();
	if (r != was || (r != NONE && p != firstPlayer)) { was = r; forgot = ++now; changes[now % LOG].bits = 0; changes[now % LOG].cell = 0; } // no change, only a time
}

static inline int missing(const uint32_t *f) { for (uint32_t k = f[1], j = 0; j < k; j++) if (cnt[f[2 + j]].n) return 0; return 1; } // f: a filter entry
// Returns the entry of the filter that nothing on the board meets, or 0 and in "best" the one that fewest cells do.
static uint32_t fewest; // how many cells have what the entry in "best" asks for, NONE without one
static const uint32_t *filterFails(const uint32_t *f, const uint32_t **best) {
	uint32_t n = *f++, least = NONE; *best = 0;
	for (; n; n--) {
		uint32_t k = f[1], sum = 0; for (uint32_t j = 0; j < k; j++) sum += cnt[f[2 + j]].n;
		if (!sum) return f;
		if (f[0] != NONE && (sum < least || (sum == 1 && k == 1 && least == 1 && cnt[f[2]].at < cnt[(*best)[2]].at))) { least = sum; *best = f; } // of two single cells the quieter one, see "anchor"
		f += 2 + k;
	}
	fewest = least; return 0;
}
typedef struct { const uint32_t *b; uint32_t s; } Layer; // a board seen from "off" cells away
static inline Layer layer(uint32_t id, int off) { Layer l = { BOARD(id) + (off >> 5), (uint32_t)off & 31 }; return l; }
static inline uint32_t peek(const Layer *l, int z) { return l->b[z] >> l->s | l->b[z + 1] << 1 << (31 - l->s); }
#define MAX_LAYERS 32
#define MAX_NONE 24

// Boards run down columns; the engine scans horizontal rules along rows.
static __attribute__((noinline)) void byLine(uint32_t start, uint32_t n) {
	while (arenaTop + n > arenaCap) if (!growArena()) return;
	Match *a = arena + start, *t = a + n; int h = G.hgt;
	if (n < 12) { for (uint32_t j = 1; j < n; j++) { Match v = a[j]; uint32_t k = j; for (; k && yOf[a[k - 1].i] > yOf[v.i]; k--) a[k] = a[k - 1]; a[k] = v; } return; }
	uint32_t at = 0; memcpy(t, a, n * sizeof(Match)); memset(colFill, 0, (size_t)h * 4);
	for (uint32_t j = 0; j < n; j++) colFill[yOf[t[j].i]]++;
	for (int y = 0; y < h; y++) { uint32_t c = colFill[y]; colFill[y] = at; at += c; }
	for (uint32_t j = 0; j < n; j++) a[colFill[yOf[t[j].i]]++] = t[j];
}
static APART void matchGaps(const uint32_t *row, uint32_t i, uint32_t dir, int d) {
	uint32_t cells = row[0] & 255, gaps = row[0] >> 8 & 255, g1 = row[0] >> 16 & 255, g2 = row[0] >> 24, j = 0; const uint32_t *pat = row + 2;
	for (; j < g1; j++) if (!cellMatches(pat[j], (uint32_t)((int)i + (int)j * d))) return;
	int len = (int)cells, x = xOf[i], y = yOf[i], kmax = dir == 4 ? x - len + 2 : dir == 8 ? G.w - (x + len) + 1 : dir == 2 ? G.hgt - (y + len) + 1 : y - len + 2;
	for (int k1 = 0; k1 < kmax; k1++) {
		uint32_t e = gaps == 1 ? cells : g2;
		for (j = g1; j < e; j++) if (!cellMatches(pat[j], (uint32_t)((int)i + d * (k1 + (int)j)))) break;
		if (j < e) continue;
		if (gaps == 1) { pushMatch(i, (uint32_t)k1, 0); continue; }
		for (int k2 = 0; k1 + k2 < kmax; k2++) {
			for (j = g2; j < cells; j++) if (!cellMatches(pat[j], (uint32_t)((int)i + d * (k1 + k2 + (int)j)))) break;
			if (j == cells) pushMatch(i, (uint32_t)k1, (uint32_t)k2);
		}
	}
}
// The rest of what a row asks, as boards: things that must not be there, and the long either-or lists
// the filter leaves out. Returns whether that was all, so that cells passing it need no check of their own.
typedef struct { Layer none[MAX_NONE], any[MAX_NONE]; uint8_t ends[MAX_NONE]; uint32_t nNone, nAny, nEnds; int all; } Rest;
static __attribute__((noinline)) void makeRest(const uint32_t *pat, uint32_t cells, int d, Rest *o) {
	o->nNone = o->nAny = o->nEnds = 0; o->all = 0;
	for (uint32_t j = 0; j < cells; j++) {
		const uint32_t *q = D + pat[j]; uint32_t n = q[0] & 255, any = q[0] >> 8; int off = (int)j * d;
		for (q += 2; n; n--, q += 3) {
			if (q[2] & ~q[1]) return; // can never match
			for (uint32_t x = q[1] & ~q[2] & have[q[0]]; x; x &= x - 1) { if (o->nNone == MAX_NONE) return; o->none[o->nNone++] = layer(q[0] * 32 + (uint32_t)__builtin_ctz(x), off); }
		}
		for (; any; any--) {
			uint32_t k = *q++, bits = 0, from = o->nAny; for (uint32_t e = 0; e < k; e++) bits += (uint32_t)__builtin_popcount(q[e * 2 + 1]);
			if (bits > 8) {
				if (o->nEnds == MAX_NONE) return;
				for (uint32_t e = 0; e < k; e++) for (uint32_t x = q[e * 2 + 1] & have[q[e * 2]]; x; x &= x - 1) { if (o->nAny == MAX_NONE) { o->nAny = from; return; } o->any[o->nAny++] = layer(q[e * 2] * 32 + (uint32_t)__builtin_ctz(x), off); }
				o->ends[o->nEnds++] = (uint8_t)o->nAny;
			}
			q += k * 2;
		}
	}
	o->all = 1;
}
// When what the row needs is in three cells at most, those are looked at directly.
static __attribute__((noinline)) uint32_t matchFew(const uint32_t *row, const uint32_t *best, int d, int horizontal, const int *box) {
	uint32_t n = 0, start = arenaTop, cells = row[0] & 255; int at[3], key[3], off = (int)best[0] * d;
	for (uint32_t j = 0; j < best[1]; j++) {
		uint32_t left = cnt[best[2 + j]].n; if (!left) continue;
		const uint32_t *t = board + best[2 + j] * stride;
		for (uint32_t q = 0; left; q++) for (uint32_t some = t[q]; some; some &= some - 1) {
			uint32_t z = q * 32 + (uint32_t)__builtin_ctz(some);
			for (uint32_t m = t[sw + 1 + z]; m; m &= m - 1, left--) {
				int i = (int)(z * 32) + __builtin_ctz(m) - off, x, y; if (i < 0 || i >= G.n) continue;
				x = xOf[i]; y = yOf[i]; if (x < box[0] || x >= box[1] || y < box[2] || y >= box[3]) continue;
				int k = horizontal ? y << 16 | x : i; uint32_t p = n; while (p && key[p - 1] > k) p--;
				if (p && key[p - 1] == k) continue;
				for (uint32_t v = n++; v > p; v--) { key[v] = key[v - 1]; at[v] = at[v - 1]; }
				key[p] = k; at[p] = i;
			}
		}
	}
	for (uint32_t k = 0; k < n; k++) { uint32_t j = 0; for (; j < cells; j++) if (!cellMatches(row[2 + j], (uint32_t)(at[k] + (int)j * d))) break; if (j == cells) pushMatch((uint32_t)at[k], 0, 0); }
	return arenaTop - start;
}

// matchCellRow / matchCellRowWildCard. Appends matches in the engine's order.
static const uint32_t *bandOf(int y0, int y1) { // the cells of rows y0 to y1 - 1, for the few such ranges asked for in turn
	uint32_t k = 0; while (k < BANDS && (bands[k].y0 != y0 || bands[k].y1 != y1)) k++;
	if (k < BANDS) return band + k * bw;
	k = nBands++ % BANDS; bands[k].y0 = y0; bands[k].y1 = y1; uint32_t *b = band + k * bw; memset(b, 0, bw * 4);
	for (uint32_t x = 0, i = (uint32_t)y0, n; x < (uint32_t)G.w; x++, i += (uint32_t)G.hgt - (uint32_t)(y1 - y0)) for (n = (uint32_t)(y1 - y0); n;) { uint32_t o = i & 31, m = 32 - o < n ? 32 - o : n; b[i >> 5] |= (m == 32 ? NONE : (1u << m) - 1) << o; i += m; n -= m; }
	return b;
}
// What a row without gaps puts and takes away: where all of the first is there and nothing of the second, it changes nothing.
typedef struct { Layer add[MAX_LAYERS], del[MAX_LAYERS]; uint32_t nAdd, nDel, fresh; } Work; // fresh: it adds something no cell has
static int makeWork(const uint32_t *row, int d, Work *k) { // 0 if there is too much of it
	k->nAdd = k->nDel = k->fresh = 0;
	for (uint32_t j = 0; j < (row[0] & 255); j++) {
		const uint32_t *q = D + row[2 + j], *e = D + q[1]; int off = (int)j * d; if (!q[1]) continue;
		for (uint32_t t = e[0]; t; t--) { const uint32_t *c = e + 1 + t * 3; uint32_t base = c[0] * 32;
			if (c[2] & ~have[c[0]]) k->fresh = NONE;
			for (uint32_t x = c[2] & have[c[0]]; x; x &= x - 1) { if (k->nAdd == MAX_LAYERS) return 0; k->add[k->nAdd++] = layer(base + (uint32_t)__builtin_ctz(x), off); }
			for (uint32_t x = c[1] & ~c[2] & have[c[0]]; x; x &= x - 1) { if (k->nDel == MAX_LAYERS) return 0; k->del[k->nDel++] = layer(base + (uint32_t)__builtin_ctz(x), off); }
		}
	}
	return 1;
}
static inline uint32_t toDo(const Work *k, int z) { uint32_t v = k->fresh; for (uint32_t j = 0; j < k->nAdd; j++) v |= ~peek(k->add + j, z); for (uint32_t j = 0; j < k->nDel; j++) v |= peek(k->del + j, z); return v; }
static int skipDone; // set for a rule with ALONE: leave out matches that would change nothing
static uint32_t matchRow(const uint32_t *row, uint32_t dir, int global, const uint32_t *best) {
	uint32_t start = arenaTop, cells = row[0] & 255, gaps = row[0] >> 8 & 255; Work work; int skip = skipDone;
	const uint32_t *pat = row + 2; int h = G.hgt, w = G.w, len = (int)cells;
	int x0 = 0, x1 = w, y0 = 0, y1 = h, d = dir == 1 ? -1 : dir == 2 ? 1 : dir == 4 ? -h : h;
	if (G.meta[M_LOCAL_RADIUS] != NONE && !global && !gaps) {
		if (firstPlayer < 0) return 0;
		int r = (int)G.meta[M_LOCAL_RADIUS], px = firstPlayer / h, py = firstPlayer % h;
		x0 = px - r > 0 ? px - r : 0; x1 = px + r + 1 < w ? px + r + 1 : w; y0 = py - r > 0 ? py - r : 0; y1 = py + r + 1 < h ? py + r + 1 : h;
	}
	if (dir == 1) y0 += len - 1; else if (dir == 2) y1 -= len - 1; else if (dir == 4) x0 += len - 1; else x1 -= len - 1;
	if (x0 >= x1 || y0 >= y1) return 0;

	if (best && !gaps) {
		uint32_t many = 0; for (uint32_t j = 0; j < best[1]; j++) many += cnt[best[2 + j]].n;
		if (many <= 3) { const int box[4] = { x0, x1, y0, y1 }; return matchFew(row, best, d, dir > 2, box); }
	}
	// Candidates are cells where the boards of everything the row needs overlap. Go through the rarest of
	// those first and look at the others only where it is. (Extra layers may be left out: every cell is checked in full.)
	Layer rare[MAX_LAYERS], need[MAX_LAYERS]; uint8_t ends[MAX_LAYERS]; uint32_t nRare = 0, nNeed = 0, nEnds = 0; Rest rest; int known = 0, all;
	const uint32_t *f = D + row[1]; int back = 0;
	if (best) { back = (int)best[0] * d; for (uint32_t j = 0; j < best[1]; j++) if (cnt[best[2 + j]].n) rare[nRare++] = layer(best[2 + j], back); back >>= 5; }
	all = !gaps; for (uint32_t nf = *f++; nf; nf--, f += 2 + f[1]) if (f[0] != NONE && f != best) {
		if (nNeed + f[1] > MAX_LAYERS) { all = 0; continue; }
		for (uint32_t j = 0; j < f[1]; j++) if (cnt[f[2 + j]].n) need[nNeed++] = layer(f[2 + j], (int)f[0] * d);
		ends[nEnds++] = (uint8_t)nNeed;
	}
	int part = y0 > 0 || y1 < h, first = x0 * h >> 5, next = first, last = (x1 * h - 1) >> 5; // part: not all rows
	const uint32_t *fits = part ? bandOf(y0, y1) : 0; uint32_t head = NONE << (x0 * h & 31), tail = x1 * h & 31 ? (1u << (x1 * h & 31)) - 1 : NONE;
	for (uint32_t sq = 0; sq < sw && next <= last; sq++) {
		uint32_t some = best ? 0 : NONE; if (best) for (uint32_t j = 0; j < best[1]; j++) if (cnt[best[2 + j]].n) some |= board[best[2 + j] * stride + sq];
		for (; some; some &= some - 1) {
			int hit = (int)(sq * 32) + __builtin_ctz(some) - back, z = hit - 1; // a word of the shifted board draws on two
			if (z < next) z = next;
			if (hit > last) hit = last;
			for (; z <= hit; z++) {
				next = z + 1;
				uint32_t m = fits ? fits[z] : NONE, sure = 0;
				if (z == first) m &= head;
				if (z == last) m &= tail;
				if (best) { uint32_t v = 0; for (uint32_t j = 0; j < nRare; j++) v |= peek(rare + j, z); m &= v; }
				for (uint32_t t = 0, j = 0; t < nEnds && m; t++) { uint32_t v = 0; for (; j < ends[t]; j++) v |= peek(need + j, z); m &= v; }
				uint32_t two = m & (m - 1); if (two & (two - 1)) { // crowded: settle what is left in bulk too
					if (!known) { makeRest(pat, gaps ? row[0] >> 16 & 255 : cells, d, &rest); known = 1; if (skip == 1) skip = makeWork(row, d, &work) * 2; }
					if (skip == 2 && !(m &= toDo(&work, z))) continue;
					for (uint32_t j = 0; j < rest.nNone && m; j++) m &= ~peek(rest.none + j, z);
					for (uint32_t t = 0, j = 0; t < rest.nEnds && m; t++) { uint32_t v = 0; for (; j < rest.ends[t]; j++) v |= peek(rest.any + j, z); m &= v; }
					sure = all && rest.all;
				}
				for (; m; m &= m - 1) {
					uint32_t i = (uint32_t)z * 32 + (uint32_t)__builtin_ctz(m);
					if (sure) { pushMatch(i, 0, 0); continue; }
					if (gaps) { matchGaps(row, i, dir, d); continue; }
					uint32_t j = 0; for (int c = (int)i; j < cells; j++, c += d) if (!cellMatches(pat[j], (uint32_t)c)) break;
					if (j == cells) pushMatch(i, 0, 0);
				}
			}
		}
	}
	uint32_t n = arenaTop - start;
	if (dir > 2 && n > 1) byLine(start, n);
	return n;
}
// Whether applying a rule would leave the board as it is, judged by the boards alone: 0 when in doubt.
// Rules are often tried again right after they did their work, with every match still there.
static __attribute__((noinline)) int idle(const uint32_t *r) {
	uint32_t rows = r[0] >> 24, dir = r[0] & 255; int h = G.hgt, d = dir == 1 ? -1 : dir == 2 ? 1 : dir == 4 ? -h : h;
	for (uint32_t k = 0; k < rows; k++) {
		const uint32_t *row = D + r[3 + k], *f = D + row[1]; int len = (int)(row[0] & 255), x0 = dir == 4 ? len - 1 : 0, x1 = dir == 8 ? G.w - len + 1 : G.w;
		if (x0 >= x1) return 1;
		if (dir < 4 && len > h) return 1;
		Layer need[MAX_LAYERS], none[MAX_LAYERS]; Work work; uint8_t ends[MAX_LAYERS]; uint32_t nNeed = 0, nEnds = 0, nNone = 0;
		if (!makeWork(row, d, &work)) return 0;
		if (!work.nAdd && !work.nDel && !work.fresh) continue;
		for (int j = 0; j < len; j++) {
			const uint32_t *q = D + row[2 + j]; uint32_t n = q[0] & 255; int off = j * d;
			for (q += 2; n; n--, q += 3) for (uint32_t x = q[1] & ~q[2]; x && nNone < MAX_LAYERS; x &= x - 1) { uint32_t id = q[0] * 32 + (uint32_t)__builtin_ctz(x); if (cnt[id].n) none[nNone++] = layer(id, off); }
		}
		for (uint32_t nf = *f++; nf; nf--, f += 2 + f[1]) if (f[0] != NONE && nNeed + f[1] <= MAX_LAYERS) { for (uint32_t j = 0; j < f[1]; j++) if (cnt[f[2 + j]].n) need[nNeed++] = layer(f[2 + j], (int)f[0] * d); ends[nEnds++] = (uint8_t)nNeed; }
		const uint32_t *fits = dir < 4 && len > 1 ? dir == 1 ? bandOf((int)len - 1, G.hgt) : bandOf(0, G.hgt - (int)len + 1) : 0;
		for (int z = x0 * h >> 5, last = (x1 * h - 1) >> 5; z <= last; z++) {
			uint32_t m = fits ? fits[z] : NONE, v = 0;
			for (uint32_t t = 0, j = 0; t < nEnds && m; t++) { v = 0; for (; j < ends[t]; j++) v |= peek(need + j, z); m &= v; }
			if (!m) continue;
			if (z == last && (x1 * h & 31)) m &= (1u << (x1 * h & 31)) - 1;
			if (z == x0 * h >> 5) m &= NONE << (x0 * h & 31);
			m &= toDo(&work, z); for (uint32_t j = 0; j < nNone && m; j++) m &= ~peek(none + j, z);
			if (m) return 0;
		}
	}
	return 1;
}
#define MAX_ROWS 15
typedef struct { uint32_t n, start[MAX_ROWS], count[MAX_ROWS]; } Matches;

static uint32_t failedAt; // the cell that kept matchOne from a match
static inline void noteLack(Stuck *s, const uint32_t *f) { s->id = f[1] == 1 ? (uint16_t)(f[2] + 1) : 0; s->cell = NOWHERE; } // f: a filter entry
static uint32_t matchOne(const uint32_t *row, uint32_t dir, int off, uint32_t from) { // a row that needs an object only one cell has
	uint32_t cells = row[0] & 255; int len = (int)cells - 1, x = xOf[from], y = yOf[from], d;
	if (dir > 2) { d = dir == 4 ? -G.hgt : G.hgt; if (dir == 4) x = G.w - 1 - x; x -= off; if (x < 0 || x + len >= G.w) return 0; }
	else { d = dir == 1 ? -1 : 1; if (dir == 1) y = G.hgt - 1 - y; y -= off; if (y < 0 || y + len >= G.hgt) return 0; }
	uint32_t i = (uint32_t)((int)from - off * d), c = i; for (uint32_t j = 0; j < cells; j++, c += (uint32_t)d) if (!cellMatches(row[2 + j], c)) { failedAt = c; return 0; }
	uint32_t top = arenaTop; pushMatch(i, 0, 0); return arenaTop - top;
}
// Random groups are often in a loop where each time round changes a cell or two and then needs all matches again.
// So the matches of their rows are kept, in the engine's order, and only the places a change can matter to are looked at again.
#define LISTS 16
#define LISTED 192
#define IN_LIST 0x80000000u // in Matches.start: the matches are in that one of the lists, not on the arena
static struct { uint32_t row, dir, at, n; uint16_t cell[LISTED]; } lists[LISTS]; static uint32_t nextList; // at: when it was right, 0 for never
static void forgetLists(void) { for (uint32_t i = 0; i < LISTS; i++) lists[i].at = 0; }
static __attribute__((noinline)) uint32_t matchListed(uint32_t q, uint32_t dir, const uint32_t *best, uint32_t *from) { // matchRow for a row without gaps, if there is no local_radius
	const uint32_t *row = D + q; uint32_t len = row[0] & 255, start = arenaTop, k = 0;
	while (k < LISTS && (lists[k].row != q || lists[k].dir != dir || !lists[k].at)) k++;
	if (k < LISTS && now - lists[k].at <= 16) {
		uint32_t n = lists[k].n; uint16_t *c = lists[k].cell; int dx = dir == 4 ? -1 : dir == 8, dy = dir == 1 ? -1 : dir == 2, d = dx * G.hgt + dy, wide = dir > 2;
		for (uint32_t t = lists[k].at + 1; t <= now; t++) for (int j = 0; j < (int)len; j++) {
			int cell = changes[t % LOG].cell, x = xOf[cell] - j * dx, y = yOf[cell] - j * dy, ex = x + (int)(len - 1) * dx, ey = y + (int)(len - 1) * dy;
			if (x < 0 || y < 0 || ex < 0 || ey < 0 || x >= G.w || ex >= G.w || y >= G.hgt || ey >= G.hgt) continue;
			uint32_t i = (uint32_t)(cell - j * d), e = 0, p = 0, top = n; while (e < len && cellMatches(row[2 + e], (uint32_t)((int)i + (int)e * d))) e++;
			while (p < top) { uint32_t mid = (p + top) / 2, a = c[mid]; if (wide ? yOf[a] < y || (yOf[a] == y && a < i) : a < i) p = mid + 1; else top = mid; }
			int in = p < n && c[p] == i; if (in == (e == len)) continue;
			if (in) { n--; for (; p < n; p++) c[p] = c[p + 1]; } // no memmove: the web build has none
			else if (n == LISTED) { lists[k].at = 0; return matchRow(row, dir, 1, best); }
			else { for (uint32_t z = n++; z > p; z--) c[z] = c[z - 1]; c[p] = (uint16_t)i; }
		}
		lists[k].n = n; lists[k].at = now; *from = IN_LIST | k; return n;
	}
	uint32_t n = matchRow(row, dir, 1, best); if (k == LISTS) k = nextList++ % LISTS;
	lists[k].at = 0; if (n > LISTED || cutShort) return n;
	lists[k].row = q; lists[k].dir = dir; lists[k].n = n; lists[k].at = now; for (uint32_t j = 0; j < n; j++) lists[k].cell[j] = arena[start + j].i;
	return n;
}
static int stillListed(const uint32_t *r, const Matches *m) { // or has another row taken the place of one
	for (uint32_t k = 0; k < m->n; k++) if (m->start[k] & IN_LIST) { uint32_t l = m->start[k] & ~IN_LIST; if (lists[l].at != now || lists[l].row != r[3 + k] || lists[l].dir != (r[0] & 255)) return 0; }
	return 1;
}
static int findMatches(const uint32_t *r, Matches *m, Known *k, Stuck *s, int list) { // Rule.findMatches. list: see matchListed()
	const uint32_t *best[MAX_ROWS]; uint32_t few[MAX_ROWS], rows = r[0] >> 24, dir = r[0] & 255; int global = r[0] >> 8 & RULE_GLOBAL;
	G.rulesTried++; s->id = 0;
	for (uint32_t i = 0; i < rows; i++) { const uint32_t *f = filterFails(D + D[r[3 + i] + 1], best + i); if (f) { k->lack = (uint32_t)(f - D); noteLack(s, f); return 0; } few[i] = fewest; }
	m->n = rows;
	uint32_t first = 0; // begin with the row whose rarest object is rarest: if it fails, the others need no search
	if (rows > 1) { uint32_t least = NONE; for (uint32_t i = 0; i < rows; i++) if (few[i] < least) { least = few[i]; first = i; } }
	for (uint32_t o = 0; o < rows; o++) { uint32_t i = o ? o - (o <= first) : first; m->start[i] = arenaTop; 
		const uint32_t *row = D + r[3 + i], *b = best[i];
		if (b && few[i] == 1 && !(row[0] >> 8 & 255) && G.meta[M_LOCAL_RADIUS] == NONE) {
			uint32_t j = 2; while (!cnt[b[j]].n) j++;
			uint32_t from = cnt[b[j]].one; failedAt = from; if ((m->count[i] = matchOne(row, dir, (int)b[0], from))) continue;
			if (b[1] > 1) return 0;
			s->at = now; s->id = (uint16_t)(b[2] + 1); s->cell = (uint16_t)failedAt;
			Lacked *l = lacked + (s - known[0].gs); int on = (int)failedAt - (int)from, d = dir == 1 ? -1 : dir == 2 ? 1 : dir == 4 ? -G.hgt : G.hgt; l->b = 0; l->on = (int16_t)on;
			{ const uint32_t *f = D + row[1], *c = G.cell + failedAt * G.s; for (uint32_t e = *f++; e; e--, f += 2 + f[1]) if (f[1] == 1 && f[0] != NONE && ((int)f[0] - (int)b[0]) * d == on && !(c[f[2] >> 5] >> (f[2] & 31) & 1)) { l->b = (uint16_t)(f[2] + 1); break; } }
		} else if ((m->count[i] = list && few[i] > 3 && !(row[0] >> 8 & 255) && G.meta[M_LOCAL_RADIUS] == NONE ? matchListed(r[3 + i], dir, b, m->start + i) : matchRow(row, dir, global, b))) continue;
		return 0;
	}
	G.rulesMatched++;
	return 1;
}

// ---------------------------------------------------------------- replacing
static uint32_t *sfxMade, *sfxKilled;

static int replaceCell(uint32_t q, uint32_t i, uint32_t rigid) { // CellPattern.replace
	const uint32_t *p = D + q; uint32_t nw = p[0], ne = p[1], nd = p[2], lm = p[3]; const uint32_t *t = p + 4, *ents = t + nw * 3, *dirs = ents + ne;
	uint32_t *c = G.cell + i * G.s; int changed = 0;
	#define APPLY(w, v) do { uint32_t W = (w), V = (v), O = c[W]; if (V != O) { changed = 1; if (W < G.so) { sfxMade[W] |= V & ~O; sfxKilled[W] |= O & ~V; if (fxOnMake) noteMade((int)i, W, V & ~O, O & ~V); } setWord(i, W, V); } } while (0)
	if (!ne && !nd) for (; nw; nw--, t += 3) APPLY(t[0], (c[t[0]] & ~t[1]) | t[2]);
	else {
		uint32_t clr[64], set[64]; for (uint32_t w = 0; w < G.s; w++) { clr[w] = set[w] = 0; __asm__ volatile(""); } // the asm stops gcc from calling memset for a few words
		for (; nw; nw--, t += 3) { clr[t[0]] = t[1]; set[t[0]] = t[2]; }
		if (ne) {
			uint32_t o = ents[rngBelow(ne)], l = D[H->objLayer + o]; const uint32_t *lmask = D + H->layerMasks + l * G.so;
			set[o >> 5] |= 1u << (o & 31); for (uint32_t w = 0; w < G.so; w++) clr[w] |= lmask[w];
			clr[G.so + (l >> 2)] |= 255u << ((l & 3) * 8);
		}
		for (uint32_t k = 0; k < nd; k++) { uint32_t r = rngBelow(4), l = dirs[k]; set[G.so + (l >> 2)] |= 1u << (r + (l & 3) * 8); }
		for (uint32_t w = 0; w < G.s; w++) if (clr[w] | set[w]) APPLY(w, (c[w] & ~clr[w]) | set[w]);
	}
	if (rigid && lm) {
		const uint32_t *ml = dirs + nd; uint32_t *gi = rigidGI + i * G.sm, *ma = rigidMA + i * G.sm; int a = 1, b = 1;
		for (uint32_t w = 0; w < G.sm; w++) { uint32_t rm = (rigid * 0x01010101u) & ml[w]; if ((rm & gi[w]) != rm) a = 0; if ((ml[w] & ma[w]) != ml[w]) b = 0; }
		if (!a && !b) { for (uint32_t w = 0; w < G.sm; w++) { gi[w] |= (rigid * 0x01010101u) & ml[w]; ma[w] |= ml[w]; } changed = 1; }
	}
	return changed;
}
// The same for so many cells that no rule would look at the changes one by one afterwards: a word of each board at a time.
// It all happens at one time, which the log of changes has no place for: "now" leaps so far that nobody asks the log.
static __attribute__((noinline)) int replaceMany(const uint32_t *part, uint32_t np, const Match *m, uint32_t n) {
	int changed = 0; now += LOG;
	while (n) {
		uint32_t z = m->i >> 5, all = 0; for (; n && m->i >> 5 == z; n--, m++) all |= 1u << (m->i & 31);
		const uint32_t *t = part; for (uint32_t k = np; k; k--, t += 3) {
			uint32_t w = t[0], made = 0, killed = 0, *c = G.cell + z * 32 * G.s + w;
			for (uint32_t x = all; x; x &= x - 1) {
				uint32_t b = (uint32_t)__builtin_ctz(x), O = c[b * G.s], V = (O & ~t[1]) | t[2]; if (V == O) continue;
				c[b * G.s] = V; made |= V & ~O; killed |= O & ~V; cellAt[z * 32 + b] = now; if (w < G.so) mark(&dirty, z * 32 + b);
			}
			if (!(made | killed)) continue;
			changed = 1; wordAt[w] = now; if (w < G.so) { sfxMade[w] |= made; sfxKilled[w] |= killed; }
			for (uint32_t x = made | killed; x; x &= x - 1) { // a bit is either made or killed, never both
				uint32_t b = (uint32_t)__builtin_ctz(x), id = w * 32 + b; Count *k1 = cnt + id; useBoard(w, b);
				uint32_t *s1 = board + id * stride, *at = s1 + sw + 1 + z, diff = made >> b & 1 ? all & ~*at : all & *at, odd = (uint32_t)__builtin_parity(diff) ? z * 32 : 0, count = (uint32_t)__builtin_popcount(diff);
				for (uint32_t y = diff; y; y &= y - 1) odd ^= (uint32_t)__builtin_ctz(y);
				*at ^= diff; k1->at = now; k1->one ^= (uint16_t)odd;
				if (made >> b & 1) { k1->n = (uint16_t)(k1->n + count); have[w] |= 1u << b; s1[z >> 5] |= 1u << (z & 31); }
				else { if (!(k1->n = (uint16_t)(k1->n - count))) have[w] &= ~(1u << b); if (!*at) s1[z >> 5] &= ~(1u << (z & 31)); }
			}
		}
	}
	return changed;
}
static int replaceCells(uint32_t q, const Match *m, uint32_t n) { // for a rule of a single cell: matches cannot affect each other
	const uint32_t *p = D + q; int changed = 0;
	if (p[1] | p[2]) { for (; n; n--, m++) changed |= replaceCell(q, m->i, 0); return changed; }
	uint32_t part[64 * 3], np = 0; // without the words where there is nothing to take away or add
	for (uint32_t k = 0; k < p[0]; k++) { const uint32_t *t = p + 4 + k * 3; if (t[1] & have[t[0]] || t[2]) { part[np * 3] = t[0]; part[np * 3 + 1] = t[1]; part[np++ * 3 + 2] = t[2]; } }
	if (n > bw + 8 && !fxOnMake) return replaceMany(part, np, m, n);
	for (; n; n--, m++) {
		const uint32_t *t = part, *c = G.cell + m->i * G.s;
		for (uint32_t k = np; k; k--, t += 3) { uint32_t w = t[0], O = c[w], V = (O & ~t[1]) | t[2]; if (V == O) continue; changed = 1; if (w < G.so) { sfxMade[w] |= V & ~O; sfxKilled[w] |= O & ~V; if (fxOnMake) noteMade((int)m->i, w, V & ~O, O & ~V); } setWord(m->i, w, V); }
	}
	return changed;
}
static APART int applyGaps(const uint32_t *row, const Match *m, int d, uint32_t rigid, int check) { // check: only tell whether it still matches
	uint32_t cells = row[0] & 255, gaps = row[0] >> 8 & 255, g1 = row[0] >> 16 & 255, g2 = gaps > 1 ? row[0] >> 24 : 255; int res = 0;
	for (uint32_t j = 0; j < cells; j++) {
		uint32_t i = (uint32_t)(m->i + d * (int)(j + (j >= g1 ? m->k1 : 0) + (j >= g2 ? m->k2 : 0)));
		if (!check) { uint32_t q = D[row[2 + j] + 1]; if (q) res |= replaceCell(q, i, rigid); } else if (!cellMatches(row[2 + j], i)) return 0;
	}
	return check ? 1 : res;
}
static __attribute__((noinline)) int applyRow(const uint32_t *r, const Match *m, uint32_t n) { // applyAt for all matches of a rule of one plain row, without randomness or rigid
	const uint32_t *row = D + r[3]; uint32_t dir = r[0] & 255, len = row[0] & 255, then = now, s = G.s; int d = dir == 1 ? -1 : dir == 2 ? 1 : dir == 4 ? -G.hgt : G.hgt, changed = 0;
	for (; n; n--, m++) {
		int i = m->i; if (now != then) { uint32_t j = 0; for (; j < len; j++, i += d) if (!cellMatches(row[2 + j], (uint32_t)i)) break; if (j < len) continue; i = m->i; }
		for (uint32_t j = 0; j < len; j++, i += d) {
			uint32_t q = D[row[2 + j] + 1], *c = G.cell + (uint32_t)i * s; if (!q) continue;
			const uint32_t *p = D + q, *t = p + 4;
			for (uint32_t k = p[0]; k; k--, t += 3) { uint32_t w = t[0]; if (!(t[1] & have[w]) && !t[2]) continue; uint32_t O = c[w], V = (O & ~t[1]) | t[2]; if (V == O) continue; changed = 1; if (w < G.so) { sfxMade[w] |= V & ~O; sfxKilled[w] |= O & ~V; if (fxOnMake) noteMade(i, w, V & ~O, O & ~V); } setWord((uint32_t)i, w, V); }
		}
	}
	return changed;
}
static int applyAt(const uint32_t *r, const Match *t, int check) { // Rule.applyAt
	uint32_t rows = r[0] >> 24, dir = r[0] & 255, rigid = r[0] >> 16 & 255; int d = dir == 1 ? -1 : dir == 2 ? 1 : dir == 4 ? -G.hgt : G.hgt, res = 0;
	if (check) for (uint32_t k = 0; k < rows; k++) {
		const uint32_t *row = D + r[3 + k];
		if (row[0] >> 8 & 255) { if (!applyGaps(row, t + k, d, 0, 1)) return 0; }
		else { int i = t[k].i; for (uint32_t j = 0; j < (row[0] & 255); j++, i += d) if (!cellMatches(row[2 + j], (uint32_t)i)) return 0; }
	}
	for (uint32_t k = 0; k < rows; k++) {
		const uint32_t *row = D + r[3 + k];
		if (row[0] >> 8 & 255) res |= applyGaps(row, t + k, d, rigid, 0);
		else { int i = t[k].i; for (uint32_t j = 0; j < (row[0] & 255); j++, i += d) { uint32_t q = D[row[2 + j] + 1]; if (q) res |= replaceCell(q, (uint32_t)i, rigid); } }
	}
	return res;
}

// ---------------------------------------------------------------- commands
#define MAX_QUEUE 64
static struct { uint32_t type, arg; } queue[MAX_QUEUE]; static int nQueue;
static uint32_t gosubTarget = NONE;
static int queued(uint32_t type) { for (int i = 0; i < nQueue; i++) if (queue[i].type == type) return 1; return 0; }
static void initCamera(void);

static void queueCommands(const uint32_t *r) { // Rule.queueCommands
	if (!r[1]) return;
	const uint32_t *c = D + r[1]; uint32_t n = *c++; int cancel = 0, restart = 0;
	for (uint32_t i = 0; i < n; i++) { if (c[i * 2] == C_CANCEL) cancel = 1; else if (c[i * 2] == C_RESTART) restart = 1; }
	if (queued(C_CANCEL)) return;
	if (queued(C_RESTART) && !cancel) return;
	if (cancel || restart) { nQueue = 0; G.messageText = 0; G.statusText = 0; }
	for (uint32_t i = 0; i < n; i++, c += 2) {
		uint32_t t = c[0], a = c[1]; int dup = 0;
		for (int k = 0; k < nQueue && t != C_GOTO; k++) if (queue[k].type == t && ((t != C_SFX && t != C_OTHER && t != C_TWIDDLE) || (t == C_TWIDDLE ? D[queue[k].arg] == D[a] : queue[k].arg == a))) dup = 1;
		if (dup) continue;
		if (t == C_GOSUB) { gosubTarget = a; continue; }
		if (nQueue < MAX_QUEUE) { queue[nQueue].type = t; queue[nQueue++].arg = a; }
		if (t == C_MESSAGE) G.messageText = a; else if (t == C_STATUS) G.statusText = a;
		else if (t == C_TWIDDLE && G.meta[M_TWIDDLE] != NONE) { const uint32_t *l = D + a + 2; for (uint32_t k = D[a + 1]; k; k--, l += 2) G.meta[l[0]] = l[1]; if (D[a + 1]) initCamera(); }
	}
}

// ---------------------------------------------------------------- rule groups
enum { CHANGED = 1, NOISY = 2, MAY_IDLE = 4, LOCAL = 8, SINGLE = 16, PLAIN = 32, ALIKE = 64, ALONE = 128 }; // NOISY: did something a second try could do again, such as queue a command. MAY_IDLE: see idle(). LOCAL: see matchNear(). SINGLE: see replaceCells(). PLAIN: see applyRow(). ALIKE: needs the same objects as the rule before it in the group. ALONE: applying it in one place cannot give an overlapping match something to do
static int wouldChange(uint32_t q, uint32_t i) { // without randomness
	const uint32_t *p = D + q, *c = G.cell + i * G.s; if (!q) return 0;
	for (uint32_t n = p[0]; n; n--, p += 3) if (((c[p[4]] & ~p[5]) | p[6]) != c[p[4]]) return 1;
	return 0;
}
// For a rule of one plain row whose matches were all applied before: those that touch nothing changed since
// would do nothing again. So look only around the changes, and then around the matches found there, as
// applying one can give an overlapping one something to do. Returns the number of matches, or NONE to look everywhere.
static __attribute__((noinline)) uint32_t matchNear(const uint32_t *r, const Known *k, const uint32_t *b) { // b: a filter entry
	const uint32_t *row = D + r[3], *reads = readPool + k->reads; uint32_t dir = r[0] & 255, len = row[0] & 255, n = 0, limit = (bw * 3 + 20) / (4 * len) + 1, nr = *reads++, start = arenaTop, found = 0;
	int x0 = 0, x1 = G.w, y0 = 0, y1 = G.hgt; // where the row's cells may start and end
	if (k->bound) { if (firstPlayer < 0) return 0; int q = (int)G.meta[M_LOCAL_RADIUS], px = firstPlayer / G.hgt, py = firstPlayer % G.hgt; x0 = px - q > 0 ? px - q : 0; x1 = px + q + 1 < G.w ? px + q + 1 : G.w; y0 = py - q > 0 ? py - q : 0; y1 = py + q + 1 < G.hgt ? py + q + 1 : G.hgt; }
	int dx = dir == 4 ? -1 : dir == 8, dy = dir == 1 ? -1 : dir == 2, d = dx * G.hgt + dy, active = 0, full = 0;
	if (limit > (uint32_t)G.n) limit = (uint32_t)G.n;
	uint32_t bitW = 0, bits = 0; int at = 0; // a quick test that refuses most places: the objects of the entry, if in one word
	if (b) { bitW = b[2] >> 5; at = (int)b[0]; for (uint32_t j = 0; j < b[1]; j++) { if (b[2 + j] >> 5 != bitW) { bits = 0; break; } bits |= 1u << (b[2 + j] & 31); } }
	#define NEAR(i) do { uint32_t I = (i), B = 1u << (I & 31); if (!(seen[I >> 5] & B)) { if (n == limit) full = 1; else { seen[I >> 5] |= B; near[n++] = (uint16_t)I; } } } while (0)
	const uint32_t *signs = signPool + k->reads + 1;
	for (uint32_t t = k->tried + 1; t <= now && !full; t++) { const Change *e = changes + t % LOG; for (uint32_t c = 0, w = e->word; c < nr; c++) if (reads[c * 2] == w) { if (!(reads[c * 2 + 1] & e->bits)) break; uint32_t v = G.cell[e->cell * G.s + w]; if (((signs[c * 2] & v) | (signs[c * 2 + 1] & ~v)) & e->bits) NEAR(e->cell); break; } } // as it is by now is what counts
	for (uint32_t from = 0, grown = 0; from < n && !full;) {
		for (; from < n; from++) for (int j = 0; j < (int)len; j++) { // every place where the row would cover this cell
			if (bits) { uint32_t q = (uint32_t)(near[from] + (at - j) * d); if (q >= (uint32_t)G.n || !(G.cell[q * G.s + bitW] & bits)) continue; }
			int x = xOf[near[from]] - j * dx, y = yOf[near[from]] - j * dy, ex = x + (int)(len - 1) * dx, ey = y + (int)(len - 1) * dy; uint32_t i = (uint32_t)(near[from] - j * d), c = 0;
			if (x < x0 || y < y0 || ex < x0 || ey < y0 || x >= x1 || ex >= x1 || y >= y1 || ey >= y1 || (picked[i >> 5] >> (i & 31) & 1)) continue;
			while (c < len && cellMatches(row[2 + c], (uint32_t)((int)i + (int)c * d))) c++;
			if (c < len) continue;
			if (k->first & ALONE) active = 0;
			for (c = 0; c < len && !active; c++) active = wouldChange(D[row[2 + c] + 1], (uint32_t)((int)i + (int)c * d));
			if (k->first & ALONE && !active) continue;
			picked[i >> 5] |= 1u << (i & 31); found++; pushMatch(i, 0, 0);
		}
		if (active && len > 1 && !(k->first & ALONE)) for (; grown < found && !full; grown++) for (uint32_t c = 0; c < len; c++) NEAR((uint32_t)(arena[start + grown].i + (int)c * d));
	}
	while (n) seen[near[--n] >> 5] = 0;
	for (uint32_t m = 0; m < found; m++) picked[arena[start + m].i >> 5] = 0;
	if (full || (k->first & ALONE ? !found : !active)) { arenaTop = start; return full ? NONE : 0; }
	for (uint32_t j = start + 1; j < arenaTop; j++) { Match v = arena[j]; uint32_t q = j; for (; q > start && arena[q - 1].i > v.i; q--) arena[q] = arena[q - 1]; arena[q] = v; }
	if (dir > 2 && found > 1) byLine(start, found);
	return found;
}
static int tryApply(const uint32_t *rule, Known *k, Stuck *s) { // Rule.tryApply
	if (!s->id && ((k->lack && missing(D + k->lack)) || unchanged(k))) return 0; // with an id it would have been stuck
	const uint32_t *r = D + *rule;
	uint32_t mark = arenaTop, then = now; Matches m; int res = 0;
	k->lack = 0; m.count[0] = NONE;
	if (k->first & LOCAL && k->tried && (!k->bound || k->tried >= forgot) && now - k->tried <= bw + 8 && now - k->tried < LOG) {
		const uint32_t *b = 0, *f = filterFails(D + D[r[3] + 1], &b); uint32_t some = 0;
		if (f) { k->lack = (uint32_t)(f - D); noteLack(s, f); k->count = 0; k->tried = k->still = now; return 0; }
		if (b) for (uint32_t j = 0; j < b[1]; j++) some += cnt[b[2 + j]].n;
		if (!b || some > 3) { m.n = 1; m.start[0] = mark; m.count[0] = matchNear(r, k, b); } // with so few places to look, looking there is cheaper
		if (!m.count[0]) { k->tried = k->still = now; return 0; }
	}
	if (m.count[0] == NONE) {
		if ((k->first & (MAY_IDLE | ALONE)) == MAY_IDLE && k->count > 3 && idle(r)) { k->tried = k->still = now; return 0; } // worth asking only after a try with several matches
		k->count = 0; skipDone = (k->first & ALONE) != 0; int any = findMatches(r, &m, k, s, 0); skipDone = 0;
		if (!any) { arenaTop = mark; k->tried = k->still = now; return 0; }
	}
	k->count = m.count[0]; for (uint32_t i = 1; i < m.n; i++) k->count *= m.count[i];
	if (k->first & SINGLE) res = replaceCells(D[D[r[3] + 2] + 1], arena + m.start[0], m.count[0]);
	else if (k->first & PLAIN) res = applyRow(r, arena + m.start[0], m.count[0]);
	else if (r[0] >> 8 & RULE_REPLACES) {
		uint32_t at[MAX_ROWS] = { 0 }; Match t[MAX_ROWS];
		for (;;) { // the first row varies fastest, as generateTuples orders them
			for (uint32_t i = 0; i < m.n; i++) t[i] = arena[m.start[i] + at[i]];
			res |= applyAt(r, t, now != then);
			uint32_t i = 0; while (i < m.n && ++at[i] == m.count[i]) at[i++] = 0;
			if (i == m.n) break;
		}
	}
	arenaTop = mark; queueCommands(r); k->tried = then;
	if (res) { if ((k->first & (SINGLE | NOISY)) == SINGLE) k->still = now; return CHANGED; } // doing the same to single cells again changes nothing
	if (k->first & NOISY) return NOISY;
	k->still = now; return 0;
}
static __attribute__((noinline)) int applyRandomGroup(const uint32_t *rules, uint32_t n, Known *kg, Known *kr, Stuck *hs) { // applyRandomRuleGroup
	uint32_t total = 0, mark = arenaTop, last = NONE, kept = NONE; Matches both[2], *m = both, *keep = both + 1; // on the arena: for each rule that matches, its number and count, then where the one before it is noted
	for (uint32_t i = 0; i < n; i++) {
		if (failsYet(hs + i)) continue;
		Known *k = kr + i; int why = hs[i].id; if (!why && k->lack && missing(D + k->lack)) continue;
		if (why || !unchanged(k)) {
			uint32_t top = arenaTop; k->lack = 0; k->count = 0; k->still = now;
			if (findMatches(D + rules[i], m, k, hs + i, 1)) { k->count = 1; for (uint32_t j = 0; j < m->n; j++) k->count *= m->count[j]; Matches *t = keep; keep = m; m = t; kept = i; } else arenaTop = top; // the last matches found stay: often they are the ones drawn from
		}
		if (k->count) { uint32_t at = arenaTop; total += k->count; pushMatch(i, k->count & 65535, k->count >> 16); pushMatch(last & 65535, last >> 16, 0); last = at; if (arenaTop != at + 2) { arenaTop = mark; return NOISY; } }
	}
	kg->lack = 0; if (!total) { kg->still = now; arenaTop = mark; noteLacks(kg, kr, n); return 0; }
	uint32_t pick = rngBelow(total), i = 0, upto = total;
	for (;;) { const Match *e = arena + last; i = e->i; upto -= e->k1 | (uint32_t)e->k2 << 16; if (pick >= upto) break; last = e[1].i | (uint32_t)e[1].k1 << 16; }
	pick -= upto; const uint32_t *r = D + rules[i]; if (i == kept) m = keep;
	if (!(i == kept && stillListed(r, m)) && !(findMatches(r, m, kr + i, hs + i, 1) && stillListed(r, m)) && !findMatches(r, m, kr + i, hs + i, 0)) { arenaTop = mark; return NOISY; }
	Match t[MAX_ROWS]; for (uint32_t k = 0; k < m->n; k++) { uint32_t q = pick % m->count[k], f = m->start[k]; if (f & IN_LIST) t[k] = (Match){ lists[f & ~IN_LIST].cell[q], 0, 0 }; else t[k] = arena[f + q]; pick /= m->count[k]; }
	int res = applyAt(D + rules[i], t, 0); arenaTop = mark; queueCommands(D + rules[i]); return res ? CHANGED : NOISY;
}
// [ Water ] -> [ random Water ] goes on until every cell happens to draw what it has, or to the limit. When a
// match stays one whatever is drawn, only the draws matter: this goes through all the loops at once and
// puts the last result on the board. Returns how many loops it took, 0 if this is no such rule.
static __attribute__((noinline)) int spin(const uint32_t *r, int left) {
	uint32_t pat = D[r[3] + 2], ne, l, made = 0, killed = 0, start = arenaTop; const uint32_t *p = D + D[pat + 1], *ents; uint8_t same[32]; Known k = { 0 }; Matches m;
	ne = p[1]; if (r[1] || !ne || ne > 32 || p[2] || fxOnMake || G.meta[M_LOCAL_RADIUS] != NONE) return 0;
	ents = p + 4 + p[0] * 3; l = D[H->objLayer + ents[0]]; const uint32_t *lm = D + H->layerMasks + l * G.so;
	for (uint32_t e = 0; e < ne; e++) { if (D[H->objLayer + ents[e]] != l) return 0; same[e] = (uint8_t)e; for (uint32_t f = 0; f < e; f++) if (ents[f] == ents[e]) { same[e] = (uint8_t)f; break; } }
	for (uint32_t t = 0; t < p[0]; t++) if (p[4 + t * 3] < G.so && p[6 + t * 3] & lm[p[4 + t * 3]]) return 0;
	if (!findMatches(r, &m, &k, known[0].gs + nStuck, 0)) { arenaTop = start; return 0; }
	uint32_t n = m.count[0]; const Match *at = arena + m.start[0]; uint16_t *has = near;
	for (uint32_t q = 0; q < n; q++) { // each cell is as this rule left it, but for the draw
		const uint32_t *c = G.cell + at[q].i * G.s; uint32_t w[64], e = 0; memcpy(w, c, G.s * 4);
		while (e < ne && !(c[ents[e] >> 5] >> (ents[e] & 31) & 1)) e++;
		if (e == ne || w[G.so + (l >> 2)] >> ((l & 3) * 8) & 255) { arenaTop = start; return 0; }
		has[q] = (uint16_t)e; for (const uint32_t *t = p + 4, *end = t + p[0] * 3; t < end; t += 3) if (((c[t[0]] & ~t[1]) | t[2]) != c[t[0]] && (t[0] >= G.so || (((c[t[0]] & ~t[1]) | t[2]) ^ c[t[0]]) & ~lm[t[0]])) { arenaTop = start; return 0; }
		for (e = 0; e < ne; e++) { for (uint32_t v = 0; v < G.so; v++) w[v] &= ~lm[v]; w[ents[e] >> 5] |= 1u << (ents[e] & 31); if (!wordsMatch(pat, w)) { arenaTop = start; return 0; } }
	}
	int loops = 0, any; uint16_t drawn[64];
	do {
		any = 0; loops++;
		for (uint32_t q = 0; q < n; q += 64) {
			uint32_t z = n - q < 64 ? n - q : 64; rngMany(ne, drawn, z);
			for (uint32_t j = 0; j < z; j++) { uint32_t e = same[drawn[j]], o = has[q + j]; if (e != o) { made |= 1u << e; killed |= 1u << o; has[q + j] = (uint16_t)e; any = 1; } }
		}
	} while (any && loops < left);
	for (uint32_t q = 0; q < n; q++) { uint32_t i = at[q].i, o = ents[has[q]]; const uint32_t *c = G.cell + i * G.s; for (uint32_t w = 0; w < G.so; w++) setWord(i, w, (c[w] & ~lm[w]) | (o >> 5 == w ? 1u << (o & 31) : 0)); }
	for (uint32_t e = 0; e < ne; e++) { if (made >> e & 1) sfxMade[ents[e] >> 5] |= 1u << (ents[e] & 31); if (killed >> e & 1) sfxKilled[ents[e] >> 5] |= 1u << (ents[e] & 31); }
	arenaTop = start; return any ? left + 1 : loops;
}
static int applyGroup(const uint32_t *g, Known *kg, Known *kr, Stuck *gs, Stuck *hs) { // applyRuleGroup
	if ((kg->lack && groupLacks(kg)) || wordsUnchanged(kg)) return 0;
	uint32_t n = g[1]; const uint32_t *rules = D + g[2];
	if (g[0]) { int did = applyRandomGroup(rules, n, kg, kr + kg->first, hs + kg->first); if (n == 1) *gs = did ? (Stuck){ 0 } : hs[kg->first]; return did; }
	int any = 0, going = 1, loops = 0; int32_t quiet = -1; uint32_t still = 0; kr += kg->first; hs += kg->first; gs->id = 0;
	while (going) {
		if (++loops > LOOP_LIMIT) { G.runaway = 1; break; }
		if (loops == 3 && n == 1 && kr->first & SINGLE) { // it keeps changing things
			int k = spin(D + rules[0], LOOP_LIMIT + 1 - loops); if (k) { if (k > LOOP_LIMIT + 1 - loops) G.runaway = 1; quiet = 0; break; }
		}
		going = 0;
		for (uint32_t i = 0; i < n; i++) {
			int did = 0;
			if (failsYet(hs + i)) ;
			else if (i && hs[i - 1].id && hs[i - 1].cell == NOWHERE && kr[i].first & ALIKE && !cnt[hs[i - 1].id - 1].n) { hs[i] = hs[i - 1]; kr[i].lack = kr[i - 1].lack; kr[i].count = 0; kr[i].tried = kr[i].still = now; }
			else did = tryApply(rules + i, kr + i, hs + i);
			if (did) still = 0; else still++;
			if (did & CHANGED) { if (!(D[rules[i]] >> 8 & RULE_ONCE)) going = 1; quiet = 0; } else quiet++;
			if (quiet == (int32_t)n) break;
		}
		if (going) any = 1;
	}
	kg->lack = 0; if (still >= n) { kg->still = now; uint32_t same = 1; while (same < n && hs[same].id == hs[0].id && hs[same].cell == NOWHERE) same++;
		if (n == 1 || (same == n && hs[0].cell == NOWHERE)) *gs = hs[0];
		if (!gs->id || gs->cell != NOWHERE) noteLacks(kg, kr, n);
		return any;
	}
	return any ? CHANGED : NOISY;
}
static void applyRules(uint32_t set, const uint8_t *ban) { // applyRules
	const uint32_t *s = D + set, *groups = D + s[1], *loop = D + s[2], *ends = D + s[3]; uint32_t n = s[0];
	uint32_t stack[64]; int top = 0, prop = 0, loops = 0; uint32_t g = 0, end = ends[0];
	Known *kg = known[set == H->late].group, *kr = known[set == H->late].rule, *kb = known[set == H->late].block; Stuck *gs = known[set == H->late].gs, *hs = known[set == H->late].rs; int quiet = 0; // quiet: every group since the start of this block did nothing
	setLocal();
	while (g < end) {
		if (!(g % BLOCK) && !ban) { Known *b = kb + g / BLOCK; if (b->first && g + BLOCK < end && unchanged(b)) { g += BLOCK; continue; } quiet = 1; }
		if (!(ban && ban[g])) {
			int did = stuck(gs + g) ? 0 : applyGroup(groups + g * 3, kg + g, kr, gs + g, hs); if (did) { prop |= did & CHANGED; quiet = 0; }
			if (g % BLOCK == BLOCK - 1 && quiet) kb[g / BLOCK].still = now;
		}
		if (prop && loop[g] != NONE) { g = loop[g]; prop = quiet = 0; if (++loops > LOOP_LIMIT) { G.runaway = 1; break; } }
		else if (gosubTarget != NONE) {
			if (top == 64) { G.runaway = 1; gosubTarget = NONE; break; }
			stack[top++] = g; g = gosubTarget; quiet = 0; end = ends[g <= n ? g : n]; gosubTarget = NONE;
		} else {
			g++;
			if (g == end && prop && loop[g] != NONE) { g = loop[g]; prop = quiet = 0; if (++loops > LOOP_LIMIT) { G.runaway = 1; break; } }
			while (g == end && top > 0) { g = stack[--top]; end = ends[g]; g++; quiet = 0; }
		}
	}
}

// ---------------------------------------------------------------- movement
#define MAX_SEEDS 64
static uint32_t seedsMove[MAX_SEEDS], seedsCant[MAX_SEEDS]; static int nMove, nCant;
static void addSeed(uint32_t *l, int *n, uint32_t s) {
	for (int i = 0; i < *n; i++) if (l[i] == s) return;
	if (*n < MAX_SEEDS) l[(*n)++] = s;
}

static int resolveMovements(uint8_t *ban, int dry) { // resolveMovements
	uint32_t so = G.so, sm = G.sm, NL = H->nLayers; int moved = 1, undo = 0;
	nMovers = 0;
	if (gather(cand, so, sm, 0)) for (uint32_t z = 0; z < bw; z++) for (uint32_t m = cand[z]; m; m &= m - 1) movers[nMovers++] = z * 32 + (uint32_t)__builtin_ctz(m);
	// With whole columns on the move only one cell in many gets on each time round. So a mover's upper half keeps the
	// one cell it is held up by, plus 1, and it is passed over while that stays as it was; or DONE_MOVING.
	#define DONE_MOVING 0xffffu
	for (uint32_t since = 0, begun; moved; since = begun) {
		moved = 0; begun = now;
		for (int q = 0; q < nMovers; q++) {
			uint32_t by = movers[q] >> 16; if (by == DONE_MOVING || (by && cellAt[by - 1] <= since)) continue;
			uint32_t i = movers[q] & 65535, held = DONE_MOVING; movers[q] = i; uint32_t *c = G.cell + i * G.s, mm[32]; int any = 0, reads = 0;
			for (uint32_t w = 0; w < sm; w++) { mm[w] = c[so + w]; any |= mm[w] != 0; }
			if (!any) { movers[q] |= DONE_MOVING << 16; continue; }
			for (uint32_t l = 0; l < NL; l++) {
				uint32_t dir = mm[l >> 2] >> ((l & 3) * 8) & 255; if (!dir) continue;
				int dx = dir == 4 ? -1 : dir == 8 ? 1 : 0, dy = dir == 1 ? -1 : dir == 2 ? 1 : 0, x = xOf[i] + dx, y = yOf[i] + dy;
				if (x < 0 || y < 0 || x >= G.w || y >= G.hgt) continue;
				uint32_t t = (uint32_t)((int)i + dy + dx * G.hgt); uint32_t *tc = G.cell + t * G.s; const uint32_t *lm = D + H->layerMasks + l * so;
				if (dir < 16) { uint32_t hit = 0; for (uint32_t w = 0; w < so; w++) hit |= tc[w] & lm[w]; if (hit) { held = held == DONE_MOVING || held == t + 1 ? t + 1 : 0; continue; } }
				const uint32_t *fx = D + D[H->moveSfx + l]; uint32_t nfx = *fx++;
				for (; nfx; nfx--, fx += 4) if (c[fx[0] >> 5] >> (fx[0] & 31) & 1) {
					// The engine re-reads the cell's movements here through a pool of three
					// buffers, so the third read lands on the one this loop is working from.
					if (++reads == 3) { reads = 0; for (uint32_t w = 0; w < sm; w++) mm[w] = c[so + w]; }
					if (movOf(i, l) & fx[2]) { if (fx[3] >> 31) addFx((int)t, fx[0], fx[3], FX_MOVE, dir); else addSeed(seedsMove, &nMove, fx[3]); }
				}
				if (t != i) for (uint32_t w = 0; w < so; w++) { uint32_t e = c[w] & lm[w]; if (e) { setWord(i, w, c[w] & ~lm[w]); setWord(t, w, tc[w] | e); } }
				if (!dry && newMoved) { newMoved[t * NL + l] = (uint8_t)dir; anyNew = 1; if (fresh->n < 64) fresh->at[fresh->n] = t * NL + l; if (fresh->n < 65) fresh->n++; }
				mm[l >> 2] &= ~(dir << ((l & 3) * 8)); moved = 1; held = 0;
			}
			for (uint32_t w = 0; w < sm; w++) if (mm[w] != c[so + w]) setWord(i, so + w, mm[w]);
			if (held) movers[q] |= held << 16;
		}
	}
	const uint32_t *cant = D + H->cantSfx; uint32_t nc = *cant++;
	for (int q = 0; q < nMovers; q++) {
		uint32_t i = movers[q] & 65535; uint32_t *c = G.cell + i * G.s, mm[32]; int any = 0;
		for (uint32_t w = 0; w < sm; w++) { mm[w] = c[so + w]; any |= mm[w] != 0; }
		if (!any) continue;
		if (rigidMA) {
			uint32_t *ma = rigidMA + i * sm, r = 0; for (uint32_t w = 0; w < sm; w++) r |= ma[w];
			if (r) {
				uint32_t left = 0; for (uint32_t w = 0; w < sm; w++) left |= mm[w] &= ma[w];
				if (left) for (uint32_t l = 0; l < NL; l++) if (mm[l >> 2] >> ((l & 3) * 8) & 255) {
					uint32_t gi = rigidGI[i * sm + (l >> 2)] >> ((l & 3) * 8) & 255;
					if (gi) { uint32_t g = D[H->rigidGroups + gi - 1]; if (!ban[g]) { ban[g] = 1; undo = 1; } }
					break;
				}
			}
		}
		const uint32_t *fx = cant; for (uint32_t k = nc; k; k--, fx += 4) if ((c[fx[0] >> 5] >> (fx[0] & 31) & 1) && (mm[fx[1] >> 2] >> ((fx[1] & 3) * 8) & 255 & fx[2])) { if (fx[3] >> 31) addFx((int)i, fx[0], fx[3], FX_CANT, mm[fx[1] >> 2] >> ((fx[1] & 3) * 8) & 255); else addSeed(seedsCant, &nCant, fx[3]); }
		for (uint32_t w = 0; w < sm; w++) if (c[so + w]) setWord(i, so + w, 0);
	}
	if (rigidMA) { memset(rigidMA, 0, (size_t)G.n * sm * 4); memset(rigidGI, 0, (size_t)G.n * sm * 4); }
	return undo;
}

// ---------------------------------------------------------------- snapshots and undo
static void stamp(Snapshot *s) { // everything but the board
	s->prev = 0; s->w = G.w; s->h = G.hgt; s->level = G.curLevel; memcpy(s->flick, G.flick, sizeof G.flick); s->camX = G.camX; s->camY = G.camY; s->camValid = G.camValid;
	memcpy(s->meta, G.meta, sizeof G.meta); s->nDiff = NONE; s->bytes = (uint32_t)(sizeof(Snapshot) + (size_t)G.n * G.so * 4);
}
static void gatherObjects(uint32_t *out) { const uint32_t *c = G.cell; for (int i = 0; i < G.n; i++, c += G.s) for (uint32_t w = 0; w < G.so; w++) *out++ = c[w]; }
static Snapshot *backupLevel(void) { Snapshot *s = pl_alloc(sizeof(Snapshot) + (size_t)G.n * G.so * 4); if (s) { stamp(s); gatherObjects(s->dat); } return s; }
static void setRestartTarget(Snapshot *s) { if (G.restartTarget && G.restartTarget != G.checkpoint) pl_free(G.restartTarget); G.restartTarget = s; }
static void setCheckpoint(Snapshot *s) { if (G.checkpoint && G.checkpoint != G.restartTarget) pl_free(G.checkpoint); G.checkpoint = s; }

static void clearUndo(void) { while (undoTop) { Snapshot *p = undoTop->prev; pl_free(undoTop); undoTop = p; } undoBytes = 0; if (spare) { pl_free(spare); spare = 0; } topKnown = 0; unmark(&stale); G.undoCount = 0; }
static void trimUndo(void) { // drop the oldest half when the history outgrows its budget
	int keep = G.undoCount / 2; Snapshot *s = undoTop; for (int i = 1; i < keep && s; i++) s = s->prev;
	if (!s) return;
	Snapshot *o = s->prev; s->prev = 0; while (o) { Snapshot *p = o->prev; undoBytes -= o->bytes; G.undoCount--; pl_free(o); o = p; }
}
static int ready(void) { return spare || (spare = pl_alloc(sizeof(Snapshot) + (size_t)G.n * G.so * 4)); } // see spare
static void pushUndo(const uint32_t *meta, const int *flick) { // addUndoState, for the board as it was at turnStart. Only the newest is kept whole; older ones are differences from the next.
	Snapshot *o = undoTop, *s = 0; uint32_t n = (uint32_t)G.n * G.so, so = G.so;
	if (o && (o->nDiff != NONE || o->w != G.w || o->h != G.hgt)) o = 0;
	if (o) {
		uint32_t k = 0, cells = topKnown ? stale.n : (uint32_t)G.n;
		for (uint32_t q = 0; q < cells; q++) { uint32_t i = (topKnown ? stale.at[q] : q) * so; for (uint32_t w = i; w < i + so; w++) k += o->dat[w] != turnStart[w]; }
		if (k * 2 < n) {
			Snapshot *c = pl_alloc(sizeof(Snapshot) + k * 8);
			if (c) { // its board is brought up to date and becomes the new one's
				memcpy(c, o, sizeof(Snapshot)); c->nDiff = k; c->bytes = (uint32_t)(sizeof(Snapshot) + k * 8); k = 0;
				for (uint32_t q = 0; q < cells; q++) { uint32_t i = (topKnown ? stale.at[q] : q) * so; for (uint32_t w = i; w < i + so; w++) if (o->dat[w] != turnStart[w]) { c->dat[k++] = w; c->dat[k++] = o->dat[w]; o->dat[w] = turnStart[w]; } }
				s = o; undoTop = c; undoBytes += c->bytes - s->bytes; stamp(s);
			}
		}
	}
	if (!s) {
		if (!ready()) return; // only if a restart in the middle of a turn used it up
		s = spare; spare = 0; if (undoTop || !topKnown) memcpy(s->dat, turnStart, n * 4);
		else for (uint32_t q = 0; q < stale.n; q++) { uint32_t i = stale.at[q] * so; for (uint32_t w = i; w < i + so; w++) s->dat[w] = turnStart[w]; }
		stamp(s);
	}
	if (meta) memcpy(s->meta, meta, sizeof s->meta);
	if (flick) memcpy(s->flick, flick, sizeof s->flick);
	s->prev = undoTop; undoTop = s; undoBytes += s->bytes; G.undoCount++; unmark(&stale); topKnown = 1;
	if (undoBytes > UNDO_BUDGET) trimUndo();
}
// After a restart or a new level nearly every cell is stale, though most came out as they were. Sorting them out
// now keeps the first move from having to.
static void calm(void) {
	beginTurn(); if (!topKnown || !(undoTop || spare)) return;
	uint32_t *o = undoTop ? undoTop->dat : spare->dat, so = G.so, n = stale.n; stale.n = 0;
	for (uint32_t q = 0; q < n; q++) {
		uint32_t i = stale.at[q], same = 1; for (uint32_t w = i * so; w < i * so + so; w++) if (o[w] != turnStart[w]) { if (undoTop) same = 0; else o[w] = turnStart[w]; }
		if (same) stale.bit[i >> 5] &= ~(1u << (i & 31)); else stale.at[stale.n++] = (uint16_t)i;
	}
}
static void popUndo(void) {
	Snapshot *s = undoTop, *o = s->prev;
	if (o && o->nDiff != NONE) { // the next one takes over this one's board
		for (uint32_t i = 0; i < o->nDiff; i++) { uint32_t w = o->dat[i * 2]; s->dat[w] = o->dat[i * 2 + 1]; if (topKnown) mark(&stale, w / G.so); }
		uint32_t bytes = s->bytes; undoBytes -= o->bytes; memcpy(s, o, offsetof(Snapshot, nDiff)); s->nDiff = NONE; s->bytes = bytes; pl_free(o); G.undoCount--; return;
	}
	undoBytes -= s->bytes; undoTop = o; G.undoCount--;
	if (!o && topKnown) { if (spare) pl_free(spare); spare = s; } else { pl_free(s); unmark(&stale); topKnown = 0; }
}
static void clearSlides(uint8_t *m, int any, Slides *s) { if (any && m) { if (s->n <= 64) while (s->n) m[s->at[--s->n]] = 0; else memset(m, 0, (size_t)G.n * H->nLayers); } s->n = 0; }
static void clearMoved(void) { clearSlides(G.moved, G.anyMoved, shown); G.anyMoved = 0; G.nFx = 0; }
static void clearNew(void) { clearSlides(newMoved, anyNew, fresh); anyNew = 0; nNewFx = 0; }
static void showMoved(void) { // the turn is finished: its slides replace the last ones
	uint8_t *m = G.moved; int a = G.anyMoved; Fx *f = G.fx; Slides *l = shown; G.moved = newMoved; G.anyMoved = anyNew; newMoved = m; anyNew = a; shown = fresh; fresh = l; G.fx = newFx; G.nFx = nNewFx; newFx = f; nNewFx = 0; G.turns++;
}

static void restoreLevel(const Snapshot *s, int resetTween) { // restoreLevel
	if (resetTween) clearMoved();
	if (s->level >= 0) G.curLevel = s->level;
	if (!makeBoard(s->w, s->h)) { G.oom = 1; ps_toTitle(); return; }
	memcpy(G.flick, s->flick, sizeof G.flick);
	if (s == undoTop && topKnown) { // it can only differ in a few places
		for (uint32_t k = 0; k < stale.n; k++) setObjects(stale.at[k], s->dat + stale.at[k] * G.so);
		for (uint32_t k = 0; k < dirty.n; k++) setObjects(dirty.at[k], s->dat + dirty.at[k] * G.so);
		stopAll();
	} else putCells(s->dat, 0);
	if (rigidMA) { memset(rigidMA, 0, (size_t)G.n * G.sm * 4); memset(rigidGI, 0, (size_t)G.n * G.sm * 4); }
	if (s->camValid) { G.camX = s->camX; G.camY = s->camY; G.camValid = 1; }
	if (G.meta[M_TWIDDLE] != NONE) memcpy(G.meta, s->meta, sizeof G.meta);
	G.statusText = 0; G.againing = 0; G.messageText = 0; nQueue = 0;
}

// links: where a "link" jump came from
#define MAX_LINKS 64
static struct { Snapshot *back; int top; } linkStack[MAX_LINKS]; static int nLinkStack;
void ps_clearLinks(void) { while (nLinkStack) pl_free(linkStack[--nLinkStack].back); }

static void simple(int event) { uint32_t s = D[H->events + (uint32_t)event]; if (s != NONE) pl_sound((int)s); } // tryPlaySimpleSound

static int sameAsTop(void) {
	if (undoTop->w != G.w || undoTop->h != G.hgt) return 0;
	if (topKnown) {
		for (uint32_t k = 0; k < stale.n; k++) if (!sameObjects(stale.at[k], undoTop->dat + stale.at[k] * G.so)) return 0;
		for (uint32_t k = 0; k < dirty.n; k++) if (!sameObjects(dirty.at[k], undoTop->dat + dirty.at[k] * G.so)) return 0;
		return 1;
	}
	const uint32_t *p = undoTop->dat, *c = G.cell;
	for (int i = 0; i < G.n; i++, c += G.s) for (uint32_t w = 0; w < G.so; w++) if (c[w] != *p++) return 0;
	return 1;
}
static void updateCamera(void);
static void doUndo(int force, int skipSame, int resetTween, int forceSfx) { // DoUndo
	if (G.meta[M_NOUNDO] != NONE && !force) return;
	if (skipSame) while (undoTop && sameAsTop()) popUndo();
	if (!undoTop) return;
	restoreLevel(undoTop, resetTween); updateCamera(); popUndo();
	if (nLinkStack && linkStack[nLinkStack - 1].top == G.undoCount) pl_free(linkStack[--nLinkStack].back);
	if (!force || forceSfx) simple(E_UNDO);
}
void ps_undo(void) { ps_finish(); doUndo(0, 1, 1, 0); }

static int restarting;
static void loadData(int index);
static int procInput(int dir, int dontWin, int dry);
static void doRestart(int force) { // DoRestart
	if (restarting || !G.cell) return;
	if (!force && G.meta[M_NORESTART] != NONE) return;
	if (G.againing) doUndo(force, 1, 1, 0);
	restarting = 1;
	if (!force && ready()) { beginTurn(); pushUndo(0, 0); }
	if (!G.restartTarget) { loadData(G.curLevel); restarting = 0; return; } // there was no memory to keep one
	restoreLevel(G.restartTarget, 1); initCamera(); simple(E_RESTART);
	if (G.meta[M_RUN_ON_START] != NONE) procInput(-1, 1, 0);
	nQueue = 0; restarting = 0;
}
void ps_restart(void) { ps_finish(); doRestart(0); if (G.cell) calm(); }

// ---------------------------------------------------------------- camera (smoothscreen)
static int fdiv(int a, int b) { int q = a / b; return (a % b && (a < 0) != (b < 0)) ? q - 1 : q; }
static int camPos(int t, int level, int screen) { int a = t > screen / 2 ? t : screen / 2, b = level - (screen + 1) / 2; return a < b ? a : b; }
static int camFlick(int t, int level, int screen, int bound) {
	int off = screen / 2 - bound / 2, cell = fdiv(t - off, bound), max = fdiv(level - (screen + 1) / 2 - bound / 2 - off, bound);
	if (cell < 0) cell = 0;
	if (cell > max) cell = max;
	return cell * bound + screen / 2;
}
static void initCamera(void) {
	G.camJumps++;
	uint32_t v = G.meta[M_SMOOTH]; if (v == NONE || !G.cell) return;
	int sw = (int)(v >> 16), sh = (int)(v & 0xffff), bw_ = (int)(G.meta[M_SMOOTH_BOUND] >> 16), bh = (int)(G.meta[M_SMOOTH_BOUND] & 0xffff), p = ps_player(), fl = G.meta[M_SMOOTH_FLICK] == 1;
	if (p < 0) return;
	int x = xOf[p], y = yOf[p];
	G.camX = fl ? camFlick(x, G.w, sw, bw_) : camPos(x, G.w, sw); G.camY = fl ? camFlick(y, G.hgt, sh, bh) : camPos(y, G.hgt, sh); G.camValid = 1;
}
void ps_recentre(void) { initCamera(); }
static void updateCamera(void) {
	uint32_t v = G.meta[M_SMOOTH]; if (v == NONE) return;
	int p = ps_player(); if (p < 0 || !G.camValid) return;
	for (int a = 0; a < 2; a++) {
		int pos = a ? yOf[p] : xOf[p], *cam = a ? &G.camY : &G.camX, screen = (int)(a ? v & 0xffff : v >> 16), level = a ? G.hgt : G.w, b = (int)(a ? G.meta[M_SMOOTH_BOUND] & 0xffff : G.meta[M_SMOOTH_BOUND] >> 16);
		int vec = pos - *cam, dir = vec > 0 ? 1 : vec < 0 ? -1 : 0, bv = dir > 0 ? (b + 1) / 2 : -(b / 2 + 1);
		if ((vec < 0 ? -vec : vec) - (bv < 0 ? -bv : bv) >= 0) *cam = G.meta[M_SMOOTH_FLICK] == 1 ? camFlick(pos, level, screen, b) : camPos(pos - bv + dir, level, screen);
	}
}

// ---------------------------------------------------------------- winning and changing level
static int runOnStart, bare; // bare: leave out the rules that run on entering a level
static int holds(const uint32_t *c, const uint32_t *m, int all) { if (all) { for (uint32_t w = 0; w < G.so; w++) if ((c[w] & m[w]) != m[w]) return 0; return 1; } for (uint32_t w = 0; w < G.so; w++) if (c[w] & m[w]) return 1; return 0; }
static void returnLink(void);
static void doWin(void) { // DoWin
	if (G.winning) return;
	G.againing = 0; simple(E_ENDLEVEL);
	if (nLinkStack) { returnLink(); procInput(-1, 1, 0); return; }
	G.winning = 1;
}
static void checkWin(int dont) { // checkWin
	int won = 0;
	if (queued(C_WIN)) won = 1;
	else if (H->nWins && G.cell) {
		const uint32_t *p = D + H->wins; won = 1;
		for (uint32_t k = 0; k < H->nWins && won; k++, p += 2 + 2 * G.so) {
			const uint32_t *a = p + 2, *b = a + G.so; int some = 0, every = p[1] & 1; for (uint32_t w = 0; w < G.so; w++) if (a[w]) every = 0;
			if (every) memset(cand, 255, bw * 4); else gather(cand, 0, G.so, a); // "all of nothing" is everywhere
			const uint32_t *c = G.cell; for (uint32_t i = 0; i < (uint32_t)G.n; i++, c += G.s) if (!cand[i >> 5]) { i |= 31; c = G.cell + i * G.s; } else if ((cand[i >> 5] >> (i & 31) & 1) && holds(c, a, p[1] & 1) && (p[0] == 2 ? !holds(c, b, p[1] >> 1 & 1) : holds(c, b, p[1] >> 1 & 1))) { some = 1; break; }
			if (p[0] == 1 ? !some : some) won = 0;
		}
	}
	if (won && !dont) doWin();
}
static uint32_t levelSection(int l) { const uint32_t *p = D + D[H->levels + (uint32_t)l]; return p[0] ? p[2] : p[3]; }
int ps_isSolved(int s) { for (int i = 0; i < G.nSolved; i++) if (G.solved[i] == (uint32_t)s) return 1; return 0; }
static void solve(uint32_t s) { if (s != NONE && !ps_isSolved((int)s) && G.nSolved <= (int)H->nSections) G.solved[G.nSolved++] = s; } // setSectionSolved

static int resumed; // a board from a save is waiting behind the title screen
int ps_linked(void) { return nLinkStack > 0; }
void ps_toTitle(void) { // goToTitleScreen
	if (nLinkStack) { G.curLevel = linkStack[0].back->level; ps_clearLinks(); } // as the original reads its last save back
	resumed = 0; G.againing = 0; G.messageText = 0; G.statusText = 0; G.titleScreen = 1; G.textMode = 1;
	memcpy(G.meta, D + H->meta, sizeof G.meta); G.wantScreen = SCREEN_TITLE; G.titleMode = ps_hasContinue();
}
void ps_toSelect(void) { // gotoLevelSelectScreen
	if (G.meta[M_LEVEL_SELECT] == NONE) { ps_toTitle(); return; }
	G.titleMode = 2; G.titleScreen = 1; G.textMode = 1; G.againing = 0; G.messageText = 0;
	memcpy(G.meta, D + H->meta, sizeof G.meta); G.wantScreen = SCREEN_SELECT;
}
void ps_cancelAgain(void) { if (G.againing) doUndo(1, 0, 1, 0); G.againing = 0; G.messageText = 0; }

static void resetFlick(uint32_t v) { if (v == NONE) return; int w = (int)(v >> 16), h = (int)(v & 0xffff); G.flick[0] = G.flick[1] = 0; G.flick[2] = w < G.w ? w : G.w; G.flick[3] = h < G.hgt ? h : G.hgt; }

static void loadData(int index) { // loadLevelFromLevelDat
	char seed[64]; pl_seed(seed, sizeof seed); rngSeed(seed); G.loads++;
	G.titleScreen = 0; G.titleMode = 0; memcpy(G.meta, D + H->meta, sizeof G.meta); G.againing = 0;
	if (index < 0 || index >= (int)H->nLevels) { G.curLevel = 0; ps_toTitle(); return; }
	const uint32_t *l = D + D[H->levels + (uint32_t)index];
	if (l[0] == 1) { simple(E_SHOWMESSAGE); G.textMode = 1; G.messageText = l[1]; return; }
	if (l[0] == 2) { solve(levelSection(G.curLevel)); ps_gotoLevel((int)l[1]); return; }
	if (!makeBoard((int)l[1], (int)l[2])) { clearUndo(); if (!makeBoard((int)l[1], (int)l[2])) { G.oom = 1; ps_toTitle(); return; } }
	G.textMode = 0; G.hasBoard = 1; clearMoved();
	putCells(l + 6, 0); nQueue = 0;
	resetFlick(G.meta[M_FLICK] != NONE ? G.meta[M_FLICK] : G.meta[M_ZOOM] != NONE ? G.meta[M_ZOOM] : G.meta[M_SMOOTH]);
	initCamera();
	if (G.meta[M_ALLOW_UNDO_LEVEL] == NONE) clearUndo();
	setRestartTarget(backupLevel()); beginTurn();
	if (!undoTop && !topKnown && ready()) { memcpy(spare->dat, turnStart, (size_t)G.n * G.so * 4); unmark(&stale); topKnown = 1; }
	if (G.meta[M_RUN_ON_START] != NONE && !bare) { runOnStart = 1; procInput(-1, 1, 0); runOnStart = 0; if (G.cell) calm(); }
}
void ps_loadLevel(int index) { // loadLevelFromState
	G.curLevel = index; setCheckpoint(0); resumed = 0;
	if (index >= 0 && index < (int)H->nLevels && D[D[H->levels + (uint32_t)index]] != 1) simple(E_STARTLEVEL);
	loadData(index);
}
static void loadTarget(void) { // loadLevelFromStateTarget
	Snapshot *t = G.checkpoint; int l = G.curLevel;
	if (l == 0) simple(E_STARTGAME); else simple(E_STARTLEVEL);
	loadData(l); restoreLevel(t, 1);
	setRestartTarget(t);
}
static uint8_t *inputDone;
static void levelInput(void) { // processLevelInput: an INPUT line in the level, played once
	if (!H->inputs || bare || !G.cell || G.curLevel >= (int)H->nLevels || inputDone[G.curLevel]) return;
	const uint32_t *p = D + H->inputs; uint32_t k = *p++; while (k && p[0] != (uint32_t)G.curLevel) { p += 2 + p[1]; k--; }
	if (!k) return;
	inputDone[G.curLevel] = 1;
	uint32_t n = p[1]; p += 2;
	for (; n && G.cell; n--, p++) {
		if (*p == 6) ps_undo(); else if (*p == 7) ps_restart(); else procInput(*p == 5 ? -1 : (int)*p, 0, 0);
		for (int i = 0; G.againing && G.cell && i < 1000; i++) procInput(-1, 0, 0);
	}
}
static int jumps; // a level can jump on from its own start, so stop a circle before the stack is full
void ps_gotoLevel(int index) { // gotoLevel, with the section already looked up
	if ((uint32_t)index == NONE) return;
	if (jumps > 24) { G.runaway = 1; ps_toTitle(); return; }
	jumps++; G.againing = 0; G.messageText = 0; G.statusText = 0; ps_loadLevel(index); resetFlick(G.meta[M_FLICK]); levelInput(); jumps--;
}
static void gotoLink(void) {
	const uint32_t *l = D + D[H->levels + (uint32_t)G.curLevel]; if (l[0]) return;
	for (int i = 0; i < G.n; i++) if (hasPlayer((uint32_t)i)) for (int k = (int)l[4] - 1; k >= 0; k--) {
		const uint32_t *q = D + H->links + k * 2;
		if (q[0] == NONE || !(ps_obj(i, (int)(q[0] >> 5)) >> (q[0] & 31) & 1)) continue;
		Snapshot *b = backupLevel(); if (!b) return;
		if (nLinkStack == MAX_LINKS) { pl_free(linkStack[0].back); nLinkStack--; for (int j = 0; j < nLinkStack; j++) linkStack[j] = linkStack[j + 1]; } // forget the oldest
		linkStack[nLinkStack].back = b; linkStack[nLinkStack++].top = G.undoCount;
		ps_gotoLevel((int)q[1]); return;
	}
}
static void returnLink(void) {
	Snapshot *b = linkStack[--nLinkStack].back; int top = linkStack[nLinkStack].top;
	while (undoTop && G.undoCount > top) popUndo();
	restoreLevel(b, 1); pl_free(b); resetFlick(G.meta[M_FLICK]);
}
void ps_nextLevel(void) { // nextLevel, for the in-game half
	G.againing = 0; G.messageText = 0; G.statusText = 0;
	int last = (int)H->nLevels - 1; if (G.curLevel > last) G.curLevel = last;
	if (G.hasUsedCheckpoint) { setCheckpoint(0); G.hasUsedCheckpoint = 0; }
	if (G.curLevel < last) {
		uint32_t a = levelSection(G.curLevel), b = levelSection(G.curLevel + 1); int skip = 0;
		if (a != b) {
			solve(a);
			if (G.nSolved == (int)H->nSections && H->winLevel != NONE) G.curLevel = (int)H->winLevel - 1;
			else if (b == H->nSections) { ps_toSelect(); skip = 1; }
		}
		if (!skip) { G.textMode = 0; G.titleScreen = 0; ps_loadLevel(G.curLevel + 1); }
	} else if (G.nSolved == (int)H->nSections) {
		if (G.meta[M_LEVEL_SELECT] == NONE) { G.curLevel = 0; setCheckpoint(0); }
		ps_toTitle(); simple(E_ENDGAME);
	} else { solve(levelSection(G.curLevel)); ps_toSelect(); }
	resetFlick(G.meta[M_FLICK]); levelInput();
}
int ps_hasContinue(void) {
	if (resumed) return 1;
	int started = (G.curLevel > 0 || G.checkpoint) && G.curLevel < (int)H->nLevels;
	int finished = (G.meta[M_LEVEL_SELECT] != NONE && G.nSolved == (int)H->nSections) || G.curLevel >= (int)H->nLevels;
	return started && !finished;
}
void ps_continue(void) { ps_clearLinks(); clearUndo(); G.messageText = 0; G.statusText = 0; if (G.checkpoint) loadTarget(); else ps_loadLevel(G.curLevel); resetFlick(G.meta[M_FLICK]); levelInput(); }
void ps_newGame(void) { ps_clearLinks(); clearUndo(); G.curLevel = 0; setCheckpoint(0); if (G.meta[M_LEVEL_SELECT] == NONE) G.nSolved = 0; ps_loadLevel(0); resetFlick(G.meta[M_FLICK]); levelInput(); }

void ps_closeMessage(void) { // the message half of update()
	if (D[D[H->levels + (uint32_t)G.curLevel]] == 1) { ps_nextLevel(); return; }
	G.messageText = 0; G.textMode = 0; G.titleScreen = 0; checkWin(0);
}

// ---------------------------------------------------------------- one turn
static void outputCommands(void) { // processOutputCommands
	for (int i = 0; i < nQueue; i++) {
		if (queue[i].type == C_SFX) simple((int)queue[i].arg);
		else if (queue[i].type == C_MESSAGE) { G.textMode = 1; G.titleScreen = 0; simple(E_SHOWMESSAGE); }
	}
}
static int quietTrial; // a trial turn leaves nothing to see or hear, as no rule has a command that would
static int clickCell; static uint32_t clickObj;
static void dropObject(void) { uint32_t w = clickObj >> 5, i = (uint32_t)clickCell; setWord(i, w, G.cell[i * G.s + w] | 1u << (clickObj & 31)); }
static int restartInTurn(void) { // the restart may play a turn of its own; this one still ends compared with its own start. 0 if there is no memory for that
	uint32_t n = (uint32_t)G.n, so = G.so, *kept = pl_alloc((size_t)n * so * 4);
	if (kept) memcpy(kept, turnStart, (size_t)n * so * 4);
	doRestart(1); if (!kept) return 0;
	if ((uint32_t)G.n == n) for (uint32_t i = 0; i < n; i++) if (memcmp(turnStart + i * so, kept + i * so, so * 4)) { memcpy(turnStart + i * so, kept + i * so, so * 4); mark(&dirty, i); if (topKnown) mark(&stale, i); }
	pl_free(kept); return G.cell && ready();
}
static void lookAhead(void) { uint32_t msg = G.messageText; if (procInput(-1, 1, 1)) G.againing = 1; G.messageText = msg; } // would the next tick do something?
void ps_finish(void) { if (!G.pending) return; G.pending = 0; lookAhead(); nQueue = 0; if (G.winning) G.againing = 0; }
static int outermost; // set for a turn after which the engine has nothing more to do
static int procInput(int dir, int dontWin, int dry) { // procInp. 5: drop a mouse object, 6 and 7: left and right click
	uint32_t so = G.so, s = G.s; int nStart = 0;
	int last = outermost; outermost = 0; if (!G.cell) return 0;
	// All the memory a turn cannot do without is there before anything changes:
	// with none left, not even without the undo history, nothing happens.
	if (!ready()) { if (dry || !undoTop) return 0; clearUndo(); return procInput(dir, dontWin, dry); }
	if (!dry) clearNew();
	if (now > 3000000000u || cutShort) { forgetAll(); cutShort = 0; }
	G.againing = 0; int wasDry = dryTurn; dryTurn = dry;
	beginTurn();
	uint32_t metaBefore[M_COUNT]; memcpy(metaBefore, G.meta, sizeof metaBefore); int flickBefore[4]; memcpy(flickBefore, G.flick, sizeof flickBefore);
	#define PUSH_BEFORE() pushUndo(metaBefore, flickBefore)
	if (gather(cand, 0, so, D + H->playerMask)) for (uint32_t z = 0; z < bw; z++) for (uint32_t m = cand[z]; m; m &= m - 1) playersAtStart[nStart++] = (uint16_t)(z * 32 + (uint32_t)__builtin_ctz(m));
	if (dir == 5) dropObject();
	else if (dir > 5) { for (uint32_t w = 0; w < so; w++) for (uint32_t x = G.cell[(uint32_t)clickCell * s + w]; x; x &= x - 1) { uint32_t l = D[H->objLayer + w * 32 + (uint32_t)__builtin_ctz(x)], at = so + (l >> 2); setWord((uint32_t)clickCell, at, G.cell[(uint32_t)clickCell * s + at] | (dir == 6 ? 32u : 64u) << ((l & 3) * 8)); } }
	else if (dir >= 0) { // startMovement
		static const uint8_t mask[] = { 1, 4, 2, 8, 16 }; const uint32_t *pm = D + H->playerMask;
		for (int k = 0; k < nStart; k++) {
			uint32_t i = playersAtStart[k], mv[32]; const uint32_t *c = G.cell + i * s; memcpy(mv, c + so, G.sm * 4);
			for (uint32_t w = 0; w < so; w++) for (uint32_t x = c[w] & pm[w]; x; x &= x - 1) { uint32_t l = D[H->objLayer + w * 32 + (uint32_t)__builtin_ctz(x)]; mv[l >> 2] |= (uint32_t)mask[dir] << ((l & 3) * 8); }
			for (uint32_t w = 0; w < G.sm; w++) setWord(i, so + w, mv[w]);
		}
	}
	nQueue = 0; memset(sfxMade, 0, so * 4); memset(sfxKilled, 0, so * 4); nMove = nCant = 0;
	if (dir != -1) G.statusText = 0;
	int tries = 0, again = 0;
	if (H->nRigid) { memset(banned, 0, D[H->early] + 1); for (int i = 0; i < G.n; i++) memcpy(startMoves + (uint32_t)i * G.sm, G.cell + (uint32_t)i * s + so, G.sm * 4); }
	do {
		again = 0; tries++;
		applyRules(H->early, H->nRigid ? banned : 0);
		if (resolveMovements(banned, dry)) {
			again = 1; putCells(turnStart, startMoves); if (dir == 5) dropObject(); nQueue = 0; memset(sfxMade, 0, so * 4); memset(sfxKilled, 0, so * 4);
			if (!dry) clearNew();
		} else applyRules(H->late, 0);
	} while (tries < 250 && again);
	int ret;
	#define DONE(v) do { ret = (v); goto out; } while (0)
	if (tries >= 250) { applyRules(H->late, 0); PUSH_BEFORE(); doUndo(1, 0, 1, 0); DONE(0); }
	if (queued(C_UNDO)) { G.messageText = 0; doUndo(1, 0, 1, 1); DONE(1); }
	for (int i = 0; i < nQueue; i++) if (queue[i].type == C_GOTO) { ps_gotoLevel((int)queue[i].arg); DONE(1); }
	if (queued(C_LINK)) { gotoLink(); DONE(1); }
	if (nStart && G.meta[M_REQUIRE_MOVE] != NONE && dir >= 0) {
		int some = 0; for (int i = 0; i < nStart && !some; i++) if (!hasPlayer(playersAtStart[i])) some = 1;
		if (!some) { PUSH_BEFORE(); doUndo(1, 0, 0, 0); DONE(0); }
	}
	if (queued(C_CANCEL)) {
		if (!dry) outputCommands();
		int left = nQueue > 1; PUSH_BEFORE(); uint32_t msg = G.textMode ? G.messageText : 0; doUndo(1, 0, 0, 0); if (G.textMode) G.messageText = msg; simple(E_CANCEL); DONE(left);
	}
	int restarted = queued(C_RESTART);
	if (restarted) { if (!dry) outputCommands(); PUSH_BEFORE(); if (!dry && !restartInTurn()) DONE(1); if (!ready()) DONE(1); }
	if (queued(C_QUIT)) { if (G.meta[M_PAUSE] != NONE) { G.titleMode = 3; G.titleScreen = 1; G.textMode = 1; if (G.againing) doUndo(1, 0, 1, 0); G.againing = 0; G.wantScreen = SCREEN_PAUSE; } else ps_toSelect(); G.messageText = 0; DONE(1); }
	int save = !(!G.winning && queued(C_NOSAVE)), modified = 0;
	for (uint32_t k = 0; k < dirty.n && !modified; k++) modified = !sameObjects(dirty.at[k], turnStart + dirty.at[k] * so);
	if (modified) {
		if (dry) { PUSH_BEFORE(); doUndo(1, 0, 0, 0); DONE(1); }
		if (dir != -1 && save) { PUSH_BEFORE(); }
		updateCamera();
	}
	if ((dry && queued(C_WIN)) || queued(C_RESTART)) DONE(1);
	if (dry) DONE(0);
	for (int i = 0; i < nCant; i++) pl_sound((int)seedsCant[i]);
	for (int i = 0; i < nMove; i++) pl_sound((int)seedsMove[i]);
	{ const uint32_t *fx = D + H->makeSfx; for (uint32_t k = *fx++; k; k--, fx += 4) if (sfxMade[fx[0] >> 5] >> (fx[0] & 31) & 1 && !(fx[3] >> 31)) pl_sound((int)fx[3]);
	  fx = D + H->killSfx; for (uint32_t k = *fx++; k; k--, fx += 4) if (sfxKilled[fx[0] >> 5] >> (fx[0] & 31) & 1 && !(fx[3] >> 31)) pl_sound((int)fx[3]); }
	outputCommands();
	if (!G.textMode) checkWin(dontWin);
	if (!G.winning) {
		if (queued(C_CHECKPOINT) && G.cell) { Snapshot *t = backupLevel(); if (t) { setRestartTarget(t); setCheckpoint(t); G.hasUsedCheckpoint = 1; } }
		if (queued(C_AGAIN) && modified) { if (last && G.later && quietTrial) G.pending = 1; else lookAhead(); }
	}
	nQueue = 0; ret = 1; showMoved();
out:
	dryTurn = wasDry;
	if (G.winning) G.againing = 0;
	return ret;
}
int ps_input(int dir) { ps_finish(); outermost = 1; return procInput(dir, 0, 0); }
void ps_click(int cell, uint32_t obj) { ps_finish(); if (cell < 0 || cell >= G.n) return; clickCell = cell; clickObj = obj; outermost = 1; if (obj < H->nObj) procInput(5, 0, 0); else if (obj == CLICK_LEFT || obj == CLICK_RIGHT) procInput(obj == CLICK_LEFT ? 6 : 7, 0, 0); outermost = 0; }

// ---------------------------------------------------------------- opening and saving
static uint32_t mix(uint32_t h, uint32_t x) { h = (h ^ x) * 16777619u; return h ^ h >> 15; }
// Offsets inside the words are not looked at one by one: the check shows that
// they are as the converter wrote them. What patchGame can change is looked at.
static int usable(const PsdHeader *h, size_t len) {
	if (len < sizeof *h || h->magic != PSD_MAGIC || h->version != PSD_VERSION) return 0;
	const uint32_t *d = (const uint32_t *)h; size_t all = len / 4; uint32_t spr = h->sprites, sprEnd = spr + h->nObj * 5, x = 2166136261u;
	if (h->words > all || h->words * 4 < sizeof *h || !h->strBytes || h->strBytes > len - (size_t)h->words * 4 || h->nObj > 2048 || spr > h->words || sprEnd > h->words) return 0;
	for (uint32_t i = 0; i < h->words; i++) if (i != offsetof(PsdHeader, check) / 4 && (i < spr || i >= sprEnd)) x = mix(x, d[i]);
	if (x != h->check || !h->nLevels || !h->so || !h->sm || h->so + h->sm > 64 || h->sm > 32 || ((const char *)(d + h->words))[h->strBytes - 1]) return 0;
	for (const uint32_t *s = d + spr; s < d + sprEnd; s += 5) if (s[0] > 1024 || s[1] > 1024 || s[4] > all || (size_t)((s[0] + 31) >> 5) * s[1] * 2 > all - s[4]) return 0;
	const uint32_t *t = d + h->sounds; for (uint32_t i = 0; i < h->nSounds; i++, t += 3) if (t[0] > len || t[1] > len - t[0]) return 0;
	return 1;
}
// What can give a rule of one row something new to do: something that it needs or takes away appears, or something
// that it forbids or puts there goes. The two masks for each word are in signPool, where readPool has the word and its mask.
static void putSigns(const uint32_t *mask, const uint32_t *comes, const uint32_t *goes, uint32_t at) {
	at++; for (uint32_t w = 0; w < G.s; w++) if (mask[w]) { signPool[at++] = comes[w]; signPool[at++] = goes[w]; }
}
static uint32_t putReads(const uint32_t *mask, uint32_t at, int write) {
	uint32_t n = 0; for (uint32_t w = 0; w < G.s; w++) if (mask[w]) { if (write) { readPool[at + 1 + n * 2] = w; readPool[at + 2 + n * 2] = mask[w]; } n++; }
	if (write) readPool[at] = n;
	return at + 1 + n * 2;
}
static int standsAlone(const uint32_t *row) { // a cell where one place of the row has nothing left to do: does it stay so when another place writes there?
	uint32_t len = row[0] & 255;
	for (uint32_t a = 0; a < len; a++) for (uint32_t b = 0; b < len; b++) {
		uint32_t p = D[row[2 + a] + 1], q = D[row[2 + b] + 1]; if (a == b || !p || !q) continue;
		for (uint32_t i = 0; i < D[p]; i++) for (uint32_t j = 0; j < D[q]; j++) { const uint32_t *x = D + p + 4 + i * 3, *y = D + q + 4 + j * 3; if (x[0] == y[0] && ((x[1] & ~x[2] & y[2]) | (x[2] & y[1] & ~y[2]))) return 0; }
	}
	return 1;
}
static int makeKnown(void) { // which parts of a cell each rule and group depends on
	quietTrial = 1;
	const uint32_t sets[2] = { H->early, H->late }; uint32_t ng[2], nr[2] = { 0, 0 }, nb[2], at = 0;
	for (int k = 0; k < 2; k++) { const uint32_t *s = D + sets[k], *g = D + s[1]; ng[k] = s[0]; for (uint32_t i = 0; i < ng[k]; i++) nr[k] += g[i * 3 + 1]; }
	if (known[0].group) pl_free(known[0].group);
	if (readPool) pl_free(readPool);
	if (signPool) pl_free(signPool);
	if (lacked) pl_free(lacked);
	signPool = 0; lacked = 0;
	if (known[0].gs) pl_free(known[0].gs);
	nKnown = nStuck = 0; known[0].gs = 0;
	readPool = 0; nb[0] = ng[0] / BLOCK + 1; nb[1] = ng[1] / BLOCK + 1; nKnown = ng[0] + ng[1] + nr[0] + nr[1] + nb[0] + nb[1]; Known *a = known[0].group = zalloc(nKnown * sizeof(Known)); if (!a) { nKnown = 0; return 0; }
	known[1].group = a + ng[0]; known[0].rule = known[1].group + ng[1]; known[1].rule = known[0].rule + nr[0]; known[0].block = known[1].rule + nr[1]; known[1].block = known[0].block + nb[0];
	Stuck *h = known[0].gs = zalloc((ng[0] + ng[1] + nr[0] + nr[1] + 1) * sizeof(Stuck)); if (!h) return 0; // the last is for spin()
	if (!(lacked = zalloc((ng[0] + ng[1] + nr[0] + nr[1] + 1) * sizeof(Lacked)))) return 0;
	nStuck = ng[0] + ng[1] + nr[0] + nr[1]; known[1].gs = h + ng[0]; known[0].rs = known[1].gs + ng[1]; known[1].rs = known[0].rs + nr[0];
	for (int write = 0; write < 2; write++) {
		if (write && (!(readPool = pl_alloc(at * 4 + 4)) || !(signPool = pl_alloc(at * 4 + 4)))) return 0;
		at = 0;
		for (int k = 0; k < 2; k++) for (uint32_t i = 0, ri = 0, blk[64] = { 0 }; i < ng[k]; i++) {
			const uint32_t *g = D + D[sets[k] + 1] + i * 3; uint32_t all[64] = { 0 }, last[64], lastComes[64], lastGoes[64], kinds = 0, want[2][64]; known[k].group[i].first = ri;
			for (uint32_t j = 0; j < g[1]; j++, ri++) {
				const uint32_t *r = D + D[g[2] + j]; uint32_t mask[64] = { 0 }, comes[64] = { 0 }, goes[64] = { 0 };
				if (r[1]) for (uint32_t c = 0; c < D[r[1]]; c++) { uint32_t t = D[r[1] + 1 + c * 2]; if (t != C_RESTART && t != C_WIN && t != C_AGAIN && t != C_CHECKPOINT && t != C_NOSAVE && t != C_MESSAGE && t != C_GOSUB && t != C_SFX) quietTrial = 0; }
				int single = r[0] >> 24 == 1 && (D[r[3]] & 0xffff) == 1 && (r[0] >> 8 & RULE_REPLACES) && !(r[0] >> 16 & 255); int noisy = r[1] || (r[0] >> 16 & 255), sure = !(r[0] >> 8 & RULE_REPLACES), plain = r[0] >> 24 == 1 && !(D[r[3]] >> 8 & 255);
				int easy = plain && r[0] >> 8 & RULE_REPLACES && !(r[0] >> 16 & 255); uint32_t bound = 0; for (uint32_t q = 0; q < r[0] >> 24; q++) if (D[H->meta + M_LOCAL_RADIUS] != NONE && !(r[0] >> 8 & RULE_GLOBAL) && !(D[r[3 + q]] >> 8 & 255)) bound = 1;
				if (bound) { known[k].rule[ri].bound = known[k].group[i].bound = 1; }
				for (uint32_t q = 0; q < r[0] >> 24; q++) for (uint32_t row = r[3 + q], c = 0; c < (D[row] & 255); c++) {
					if (D[row] >> 8 & 255 || (D[row] & 255) > 8) sure = 1;
					const uint32_t *p = D + D[row + 2 + c], *e = D + p[1]; uint32_t n = p[0] & 255, any = p[0] >> 8; if (p[1] && (e[1] || e[2])) noisy = 1, easy = 0;
					if (!p[1]) single = 0;
					uint32_t no[64] = { 0 }, yes[64] = { 0 }; const uint32_t *u = p + 2; for (uint32_t t = n; t; t--, u += 3) { yes[u[0]] |= u[1] & u[2]; no[u[0]] |= u[1] & ~u[2]; }
					for (uint32_t w = 0; w < G.s; w++) { comes[w] |= yes[w]; goes[w] |= no[w]; }
					for (uint32_t w = 0; w < G.so; w++) for (uint32_t x = yes[w]; x; x &= x - 1) { const uint32_t *l = D + H->layerMasks + D[H->objLayer + w * 32 + (uint32_t)__builtin_ctz(x)] * G.so; for (uint32_t z = 0; z < G.so; z++) no[z] |= l[z] & ~yes[z]; } // a layer holds one object only
					for (uint32_t t = any; t; t--) for (uint32_t z = *u++; z; z--, u += 2) comes[u[0]] |= u[1];
					if (p[1]) for (uint32_t t = 0; t < e[0]; t++) { const uint32_t *a = e + 4 + t * 3; comes[a[0]] |= a[1] & ~a[2] & ~no[a[0]]; goes[a[0]] |= a[2] & ~yes[a[0]]; }
					if (p[1]) for (uint32_t t = 0; t < e[0]; t++) mask[e[4 + t * 3]] |= e[5 + t * 3] | e[6 + t * 3]; // writing the same again must stay without effect
					for (p += 2; n; n--, p += 3) {
						mask[p[0]] |= p[1];
						if (e != D) for (uint32_t t = 0; t < e[0]; t++) { const uint32_t *a = e + 4 + t * 3; if (a[0] == p[0] && ((a[1] & ~a[2] & p[1] & p[2]) | (a[2] & p[1] & ~p[2]))) sure = 1; } // it removes what must be there or adds what must not
					}
					for (; any; any--) for (n = *p++; n; n--, p += 2) mask[p[0]] |= p[1];
				}
				for (uint32_t w = 0; w < G.s; w++) all[w] |= mask[w];
				int alone = !noisy && easy && (D[r[3]] & 255) <= 4 && standsAlone(D + r[3]);
				known[k].rule[ri].first = (alone ? ALONE : 0) | (noisy ? NOISY : (sure ? 0 : MAY_IDLE) | (plain ? LOCAL : 0)) | (single ? SINGLE : 0) | (easy ? PLAIN : 0); 
				memset(want[j & 1], 0, G.s * 4); for (uint32_t q = 0; q < r[0] >> 24; q++) { const uint32_t *f = D + D[r[3 + q] + 1]; for (uint32_t c = *f++; c; c--, f += 2 + f[1]) if (f[1] == 1) want[j & 1][f[2] >> 5] |= 1u << (f[2] & 31); }
				if (j && !memcmp(want[0], want[1], G.s * 4)) known[k].rule[ri].first |= ALIKE;
				if (j && !memcmp(mask, last, G.s * 4) && !memcmp(comes, lastComes, G.s * 4) && !memcmp(goes, lastGoes, G.s * 4)) known[k].rule[ri].reads = known[k].rule[ri - 1].reads; else { if (write) putSigns(mask, comes, goes, at); known[k].rule[ri].reads = at; at = putReads(mask, at, write); memcpy(last, mask, sizeof last); memcpy(lastComes, comes, sizeof last); memcpy(lastGoes, goes, sizeof last); kinds++; } // those of the directions of a rule are the same
			}
			if (kinds == 1) known[k].group[i].reads = known[k].rule[ri - 1].reads; else { known[k].group[i].reads = at; at = putReads(all, at, write); } for (uint32_t w = 0; w < G.s; w++) { at += all[w] != 0; blk[w] |= all[w]; }
			Known *b = known[k].block + i / BLOCK; if (i % BLOCK == 0) b->first = 1;
			if (D[D[sets[k] + 2] + i] != NONE) b->first = 0;
			b->bound |= known[k].group[i].bound; if (i % BLOCK == BLOCK - 1) { b->reads = at; at = putReads(blk, at, write); memset(blk, 0, sizeof blk); }
		}
	}
	return 1;
}
int ps_open(const void *data, size_t len) {
	const PsdHeader *h = data; if (!usable(h, len)) return 0;
	freeBoard(); clearUndo(); ps_clearLinks(); setRestartTarget(0); setCheckpoint(0);
	if (sfxMade) pl_free(sfxMade);
	if (banned) pl_free(banned);
	if (G.solved) pl_free(G.solved);
	if (inputDone) pl_free(inputDone);
	sfxMade = 0; banned = 0; inputDone = 0; memset(&G, 0, sizeof G); G.fx = fxA; newFx = fxB; nNewFx = 0;
	G.h = h; G.d = data; G.str = (const char *)(G.d + h->words); G.len = len;
	G.strMax = ((const char *)data)[len - 1] ? h->strBytes : (uint32_t)(len - (size_t)h->words * 4); // text at the end of the file must have an end
	G.so = h->so; G.sm = h->sm; G.s = G.so + G.sm;
	sfxMade = zalloc(G.so * 8); banned = zalloc(D[h->early] + 1); G.solved = zalloc((h->nSections + 2) * 4); inputDone = zalloc(h->nLevels);
	if (!sfxMade || !banned || !G.solved || !inputDone) { G.h = 0; return 0; }
	sfxKilled = sfxMade + G.so;
	if (!makeKnown()) { G.h = 0; return 0; }
	forgetAll(); fxOnMake = 0; for (int t = 0; t < 2; t++) { const uint32_t *f = D + (t ? h->killSfx : h->makeSfx); for (uint32_t k = *f++; k; k--, f += 4) fxOnMake |= (int)(f[3] >> 31); }
	memcpy(G.meta, D + h->meta, sizeof G.meta); gosubTarget = NONE; restarting = runOnStart = bare = jumps = resumed = 0; nQueue = 0; arenaTop = 0;
	G.textMode = G.titleScreen = 1; G.wantScreen = SCREEN_TITLE;
	return 1;
}

// Save file, all u32: {magic, hash of the game, words in the save, level, nSolved, solved..., flags,
// [checkpoint], [board in play], nLinks, {top, board to go back to}..., [random generator], text, message, status, check}
#define SAVE_MAGIC 0x32565350u
enum { SV_CHECKPOINT = 1, SV_BOARD = 2, SV_USED = 4, SV_RANDOM = 8, SV_WON = 16, SV_AGAIN = 32, SV_MESSAGE = 64 };
#define SNAP_WORDS (10u + M_COUNT)
static uint32_t gameHash(void) { return mix(H->gameId, M_COUNT); } // M_COUNT: snapshots hold the settings
static uint32_t hashWords(const uint32_t *p, size_t n) { uint32_t x = 2166136261u; while (n--) x = mix(x, *p++); return x; }
static uint32_t *putSnap(uint32_t *o, const Snapshot *s) { // the board itself follows
	*o++ = (uint32_t)s->w; *o++ = (uint32_t)s->h; *o++ = (uint32_t)s->level; memcpy(o, s->flick, 16); o += 4; *o++ = (uint32_t)s->camX; *o++ = (uint32_t)s->camY; *o++ = (uint32_t)s->camValid;
	memcpy(o, s->meta, sizeof s->meta); return o + M_COUNT;
}
static uint32_t *putWhole(uint32_t *o, const Snapshot *s) { uint32_t n = (uint32_t)(s->w * s->h) * G.so; o = putSnap(o, s); memcpy(o, s->dat, n * 4); return o + n; }
static const uint32_t *getSnap(const uint32_t *o, const uint32_t *end, Snapshot **out) { // 0 if it is not a board of this game
	static const uint8_t changes[] = { M_NOUNDO, M_NORESTART, M_AGAIN, M_REALTIME, M_REPEAT, M_FLICK, M_ZOOM, M_SMOOTH, M_SMOOTH_BOUND, M_SMOOTH_SPEED, M_SMOOTH_FLICK, M_ALIGN };
	*out = 0; if (end - o < (long)SNAP_WORDS || o[2] >= H->nLevels) return 0;
	const uint32_t *l = D + D[H->levels + o[2]]; if (l[0] || o[0] != l[1] || o[1] != l[2]) return 0;
	uint32_t n = o[0] * o[1] * G.so; if ((size_t)(end - o) < SNAP_WORDS + n) return 0;
	const uint32_t *m = o + 10, *b = m + M_COUNT;
	for (uint32_t i = 0; i < n; i++) { uint32_t w = i % G.so; if (b[i] && (w * 32 + 31 - (uint32_t)__builtin_clz(b[i])) >= H->nObj) return 0; } // no such object
	Snapshot *s = pl_alloc(sizeof(Snapshot) + n * 4); if (!s) return 0;
	s->prev = 0; s->w = (int)o[0]; s->h = (int)o[1]; s->level = (int)o[2]; s->nDiff = NONE; s->bytes = (uint32_t)(sizeof(Snapshot) + n * 4); memcpy(s->dat, b, n * 4);
	for (int k = 0; k < 4; k++) { int top = k & 1 ? s->h : s->w, v = (int)o[3 + k]; s->flick[k] = v < 0 ? 0 : v > top ? top : v; }
	s->camX = (int)o[7]; s->camY = (int)o[8]; s->camValid = o[9] == 1 && o[7] < 65536 && o[8] < 65536;
	// only what a rule can change comes from the save, so that a new version of the game keeps its own settings
	memcpy(s->meta, D + H->meta, sizeof s->meta); for (uint32_t i = 0; i < sizeof changes; i++) { uint32_t k = changes[i], v = m[k]; if (k >= M_FLICK && k <= M_SMOOTH_BOUND && (!(v >> 16) || !(v & 0xffff))) continue; s->meta[k] = v; }
	*out = s; return b + n;
}
static int inPlay(void) { return G.hasBoard && G.cell && (!G.titleScreen || G.titleMode == 3) && !G.winning && !D[D[H->levels + (uint32_t)G.curLevel]]; }
size_t ps_saveSize(void) {
	ps_finish();
	size_t w = 11 + (size_t)G.nSolved; if (G.checkpoint) w += SNAP_WORDS + (size_t)(G.checkpoint->w * G.checkpoint->h) * G.so;
	if (inPlay()) { w += SNAP_WORDS + (size_t)G.n * G.so + 65; for (int i = 0; i < nLinkStack; i++) w += 1 + SNAP_WORDS + (size_t)(linkStack[i].back->w * linkStack[i].back->h) * G.so; }
	return w * 4;
}
size_t ps_save(uint8_t *out) {
	uint32_t *o = (uint32_t *)(void *)out, *p = o; int play = inPlay();
	*p++ = SAVE_MAGIC; *p++ = gameHash(); p++; *p++ = (uint32_t)G.curLevel; *p++ = (uint32_t)G.nSolved; for (int i = 0; i < G.nSolved; i++) *p++ = G.solved[i];
	// The random generator is kept with the board: reopening the game is not a way to roll again.
	*p++ = (G.checkpoint ? SV_CHECKPOINT : 0u) | (play ? SV_BOARD | (H->hasRandom ? SV_RANDOM : 0u) : 0u) | (G.hasUsedCheckpoint ? SV_USED : 0u) | (G.winning ? SV_WON : 0u) | (play && G.againing ? SV_AGAIN : 0u) | (play && G.textMode && !G.titleScreen ? SV_MESSAGE : 0u);
	if (G.checkpoint) p = putWhole(p, G.checkpoint);
	if (play) { Snapshot s; stamp(&s); p = putSnap(p, &s); gatherObjects(p); p += (uint32_t)G.n * G.so; }
	*p++ = play ? (uint32_t)nLinkStack : 0; if (play) for (int i = 0; i < nLinkStack; i++) { *p++ = (uint32_t)linkStack[i].top; p = putWhole(p, linkStack[i].back); }
	if (play && H->hasRandom) { p[64] = 0; memcpy(p, &rc4, sizeof rc4); p += 65; }
	*p++ = H->strBytes; *p++ = G.messageText; *p++ = G.statusText;
	o[2] = (uint32_t)(p - o) + 1; *p = hashWords(o, (size_t)(p - o)); p++;
	return (size_t)(p - o) * 4;
}
static uint32_t savedText(const uint32_t *t, int k) { uint32_t v = t[k]; return t[0] == H->strBytes && v < H->strBytes && v && !G.str[v - 1] ? v : 0; } // 0 if the words are no longer the same
// Returns 0 if the save is unusable, 1 if progress was read, 2 if a board in play was put back too.
int ps_restore(const uint8_t *in, size_t len) {
	const uint32_t *p = (const uint32_t *)(const void *)in, *end;
	if (len < 44 || len % 4 || p[0] != SAVE_MAGIC || p[1] != gameHash() || p[2] != len / 4 || hashWords(p, len / 4 - 1) != p[len / 4 - 1]) return 0;
	end = p + len / 4 - 1;
	if (p[3] >= H->nLevels || p[4] > H->nSections + 1 || (size_t)(end - p) < 6 + (size_t)p[4]) return 0;
	for (uint32_t i = 0; i < p[4]; i++) if (p[5 + i] > H->nSections) return 0;
	G.curLevel = (int)p[3]; G.nSolved = (int)p[4]; p += 5; for (int i = 0; i < G.nSolved; i++) G.solved[i] = *p++;
	uint32_t f = *p++; Snapshot *s = 0; int got = 1, l = G.curLevel;
	if (f & SV_CHECKPOINT) { p = getSnap(p, end, &s); if (!p) return 1; setCheckpoint(s); }
	G.hasUsedCheckpoint = (f & SV_USED) != 0;
	if (f & SV_WON) { bare = 1; ps_nextLevel(); bare = 0; } // closed between winning and the next level
	else if (f & SV_BOARD && (p = getSnap(p, end, &s))) {
		bare = 1; if (G.checkpoint) loadTarget(); else ps_loadLevel(l); bare = 0;
		if (G.cell) restoreLevel(s, 1);
		pl_free(s); G.hasUsedCheckpoint = (f & SV_USED) != 0;
		uint32_t k = p < end ? *p++ : 0; for (; k && nLinkStack < MAX_LINKS && p < end; k--) { p = getSnap(p + 1, end, &s); if (!p) break; linkStack[nLinkStack].back = s; linkStack[nLinkStack++].top = -1; } // no history to undo into
		if (p && f & SV_RANDOM && end - p >= 65) { memcpy(&rc4, p, sizeof rc4); p += 65; }
		if (p && end - p >= 3) { G.statusText = savedText(p, 2); if (f & SV_MESSAGE) G.messageText = savedText(p, 1); }
		if (G.cell) { G.textMode = G.messageText != 0; G.titleScreen = G.wantScreen = 0; G.againing = (f & SV_AGAIN) != 0; resumed = 1; return 2; }
	}
	G.titleScreen = G.textMode = 1; G.wantScreen = SCREEN_TITLE; return got;
}
