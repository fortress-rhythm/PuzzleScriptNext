// What the cover page says about progress. Every figure here was measured; "not measured yet" where it wasn't.
window.STATUS = {
	when: 'Early version, updated December 29, 2026. This page is updated as the work goes on. The dark line on a bar is the target.',
	goals: [
		{ goal: 'Same behaviour as the original engine', note: 'Target: every board the same after 20,000 random moves on all 155 example games.',
			now: 'Met on every game that can be compared: 154 of 154, with no difference. The 155th, patt/level.txt, does not load in the original editor either.', pct: 99.4, target: 100 },
		{ goal: 'Answers within 2 seconds', note: 'Target: at least 9 in 10 of the example levels. There are 1,457 that the original engine can play; the plan said about 1,480. The figure here is for the 1,290 in the games used for development.',
			now: '73%: 941 of 1,290 levels, counting only the time the search really gets. On our busy test computer, going by the clock, it was 69%, and a slow laptop will also do worse. This counts 56 levels in games that have no way to win at all. All 30 workshop and exercise levels are answered, each in under a fifth of a second. Most of the misses are long expert puzzles.', pct: 73, target: 90 },
		{ goal: 'Naming the real mistake', note: 'Target: at least 85 of 100 broken beginner games, written by a separate agent and kept hidden from the builders. A second hidden set is ready and unused.',
			now: '53% on the first sealed exam. Since then an outside judge has marked newer versions on games the builder had not seen: 28 of 50, then 15 of 25, then 30 of 50 for the version on this page. That is about 60% each time, so the method is being changed, not just extended. The next sealed exam waits until that is clearly higher.', pct: 60, target: 85 },
		{ goal: 'Beginners finish the course exercises alone', note: 'First with AI beginners who know nothing about the game, then with your students.',
			now: '10 of 12 exercises done in a first trial with two AI beginners. In the other two (One-way tiles, Falling boulders) they thought they had finished, because the panel said the level could be won. The panel now checks the course exercises itself. AI beginners probably know some PuzzleScript already, so expect real students to find it harder.' },
	],
	needs: [
		{ ask: 'Try it, and tell me what reads wrong.', why: 'Change a level, break a rule on purpose, press Hint and Show me. New: when a change breaks a game that worked, it says which line did it and offers to put it back. Any wording that would confuse a beginner is worth telling me, in the chat or as a comment on this page.' },
		{ ask: 'Say when I may put it on your live site.', why: 'Your site publishes from the master branch. I work on a separate branch and will not merge it without your word. It has to be live before March 18.' },
		{ ask: 'Is the class 12 or 15 people?', why: 'The course outline in your repository says up to 12; the plan for this work says 15. Nothing in the software depends on it, but the outline should say the right number.' },
		{ ask: 'Two or three real people to try it before March 18.', why: 'AI beginners can find the confusing spots, but they are not students. Twenty minutes each with someone who has never programmed would tell us more.' },
		{ ask: 'May I update two of your other repositories?', why: 'charmroach and private-puzzle-archive have level checkers with the same slowness I fixed here. The fixes are ready and give the same output; charmroach level searches ran 7 to 13 times faster in tests. They touch one file in each. I will push them only if you say yes.' },
	],
	rough: [
		'"Can\'t be won" was wrong for three rare kinds of game: some mouse games, games where two sorts of target share a square, and games where a rule turns a piece into something random. We found this on December 29 by hunting for it with small test games, and those cases are fixed. No example level is known to have got a wrong answer. The hunt goes on.',
		'Warnings about unintended shortcuts were reworked and tested on 30 new games by someone who did not build them. They caught 10 of 18, and gave a false alarm on 2 of the 12 games that were fine. The version before caught 4 of 14 in an easier test. More kinds of shortcut have been added since, and have not had an independent test yet. No warning does not mean no shortcut.',
		'It sometimes remarks on a game that is fine. In the latest check it did so on 1 of 10 correct games, and wrongly on 3 of 50 corrected ones.',
		'When a game runs but behaves wrongly, it names the real mistake only a little more than half the time. Otherwise it says nothing or points to the wrong thing, so treat its advice as a suggestion.',
		'Long or crowded levels often say "Not found yet". That means it has not found out, not that the level is impossible.',
		'This copy leaves out Export, Share and the map editor, and it may forget saved games when you close it. Copy your code to keep it.',
		'It has been tried in Chromium only, not yet in Firefox or Safari or on an old laptop.',
	],
};
