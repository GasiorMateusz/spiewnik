export interface SngParseOptions {
  categoryMap?: Record<string, string>;
  tags?: string[];
  slug?: string;
  fallbackKey?: string;
}

export interface ParsedSngSong {
  slug: string;
  title: string;
  artist: string;
  key: string;
  tags: string[];
  capo?: string;
  rawLyrics: string;
  fullContent: string;
}

const POLISH_ACCIDENTAL_ROOTS: Record<string, string> = {
  cis: 'C#',
  des: 'Db',
  dis: 'D#',
  es: 'Eb',
  eis: 'E#',
  fes: 'Fb',
  fis: 'F#',
  ges: 'Gb',
  gis: 'G#',
  as: 'Ab',
  ais: 'A#',
  hes: 'Bb',
  his: 'H#',
};

/**
 * Converts a Polish-style title or name into an ASCII kebab-case slug.
 */
export function slugifyPolish(text: string): string {
  const slug = text
    .replace(/[łŁ]/g, 'l')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'song';
}

function normalizeSingleChordPart(part: string): string {
  // Match Polish -is/-es root (e.g. fis, Cis, Dis, gis, es) or single-letter root (a-h, A-H) + optional #/b
  const match = part.match(/^(cis|des|dis|eis|fes|fis|ges|gis|ais|his|es|as|hes|[a-h])([#b]?)(.*)$/i);
  if (!match) return part;

  const [, rawRoot, accidental, rawSuffix] = match;
  const isLowercaseMinor = rawRoot[0] >= 'a' && rawRoot[0] <= 'h';
  const mappedRoot = POLISH_ACCIDENTAL_ROOTS[rawRoot.toLowerCase()];
  const root = mappedRoot ? mappedRoot : rawRoot[0].toUpperCase() + accidental;

  let suffix = rawSuffix.replace(/7\+/g, 'maj7');
  if (/^min/i.test(suffix)) {
    suffix = 'm' + suffix.slice(3);
  }

  if (isLowercaseMinor && !suffix.startsWith('m')) {
    suffix = 'm' + suffix;
  }

  return root + suffix;
}

/**
 * Normalizes a chord token from `.sng` format into canonical spiewnik notation.
 * Examples: `a` -> `Am`, `fis` -> `F#m`, `Fis7` -> `F#7`, `F7+` -> `Fmaj7`, `(G)` -> `G`, `a*` -> `Am`.
 */
export function normalizeSngChord(token: string): string {
  const cleaned = token.trim().replace(/^[(*]+|[)*]+$/g, '');
  if (!cleaned) return '';

  const slashIdx = cleaned.indexOf('/');
  if (slashIdx === -1) {
    return normalizeSingleChordPart(cleaned);
  }

  const main = cleaned.slice(0, slashIdx);
  const bass = cleaned.slice(slashIdx + 1);
  return `${normalizeSingleChordPart(main)}/${normalizeSingleChordPart(bass)}`;
}

function normalizeChordLine(chordsText: string): string {
  return chordsText
    .trim()
    .split(/\s+/)
    .map(normalizeSngChord)
    .filter(Boolean)
    .join(' ');
}

function formatYamlValue(val: string): string {
  if (/[:#\[\]{}'"&*!|>%@`]/.test(val) || val.trim() !== val) {
    return `"${val.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return val;
}

function isTruncatedChorusRepeat(lines: string[], firstChorusFirstLine: string | null): boolean {
  if (!firstChorusFirstLine || lines.length !== 1) return false;
  const line = lines[0].trim();
  if (!line.endsWith('...') && !line.endsWith('…')) return false;

  const prefix = line.replace(/(?:\.\.\.|…)+$/, '').trim();
  return prefix.length >= 6 && firstChorusFirstLine.startsWith(prefix);
}

/**
 * Parses a `.sng` file (matiusz/songbook format) and formats it into canonical spiewnik `.txt` format.
 */
export function formatSngToSpiewnik(rawSng: string, options: SngParseOptions = {}): ParsedSngSong {
  const clean = rawSng.replace(/^\uFEFF/, '');
  const lines = clean.split(/\r?\n/);

  let title = '';
  let author = '';
  let category = '';
  let capo: string | undefined;

  type SectionKind = 'verse' | 'chorus';
  interface RawSection {
    kind: SectionKind;
    lines: string[];
  }

  const sections: RawSection[] = [];
  let currentSection: RawSection | null = null;
  let inChordsBlock = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (/^#title(?:\s|$)/i.test(trimmed)) {
      inChordsBlock = false;
      currentSection = null;
      title = trimmed.replace(/^#title\s*/i, '').trim();
      continue;
    }
    if (/^#author(?:\s|$)/i.test(trimmed)) {
      inChordsBlock = false;
      currentSection = null;
      author = trimmed.replace(/^#author\s*/i, '').trim();
      continue;
    }
    if (/^#category(?:\s|$)/i.test(trimmed)) {
      inChordsBlock = false;
      currentSection = null;
      category = trimmed.replace(/^#category\s*/i, '').trim();
      continue;
    }
    if (/^#capo(?:\s|$)/i.test(trimmed)) {
      inChordsBlock = false;
      currentSection = null;
      capo = trimmed.replace(/^#capo\s*/i, '').trim() || undefined;
      continue;
    }
    if (/^#chords(?:\s|$)/i.test(trimmed)) {
      inChordsBlock = true;
      currentSection = null;
      continue;
    }
    if (/^#verse(?:\s|$)/i.test(trimmed)) {
      inChordsBlock = false;
      currentSection = { kind: 'verse', lines: [] };
      sections.push(currentSection);
      continue;
    }
    if (/^#chorus(?:\s|$)/i.test(trimmed)) {
      inChordsBlock = false;
      currentSection = { kind: 'chorus', lines: [] };
      sections.push(currentSection);
      continue;
    }

    if (inChordsBlock || !currentSection) continue;
    if (trimmed !== '') {
      currentSection.lines.push(rawLine.trimEnd());
    }
  }

  interface ParsedLine {
    chords: string;
    lyric: string;
  }

  interface ProcessedSection {
    kind: SectionKind;
    isRef: boolean;
    lines: ParsedLine[];
  }

  const processedSections: ProcessedSection[] = [];
  let firstChord = '';
  let firstChorus: { firstLine: string; signature: string } | null = null;

  for (const section of sections) {
    if (section.lines.length === 0) continue;

    const parsedLines: ParsedLine[] = [];
    for (const secLine of section.lines) {
      const tildeIdx = secLine.indexOf('~');
      if (tildeIdx === -1) {
        const lyric = secLine.trim();
        if (lyric) parsedLines.push({ chords: '', lyric });
        continue;
      }

      const lyric = secLine.slice(0, tildeIdx).trim();
      const chords = normalizeChordLine(secLine.slice(tildeIdx + 1));
      if (chords && !firstChord) {
        firstChord = chords.split(/\s+/)[0] || '';
      }
      if (chords || lyric) {
        parsedLines.push({ chords, lyric });
      }
    }

    if (parsedLines.length === 0) continue;

    if (section.kind === 'chorus') {
      const rawLyricsOnly = parsedLines.map((l) => l.lyric).filter(Boolean);
      const sectionSig = parsedLines.map((l) => `${l.chords}|${l.lyric}`).join('\n');

      if (
        firstChorus &&
        (isTruncatedChorusRepeat(rawLyricsOnly, firstChorus.firstLine) ||
          sectionSig === firstChorus.signature)
      ) {
        processedSections.push({ kind: 'chorus', isRef: true, lines: [] });
        continue;
      }

      if (!firstChorus && rawLyricsOnly.length > 0) {
        firstChorus = {
          firstLine: rawLyricsOnly[0],
          signature: sectionSig,
        };
      }
    }

    processedSections.push({ kind: section.kind, isRef: false, lines: parsedLines });
  }

  // Detect repeatable chord patterns (>= 2 leading chorded lines) per section kind
  const activePattern: Record<SectionKind, { defIndex: number; chords: string[] } | null> = {
    verse: null,
    chorus: null,
  };

  for (const kind of ['verse', 'chorus'] as const) {
    for (let i = 0; i < processedSections.length; i++) {
      const sec = processedSections[i];
      if (sec.kind !== kind || sec.isRef) continue;

      const leadingChords: string[] = [];
      for (const l of sec.lines) {
        if (!l.chords) break;
        leadingChords.push(l.chords);
      }
      if (leadingChords.length < 2) continue;

      const hasLaterMatch = processedSections.some((other, j) => {
        if (j <= i || other.kind !== kind || other.isRef) return false;
        if (other.lines.length < leadingChords.length) return false;
        return leadingChords.every(
          (ch, idx) => other.lines[idx].chords === ch && other.lines[idx].lyric !== ''
        );
      });

      if (hasLaterMatch) {
        activePattern[kind] = { defIndex: i, chords: leadingChords };
        break;
      }
    }
  }

  const bodyLines: string[] = [];

  for (let i = 0; i < processedSections.length; i++) {
    const sec = processedSections[i];
    if (sec.isRef) {
      bodyLines.push('[^ref]');
      continue;
    }

    bodyLines.push(sec.kind === 'chorus' ? '[ref]' : '[zwr]');
    const pat = activePattern[sec.kind];
    const patLen = pat ? pat.chords.length : 0;

    if (pat && i === pat.defIndex) {
      bodyLines.push(`@pattern ${sec.kind}`);
      for (let k = 0; k < patLen; k++) {
        const l = sec.lines[k];
        if (l.chords) bodyLines.push(l.chords);
        if (l.lyric) bodyLines.push(l.lyric);
      }
      if (sec.lines.length > patLen) {
        bodyLines.push('@end');
      }
      for (let k = patLen; k < sec.lines.length; k++) {
        const l = sec.lines[k];
        if (l.chords) bodyLines.push(l.chords);
        if (l.lyric) bodyLines.push(l.lyric);
      }
      continue;
    }

    const matchesPattern =
      pat &&
      i > pat.defIndex &&
      sec.lines.length >= patLen &&
      pat.chords.every((ch, idx) => sec.lines[idx].chords === ch && sec.lines[idx].lyric !== '');

    if (matchesPattern && pat) {
      bodyLines.push(`@repeat ${sec.kind}`);
      for (let k = 0; k < patLen; k++) {
        bodyLines.push(sec.lines[k].lyric);
      }
      bodyLines.push('@end');
      for (let k = patLen; k < sec.lines.length; k++) {
        const l = sec.lines[k];
        if (l.chords) bodyLines.push(l.chords);
        if (l.lyric) bodyLines.push(l.lyric);
      }
      continue;
    }

    for (const l of sec.lines) {
      if (l.chords) bodyLines.push(l.chords);
      if (l.lyric) bodyLines.push(l.lyric);
    }
  }

  const resolvedTitle = title || 'Bez tytułu';
  const resolvedArtist = author || 'Nieznany wykonawca';
  const resolvedKey = firstChord || options.fallbackKey || 'C';
  const slug = options.slug || slugifyPolish(resolvedTitle);

  const mappedCategory = category
    ? (options.categoryMap?.[category] ?? category).trim()
    : '';

  const tagsSet = new Set<string>();
  if (mappedCategory) tagsSet.add(mappedCategory);
  for (const t of options.tags ?? []) {
    if (t.trim()) tagsSet.add(t.trim());
  }
  const tags = Array.from(tagsSet);

  const rawLyrics = bodyLines.join('\n');
  const tagsYaml = tags.length > 0 ? `[${tags.map(formatYamlValue).join(', ')}]` : '[]';

  const fullContent = [
    '---',
    `title: ${formatYamlValue(resolvedTitle)}`,
    `artist: ${formatYamlValue(resolvedArtist)}`,
    `key: ${formatYamlValue(resolvedKey)}`,
    `tags: ${tagsYaml}`,
    '---',
    rawLyrics,
  ].join('\n');

  return {
    slug,
    title: resolvedTitle,
    artist: resolvedArtist,
    key: resolvedKey,
    tags,
    ...(capo ? { capo } : {}),
    rawLyrics,
    fullContent,
  };
}
