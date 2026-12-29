// The replayer of tests/replay.c for tests/speed.js: runs under qemu, checks
// every step, and puts a marker instruction before and after each one.
#define main replay_main
#ifndef CLOCK_MONOTONIC
#define CLOCK_MONOTONIC 0
#endif
#define clock_gettime(c, t) memset(t, 0, sizeof *(t))
#include <string.h>
#define memset(p, c, n) ((c) == 0xa5 ? (p) : (memset)(p, c, n)) // new memory is filled only to test the engine; the device does not do that
#include "replay.c"
#undef memset
#undef main
// start-up for qemu's mps2-an500 board (a Cortex-M7): switch the FPU on, then the C library's own start
void _start(void);
static void reset(void) { *(volatile uint32_t *)0xe000ed88 |= 0xfu << 20; __asm__ volatile("dsb; isb"); _start(); }
static void fault(void) { puts("FAULT"); exit(3); }
__attribute__((section(".vectors"), used)) static void (*const vectors[16])(void) = { (void (*)(void))0x61000000, reset, fault, fault, fault, fault, fault };
int main(int c, char **v) {
	size_t n, m; if (c < 3) return 2;
	uint8_t *g = slurp(v[1], &n); uint32_t *t = (uint32_t *)(void *)slurp(v[2], &m), k = t[0], *p = t + 1;
	if (!ps_open(g, n)) { puts("BAD FILE"); return 2; }
	G.later = 1;
	for (uint32_t i = 0; i < k; i++, p += 3) {
		uint32_t op = p[0]; snd = 7;
		__asm__ volatile("mov.w r9, r9" ::: "memory"); // moves that do nothing; the plugin looks for them
		step(op);
		__asm__ volatile("mov.w r10, r10" ::: "memory");
		__asm__ volatile("mov.w r9, r9" ::: "memory"); // what is left for the next frame, if anything
		ps_finish();
		__asm__ volatile("mov.w r10, r10" ::: "memory");
		if (!(op >> 16) && (hash() != p[1] || snd != p[2])) { printf("MISMATCH step %u op %u\n", (unsigned)i, (unsigned)op); return 1; }
	}
	return 0;
}
