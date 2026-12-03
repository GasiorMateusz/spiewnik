import { TestRunner, assert } from './helpers/test_framework.ts';
import { formatSngToSpiewnik, normalizeSngChord, slugifyPolish } from '../src/lib/sngParser.ts';
import { parseSong } from '../src/lib/songParser.ts';

export async function runSngParserTests(runner: TestRunner) {
  runner.setTier('SNG Parser — Unit Tests');

  await runner.test('normalizeSngChord: lowercase minor, Polish -is/-es, 7+, parens', () => {
    assert(normalizeSngChord('a') === 'Am', 'a -> Am');
    assert(normalizeSngChord('d7') === 'Dm7', 'd7 -> Dm7');
    assert(normalizeSngChord('fis') === 'F#m', 'fis -> F#m');
    assert(normalizeSngChord('Fis7') === 'F#7', 'Fis7 -> F#7');
    assert(normalizeSngChord('Gis') === 'G#', 'Gis -> G#');
    assert(normalizeSngChord('F7+') === 'Fmaj7', 'F7+ -> Fmaj7');
    assert(normalizeSngChord('(G)') === 'G', '(G) -> G');
    assert(normalizeSngChord('a*') === 'Am', 'a* -> Am');
    assert(normalizeSngChord('D/fis') === 'D/F#m', 'D/fis -> D/F#m');
    assert(normalizeSngChord('H') === 'H', 'H -> H');
  });

  await runner.test('slugifyPolish: handles Polish diacritics and punctuation', () => {
    assert(slugifyPolish('Córko gór, synu morza') === 'corko-gor-synu-morza', 'Polish slug');
    assert(slugifyPolish('Żółć & Łódź!') === 'zolc-lodz', 'Ł and diacritics');
  });

  await runner.test('formatSngToSpiewnik: converts Bitwa-style .sng with truncated chorus repeat', () => {
    const sample = [
      '#title Bitwa',
      '#author Mechanicy Szanty',
      '#category Szanty',
      '',
      '#verse',
      'Okręt nasz wpłynął w mgłę ~ e h C a',
      'Potem szkwał wypchnął nas ~ e D G H',
      'Krótkie zakończenie zwrotki',
      '',
      '#chorus',
      'Ciepła krew poleje się strugami ~ G D e h',
      'Wygra ten kto utrzyma ship ~ C D e',
      '',
      '#verse',
      'Nagły huk w uszach grał ~ e h C a',
      'To fregaty uzbrojone ~ e D G H',
      'Czarny dym spowił nas',
      '',
      '#chorus',
      'Ciepła krew poleje się strugami...',
    ].join('\n');

    const result = formatSngToSpiewnik(sample, {
      categoryMap: { Szanty: 'Szanty' },
    });

    assert(result.slug === 'bitwa', `slug: ${result.slug}`);
    assert(result.title === 'Bitwa', 'title');
    assert(result.artist === 'Mechanicy Szanty', 'artist');
    assert(result.key === 'Em', `key should be first chord Em, got ${result.key}`);
    assert(result.tags.length === 1 && result.tags[0] === 'Szanty', 'tags');
    assert(result.rawLyrics.includes('[zwr]'), 'uses [zwr]');
    assert(result.rawLyrics.includes('[ref]'), 'uses [ref]');
    assert(result.rawLyrics.includes('@pattern verse'), 'detects @pattern verse');
    assert(result.rawLyrics.includes('@repeat verse'), 'detects @repeat verse');
    assert(result.rawLyrics.includes('[^ref]'), 'truncated chorus becomes [^ref]');

    const parsed = parseSong(result.fullContent, result.slug);
    assert(parsed.title === 'Bitwa', 'roundtrip title');
    assert(parsed.artist === 'Mechanicy Szanty', 'roundtrip artist');
    assert(parsed.tags[0] === 'Szanty', 'roundtrip tag');
    assert(parsed.uniqueChords.includes('Em'), 'roundtrip Em');
    assert(parsed.uniqueChords.includes('Hm'), 'roundtrip Hm');
    assert(
      parsed.lines.some((l) => l.type === 'section-header' && l.header === 'ref' && l.isRef === true),
      'truncated chorus becomes [^ref] ref'
    );
  });

  await runner.test('formatSngToSpiewnik: chord-only lines, #chords skip, and categoryMap', () => {
    const sample = [
      '#title Bezimienny deszcz',
      '#author Jagoda Ciszewska',
      '#category WGB',
      '#capo Capo III',
      '',
      '#chords',
      'X ~ 0 2 2 1 0 0',
      '',
      '#chorus',
      '~ B C a B',
      '~ g C a d',
    ].join('\n');

    const result = formatSngToSpiewnik(sample, {
      categoryMap: { WGB: 'Wolna Grupa Bukowina' },
    });

    assert(result.tags[0] === 'Wolna Grupa Bukowina', `mapped category: ${result.tags[0]}`);
    assert(result.capo === 'Capo III', 'capo parsed');
    assert(!result.rawLyrics.includes('0 2 2 1 0 0'), '#chords block ignored from lyrics');
    assert(result.rawLyrics.includes('B C Am B'), 'chord-only line normalized');
  });
}
