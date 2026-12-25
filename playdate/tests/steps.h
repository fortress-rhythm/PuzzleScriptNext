// Shared by the test programs: the platform functions, the steps of a trace
// (see trace.js) and the hash that is compared with the original engine.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "../runtime/engine.h"
static int seeds; static uint32_t snd = 7;
static size_t memNow, memPeak; static uint32_t failOneIn, failRng = 1; // failOneIn: how often pl_alloc has no memory, 0 for never
static uint32_t rnd(uint32_t *r) { *r ^= *r << 13; *r ^= *r >> 17; *r ^= *r << 5; return *r; }
void *pl_alloc(size_t n) {
	if (failOneIn && rnd(&failRng) % failOneIn == 0) return 0;
	size_t *p = malloc(n + 16); if (!p) return 0;
	*p = n; memNow += n + 8; if (memNow > memPeak) memPeak = memNow; memset(p + 2, 0xa5, n); return p + 2;
}
void pl_free(void *p) { if (!p) return; size_t *q = (size_t *)p - 2; memNow -= *q + 8; free(q); }
void pl_sound(int s) { snd = (snd ^ (uint32_t)(s + 1)) * 0x01000193u; }
void pl_seed(char *o, int m) { snprintf(o, (size_t)m, "s%d", ++seeds); }
static uint32_t h; static void mix(uint32_t v) { h = (h ^ v) * 0x01000193u; h ^= h >> 15; }
static uint32_t hash(void) {
	h = 0x811c9dc5u; mix((uint32_t)G.curLevel); mix((G.textMode ? 1u : 0) | (G.titleScreen ? 2u : 0) | (G.winning ? 4u : 0) | (G.againing ? 8u : 0));
	const uint32_t *l = G.d + G.d[G.h->levels + (uint32_t)G.curLevel];
	if (!G.titleScreen && l[0] != 1) { mix((uint32_t)(G.w << 16 | G.hgt)); for (int i = 0; i < G.n; i++) for (uint32_t w = 0; w < G.so; w++) mix(ps_obj(i, (int)w)); }
	if (G.textMode && !G.titleScreen && l[0] != 1) mix(G.messageText);
	if (!G.titleScreen) mix(G.statusText);
	if (!G.titleScreen && !G.textMode && G.meta[M_SMOOTH] != NONE && G.camValid) { mix((uint32_t)G.camX); mix((uint32_t)G.camY); }
	return h;
}
static void step(uint32_t op) {
	op &= 0xffff;
	if (op <= 4) ps_input((int)op); else if (op == 5) ps_input(-1); else if (op == 6) ps_undo(); else if (op == 7) ps_restart(); else if (op == 8) ps_closeMessage(); else if (op == 9) { G.winning = 0; ps_nextLevel(); }
	else { G.againing = G.winning = 0; G.messageText = G.statusText = 0; G.titleScreen = G.textMode = 0; G.hasUsedCheckpoint = 0; ps_clearLinks(); ps_loadLevel((int)op - 16); }
}
static uint8_t *slurp(const char *f, size_t *n) { FILE *p = fopen(f, "rb"); if (!p) { perror(f); exit(2); } fseek(p, 0, SEEK_END); *n = (size_t)ftell(p); rewind(p); uint8_t *b = malloc(*n + 8); if (fread(b, 1, *n, p) != *n) exit(2); fclose(p); return b; }
