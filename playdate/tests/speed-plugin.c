// A qemu plugin that counts, for each stretch of code between two marker
// instructions (see speed.c), the instructions run and what they would miss in
// a small cache: 32-byte lines, 2-way instructions, 4-way data, write-back.
// Output: one line of five counts per stretch.
// qemu's own plugin header is not in the distribution's package, so the few
// declarations needed (plugin API version 1) are repeated here.
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#define EXPORT __attribute__((visibility("default")))
typedef uint64_t id_t_; typedef uint32_t meminfo;
struct qemu_plugin_tb; struct qemu_plugin_insn;
size_t qemu_plugin_tb_n_insns(const struct qemu_plugin_tb *);
struct qemu_plugin_insn *qemu_plugin_tb_get_insn(const struct qemu_plugin_tb *, size_t);
const void *qemu_plugin_insn_data(const struct qemu_plugin_insn *);
uint64_t qemu_plugin_insn_vaddr(const struct qemu_plugin_insn *);
size_t qemu_plugin_insn_size(const struct qemu_plugin_insn *);
const char *qemu_plugin_insn_symbol(const struct qemu_plugin_insn *);
void qemu_plugin_register_atexit_cb(id_t_, void (*)(id_t_, void *), void *);
_Bool qemu_plugin_mem_is_store(meminfo);
void qemu_plugin_register_vcpu_tb_trans_cb(id_t_, void (*)(id_t_, struct qemu_plugin_tb *));
void qemu_plugin_register_vcpu_insn_exec_cb(struct qemu_plugin_insn *, void (*)(unsigned, void *), int flags, void *);
void qemu_plugin_register_vcpu_insn_exec_inline(struct qemu_plugin_insn *, int op, void *, uint64_t);
void qemu_plugin_register_vcpu_mem_cb(struct qemu_plugin_insn *, void (*)(unsigned, meminfo, uint64_t, void *), int flags, int rw, void *);
EXPORT int qemu_plugin_version = 1;

typedef struct { const char *name; uint64_t insns, iMiss, dMiss, wBack; } Func; static Func funcs[1024], kept[1024]; static long only = -1, stretch; static int why, nFuncs; // the same per function, for the whole run or for one stretch only
static Func *func(const char *name) { for (int i = 0; i < nFuncs; i++) if (!strcmp(funcs[i].name, name)) return funcs + i; if (nFuncs < 1023) nFuncs++; funcs[nFuncs - 1].name = strdup(name); return funcs + nFuncs - 1; }
typedef struct { uint32_t line; Func *f; } Fetch;
static uint64_t insns, start, iMiss, dMiss, wBack, access_; static FILE *out;
typedef struct { uint32_t sets, ways; uint32_t tag[4096]; uint8_t dirty[4096]; } Cache;
static Cache ic = { 64, 2, { 0 }, { 0 } }, dc = { 32, 4, { 0 }, { 0 } };
static uint32_t rnd = 1;
static int touch(Cache *c, uint32_t line, int store) { // 1 on a miss
	uint32_t s = line % c->sets * c->ways, w; line |= 1u << 31;
	for (w = 0; w < c->ways; w++) if (c->tag[s + w] == line) { c->dirty[s + w] |= (uint8_t)store; return 0; }
	rnd ^= rnd << 13; rnd ^= rnd >> 17; rnd ^= rnd << 5; w = s + rnd % c->ways;
	if (c->dirty[w]) wBack++;
	c->tag[w] = line; c->dirty[w] = (uint8_t)store; return 1;
}
static void fetch(unsigned v, void *p) { (void)v; Fetch *x = p; uint64_t m = (uint64_t)touch(&ic, x->line, 0); iMiss += m; x->f->iMiss += m; }
static void data(unsigned v, meminfo i, uint64_t a, void *p) { (void)v; Func *f = p; access_++; uint64_t w = wBack, m = (uint64_t)touch(&dc, (uint32_t)a >> 5, qemu_plugin_mem_is_store(i)); dMiss += m; f->dMiss += m; f->wBack += wBack - w; }
static void begin(unsigned v, void *p) { (void)v; (void)p; if (stretch == only) memcpy(kept, funcs, sizeof kept); start = insns; iMiss = dMiss = wBack = access_ = 0; }
static void end(unsigned v, void *p) { (void)v; (void)p; fprintf(out, "%llu %llu %llu %llu %llu\n", (unsigned long long)(insns - start), (unsigned long long)iMiss, (unsigned long long)dMiss, (unsigned long long)wBack, (unsigned long long)access_); fflush(out);
	if (stretch++ == only) for (int i = 0; i < nFuncs; i++) { Func *f = funcs + i, *k = kept + i; k->name = f->name; k->insns = f->insns - k->insns; k->iMiss = f->iMiss - k->iMiss; k->dMiss = f->dMiss - k->dMiss; k->wBack = f->wBack - k->wBack; } }
static void block(id_t_ id, struct qemu_plugin_tb *tb) {
	(void)id; uint64_t last = ~0ull;
	for (size_t k = 0, n = qemu_plugin_tb_n_insns(tb); k < n; k++) {
		struct qemu_plugin_insn *i = qemu_plugin_tb_get_insn(tb, k); uint64_t a = qemu_plugin_insn_vaddr(i); size_t z = qemu_plugin_insn_size(i);
		const char *sym = why ? qemu_plugin_insn_symbol(i) : 0; Func *f = func(sym ? sym : "?");
		qemu_plugin_register_vcpu_insn_exec_inline(i, 0, &insns, 1);
		if (why) qemu_plugin_register_vcpu_insn_exec_inline(i, 0, &f->insns, 1);
		for (uint64_t l = a >> 5; l <= (a + z - 1) >> 5; l++) if (l != last) { Fetch *x = malloc(sizeof *x); x->line = (uint32_t)l; x->f = f; qemu_plugin_register_vcpu_insn_exec_cb(i, fetch, 0, x); last = l; }
		qemu_plugin_register_vcpu_mem_cb(i, data, 0, 3, f);
		static const uint8_t m0[4] = { 0x4f, 0xea, 0x09, 0x09 }, m1[4] = { 0x4f, 0xea, 0x0a, 0x0a };
		if (z == 4 && !memcmp(qemu_plugin_insn_data(i), m0, 4)) qemu_plugin_register_vcpu_insn_exec_cb(i, begin, 0, 0);
		if (z == 4 && !memcmp(qemu_plugin_insn_data(i), m1, 4)) qemu_plugin_register_vcpu_insn_exec_cb(i, end, 0, 0);
	}
}
static void report(id_t_ id, void *p) { (void)id; (void)p; if (only >= 0) memcpy(funcs, kept, sizeof kept);
	for (int i = 0; i < nFuncs; i++) if (funcs[i].insns) fprintf(stderr, "%s %llu %llu %llu %llu\n", funcs[i].name, (unsigned long long)funcs[i].insns, (unsigned long long)funcs[i].iMiss, (unsigned long long)funcs[i].dMiss, (unsigned long long)funcs[i].wBack); }
EXPORT int qemu_plugin_install(id_t_ id, const void *info, int argc, char **argv) { // out=file, kb=size of each cache, why=1 for the functions, at=n for those in stretch n alone
	(void)info;
	for (int i = 0; i < argc; i++) { if (!strncmp(argv[i], "out=", 4)) out = fopen(argv[i] + 4, "w"); else if (!strcmp(argv[i], "why=1")) why = 1; else if (!strncmp(argv[i], "at=", 3)) only = atol(argv[i] + 3); else if (!strncmp(argv[i], "kb=", 3)) { uint32_t k = (uint32_t)atoi(argv[i] + 3); if (!k || k > 64 || k & (k - 1)) return 1; ic.sets = k * 16; dc.sets = k * 8; } }
	if (!out) return 1;
	if (why) qemu_plugin_register_atexit_cb(id, report, 0);
	qemu_plugin_register_vcpu_tb_trans_cb(id, block); return 0;
}
