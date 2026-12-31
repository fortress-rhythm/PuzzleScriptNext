// Stands in for explain.js inside the real worker (see worker.js beside this file), so that coach.js gets the worker's own compiler.
importScripts('/live/coach.js');
var LiveExplain = { explain: function (source, compiled, o) {
	var s = LiveCoach.steps(source, { compile: o.compile, FastEngine: FastEngine, exercises: LiveExercises }), r, longest = 0;
	do { var t = performance.now(); r = s.next(); longest = Math.max(longest, performance.now() - t); } while (!r.done);
	return [{ said: r.value, longest: longest }];
} };
