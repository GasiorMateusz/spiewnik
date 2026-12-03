#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { formatSngToSpiewnik, slugifyPolish } from '../src/lib/sngParser.ts';

function extractFrontmatterTitle(raw: string): string {
  const match = raw.replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return '';
  const titleLine = match[1].split(/\r?\n/).find((l) => /^title\s*:/i.test(l));
  if (!titleLine) return '';
  return titleLine.slice(titleLine.indexOf(':') + 1).trim().replace(/^['"]|['"]$/g, '');
}

interface ImportSngOptions {
  sourceDir: string;
  outDir: string;
  categoriesFile?: string;
  extraTags: string[];
  overwrite: boolean;
  dryRun: boolean;
}

function parseCliArgs(args: string[]): ImportSngOptions {
  const options: ImportSngOptions = {
    sourceDir: '',
    outDir: 'songs',
    extraTags: [],
    overwrite: false,
    dryRun: false,
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg === '--source' || arg === '-s') {
      options.sourceDir = args[++i] ?? '';
    } else if (arg === '--out' || arg === '-o') {
      options.outDir = args[++i] ?? 'songs';
    } else if (arg === '--categories' || arg === '-c') {
      options.categoriesFile = args[++i];
    } else if (arg === '--tag' || arg === '--tags') {
      const raw = args[++i] ?? '';
      options.extraTags = raw.split(',').map((t) => t.trim()).filter(Boolean);
    } else if (arg === '--overwrite' || arg === '-w') {
      options.overwrite = true;
    } else if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (!arg.startsWith('-') && !options.sourceDir) {
      options.sourceDir = arg;
    }
  }

  return options;
}

function printHelp() {
  console.log(`
Użycie:
  npm run import:sng -- --source <katalog_z_sng> [opcje]

Opcje:
  --source, -s <katalog>     Katalog źródłowy z plikami .sng
  --out, -o <katalog>        Katalog docelowy (domyślnie: songs)
  --categories, -c <plik>    Plik categories.json (domyślnie: <source>/categories.json)
  --tag, --tags <tagi>       Dodatkowe tagi rozdzielone przecinkami
  --overwrite, -w            Nadpisuj istniejące pliki (domyślnie: pomija)
  --dry-run                  Symulacja bez zapisu plików
  --help, -h                 Wyświetla tę pomoc
`);
}

function collectFiles(dir: string, ext: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(fullPath, ext));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(ext)) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

function normalizeKey(text: string): string {
  return slugifyPolish(text);
}

function loadExistingCatalog(outDir: string): {
  slugs: Set<string>;
  titleKeys: Set<string>;
} {
  const slugs = new Set<string>();
  const titleKeys = new Set<string>();

  for (const filePath of collectFiles(outDir, '.txt')) {
    const slug = path.basename(filePath, '.txt').toLowerCase();
    slugs.add(slug);

    const raw = fs.readFileSync(filePath, 'utf8');
    const title = extractFrontmatterTitle(raw);
    if (title) {
      titleKeys.add(normalizeKey(title));
    }
  }

  return { slugs, titleKeys };
}

function loadCategoryMap(sourceDir: string, explicitPath?: string): Record<string, string> {
  const candidate = explicitPath || path.join(sourceDir, 'categories.json');
  if (!fs.existsSync(candidate)) return {};

  try {
    const raw = fs.readFileSync(candidate, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return parsed as Record<string, string>;
    }
  } catch (err: any) {
    console.warn(`⚠️ Nie udało się wczytać ${candidate}: ${err.message}`);
  }
  return {};
}

function main() {
  const options = parseCliArgs(process.argv.slice(2));
  if (!options.sourceDir) {
    console.error('❌ Podaj katalog źródłowy przez --source <katalog>.');
    printHelp();
    process.exit(1);
  }

  const sourceDir = path.resolve(options.sourceDir);
  const outDir = path.resolve(options.outDir);

  if (!fs.existsSync(sourceDir)) {
    console.error(`❌ Katalog źródłowy nie istnieje: ${sourceDir}`);
    process.exit(1);
  }

  if (!options.dryRun && !fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  const categoryMap = loadCategoryMap(sourceDir, options.categoriesFile);
  const existing = loadExistingCatalog(outDir);
  const sngFiles = collectFiles(sourceDir, '.sng');

  console.log(`📂 Źródło: ${sourceDir} (${sngFiles.length} plików .sng)`);
  console.log(`📁 Cel: ${outDir} (istniejących .txt: ${existing.slugs.size})`);
  if (Object.keys(categoryMap).length > 0) {
    console.log(`🏷️  Załadowano mapę kategorii (${Object.keys(categoryMap).length} wpisów)`);
  }

  let imported = 0;
  let skippedExisting = 0;
  let skippedBatchDup = 0;
  const writtenSlugs = new Set<string>();
  const categoryCounts = new Map<string, number>();

  for (const sngPath of sngFiles) {
    const rawSng = fs.readFileSync(sngPath, 'utf8');
    const parsed = formatSngToSpiewnik(rawSng, {
      categoryMap,
      tags: options.extraTags,
    });

    const slugLower = parsed.slug.toLowerCase();
    const titleKey = normalizeKey(parsed.title);

    if (!options.overwrite && (existing.slugs.has(slugLower) || existing.titleKeys.has(titleKey))) {
      skippedExisting++;
      continue;
    }

    if (writtenSlugs.has(slugLower)) {
      skippedBatchDup++;
      console.warn(`⚠️ Pominięto duplikat w paczce: "${parsed.title}" (${parsed.slug}.txt)`);
      continue;
    }

    writtenSlugs.add(slugLower);
    for (const tag of parsed.tags) {
      categoryCounts.set(tag, (categoryCounts.get(tag) ?? 0) + 1);
    }

    const outPath = path.join(outDir, `${parsed.slug}.txt`);
    if (!options.dryRun) {
      fs.writeFileSync(outPath, parsed.fullContent, 'utf8');
    }
    imported++;
  }

  console.log('\n📊 Podsumowanie:');
  console.log(`   ${options.dryRun ? 'Do zapisania (dry-run)' : 'Zaimportowano'}: ${imported}`);
  console.log(`   Pominięto (już istniejące): ${skippedExisting}`);
  if (skippedBatchDup > 0) {
    console.log(`   Pominięto (duplikaty w źródle): ${skippedBatchDup}`);
  }
  console.log('\n🏷️  Kategorie (tagi):');
  for (const [cat, count] of Array.from(categoryCounts.entries()).sort((a, b) => b[1] - a[1])) {
    console.log(`   - ${cat}: ${count}`);
  }
}

main();
