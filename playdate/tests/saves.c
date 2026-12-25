// Saves at random points of a trace, reopens the game as if the device had been
// switched off, and compares what comes back and what follows with a run that
// was never interrupted. Then does its best to break the loader.
//   saves game.psd trace patched.psd other.psd seed points
#include "../runtime/engine.c"
#include "steps.h"
#include <unistd.h>
#include <sys/wait.h>
#define AHEAD 60
static const uint8_t *game, *patched, *other; static size_t gameLen, patchedLen, otherLen;
static uint32_t *trace, nSteps, rs;
static int fail(const char *what, uint32_t at) { printf("FAIL %s, saved after step %u, level %d\n", what, at, G.curLevel); fflush(stdout); return 1; }
#define CHECK(c, what) do { if (!(c)) return fail(what, at); } while (0)

typedef struct { int level, nSolved, used, text, again, cam[3], flick[4], links; uint32_t msg, status, solved[4096], meta[M_COUNT]; Snapshot *cp, *back; uint32_t *cells, *startOver; int n; } State;
static Snapshot *copy(const Snapshot *s) { if (!s) return 0; Snapshot *c = malloc(s->bytes); memcpy(c, s, s->bytes); return c; }
static void look(State *s) {
	memset(s, 0, sizeof *s); s->level = G.curLevel; s->nSolved = G.nSolved; memcpy(s->solved, G.solved, (size_t)G.nSolved * 4); s->used = G.hasUsedCheckpoint; s->text = G.textMode; s->again = G.againing; s->msg = G.messageText; s->status = G.statusText;
	if (G.camValid) { s->cam[0] = G.camX; s->cam[1] = G.camY; s->cam[2] = 1; }
	memcpy(s->flick, G.flick, sizeof G.flick); memcpy(s->meta, G.meta, sizeof G.meta); s->links = nLinkStack; if (nLinkStack) s->back = copy(linkStack[nLinkStack - 1].back);
	s->cp = copy(G.checkpoint); s->n = G.n * (int)G.s; s->cells = malloc((size_t)s->n * 4 + 4); if (s->n) memcpy(s->cells, G.cell, (size_t)s->n * 4);
}
static int sameSnap(const Snapshot *a, const Snapshot *b) { return !a == !b && (!a || (a->w == b->w && a->h == b->h && a->level == b->level && !memcmp(a->dat, b->dat, (size_t)(a->w * a->h) * G.so * 4))); }
static void ahead(uint32_t at, uint32_t *out) { // the moves that follow; "close message" and "next level" only when there is one
	for (uint32_t i = 0; i < AHEAD; i++) {
		uint32_t op = at + 1 + i < nSteps ? trace[(at + 1 + i) * 3] & 0xffff : i % 5; if (G.winning) op = 9; else if (op == 9) op = 0; else if (op == 8 && !G.textMode) op = 1; else if (G.textMode && !G.titleScreen) op = 8;
		if (G.titleScreen) op = 16; // out of the game: go back in at the first level
		snd = 7; step(op); out[i * 2] = hash(); out[i * 2 + 1] = snd;
	}
}
static uint32_t *aligned(const uint8_t *b, size_t n) { uint32_t *p = malloc(n + 4); memcpy(p, b, n); return p; }
static int refused(const uint8_t *b, size_t n, uint32_t at, const char *what) {
	uint32_t *p = aligned(b, n); CHECK(ps_open(game, gameLen), "reopening"); int r = ps_restore((uint8_t *)p, n); free(p);
	CHECK(!r && !G.curLevel && !G.nSolved && !G.checkpoint && !G.cell && G.titleScreen, what); return 0;
}
static int one(uint32_t at) {
	static State a, b; static uint32_t want[AHEAD * 2], got[AHEAD * 2]; uint32_t r = rs ^ (at + 1) * 2654435761u; if (!r) r = 1;
	size_t size = ps_saveSize(); uint8_t *sv = malloc(size); size_t n = ps_save(sv); CHECK(n <= size, "ps_saveSize is too small");
	int play = inPlay(), won = G.winning, seed0 = seeds; look(&a); CHECK(a.nSolved < 4096, "too many sections for this test");
	// the run that goes on: the undo history is not saved, so it is dropped here too
	clearUndo(); for (int i = 0; i < nLinkStack; i++) linkStack[i].top = -1;
	memset(inputDone, 0, H->nLevels); // a reopened game plays its INPUT lines again, as a reloaded page does
	if (!play) { if (won) { G.winning = 0; bare = 1; ps_nextLevel(); bare = 0; } ps_toTitle(); look(&a); ps_continue(); }
	Snapshot *startOver = copy(G.restartTarget); ahead(at, want);
	// and the run that was closed and opened, with other sprites and words in the file half of the time
	int p = at & 1; CHECK(ps_open(p ? patched : game, p ? patchedLen : gameLen), "reopening"); seeds = seed0; int res = ps_restore(sv, n);
	CHECK(res == (play ? 2 : 1), "ps_restore did not take it"); look(&b); if (play) seeds = seed0;
	CHECK(a.level == b.level, "level"); CHECK(a.nSolved == b.nSolved && !memcmp(a.solved, b.solved, sizeof a.solved), "solved sections"); CHECK(sameSnap(a.cp, b.cp), "checkpoint");
	if (play) {
		CHECK(a.n == b.n && !memcmp(a.cells, b.cells, (size_t)a.n * 4), "board"); CHECK(a.text == b.text && a.msg == b.msg && a.status == b.status, "message or status line"); CHECK(a.again == b.again, "again");
		CHECK(!memcmp(a.meta, b.meta, sizeof a.meta), "settings"); CHECK(G.meta[M_SMOOTH] == NONE || !memcmp(a.cam, b.cam, sizeof a.cam), "camera");
		CHECK((G.meta[M_FLICK] & G.meta[M_ZOOM] & G.meta[M_SMOOTH]) == NONE || !memcmp(a.flick, b.flick, sizeof a.flick), "flick window"); CHECK(a.links == b.links && sameSnap(a.back, b.back), "links"); CHECK(ps_hasContinue(), "the title screen does not offer to continue");
	} else ps_continue();
	// After an undo across levels, or the way back from a link, the engine would restart the wrong level. A save does not repeat that.
	int map = !D[D[H->levels + (uint32_t)G.curLevel]], same = !map || sameSnap(startOver, G.restartTarget); CHECK(same || !startOver || startOver->level != b.level, "restart point");
	if (same) { ahead(at, got); for (int i = 0; i < AHEAD; i++) CHECK(got[i * 2] == want[i * 2] && got[i * 2 + 1] == want[i * 2 + 1], "later moves"); }

	// broken saves are refused and leave a fresh game
	uint8_t *bad = malloc(n + 64); failOneIn = 0;
	for (int i = 0; i < 40; i++) { memcpy(bad, sv, n); bad[rnd(&r) % n] ^= (uint8_t)(1u << rnd(&r) % 8); if (refused(bad, n, at, "a flipped bit was accepted")) return 1; }
	for (int i = 0; i < 20; i++) if (refused(sv, i < 8 ? (size_t)i : rnd(&r) % n, at, "a cut-off save was accepted")) return 1;
	memcpy(bad, sv, n); memset(bad + n, 0, 64); if (refused(bad, n + 64, at, "a save with a tail was accepted")) return 1;
	memcpy(bad, sv, n); bad[0] = 'P'; bad[3]--; { uint32_t *q = aligned(bad, n); q[0] = 0x31565350u; q[n / 4 - 1] = hashWords(q, n / 4 - 1); int e = refused((uint8_t *)q, n, at, "an older save was accepted"); free(q); if (e) return 1; }
	for (int i = 0; i < 4; i++) { for (size_t k = 0; k < n; k++) bad[k] = (uint8_t)rnd(&r); if (refused(bad, n, at, "noise was accepted")) return 1; }
	if (((const PsdHeader *)(const void *)other)->gameId != H->gameId) { uint32_t *q = aligned(sv, n); CHECK(ps_open(other, otherLen), "opening the other game"); CHECK(!ps_restore((uint8_t *)q, n) && !G.curLevel && !G.cell, "the save of another game was accepted"); ps_newGame(); ps_input(3); free(q); }
	// a wrong save that carries a right check may be accepted, but nothing it says may crash the game
	for (int i = 0; i < 40; i++) {
		uint32_t *q = aligned(sv, n); size_t w = n / 4; if (i % 4 == 0) w = 11 + rnd(&r) % (w - 10); 
		for (uint32_t k = 1 + rnd(&r) % 4; k; k--) { uint32_t j = 3 + rnd(&r) % (i & 1 && w > 70 ? 60 : (uint32_t)w - 4), v = rnd(&r); q[j] = v & 1 ? v : v & 2 ? v >> 28 : v & 4 ? 0 : q[j] ^ 1u << (v >> 27); }
		q[2] = (uint32_t)w; q[w - 1] = hashWords(q, w - 1); CHECK(ps_open(game, gameLen), "reopening"); int e = ps_restore((uint8_t *)q, w * 4); free(q); if (e == 1) ps_continue(); if (e) ahead(at, got); if (e) ps_undo();
	}
	return 0;
}
int main(int c, char **v) {
	if (c < 7) return 2;
	size_t m; game = slurp(v[1], &gameLen); trace = (uint32_t *)(void *)slurp(v[2], &m); patched = slurp(v[3], &patchedLen); other = slurp(v[4], &otherLen); rs = (uint32_t)atoi(v[5]) * 7919u + 1; uint32_t points = (uint32_t)atoi(v[6]);
	nSteps = *trace++; if (!ps_open(game, gameLen)) { puts("BAD FILE"); return 1; }
	int done = 0, kinds[7] = { 0 }; uint32_t next = rnd(&rs) % (nSteps / points + 1);
	for (uint32_t i = 0; i < nSteps; i++) {
		step(trace[i * 3]);
		// besides the random points, take the rare moments: a win, a message, a half-done "again", inside a link
		int k = G.winning ? 1 : G.titleScreen ? 2 : G.textMode ? 3 : G.againing ? 4 : nLinkStack ? 5 : G.checkpoint ? 6 : 0;
		if (i < next && (!k || kinds[k] >= 4)) continue;
		if (i >= next) next = i + 1 + rnd(&rs) % (2 * nSteps / points + 1);
		kinds[k]++; done++; fflush(stdout); pid_t pid = fork(); if (!pid) _exit(one(i)); int st; waitpid(pid, &st, 0);
		if (st) { if (!WIFEXITED(st) || WEXITSTATUS(st) != 1) printf("CRASH, saved after step %u, level %d\n", i, G.curLevel); return 1; }
	}
	printf("OK %d saves: %d in play, %d won, %d title, %d message, %d again, %d link, %d checkpoint\n", done, kinds[0], kinds[1], kinds[2], kinds[3], kinds[4], kinds[5], kinds[6]); return 0;
}
