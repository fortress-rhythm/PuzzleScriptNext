// The game logic: a port of PuzzleScript Next's engine.js to C. No drawing, no
// input and no platform calls beyond the few functions at the bottom.
#ifndef PS_ENGINE_H
#define PS_ENGINE_H
#include <stddef.h>
#include "format.h"

typedef struct Snapshot Snapshot;
typedef struct { int cell; uint32_t obj, seed; uint8_t kind, dir; } Fx; // an object animation: seed is its entry in the sound table
enum { FX_MOVE, FX_CANT, FX_CREATE, FX_DESTROY };
#define MAX_FX 128

typedef struct {
	const PsdHeader *h; const uint32_t *d; const char *str;
	uint32_t so, sm, s;                 // words per cell: objects, movements, both
	uint32_t meta[M_COUNT];
	int w, hgt, n;                      // current board
	uint32_t *cell;                     // n * s words, column by column
	int curLevel; int hasBoard;
	int textMode, titleScreen, titleMode, winning, againing, hasUsedCheckpoint;
	uint32_t messageText, statusText;   // string offsets, 0 for none
	int wantScreen;                     // set when the engine asks for a menu: see SCREEN_*
	int flick[4], camX, camY, camValid; // view window kept by the engine because undo restores it
	Snapshot *checkpoint;               // where the title screen's "continue" resumes
	Snapshot *restartTarget;
	uint32_t *solved; int nSolved;
	uint8_t *moved; int anyMoved;       // direction each (cell,layer) slid in the last finished turn, for tweening
	Fx *fx; int nFx;                    // animations of the last finished turn
	int turns, loads, camJumps;         // count finished turns, level loads, and times the camera must not glide
	int undoCount, runaway, oom;        // oom: a board did not fit in memory, so the engine went to the title
	size_t len; uint32_t strMax;        // file size, and the bytes from str a replaced string may lie in
	int later, pending;                 // later: a turn may leave its look ahead to ps_finish, and then sets pending
	uint32_t rulesTried, rulesMatched;  // counters for profiling
} Game;
extern Game G;
enum { SCREEN_NONE, SCREEN_TITLE, SCREEN_SELECT, SCREEN_PAUSE };

int  ps_open(const void *data, size_t len);       // 0 if the file is not usable
void ps_loadLevel(int index);                     // load as the engine's loadLevelFromState does
void ps_gotoLevel(int index);
void ps_nextLevel(void);                          // after a win or a message
void ps_continue(void);                           // resume the saved level or checkpoint
void ps_newGame(void);
int  ps_input(int dir);                           // 0 up 1 left 2 down 3 right 4 action, -1 tick
// A turn with "again" is followed by a trial run of the next one, to see whether that would change
// anything. With G.later set it may be left for the next frame: call this before reading G.againing or going on.
void ps_finish(void);
void ps_click(int cell, uint32_t obj);            // mouse: drop obj there and run a turn; CLICK_LEFT/RIGHT push what is there instead
void ps_undo(void);
void ps_restart(void);
void ps_closeMessage(void);
void ps_toTitle(void);
void ps_clearLinks(void);                         // forget where "link" jumps came from
void ps_toSelect(void);
void ps_recentre(void);                           // the original re-centres its smooth camera whenever it lays the screen out
int  ps_linked(void);                             // inside a level reached by a link: not a place to save
void ps_cancelAgain(void);                        // drop a half-finished "again" chain (pause menu)
int  ps_player(void);                             // first player cell, or -1
int  ps_isSolved(int section);
static inline uint32_t ps_obj(int cell, int word) { return G.cell[(uint32_t)cell * G.s + (uint32_t)word]; }
// A string that starts with \1 has been replaced: five bytes of six bits each say where the new one is.
static inline const char *ps_str(uint32_t off) { const char *s = G.str + off; if (*s != 1) return s; off = 0; for (int i = 1; i < 6; i++) off = off << 6 | (s[i] & 63); return off < G.strMax ? G.str + off : ""; }
static inline const char *ps_text(int t) { return ps_str(G.d[G.h->text + (uint32_t)t]); }
int  ps_hasContinue(void);

size_t ps_saveSize(void);
size_t ps_save(uint8_t *out);                     // progress, checkpoint and the board in play
int  ps_restore(const uint8_t *in, size_t len);    // call right after ps_open. Both buffers are aligned to 4 bytes

// supplied by the platform
void *pl_alloc(size_t n);
void pl_free(void *p);
void pl_sound(int sound);
void pl_seed(char *out, int max);                 // a fresh random seed string for a level
#endif
