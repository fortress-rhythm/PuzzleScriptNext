// Repeats a trace from tests/trace.js on the Playdate runtime and compares the
// board, the win/message/again state and the sounds after every single step.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include "../runtime/engine.h"
static int seeds; static uint32_t snd = 7;
void *pl_alloc(size_t n) { return malloc(n); }
void pl_free(void *p) { free(p); }
void pl_sound(int s) { snd = (snd ^ (uint32_t)(s + 1)) * 0x01000193u; }
void pl_seed(char *o, int m) { snprintf(o, (size_t)m, "s%d", ++seeds); }
static uint32_t h; static void mix(uint32_t v) { h = (h ^ v) * 0x01000193u; h ^= h >> 15; }
static uint32_t hash(void) {
	h = 0x811c9dc5u; mix((uint32_t)G.curLevel); mix((G.textMode ? 1u : 0) | (G.titleScreen ? 2u : 0) | (G.winning ? 4u : 0) | (G.againing ? 8u : 0));
	const uint32_t *l = G.d + G.d[G.h->levels + (uint32_t)G.curLevel];
	if (!G.titleScreen && l[0] != 1) { mix((uint32_t)(G.w << 16 | G.hgt)); for (int i = 0; i < G.n; i++) for (uint32_t w = 0; w < G.so; w++) mix(ps_obj(i, (int)w)); }
	return h;
}
static uint8_t *slurp(const char *f, size_t *n) { FILE *p = fopen(f, "rb"); if (!p) { perror(f); exit(2); } fseek(p, 0, SEEK_END); *n = (size_t)ftell(p); rewind(p); uint8_t *b = malloc(*n + 8); if (fread(b, 1, *n, p) != *n) exit(2); fclose(p); return b; }
static void dump(void) { for (int y = 0; y < G.hgt; y++) { for (int x = 0; x < G.w; x++) { for (uint32_t w = G.so; w--;) printf("%x", ps_obj(x * G.hgt + y, (int)w)); printf(" "); } puts(""); } }
int main(int c, char **v) {
	if (c < 3) return 2;
	size_t n, m; uint8_t *g = slurp(v[1], &n); uint32_t *t = (uint32_t *)(void *)slurp(v[2], &m); long stop = c > 3 ? atol(v[3]) : -1;
	if (!ps_open(g, n)) { puts("BAD FILE"); return 2; }
	uint32_t k = t[0], *p = t + 1; double worst = 0, sum = 0; long moves = 0;
	for (uint32_t i = 0; i < k; i++, p += 3) {
		uint32_t op = p[0]; snd = 7; struct timespec a, b; clock_gettime(CLOCK_MONOTONIC, &a);
		if (op <= 4) ps_input((int)op); else if (op == 5) ps_input(-1); else if (op == 6) ps_undo(); else if (op == 7) ps_restart(); else if (op == 8) ps_closeMessage(); else if (op == 9) { G.winning = 0; ps_nextLevel(); }
		else { G.againing = G.winning = 0; G.messageText = G.statusText = 0; G.titleScreen = G.textMode = 0; G.hasUsedCheckpoint = 0; ps_loadLevel((int)op - 16); }
		clock_gettime(CLOCK_MONOTONIC, &b); double us = (double)(b.tv_sec - a.tv_sec) * 1e6 + (double)(b.tv_nsec - a.tv_nsec) / 1e3; if (op <= 5) { sum += us; moves++; if (us > worst) worst = us; }
		uint32_t got = hash();
		if (got != p[1] || snd != p[2] || (long)i == stop) {
			printf("MISMATCH step %u of %u op %u level %d %s%s text%d title%d win%d again%d\n", i, k, op, G.curLevel, got != p[1] ? "board " : "", snd != p[2] ? "sound" : "", G.textMode, G.titleScreen, G.winning, G.againing);
			if (stop >= 0) dump();
			return 1;
		}
	}
	printf("OK %u steps avg %.1fus worst %.0fus\n", k, moves ? sum / (double)moves : 0, worst); return 0;
}
