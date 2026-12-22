import { describe, expect, test } from 'vitest';
import { comparePlans, findMissingTranslations } from '../../scripts/check-docs.mjs';

const en = '# Plan\n\n## A\n\n| **M0** | Docs | ✅ Done |\n| **M1** | Base | Pending |\n';
const pt = '# Plano\n\n## A\n\n| **M0** | Docs | ✅ Concluído |\n| **M1** | Base | Pendente |\n';

describe('comparePlans', () => {
  test('accepts equivalent versions', () => {
    expect(comparePlans(en, pt)).toEqual([]);
  });

  test('reports a milestone with a different status', () => {
    expect(comparePlans(en.replace('Pending', '✅ Done'), pt)).toEqual([
      expect.stringContaining('M1'),
    ]);
  });

  test('reports a milestone missing from the translation', () => {
    expect(comparePlans(en, pt.replace(/\| \*\*M1.*\n/, ''))).toEqual([
      expect.stringContaining('M1'),
    ]);
  });

  test('reports an unknown status instead of ignoring it', () => {
    expect(comparePlans(en.replace('Pending', 'Maybe'), pt)).toEqual([
      expect.stringContaining('Maybe'),
    ]);
  });

  test('reports a table without milestones', () => {
    expect(comparePlans('# Plan\n', '# Plano\n')).toEqual([
      expect.stringContaining('no milestones'),
    ]);
  });

  test('reports a different number of headings', () => {
    expect(comparePlans(`${en}\n### B\n`, pt)).toEqual([expect.stringContaining('headings')]);
  });

  test('ignores lines that look like headings inside code blocks', () => {
    expect(comparePlans(`${en}\n\`\`\`sh\n# comment\n\`\`\`\n`, pt)).toEqual([]);
  });
});

describe('findMissingTranslations', () => {
  test('accepts pairs and the bilingual index', () => {
    expect(findMissingTranslations(['plan.md', 'plan.pt-BR.md', 'decisions/README.md'])).toEqual(
      [],
    );
  });

  test('reports a file without its pair, in both directions', () => {
    expect(findMissingTranslations(['a.md', 'b.pt-BR.md'])).toEqual([
      expect.stringContaining('a.pt-BR.md'),
      expect.stringContaining('b.md'),
    ]);
  });
});
