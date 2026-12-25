// Repeats a trace from tests/trace.js on the Playdate runtime and compares the
// board, the win/message/again state and the sounds after every single step.
#include <time.h>
#include "steps.h"
static void dump(void) { for (int y = 0; y < G.hgt; y++) { for (int x = 0; x < G.w; x++) { for (uint32_t w = G.so; w--;) printf("%x", ps_obj(x * G.hgt + y, (int)w)); printf(" "); } puts(""); } }
int main(int c, char **v) {
	if (c < 3) return 2;
	size_t n, m; uint8_t *g = slurp(v[1], &n); uint32_t *t = (uint32_t *)(void *)slurp(v[2], &m); long stop = c > 3 ? atol(v[3]) : -1;
	if (!ps_open(g, n)) { puts("BAD FILE"); return 2; }
	uint32_t k = t[0], *p = t + 1; double worst = 0, sum = 0; long moves = 0;
	for (uint32_t i = 0; i < k; i++, p += 3) {
		uint32_t op = p[0] & 0xffff, crashed = p[0] >> 16; snd = 7; struct timespec a, b; clock_gettime(CLOCK_MONOTONIC, &a);
		step(op);
		clock_gettime(CLOCK_MONOTONIC, &b); double us = (double)(b.tv_sec - a.tv_sec) * 1e6 + (double)(b.tv_nsec - a.tv_nsec) / 1e3; if (op <= 5) { sum += us; moves++; if (us > worst) worst = us; }
		uint32_t got = hash();
		if ((!crashed && (got != p[1] || snd != p[2])) || (long)i == stop) {
			printf("MISMATCH step %u of %u op %u level %d %s%s text%d title%d win%d again%d\n", i, k, op, G.curLevel, got != p[1] ? "board " : "", snd != p[2] ? "sound" : "", G.textMode, G.titleScreen, G.winning, G.againing);
			if (stop >= 0) dump();
			return 1;
		}
	}
	printf("OK %u steps avg %.1fus worst %.0fus, file %zu KB, memory %zu KB\n", k, moves ? sum / (double)moves : 0, worst, n / 1024, memPeak / 1024); return 0;
}
