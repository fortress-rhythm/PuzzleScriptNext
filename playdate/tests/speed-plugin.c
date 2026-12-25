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
_Bool qemu_plugin_mem_is_store(meminfo);
void qemu_plugin_register_vcpu_tb_trans_cb(id_t_, void (*)(id_t_, struct qemu_plugin_tb *));
void qemu_plugin_register_vcpu_insn_exec_cb(struct qemu_plugin_insn *, void (*)(unsigned, void *), int flags, void *);
void qemu_plugin_register_vcpu_insn_exec_inline(struct qemu_plugin_insn *, int op, void *, uint64_t);
void qemu_plugin_register_vcpu_mem_cb(struct qemu_plugin_insn *, void (*)(unsigned, meminfo, uint64_t, void *), int flags, int rw, void *);
EXPORT int qemu_plugin_version = 1;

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
static void fetch(unsigned v, void *p) { (void)v; iMiss += (uint64_t)touch(&ic, (uint32_t)(uintptr_t)p, 0); }
static void data(unsigned v, meminfo i, uint64_t a, void *p) { (void)v; (void)p; access_++; dMiss += (uint64_t)touch(&dc, (uint32_t)a >> 5, qemu_plugin_mem_is_store(i)); }
static void begin(unsigned v, void *p) { (void)v; (void)p; start = insns; iMiss = dMiss = wBack = access_ = 0; }
static void end(unsigned v, void *p) { (void)v; (void)p; fprintf(out, "%llu %llu %llu %llu %llu\n", (unsigned long long)(insns - start), (unsigned long long)iMiss, (unsigned long long)dMiss, (unsigned long long)wBack, (unsigned long long)access_); fflush(out); }
static void block(id_t_ id, struct qemu_plugin_tb *tb) {
	(void)id; uint64_t last = ~0ull;
	for (size_t k = 0, n = qemu_plugin_tb_n_insns(tb); k < n; k++) {
		struct qemu_plugin_insn *i = qemu_plugin_tb_get_insn(tb, k); uint64_t a = qemu_plugin_insn_vaddr(i); size_t z = qemu_plugin_insn_size(i);
		qemu_plugin_register_vcpu_insn_exec_inline(i, 0, &insns, 1);
		for (uint64_t l = a >> 5; l <= (a + z - 1) >> 5; l++) if (l != last) { qemu_plugin_register_vcpu_insn_exec_cb(i, fetch, 0, (void *)(uintptr_t)l); last = l; }
		qemu_plugin_register_vcpu_mem_cb(i, data, 0, 3, 0);
		static const uint8_t m0[4] = { 0x4f, 0xea, 0x09, 0x09 }, m1[4] = { 0x4f, 0xea, 0x0a, 0x0a };
		if (z == 4 && !memcmp(qemu_plugin_insn_data(i), m0, 4)) qemu_plugin_register_vcpu_insn_exec_cb(i, begin, 0, 0);
		if (z == 4 && !memcmp(qemu_plugin_insn_data(i), m1, 4)) qemu_plugin_register_vcpu_insn_exec_cb(i, end, 0, 0);
	}
}
EXPORT int qemu_plugin_install(id_t_ id, const void *info, int argc, char **argv) { // out=file, kb=size of each cache
	(void)info;
	for (int i = 0; i < argc; i++) { if (!strncmp(argv[i], "out=", 4)) out = fopen(argv[i] + 4, "w"); else if (!strncmp(argv[i], "kb=", 3)) { uint32_t k = (uint32_t)atoi(argv[i] + 3); if (!k || k > 64 || k & (k - 1)) return 1; ic.sets = k * 16; dc.sets = k * 8; } }
	if (!out) return 1;
	qemu_plugin_register_vcpu_tb_trans_cb(id, block); return 0;
}
