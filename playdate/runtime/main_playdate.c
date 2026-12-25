// The runtime as a Playdate program. The game itself is game.psd inside the .pdx.
#include "pd_api.h"
#include "ui.h"
#include <string.h>

static PlaydateAPI *pd; static uint8_t *game; static size_t gameLen; static uint8_t fb[UI_ROW * 240];
#define VOICES 4
static SamplePlayer *voice[VOICES]; static AudioSample **samples; static int nextVoice;

void *pl_alloc(size_t n) { return pd->system->realloc(NULL, n); }
void pl_free(void *p) { if (p) pd->system->realloc(p, 0); }
void pl_seed(char *o, int m) { uint32_t v = pd->system->getSecondsSinceEpoch(NULL) * 2654435761u ^ pd->system->getCurrentTimeMilliseconds() * 40503u; int i = 0; while (i < 10 && i < m - 1) { o[i++] = (char)('0' + v % 10); v /= 10; } o[i] = 0; }
void pl_sound(int i) {
	if (!samples || ui_quiet() || i < 0 || i >= (int)G.h->nSounds || !samples[i]) return;
	SamplePlayer *p = voice[nextVoice++ % VOICES]; pd->sound->sampleplayer->stop(p); pd->sound->sampleplayer->setSample(p, samples[i]); pd->sound->sampleplayer->play(p, 1, 1.0f);
}
// Written to a second file first, so that a flat battery never leaves half a save.
void pl_save(const uint8_t *data, size_t len) {
	SDFile *f = pd->file->open("save.new", kFileWrite); if (!f) return;
	int ok = pd->file->write(f, data, (unsigned)len) == (int)len; if (pd->file->flush(f) < 0) ok = 0; if (pd->file->close(f)) ok = 0;
	if (ok) { pd->file->unlink("save", 0); pd->file->rename("save.new", "save"); }
}
static uint8_t *load(const char *name, FileOptions how, size_t *len) {
	FileStat st; if (pd->file->stat(name, &st) || !st.size) return NULL;
	SDFile *f = pd->file->open(name, how); if (!f) return NULL;
	uint8_t *b = pl_alloc(st.size); size_t n = 0; while (b && n < st.size) { int k = pd->file->read(f, b + n, st.size - (unsigned)n); if (k <= 0) break; n += (size_t)k; }
	pd->file->close(f); if (b && n < st.size) { pl_free(b); return NULL; } *len = n; return b;
}
static void menuPick(void *u) { ui_pick((int)(intptr_t)u); }

static void menu(void) { // the entries depend on the screen that is up
	static int now[3] = { -1, -1, -1 }; int same = 1, w[3]; for (int i = 0; i < 3; i++) { w[i] = ui_menu(i); if (w[i] != now[i]) same = 0; }
	if (same) return;
	pd->system->removeAllMenuItems(); for (int i = 0; i < 3; i++) if ((now[i] = w[i]) >= 0) pd->system->addMenuItem(ps_text(w[i]), menuPick, (void *)(intptr_t)w[i]);
}
static int update(void *u) {
	(void)u; PDButtons held, pushed, up; pd->system->getButtonState(&held, &pushed, &up);
	float ms = pd->system->getElapsedTime() * 1000.0f; pd->system->resetElapsedTime(); static float left; ms += left; int whole = (int)ms; left = ms - (float)whole;
	// a tap that began and ended between two frames is only in `pushed`
	int drawn = ui_frame(whole, (int)(held | pushed), pd->system->getCrankChange(), fb); menu(); if (!drawn) return 0;
	uint8_t *d = pd->graphics->getFrame(); for (int y = ui_rows[0]; y < ui_rows[1]; y++) memcpy(d + y * LCD_ROWSIZE, fb + y * UI_ROW, 50);
	if (ui_rows[1] > ui_rows[0]) pd->graphics->markUpdatedRows(ui_rows[0], ui_rows[1] - 1);
	return 1;
}

#ifdef _WINDLL
__declspec(dllexport)
#endif
int eventHandler(PlaydateAPI *api, PDSystemEvent e, uint32_t arg) {
	(void)arg;
	if (e == kEventInit) {
		pd = api; pd->display->setRefreshRate(30);
		size_t n = 0; game = load("game.psd", kFileRead, &gameLen); uint8_t *save = load("save", kFileReadData, &n);
		if (!save) save = load("save.new", kFileReadData, &n); // the power went between the two steps of pl_save
		if (!game || !ui_open(game, gameLen, save, n)) { pd->system->error("game.psd is missing or damaged"); return 0; }
		pl_free(save);
		if (G.h->nSounds && (samples = pl_alloc(G.h->nSounds * sizeof *samples))) for (uint32_t i = 0; i < G.h->nSounds; i++) { const uint32_t *s = G.d + G.h->sounds + i * 3; samples[i] = s[1] ? pd->sound->sample->newSampleFromData(game + s[0], kSound16bitMono, s[2], (int)s[1], 0) : NULL; }
		for (int i = 0; i < VOICES; i++) voice[i] = pd->sound->sampleplayer->newPlayer();
		pd->system->resetElapsedTime(); pd->system->setUpdateCallback(update, NULL);
	} else if (game && (e == kEventTerminate || e == kEventLock || e == kEventLowPower || e == kEventPause)) ui_saveNow();
	else if (e == kEventUnlock || e == kEventResume) { ui_redraw(); pd->system->resetElapsedTime(); }
	return 0;
}
