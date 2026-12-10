export const AI_SONG_PROMPT = `Przeanalizuj utwór z podanego linku (YouTube lub dowolnej strony) i zwróć WYŁĄCZNIE jeden poprawny obiekt JSON, bez Markdownu ani komentarza, w tym schemacie:

{
  "title": "Tytuł utworu",
  "artist": "Wykonawca lub autor",
  "key": "Tonacja, np. G lub Am (opcjonalnie)",
  "tags": ["rock", "ognisko"],
  "rawLyrics": "[Zwrotka 1]\\nG        D\\nTekst utworu"
}

Zasady:
- Wypełnij "title" i "artist"; jeśli nie da się ustalić wykonawcy, wpisz "Nieznany wykonawca".
- "key" i "tags" są opcjonalne. "tags" musi być tablicą tekstów.
- "rawLyrics" musi być tekstem w formacie śpiewnika: nagłówki sekcji w nawiasach kwadratowych (np. [Zwrotka 1], [Refren]), a akordy w osobnych liniach bezpośrednio nad odpowiadającymi im wersami. Zapisuj nowe linie jako \\n, aby JSON był poprawny.
- Nie kopiuj ani nie transkrybuj chronionego prawem autorskim tekstu piosenki lub aranżacji z linku. Wypełnij "rawLyrics" wyłącznie treścią z domeny publicznej, dostarczoną przez użytkownika lub objętą wyraźną zgodą/licencją; w pozostałych przypadkach ustaw "rawLyrics" na pusty tekst "". Nie wymyślaj brakujących treści.
- Nie dodawaj żadnych pól poza "title", "artist", "key", "tags" i "rawLyrics". Jeśli opcjonalnej wartości nie da się ustalić, pomiń pole albo użyj pustej wartości.

Link do utworu: `;

export interface PastedSong {
  title: string;
  artist: string;
  key: string;
  tags: string[];
  rawLyrics: string;
}

function optionalString(record: Record<string, unknown>, field: string): string {
  const value = record[field];
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    throw new Error(`Pole "${field}" musi być tekstem.`);
  }
  return value;
}

export function parsePastedSongJson(input: string): PastedSong {
  const trimmedInput = input.trim();
  if (!trimmedInput) {
    throw new Error('Wklej JSON utworu.');
  }

  const jsonText = trimmedInput
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');

  let value: unknown;
  try {
    value = JSON.parse(jsonText);
  } catch {
    throw new Error('Niepoprawny JSON. Skopiuj cały obiekt JSON z odpowiedzi AI.');
  }

  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('JSON musi zawierać jeden obiekt utworu.');
  }

  const record = value as Record<string, unknown>;
  if (typeof record.title !== 'string' || !record.title.trim()) {
    throw new Error('JSON musi zawierać niepuste pole "title".');
  }

  const artist = optionalString(record, 'artist');
  const key = optionalString(record, 'key');
  const rawLyrics = optionalString(
    record,
    record.rawLyrics === undefined ? 'lyrics' : 'rawLyrics'
  );
  const tagValue = record.tags;
  let tags: string[] = [];

  if (tagValue !== undefined && tagValue !== null) {
    if (typeof tagValue === 'string') {
      tags = tagValue.split(',').map((tag) => tag.trim()).filter(Boolean);
    } else if (
      Array.isArray(tagValue) &&
      tagValue.every((tag): tag is string => typeof tag === 'string')
    ) {
      tags = tagValue.map((tag) => tag.trim()).filter(Boolean);
    } else {
      throw new Error('Pole "tags" musi być tablicą tekstów.');
    }
  }

  return {
    title: record.title.trim(),
    artist: artist.trim(),
    key: key.trim(),
    tags,
    rawLyrics: rawLyrics.trim(),
  };
}
