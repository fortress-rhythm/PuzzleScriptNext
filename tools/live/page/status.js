// What the cover page says about progress. Every figure here was measured; "not measured yet" where it wasn't.
window.STATUS = {
	when: 'Early version, updated December 30, 2026. This page is updated as the work goes on. The dark line on a bar is the target.',
	goals: [
		{ goal: 'Same behaviour as the original engine', note: 'Target: every board the same after 20,000 random moves on all 155 example games.',
			now: 'Met on every game that can be compared: 154 of 154, with no difference. The 155th, patt/level.txt, does not load in the original editor either.', pct: 99.4, target: 100 },
		{ goal: 'Answers within 2 seconds', note: 'Target: at least 9 in 10 of the example levels. There are 1,457 that the original engine can play; the plan said about 1,480.',
			now: '76%: 1,102 of all 1,457 levels, timed by the clock on a quiet computer with one search at a time. On the 30 games kept out of all tuning it was 82% (137 of 167). 70 of the answers are for levels in games that have no way to win at all. A slow or busy laptop will do worse. All 30 workshop and exercise levels are answered, each in under a fifth of a second. Most of the misses are long expert puzzles.', pct: 76, target: 90 },
		{ goal: 'Naming the real mistake', note: 'Target: at least 85 of 100 broken beginner games, written by a separate agent and kept hidden from the builders. A second hidden set is ready and unused.',
			now: '53% on the first sealed exam. Since then an outside judge has marked newer versions on practice games kept from the builder: 28 of 50, then 15 of 25, then 30 of 50. The version on this page got 33 of the same last 50, but by then the builder had been given general lessons from them, so that is not a clean score. Two other ways of finding the mistake were tried and added nothing. I do not expect a checker that has to guess what the student meant to reach 85. The second sealed exam stays unused.', pct: 60, target: 85 },
		{ goal: 'Beginners finish the course exercises alone', note: 'First with AI beginners who know nothing about the game, then with your students.',
			now: 'With the course cheat sheet, AI beginners now finish all 12 (10 of 12 the first time), and every game was checked. With a simpler AI and no cheat sheet it was only 4 of 12. The small before-and-after boards helped most. The coach (press Where should I look?) mostly did not: on these real attempts it was often vague, and once wrong. In a designed test it had given the right help on 46 of 54, so that test was kinder than real use. It is being reworked with these attempts. AI beginners probably know some PuzzleScript already, so real students may find it harder.' },
	],
	needs: [
		{ ask: 'May I add the missing checks to your exercise files?', why: 'Your exercise checker accepts some wrong answers. In exercise 1, [ Player | Crate ] -> [ > Player | > Crate ] passes all 5 checks, but walking away from a crate then pushes it. I wrote 109 extra checks. The panel here uses them already; your files in drills/ are unchanged until you say yes.' },
		{ ask: 'Should the panel suggest COPY FOR AI when it is unsure?', why: 'An AI reader found the mistake in all 50 of the practice games it was given; the panel finds about 6 in 10. The student would paste the game into an AI chat themselves. Nothing would be sent automatically.' },
		{ ask: 'Try it, and tell me what reads wrong.', why: 'Change a level, break a rule on purpose, press Hint and Show me. New: when a change breaks a game that worked, it says which line did it and offers to put it back. Any wording that would confuse a beginner is worth telling me, in the chat or as a comment on this page.' },
		{ ask: 'Say when I may put it on your live site.', why: 'Your site publishes from the master branch. I work on a separate branch and will not merge it without your word. It has to be live before March 18.' },
		{ ask: 'Is the class 12 or 15 people?', why: 'The course outline in your repository says up to 12; the plan for this work says 15. Nothing in the software depends on it, but the outline should say the right number.' },
		{ ask: 'Two or three real people to try it before March 18.', why: 'AI beginners can find the confusing spots, but they are not students. Twenty minutes each with someone who has never programmed would tell us more.' },
		{ ask: 'May I update two of your other repositories?', why: 'charmroach and private-puzzle-archive have level checkers with the same slowness I fixed here. The fixes are ready and give the same output; charmroach level searches ran 7 to 13 times faster in tests. They touch one file in each. I will push them only if you say yes.' },
	],
	rough: [
		'"Can\'t be won" is not a guarantee yet. By hunting with thousands of small random games we have found and fixed four faults that could make it wrong in rare kinds of game, the last on December 30. No example level or course level is known to have got a wrong answer, but a fifth fault may still be hiding. If a level looks winnable to you and the panel says it isn\'t, trust your own eyes and tell me.',
		'Warnings about unintended shortcuts were reworked and tested on 30 new games by someone who did not build them. They caught 10 of 18, and gave a false alarm on 2 of the 12 games that were fine. The version before caught 4 of 14 in an easier test. More kinds of shortcut have been added since, and have not had an independent test yet. No warning does not mean no shortcut.',
		'It sometimes remarks on a game that is fine. In the latest check it stayed quiet on all 10 correct games, but spoke wrongly on 3 of 50 corrected ones. It now says nothing when it is unsure, so a few broken games that used to get a hesitant but right remark get none.',
		'When a game runs but behaves wrongly, it names the real mistake only about 6 times in 10. Otherwise it says nothing or points to the wrong thing, so treat its advice as a suggestion. The course exercises are the exception: there it knows what the game should do.',
		'Long or crowded levels often say "Not found yet". That means it has not found out, not that the level is impossible.',
		'This copy leaves out Export, Share and the map editor, and it may forget saved games when you close it. Copy your code to keep it.',
		'It has been tried in Chromium only, not yet in Firefox or Safari or on an old laptop.',
	],
};
