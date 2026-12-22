// CI check: the English and pt-BR versions of the documentation are in step.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DOCS_DIR = fileURLToPath(new URL('../docs', import.meta.url));

/** The ADR index is a single file with links to both languages. */
const BILINGUAL_FILES = new Set([join('decisions', 'README.md')]);

/** @type {Map<string, 'pending' | 'done'>} */
const STATUSES = new Map([
  ['Pending', 'pending'],
  ['Pendente', 'pending'],
  ['✅ Done', 'done'],
  ['✅ Concluído', 'done'],
]);

/** @param {string} markdown */
function countHeadings(markdown) {
  const withoutCode = markdown.replace(/^```.*?^```/gms, '');
  return withoutCode.match(/^#{1,6} /gm)?.length ?? 0;
}

/**
 * Milestone id → text of the status column, the last one of its row.
 *
 * @param {string} markdown
 */
function readMilestones(markdown) {
  return new Map(
    [...markdown.matchAll(/^\| \*\*(M\w+)\*\* \|.*\| ([^|]+) \|$/gm)].map((match) => [
      match[1] ?? '',
      match[2] ?? '',
    ]),
  );
}

/**
 * @param {string} english
 * @param {string} portuguese
 * @returns {string[]} problems found
 */
export function comparePlans(english, portuguese) {
  const problems = [];
  const headings = [countHeadings(english), countHeadings(portuguese)];
  if (headings[0] !== headings[1]) {
    problems.push(`different number of headings: ${headings.join(' and ')}`);
  }

  const en = readMilestones(english);
  const pt = readMilestones(portuguese);
  if (en.size === 0) problems.push('no milestones found in the English plan');
  for (const id of new Set([...en.keys(), ...pt.keys()])) {
    const texts = [en.get(id) ?? 'missing', pt.get(id) ?? 'missing'];
    const [enStatus, ptStatus] = texts.map((text) => STATUSES.get(text));
    // An unknown status is a problem even when both versions have the same text.
    if (enStatus === undefined || enStatus !== ptStatus) {
      problems.push(`milestone ${id} differs: "${texts.join('" and "')}"`);
    }
  }
  return problems;
}

/**
 * @param {string[]} files Markdown files, relative to docs/
 * @returns {string[]} problems found
 */
export function findMissingTranslations(files) {
  const existing = new Set(files);
  return files
    .filter((file) => !BILINGUAL_FILES.has(file))
    .map((file) =>
      file.endsWith('.pt-BR.md')
        ? file.replace(/\.pt-BR\.md$/, '.md')
        : file.replace(/\.md$/, '.pt-BR.md'),
    )
    .filter((pair) => !existing.has(pair))
    .map((pair) => `missing file: docs/${pair}`);
}

function main() {
  const files = readdirSync(DOCS_DIR, { recursive: true, encoding: 'utf8' }).filter((file) =>
    file.endsWith('.md'),
  );
  /** @param {string} file */
  const read = (file) => readFileSync(join(DOCS_DIR, file), 'utf8');
  const problems = [
    ...findMissingTranslations(files),
    ...comparePlans(read('plan.md'), read('plan.pt-BR.md')),
  ];
  for (const problem of problems) console.error(`docs check: ${problem}`);
  if (problems.length > 0) process.exitCode = 1;
  else console.log('docs check: both language versions are in step');
}

if (import.meta.main) main();
