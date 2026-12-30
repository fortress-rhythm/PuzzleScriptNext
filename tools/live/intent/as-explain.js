// Stands in for explain.js inside the real worker (see worker.js beside this file): the panel then hears
// only the broken promises, so that they are measured on their own.
importScripts('/live/intent.js');
var LiveExplain = { explain: function (source, compiled) {
	var r = LiveIntent.check(source, compiled, { FastEngine: FastEngine, floor: 0.2 });
	return r.broken.map(function (p) { p.work = r.work; return p; });
} };
