// Plays a game with memory running out at random and with damaged data files.
// Built with the address and undefined-behaviour checkers, so any slip stops it.
//   robust game.psd trace seed
#include "steps.h"
#include "../runtime/ui.h"
#include <unistd.h>
#include <signal.h>
#include <sys/wait.h>
static uint8_t *game, *fb; static size_t len, saved; static uint32_t *t, k, rs; static int *seedAt;
void pl_save(const uint8_t *p, size_t n) { for (size_t i = 0; i < n; i++) saved += p[i]; }
static uint32_t roll(uint32_t n) { return rnd(&rs) % n; }
static void frames(int n) { // press things at random
	int held = 0; for (int i = 0; i < n; i++) {
		if (roll(3) == 0) held = roll(4) ? 1 << roll(6) : 0;
		if (roll(150) == 0) ui_restart(); if (roll(200) == 0) ui_title(); if (roll(100) == 0) ui_saveNow();
		ui_frame(20 + (int)roll(300), held, roll(30) ? 0 : -(float)roll(90), fb);
	}
}
static int memory(uint32_t oneIn) { // whatever fails, nothing breaks, and once there is memory again the game plays as always
	failOneIn = oneIn; failRng = rs | 1; int tries = 0; while (!ps_open(game, len) && ++tries < 5000); if (tries == 5000) return 0;
	uint32_t i = 0; for (; i < k * 2 / 3; i++) step(t[i * 3]);
	failOneIn = 0; while (i < k && (t[i * 3] & 0xffff) < 16) i++;
	if (G.h->inputs) i = k; // INPUT lines are played once, so the next levels depend on what was reached before
	if (i < k) seeds = seedAt[i];
	for (uint32_t from = i; i < k; i++) {
		uint32_t op = t[i * 3] & 0xffff; if (op == 9 || op == 8 || op == 6) { if (op == 9 || G.meta[M_ALLOW_UNDO_LEVEL] != NONE) break; } if (t[i * 3] >> 16) break;
		snd = 7; step(op); if (hash() != t[i * 3 + 1] || snd != t[i * 3 + 2]) { printf("FAIL 1 in %u: plays differently after memory ran out, step %u from %u\n", oneIn, i, from); return 1; }
	}
	size_t open; ps_open(game, len); open = memNow; ps_newGame(); for (int j = 0; j < 40; j++) step(roll(9)); ps_open(game, len); size_t arena = memNow; ps_newGame(); ps_open(game, len);
	if (memNow != arena) { printf("FAIL leak: %zu, %zu, then %zu bytes in use after reopening\n", open, arena, memNow); return 1; }
	return 0;
}
static int screens(uint32_t oneIn) { failRng = rs | 1; failOneIn = 0; if (!ui_open(game, len, 0, 0)) return 1; failOneIn = oneIn; frames(500); failOneIn = 0; frames(200); return 0; }
static int damaged(uint32_t n) { // refused, or good enough to play on; the file is copied so that reading past its end is noticed
	size_t m = len; int kind = n % 5; uint32_t head = ((uint32_t *)(void *)game)[2] * 4, strs = ((uint32_t *)(void *)game)[3];
	if (kind == 0) m = roll(4) ? roll((uint32_t)len) : roll(300);
	uint8_t *b = malloc(m ? m : 1); memcpy(b, game, m);
	if (kind == 1) for (uint32_t i = 1 + roll(4); i; i--) b[roll((uint32_t)m)] ^= (uint8_t)(1u << roll(8));
	if (kind == 2) for (uint32_t i = 1 + roll(3); i; i--) b[roll(46 * 4)] = (uint8_t)roll(256);
	if (kind == 3) for (uint32_t i = 1 + roll(9); i; i--) b[head + roll(strs)] = (uint8_t)(roll(3) ? roll(4) : roll(256));
	if (kind == 4) { uint32_t at = roll((uint32_t)m), z = roll(5000); for (uint32_t i = at; i < at + z && i < m; i++) b[i] = (uint8_t)(n & 8 ? 0 : roll(256)); }
	int same = m == len && !memcmp(b, game, len); if (ui_open(b, m, 0, 0)) { frames(60); if (kind == 0 || (kind == 2 && !same)) { printf("FAIL a damaged file was accepted, kind %d\n", kind); return 1; } }
	return 0;
}
static int run(int (*f)(uint32_t), uint32_t a, const char *what) {
	roll(2); fflush(stdout); pid_t p = fork(); if (!p) { alarm(120); int r = f(a); fflush(stdout); _exit(r); } int st; waitpid(p, &st, 0); if (!st) return 0;
	printf("%s %s %u\n", WIFSIGNALED(st) && WTERMSIG(st) == SIGALRM ? "HANGS" : "CRASH or failure:", what, a); return 1;
}
int main(int c, char **v) {
	if (c < 4) return 2;
	size_t m; game = slurp(v[1], &len); t = (uint32_t *)(void *)slurp(v[2], &m); k = *t++; rs = (uint32_t)atoi(v[3]) * 7919u + 1; fb = malloc(UI_ROW * 240); seedAt = calloc(k + 1, sizeof(int));
	if (!ps_open(game, len)) { puts("BAD FILE"); return 1; }
	for (uint32_t i = 0; i < k; i++) { seedAt[i] = seeds; snd = 7; step(t[i * 3]); if (!(t[i * 3] >> 16) && (hash() != t[i * 3 + 1] || snd != t[i * 3 + 2])) { printf("MISMATCH step %u\n", i); return 1; } }
	size_t play = memPeak; int bad = 0;
	static const uint32_t rates[] = { 2, 5, 20, 100, 1000 };
	for (int i = 0; i < 5; i++) { bad += run(memory, rates[i], "with too little memory, one in"); bad += run(screens, rates[i] * 3, "screens with too little memory, one in"); }
	bad += run(screens, 0, "screens"); for (uint32_t i = 0; i < 60 && bad < 4; i++) bad += run(damaged, i, "damaged file");
	if (bad) return 1;
	printf("OK %u steps, 11 runs short of memory, 60 damaged files; file %zu KB, memory %zu KB\n", k, len / 1024, play / 1024); return 0;
}
