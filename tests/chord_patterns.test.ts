import { TestRunner, assert } from './helpers/test_framework.ts';
import { parseSong } from '../src/lib/songParser.ts';

export async function runChordPatternTests(runner: TestRunner) {
  runner.setTier('Chord Patterns — Unit Tests');

  await runner.test('Repeats multi-line @pattern over @repeat block with exact column offsets', () => {
    const raw = [
      '---',
      'title: List',
      'artist: Hey',
      'key: Em',
      '---',
      '@pattern verse',
      'Em               H',
      'Jedyny mój, to zaledwie kilka dni',
      'G                            A',
      'A ja nie mieszczę łez, zagryzam wargi',
      '',
      '@repeat verse',
      'Dotykam się,jak to zwykłeś robić Ty',
      'Wyczuwam, wyczuwam Cię w zapachu ubrań',
      'A niebo znów na głowę spada mi',
      'I nadziei coraz mniej na słońce',
      '@end',
      'Spoken outro without chords',
    ].join('\n');

    const parsed = parseSong(raw, 'list');
    const chordedLines = parsed.lines.filter((l) => l.type === 'chords-and-lyrics');

    assert(chordedLines.length === 7, `Expected 7 lines, got ${chordedLines.length}`);

    // First repeated line ("Dotykam się...") gets Em at col 0 and H at col 17
    const rep1 = chordedLines[2];
    assert(rep1.type === 'chords-and-lyrics', 'rep1 type');
    assert(rep1.segments[0].chord === 'Em', `Expected Em, got ${rep1.segments[0].chord}`);
    assert(rep1.segments[0].lyrics === 'Dotykam się,jak t', `Got "${rep1.segments[0].lyrics}"`);
    assert(rep1.segments[1].chord === 'H', `Expected H, got ${rep1.segments[1].chord}`);

    // Second repeated line ("Wyczuwam...") gets G at col 0 and A at col 29
    const rep2 = chordedLines[3];
    assert(rep2.type === 'chords-and-lyrics', 'rep2 type');
    assert(rep2.segments[0].chord === 'G', `Expected G, got ${rep2.segments[0].chord}`);
    assert(rep2.segments[1].chord === 'A', `Expected A, got ${rep2.segments[1].chord}`);

    // Third repeated line cycles back to Em / H
    const rep3 = chordedLines[4];
    assert(rep3.type === 'chords-and-lyrics', 'rep3 type');
    assert(rep3.segments[0].chord === 'Em', `Expected Em on cycle, got ${rep3.segments[0].chord}`);

    // Line after @end has no chords
    const outro = chordedLines[6];
    assert(outro.type === 'chords-and-lyrics', 'outro type');
    assert(outro.segments.length === 1 && outro.segments[0].chord === '', 'Outro should have no chords');
  });

  await runner.test('Unknown @repeat pattern does not crash and leaves lyrics intact', () => {
    const raw = ['@repeat missing', 'Just some lyrics', '@end'].join('\n');
    const parsed = parseSong(raw, 'test');
    assert(parsed.lines.length === 1, `Expected 1 line, got ${parsed.lines.length}`);
    const line = parsed.lines[0];
    assert(line.type === 'chords-and-lyrics' && line.segments[0].lyrics === 'Just some lyrics', 'Lyrics preserved');
  });
}

if (!process.argv[1] || import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}`) {
  const runner = new TestRunner();
  runChordPatternTests(runner);
}
