// See engine.h. Function names in comments are the engine.js originals.
#include "engine.h"
#include <string.h>

Game G;
#define D G.d
#define H G.h
#define LOOP_LIMIT 200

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
static Snapshot *undoTop; static uint32_t undoBytes;
#define UNDO_BUDGET (3u << 20)

// per-board tables
static uint32_t *board, *cnt; static uint32_t bw;  // one bit per cell, for every object and movement bit
static uint32_t *rigidGI, *rigidMA;
static uint16_t *xOf, *yOf;
static int *movers; static int nMovers;
static uint32_t *cand; static uint16_t *playersAtStart;
static uint8_t *banned;
static uint8_t *newMoved; static int anyNew;       // this turn's slides, shown only if the turn is finished
static Fx fxA[MAX_FX], fxB[MAX_FX], *newFx = fxB; static int nNewFx, fxOnMake, dryTurn;

typedef struct { uint16_t i, k1, k2; } Match;
static Match *arena; static uint32_t arenaCap, arenaTop;

// ---------------------------------------------------------------- random numbers (rng.js)
static struct { uint8_t s[256], i, j; } rc4;
static void rngSeed(const char *seed) {
	int n = (int)strlen(seed), j = 0;
	for (int i = 0; i < 256; i++) rc4.s[i] = (uint8_t)i;
	rc4.i = rc4.j = 0;
	if (!n) return;
	for (int i = 0; i < 256; i++) { j = (j + rc4.s[i] + (uint8_t)seed[i % n]) & 255; uint8_t t = rc4.s[i]; rc4.s[i] = rc4.s[j]; rc4.s[j] = t; }
}
static uint8_t rngByte(void) {
	rc4.i++; rc4.j = (uint8_t)(rc4.j + rc4.s[rc4.i]);
	uint8_t t = rc4.s[rc4.i]; rc4.s[rc4.i] = rc4.s[rc4.j]; rc4.s[rc4.j] = t;
	return rc4.s[(uint8_t)(rc4.s[rc4.i] + rc4.s[rc4.j])];
}
static uint32_t rngBelow(uint32_t n) { // floor(uniform() * n), in doubles as the original
	double o = 0; for (int i = 0; i < 7; i++) { o *= 256.0; o += rngByte(); }
	return (uint32_t)(o / 72057594037927935.0 * (double)n);
}

// ---------------------------------------------------------------- cells
static inline void setWord(uint32_t i, uint32_t w, uint32_t v) {
	uint32_t *c = &G.cell[i * G.s + w], x = *c ^ v; *c = v;
	uint32_t bit = 1u << (i & 31), wi = i >> 5;
	while (x) { uint32_t b = (uint32_t)__builtin_ctz(x); x &= x - 1; uint32_t id = w * 32 + b; board[id * bw + wi] ^= bit; if (v >> b & 1) cnt[id]++; else cnt[id]--; }
}
static void rebuildBoards(void) {
	uint32_t ids = G.s * 32;
	memset(board, 0, (size_t)ids * bw * 4); memset(cnt, 0, (size_t)ids * 4);
	for (uint32_t i = 0; i < (uint32_t)G.n; i++) for (uint32_t w = 0; w < G.s; w++) {
		uint32_t x = G.cell[i * G.s + w];
		while (x) { uint32_t b = (uint32_t)__builtin_ctz(x); x &= x - 1; board[(w * 32 + b) * bw + (i >> 5)] |= 1u << (i & 31); cnt[w * 32 + b]++; }
	}
}
static inline uint32_t movOf(uint32_t i, uint32_t layer) { return G.cell[i * G.s + G.so + (layer >> 2)] >> ((layer & 3) * 8) & 255u; }

static void freeBoard(void) {
	void *p[] = { G.cell, board, cnt, rigidGI, rigidMA, xOf, yOf, movers, cand, playersAtStart, G.moved, newMoved };
	for (unsigned i = 0; i < sizeof p / sizeof *p; i++) if (p[i]) pl_free(p[i]);
	G.cell = 0; board = cnt = rigidGI = rigidMA = 0; xOf = yOf = 0; movers = 0; cand = 0; playersAtStart = 0; G.moved = newMoved = 0; G.anyMoved = anyNew = 0; G.nFx = 0;
}
static int makeBoard(int w, int h) { // RebuildLevelArrays. 0 if there is no memory for it: then there is no board at all
	if (G.cell && G.w == w && G.hgt == h) return 1;
	freeBoard();
	G.w = w; G.hgt = h; G.n = w * h; bw = (uint32_t)(G.n + 31) >> 5;
	size_t n = (size_t)G.n;
	G.cell = zalloc(n * G.s * 4); board = zalloc((size_t)G.s * 32 * bw * 4); cnt = zalloc((size_t)G.s * 32 * 4);
	if (H->nRigid) { rigidGI = zalloc(n * G.sm * 4); rigidMA = zalloc(n * G.sm * 4); }
	xOf = zalloc(n * 2); yOf = zalloc(n * 2);
	movers = zalloc(n * sizeof(int)); cand = zalloc(bw * 4); playersAtStart = zalloc(n * 2); G.moved = zalloc(n * H->nLayers); newMoved = zalloc(n * H->nLayers);
	if (!G.cell || !board || !cnt || (H->nRigid && (!rigidGI || !rigidMA)) || !xOf || !yOf || !movers || !cand || !playersAtStart || !G.moved || !newMoved) { freeBoard(); G.w = G.hgt = G.n = 0; G.hasBoard = 0; G.anyMoved = 0; return 0; }
	for (int i = 0; i < G.n; i++) { xOf[i] = (uint16_t)(i / h); yOf[i] = (uint16_t)(i % h); }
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
int ps_player(void) { for (int i = 0; i < G.n; i++) if (hasPlayer((uint32_t)i)) return i; return -1; }

// ---------------------------------------------------------------- matching
static inline int cellMatches(uint32_t p, uint32_t i) { // CellPattern.matches
	const uint32_t *q = D + p, *c = G.cell + i * G.s; uint32_t n = q[0] & 255, a = q[0] >> 8; q += 2;
	for (; n; n--, q += 3) if ((c[q[0]] & q[1]) != q[2]) return 0;
	for (; a; a--) { uint32_t k = *q++, hit = 0; for (; k; k--, q += 2) hit |= c[q[0]] & q[1]; if (!hit) return 0; }
	return 1;
}
static int growArena(void) {
	uint32_t cap = arenaCap ? arenaCap * 2 : 4096; Match *m = pl_alloc(cap * sizeof(Match)); if (!m) return 0;
	if (arena) { memcpy(m, arena, arenaTop * sizeof(Match)); pl_free(arena); }
	arena = m; arenaCap = cap; return 1;
}
static inline void pushMatch(uint32_t i, uint32_t k1, uint32_t k2) { if (arenaTop >= arenaCap && !growArena()) return; Match m = { (uint16_t)i, (uint16_t)k1, (uint16_t)k2 }; arena[arenaTop++] = m; }

static int firstPlayer; // playerPositions[0] as of the start of applyRules

static int filterFails(const uint32_t *f) {
	uint32_t n = *f++;
	for (; n; n--) { uint32_t k = f[1], sum = 0; for (uint32_t j = 0; j < k; j++) sum += cnt[f[2 + j]]; if (!sum) return 1; f += 2 + k; }
	return 0;
}
// matchCellRow / matchCellRowWildCard. Appends matches in the engine's order.
static uint32_t matchRow(const uint32_t *row, uint32_t dir, int global) {
	uint32_t start = arenaTop, cells = row[0] & 255, gaps = row[0] >> 8 & 255, g1 = row[0] >> 16 & 255, g2 = row[0] >> 24;
	const uint32_t *pat = row + 2; int h = G.hgt, w = G.w, len = (int)cells;
	int x0 = 0, x1 = w, y0 = 0, y1 = h, d = dir == 1 ? -1 : dir == 2 ? 1 : dir == 4 ? -h : h;
	if (G.meta[M_LOCAL_RADIUS] != NONE && !global && !gaps) {
		if (firstPlayer < 0) return 0;
		int r = (int)G.meta[M_LOCAL_RADIUS], px = firstPlayer / h, py = firstPlayer % h;
		x0 = px - r > 0 ? px - r : 0; x1 = px + r + 1 < w ? px + r + 1 : w; y0 = py - r > 0 ? py - r : 0; y1 = py + r + 1 < h ? py + r + 1 : h;
	}
	if (dir == 1) y0 += len - 1; else if (dir == 2) y1 -= len - 1; else if (dir == 4) x0 += len - 1; else x1 -= len - 1;
	if (x0 >= x1 || y0 >= y1) return 0;

	// Narrow to candidate cells: AND together the boards of everything that must be there.
	const uint32_t *f = D + row[1]; uint32_t nf = *f++; int have = 0;
	uint32_t *c = cand;
	for (; nf; nf--) {
		uint32_t off = f[0], k = f[1]; const uint32_t *ids = f + 2; f += 2 + k;
		if (off == NONE) continue;
		int sh = (int)off * d; uint32_t any = 0;
		int ws = (sh < 0 ? -sh : sh) >> 5, bs = (sh < 0 ? -sh : sh) & 31;
		for (int z = 0; z < (int)bw; z++) {
			uint32_t v = 0;
			if (have && !c[z]) continue;
			int lo = sh >= 0 ? z + ws : z - ws, hi = sh >= 0 ? lo + 1 : lo - 1;
			for (uint32_t j = 0; j < k; j++) {
				const uint32_t *b = board + ids[j] * bw;
				uint32_t a0 = lo >= 0 && lo < (int)bw ? b[lo] : 0;
				if (!bs) v |= a0;
				else { uint32_t a1 = hi >= 0 && hi < (int)bw ? b[hi] : 0; v |= sh >= 0 ? a0 >> bs | a1 << (32 - bs) : a0 << bs | a1 >> (32 - bs); }
			}
			c[z] = have ? c[z] & v : v; any |= c[z];
		}
		have = 1; if (!any) return 0;
	}
	if (!have) { memset(c, 255, bw * 4); if (G.n & 31) c[bw - 1] = (1u << (G.n & 31)) - 1; }

	int horizontal = dir > 2, sorted = 1; uint32_t lastKey = 0;
	for (uint32_t z = 0; z < bw; z++) for (uint32_t m = c[z]; m; m &= m - 1) {
		uint32_t i = z * 32 + (uint32_t)__builtin_ctz(m); int x = xOf[i], y = yOf[i];
		if (x < x0 || x >= x1 || y < y0 || y >= y1) continue;
		uint32_t before = arenaTop;
		if (!gaps) {
			uint32_t j = 0; for (; j < cells; j++) if (!cellMatches(pat[j], (uint32_t)((int)i + (int)j * d))) break;
			if (j == cells) pushMatch(i, 0, 0);
		} else {
			uint32_t j = 0; for (; j < g1; j++) if (!cellMatches(pat[j], (uint32_t)((int)i + (int)j * d))) break;
			if (j < g1) continue;
			int kmax = dir == 4 ? x - len + 2 : dir == 8 ? w - (x + len) + 1 : dir == 2 ? h - (y + len) + 1 : y - len + 2;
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
		if (arenaTop != before) { if ((uint32_t)y < lastKey) sorted = 0; lastKey = (uint32_t)y; }
	}
	uint32_t n = arenaTop - start;
	// Boards run down columns; the engine scans horizontal rules along rows.
	if (horizontal && n > 1 && !sorted) {
		while (arenaTop + n > arenaCap) if (!growArena()) return n;
		Match *a = arena + start, *t = a + n; uint32_t at = 0;
		memcpy(t, a, n * sizeof(Match));
		for (int y = y0; y < y1 && at < n; y++) for (uint32_t j = 0; j < n; j++) if (yOf[t[j].i] == y) a[at++] = t[j];
	}
	return n;
}
#define MAX_ROWS 15
typedef struct { uint32_t n, start[MAX_ROWS], count[MAX_ROWS]; } Matches;

static int findMatches(const uint32_t *r, Matches *m) { // Rule.findMatches
	uint32_t rows = r[0] >> 24, dir = r[0] & 255; int global = r[0] >> 8 & RULE_GLOBAL;
	G.rulesTried++;
	for (uint32_t i = 0; i < rows; i++) if (filterFails(D + D[r[3 + i] + 1])) return 0;
	m->n = rows;
	for (uint32_t i = 0; i < rows; i++) { m->start[i] = arenaTop; if (!(m->count[i] = matchRow(D + r[3 + i], dir, global))) return 0; }
	G.rulesMatched++;
	return 1;
}

// ---------------------------------------------------------------- replacing
static uint32_t *sfxMade, *sfxKilled;

static int replaceCell(uint32_t q, uint32_t i, uint32_t rigid) { // CellPattern.replace
	if (!q) return 0;
	const uint32_t *p = D + q; uint32_t nw = p[0], ne = p[1], nd = p[2], lm = p[3]; const uint32_t *t = p + 4, *ents = t + nw * 3, *dirs = ents + ne;
	uint32_t *c = G.cell + i * G.s; int changed = 0;
	#define APPLY(w, v) do { uint32_t W = (w), V = (v), O = c[W]; if (V != O) { changed = 1; if (W < G.so) { sfxMade[W] |= V & ~O; sfxKilled[W] |= O & ~V; if (fxOnMake) noteMade((int)i, W, V & ~O, O & ~V); } setWord(i, W, V); } } while (0)
	if (!ne && !nd) for (; nw; nw--, t += 3) APPLY(t[0], (c[t[0]] & ~t[1]) | t[2]);
	else {
		uint32_t clr[64], set[64]; memset(clr, 0, G.s * 4); memset(set, 0, G.s * 4);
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
static int stillMatches(const uint32_t *row, Match m, int d) {
	uint32_t cells = row[0] & 255, gaps = row[0] >> 8 & 255, g1 = gaps ? row[0] >> 16 & 255 : 255, g2 = gaps > 1 ? row[0] >> 24 : 255;
	for (uint32_t j = 0; j < cells; j++) if (!cellMatches(row[2 + j], (uint32_t)(m.i + d * (int)(j + (j >= g1 ? m.k1 : 0) + (j >= g2 ? m.k2 : 0))))) return 0;
	return 1;
}
static int applyAt(const uint32_t *r, const Match *t, int check) { // Rule.applyAt
	uint32_t rows = r[0] >> 24, dir = r[0] & 255, rigid = r[0] >> 16 & 255; int d = dir == 1 ? -1 : dir == 2 ? 1 : dir == 4 ? -G.hgt : G.hgt, res = 0;
	if (check) for (uint32_t i = 0; i < rows; i++) if (!stillMatches(D + r[3 + i], t[i], d)) return 0;
	for (uint32_t i = 0; i < rows; i++) {
		const uint32_t *row = D + r[3 + i]; uint32_t cells = row[0] & 255, gaps = row[0] >> 8 & 255, g1 = gaps ? row[0] >> 16 & 255 : 255, g2 = gaps > 1 ? row[0] >> 24 : 255;
		for (uint32_t j = 0; j < cells; j++) res |= replaceCell(D[row[2 + j] + 1], (uint32_t)(t[i].i + d * (int)(j + (j >= g1 ? t[i].k1 : 0) + (j >= g2 ? t[i].k2 : 0))), rigid);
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
static int tryApply(const uint32_t *r) { // Rule.tryApply
	uint32_t mark = arenaTop; Matches m; int res = 0;
	if (!findMatches(r, &m)) { arenaTop = mark; return 0; }
	if (r[0] >> 8 & RULE_REPLACES) {
		uint32_t at[MAX_ROWS] = { 0 }; Match t[MAX_ROWS]; int check = 0;
		for (;;) { // the first row varies fastest, as generateTuples orders them
			for (uint32_t i = 0; i < m.n; i++) t[i] = arena[m.start[i] + at[i]];
			res |= applyAt(r, t, check); check = 1;
			uint32_t i = 0; while (i < m.n && ++at[i] == m.count[i]) at[i++] = 0;
			if (i == m.n) break;
		}
	}
	arenaTop = mark; queueCommands(r);
	return res;
}
static int applyRandomGroup(const uint32_t *rules, uint32_t n) { // applyRandomRuleGroup
	uint32_t total = 0, mark = arenaTop; Matches m;
	for (uint32_t i = 0; i < n; i++) { arenaTop = mark; if (findMatches(D + rules[i], &m)) { uint32_t p = 1; for (uint32_t k = 0; k < m.n; k++) p *= m.count[k]; total += p; } }
	arenaTop = mark;
	if (!total) return 0;
	uint32_t pick = rngBelow(total);
	for (uint32_t i = 0; i < n; i++) {
		arenaTop = mark; if (!findMatches(D + rules[i], &m)) continue;
		uint32_t p = 1; for (uint32_t k = 0; k < m.n; k++) p *= m.count[k];
		if (pick >= p) { pick -= p; continue; }
		Match t[MAX_ROWS]; for (uint32_t k = 0; k < m.n; k++) { t[k] = arena[m.start[k] + pick % m.count[k]]; pick /= m.count[k]; }
		int res = applyAt(D + rules[i], t, 0); arenaTop = mark; queueCommands(D + rules[i]); return res;
	}
	return 0;
}
static int applyGroup(const uint32_t *g) { // applyRuleGroup
	uint32_t n = g[1]; const uint32_t *rules = D + g[2];
	if (g[0]) return applyRandomGroup(rules, n);
	int any = 0, going = 1, loops = 0; int32_t quiet = -1;
	while (going) {
		if (++loops > LOOP_LIMIT) { G.runaway = 1; break; }
		going = 0;
		for (uint32_t i = 0; i < n; i++) {
			const uint32_t *r = D + rules[i];
			if (tryApply(r)) { if (!(r[0] >> 8 & RULE_ONCE)) going = 1; quiet = 0; } else quiet++;
			if (quiet == (int32_t)n) break;
		}
		if (going) any = 1;
	}
	return any;
}
static void applyRules(uint32_t set, const uint8_t *ban) { // applyRules
	const uint32_t *s = D + set, *groups = D + s[1], *loop = D + s[2], *ends = D + s[3]; uint32_t n = s[0];
	uint32_t stack[64]; int top = 0, prop = 0, loops = 0; uint32_t g = 0, end = ends[0];
	firstPlayer = ps_player();
	while (g < end) {
		if (!(ban && ban[g])) prop |= applyGroup(groups + g * 3);
		if (prop && loop[g] != NONE) { g = loop[g]; prop = 0; if (++loops > LOOP_LIMIT) { G.runaway = 1; break; } }
		else if (gosubTarget != NONE) {
			if (top == 64) { G.runaway = 1; gosubTarget = NONE; break; }
			stack[top++] = g; g = gosubTarget; end = ends[g <= n ? g : n]; gosubTarget = NONE;
		} else {
			g++;
			if (g == end && prop && loop[g] != NONE) { g = loop[g]; prop = 0; if (++loops > LOOP_LIMIT) { G.runaway = 1; break; } }
			while (g == end && top > 0) { g = stack[--top]; end = ends[g]; g++; }
		}
	}
}

// ---------------------------------------------------------------- movement
#define MAX_SEEDS 64
static uint32_t seedsMove[MAX_SEEDS], seedsCant[MAX_SEEDS]; static int nMove, nCant;
static void addSeed(uint32_t *l, int *n, uint32_t s) {
	 for (int i = 0; i < *n; i++) if (l[i] == s) return; if (*n < MAX_SEEDS) l[(*n)++] = s; }

static int resolveMovements(uint8_t *ban, int dry) { // resolveMovements
	uint32_t so = G.so, sm = G.sm, NL = H->nLayers; int moved = 1, undo = 0;
	nMovers = 0;
	for (int i = 0; i < G.n; i++) { const uint32_t *m = G.cell + (uint32_t)i * G.s + so; for (uint32_t w = 0; w < sm; w++) if (m[w]) { movers[nMovers++] = i; break; } }
	while (moved) {
		moved = 0;
		for (int q = 0; q < nMovers; q++) {
			uint32_t i = (uint32_t)movers[q]; uint32_t *c = G.cell + i * G.s, mm[32]; int any = 0, reads = 0;
			for (uint32_t w = 0; w < sm; w++) { mm[w] = c[so + w]; any |= mm[w] != 0; }
			if (!any) continue;
			for (uint32_t l = 0; l < NL; l++) {
				uint32_t dir = mm[l >> 2] >> ((l & 3) * 8) & 255; if (!dir) continue;
				int dx = dir == 4 ? -1 : dir == 8 ? 1 : 0, dy = dir == 1 ? -1 : dir == 2 ? 1 : 0, x = xOf[i] + dx, y = yOf[i] + dy;
				if (x < 0 || y < 0 || x >= G.w || y >= G.hgt) continue;
				uint32_t t = (uint32_t)((int)i + dy + dx * G.hgt); uint32_t *tc = G.cell + t * G.s; const uint32_t *lm = D + H->layerMasks + l * so;
				if (dir < 16) { uint32_t hit = 0; for (uint32_t w = 0; w < so; w++) hit |= tc[w] & lm[w]; if (hit) continue; }
				const uint32_t *fx = D + D[H->moveSfx + l]; uint32_t nfx = *fx++;
				for (; nfx; nfx--, fx += 4) if (c[fx[0] >> 5] >> (fx[0] & 31) & 1) {
					// The engine re-reads the cell's movements here through a pool of three
					// buffers, so the third read lands on the one this loop is working from.
					if (++reads == 3) { reads = 0; for (uint32_t w = 0; w < sm; w++) mm[w] = c[so + w]; }
					if (movOf(i, l) & fx[2]) { if (fx[3] >> 31) addFx((int)t, fx[0], fx[3], FX_MOVE, dir); else addSeed(seedsMove, &nMove, fx[3]); }
				}
				if (t != i) for (uint32_t w = 0; w < so; w++) { uint32_t e = c[w] & lm[w]; if (e) { setWord(i, w, c[w] & ~lm[w]); setWord(t, w, tc[w] | e); } }
				if (!dry && newMoved) { newMoved[t * NL + l] = (uint8_t)dir; anyNew = 1; }
				mm[l >> 2] &= ~(dir << ((l & 3) * 8)); moved = 1;
			}
			for (uint32_t w = 0; w < sm; w++) if (mm[w] != c[so + w]) setWord(i, so + w, mm[w]);
		}
	}
	const uint32_t *cant = D + H->cantSfx; uint32_t nc = *cant++;
	for (int q = 0; q < nMovers; q++) {
		uint32_t i = (uint32_t)movers[q]; uint32_t *c = G.cell + i * G.s, mm[32]; int any = 0;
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

static void clearUndo(void) { while (undoTop) { Snapshot *p = undoTop->prev; pl_free(undoTop); undoTop = p; } undoBytes = 0; G.undoCount = 0; }
static void trimUndo(void) { // drop the oldest half when the history outgrows its budget
	int keep = G.undoCount / 2; Snapshot *s = undoTop; for (int i = 1; i < keep && s; i++) s = s->prev;
	if (!s) return;
	Snapshot *o = s->prev; s->prev = 0; while (o) { Snapshot *p = o->prev; undoBytes -= o->bytes; G.undoCount--; pl_free(o); o = p; }
}
static void addUndo(Snapshot *s) { // addUndoState. Only the newest is kept whole; older ones are differences from the next.
	if (!s) return;
	Snapshot *o = undoTop; uint32_t n = (uint32_t)(s->w * s->h) * G.so;
	if (o && o->nDiff == NONE && o->w == s->w && o->h == s->h) {
		uint32_t k = 0; for (uint32_t i = 0; i < n; i++) k += o->dat[i] != s->dat[i];
		if (k * 2 < n) {
			Snapshot *c = pl_alloc(sizeof(Snapshot) + k * 8);
			if (c) { memcpy(c, o, sizeof(Snapshot)); c->nDiff = k; c->bytes = (uint32_t)(sizeof(Snapshot) + k * 8); k = 0;
				for (uint32_t i = 0; i < n; i++) if (o->dat[i] != s->dat[i]) { c->dat[k++] = i; c->dat[k++] = o->dat[i]; }
				undoBytes += c->bytes - o->bytes; pl_free(o); undoTop = c; }
		}
	}
	s->prev = undoTop; undoTop = s; undoBytes += s->bytes; G.undoCount++;
	if (undoBytes > UNDO_BUDGET) trimUndo();
}
static void popUndo(void) {
	Snapshot *s = undoTop, *o = s->prev; uint32_t gone = s->bytes;
	if (o && o->nDiff != NONE) { // make the next one whole again, in the place of this one so that it cannot fail
		gone = o->bytes; for (uint32_t i = 0; i < o->nDiff; i++) s->dat[o->dat[i * 2]] = o->dat[i * 2 + 1];
		uint32_t whole = s->bytes; memcpy(s, o, sizeof(Snapshot)); s->nDiff = NONE; s->bytes = whole; Snapshot *t = o; o = s; s = t;
	}
	undoBytes -= gone; pl_free(s); undoTop = o; G.undoCount--;
}
static void clearMoved(void) { if (G.anyMoved && G.moved) memset(G.moved, 0, (size_t)G.n * H->nLayers); G.anyMoved = 0; G.nFx = 0; }
static void clearNew(void) { if (anyNew && newMoved) memset(newMoved, 0, (size_t)G.n * H->nLayers); anyNew = 0; nNewFx = 0; }
static void showMoved(void) { // the turn is finished: its slides replace the last ones
	uint8_t *m = G.moved; int a = G.anyMoved; Fx *f = G.fx; G.moved = newMoved; G.anyMoved = anyNew; newMoved = m; anyNew = a; G.fx = newFx; G.nFx = nNewFx; newFx = f; nNewFx = 0; G.turns++;
}

static void restoreLevel(const Snapshot *s, int resetTween) { // restoreLevel
	if (resetTween) clearMoved();
	if (s->level >= 0) G.curLevel = s->level;
	if (!makeBoard(s->w, s->h)) { G.oom = 1; ps_toTitle(); return; }
	memcpy(G.flick, s->flick, sizeof G.flick);
	const uint32_t *p = s->dat; uint32_t *c = G.cell;
	for (int i = 0; i < G.n; i++, c += G.s) { for (uint32_t w = 0; w < G.so; w++) c[w] = *p++; for (uint32_t w = G.so; w < G.s; w++) c[w] = 0; }
	if (rigidMA) { memset(rigidMA, 0, (size_t)G.n * G.sm * 4); memset(rigidGI, 0, (size_t)G.n * G.sm * 4); }
	rebuildBoards();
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
void ps_undo(void) { doUndo(0, 1, 1, 0); }

static int restarting;
static void loadData(int index);
static int procInput(int dir, int dontWin, int dry);
static void doRestart(int force) { // DoRestart
	if (restarting || !G.cell) return;
	if (!force && G.meta[M_NORESTART] != NONE) return;
	if (G.againing) doUndo(force, 1, 1, 0);
	restarting = 1;
	if (!force) addUndo(backupLevel());
	if (!G.restartTarget) { loadData(G.curLevel); restarting = 0; return; } // there was no memory to keep one
	restoreLevel(G.restartTarget, 1); initCamera(); simple(E_RESTART);
	if (G.meta[M_RUN_ON_START] != NONE) procInput(-1, 1, 0);
	nQueue = 0; restarting = 0;
}
void ps_restart(void) { doRestart(0); }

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
	else if (H->nWins) {
		const uint32_t *p = D + H->wins; won = 1;
		for (uint32_t k = 0; k < H->nWins && won; k++, p += 2 + 2 * G.so) {
			const uint32_t *a = p + 2, *b = a + G.so; int some = 0; const uint32_t *c = G.cell;
			for (int i = 0; i < G.n; i++, c += G.s) if (holds(c, a, p[1] & 1) && (p[0] == 2 ? !holds(c, b, p[1] >> 1 & 1) : holds(c, b, p[1] >> 1 & 1))) { some = 1; break; }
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
	const uint32_t *p = l + 6; uint32_t *c = G.cell;
	for (int i = 0; i < G.n; i++, c += G.s) { for (uint32_t w = 0; w < G.so; w++) c[w] = *p++; for (uint32_t w = G.so; w < G.s; w++) c[w] = 0; }
	rebuildBoards(); nQueue = 0;
	resetFlick(G.meta[M_FLICK] != NONE ? G.meta[M_FLICK] : G.meta[M_ZOOM] != NONE ? G.meta[M_ZOOM] : G.meta[M_SMOOTH]);
	initCamera();
	if (G.meta[M_ALLOW_UNDO_LEVEL] == NONE) clearUndo();
	setRestartTarget(backupLevel());
	if (G.meta[M_RUN_ON_START] != NONE && !bare) { runOnStart = 1; procInput(-1, 1, 0); runOnStart = 0; }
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
static int clickCell; static uint32_t clickObj;
static void dropObject(void) { uint32_t w = clickObj >> 5, i = (uint32_t)clickCell; setWord(i, w, G.cell[i * G.s + w] | 1u << (clickObj & 31)); }
static int procInput(int dir, int dontWin, int dry) { // procInp. 5: drop a mouse object, 6 and 7: left and right click
	uint32_t so = G.so, s = G.s; int nStart = 0;
	if (!G.cell) return 0;
	// All the memory a turn cannot do without is asked for before anything
	// changes: with none left, not even without the undo history, nothing happens.
	Snapshot *bak = backupLevel(); uint32_t *moves = 0;
	if (H->nRigid && bak) { moves = pl_alloc((size_t)G.n * G.sm * 4); if (!moves) { pl_free(bak); bak = 0; } }
	if (!bak) { if (dry || !undoTop) return 0; clearUndo(); return procInput(dir, dontWin, dry); }
	if (!dry) clearNew();
	G.againing = 0; int wasDry = dryTurn; dryTurn = dry;
	const uint32_t *before = bak->dat;
	for (int i = 0; i < G.n; i++) if (hasPlayer((uint32_t)i)) playersAtStart[nStart++] = (uint16_t)i;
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
	if (H->nRigid) { memset(banned, 0, D[H->early] + 1); for (int i = 0; i < G.n; i++) memcpy(moves + (uint32_t)i * G.sm, G.cell + (uint32_t)i * s + so, G.sm * 4); }
	do {
		again = 0; tries++;
		applyRules(H->early, H->nRigid ? banned : 0);
		if (resolveMovements(banned, dry)) {
			again = 1; const uint32_t *p = before, *m = moves; uint32_t *c = G.cell;
			for (int i = 0; i < G.n; i++, c += s) { memcpy(c, p, so * 4); p += so; memcpy(c + so, m, G.sm * 4); m += G.sm; }
			rebuildBoards(); if (dir == 5) dropObject(); nQueue = 0; memset(sfxMade, 0, so * 4); memset(sfxKilled, 0, so * 4);
			if (!dry) clearNew();
		} else applyRules(H->late, 0);
	} while (tries < 250 && again);
	if (moves) pl_free(moves);
	int ret;
	#define DONE(v) do { ret = (v); goto out; } while (0)
	if (tries >= 250) { applyRules(H->late, 0); addUndo(bak); bak = 0; doUndo(1, 0, 1, 0); DONE(0); }
	if (queued(C_UNDO)) { G.messageText = 0; doUndo(1, 0, 1, 1); DONE(1); }
	for (int i = 0; i < nQueue; i++) if (queue[i].type == C_GOTO) { ps_gotoLevel((int)queue[i].arg); DONE(1); }
	if (queued(C_LINK)) { gotoLink(); DONE(1); }
	if (nStart && G.meta[M_REQUIRE_MOVE] != NONE && dir >= 0) {
		int some = 0; for (int i = 0; i < nStart && !some; i++) if (!hasPlayer(playersAtStart[i])) some = 1;
		if (!some) { addUndo(bak); bak = 0; doUndo(1, 0, 0, 0); DONE(0); }
	}
	if (queued(C_CANCEL)) {
		if (!dry) outputCommands();
		int left = nQueue > 1; addUndo(bak); bak = 0; uint32_t msg = G.textMode ? G.messageText : 0; doUndo(1, 0, 0, 0); if (G.textMode) G.messageText = msg; simple(E_CANCEL); DONE(left);
	}
	int restarted = queued(C_RESTART);
	if (restarted) { if (!dry) outputCommands(); Snapshot *c = pl_alloc(bak->bytes); if (c) memcpy(c, bak, bak->bytes); addUndo(bak); bak = c; if (!dry) doRestart(1); if (!c || !G.cell) DONE(1); before = c->dat; }
	if (queued(C_QUIT)) { if (G.meta[M_PAUSE] != NONE) { G.titleMode = 3; G.titleScreen = 1; G.textMode = 1; if (G.againing) doUndo(1, 0, 1, 0); G.againing = 0; G.wantScreen = SCREEN_PAUSE; } else ps_toSelect(); G.messageText = 0; DONE(1); }
	int save = !(!G.winning && queued(C_NOSAVE)), modified = 0;
	{ const uint32_t *p = before, *c = G.cell; for (int i = 0; i < G.n && !modified; i++, c += s) for (uint32_t w = 0; w < so; w++) if (c[w] != *p++) { modified = 1; break; } }
	if (modified) {
		if (dry) { addUndo(bak); bak = 0; doUndo(1, 0, 0, 0); DONE(1); }
		if (dir != -1 && save) { addUndo(bak); bak = 0; }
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
		if (queued(C_AGAIN) && modified) {
			uint32_t msg = G.messageText; if (procInput(-1, 1, 1)) G.againing = 1; G.messageText = msg;
		}
	}
	nQueue = 0; ret = 1; showMoved();
out:
	dryTurn = wasDry;
	if (bak) pl_free(bak);
	if (G.winning) G.againing = 0;
	return ret;
}
int ps_input(int dir) { return procInput(dir, 0, 0); }
void ps_click(int cell, uint32_t obj) { if (cell < 0 || cell >= G.n) return; clickCell = cell; clickObj = obj; if (obj < H->nObj) procInput(5, 0, 0); else if (obj == CLICK_LEFT || obj == CLICK_RIGHT) procInput(obj == CLICK_LEFT ? 6 : 7, 0, 0); }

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
	fxOnMake = 0; for (int t = 0; t < 2; t++) { const uint32_t *f = D + (t ? h->killSfx : h->makeSfx); for (uint32_t k = *f++; k; k--, f += 4) fxOnMake |= (int)(f[3] >> 31); }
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
