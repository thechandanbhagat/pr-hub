import { describe, it, expect } from 'vitest';
import { BaseAIProvider } from '../../../src/ai/AIProvider';
import type { FileChange, PRDetails, ReviewIssue } from '../../../src/providers/base/types';

// @group TestHelpers : Concrete subclass that exposes protected methods for testing
class TestProvider extends BaseAIProvider {
  getName()         { return 'test'; }
  async isAvailable() { return true; }
  async query(_prompt: string) { return ''; }

  // Expose protected methods under public aliases
  buildPrompt(pr: PRDetails, files: FileChange[], total?: number) {
    return this.buildCombinedReviewPrompt(pr, files, total);
  }
  parse(response: string, file: FileChange) {
    return this.parseReviewResponse(response, file);
  }
}

// @group TestHelpers : Factory helpers
function makePR(overrides: Partial<PRDetails> = {}): PRDetails {
  return {
    id: '42',
    title: 'My PR',
    description: 'Some description',
    platformType: 'github',
    status: 'open',
    author: { id: 'u1', displayName: 'Dev' },
    repository: { id: 'r1', name: 'repo', owner: 'org', platform: 'github', fullPath: 'org/repo', url: '' },
    createdAt: new Date(),
    updatedAt: new Date(),
    url: '',
    sourceBranch: 'feature',
    targetBranch: 'main',
    reviewers: [],
    ...overrides,
  };
}

function makeFile(path = 'src/foo.ts', overrides: Partial<FileChange> = {}): FileChange {
  return { path, changeType: 'edit', additions: 5, deletions: 2, ...overrides };
}

const provider = new TestProvider();

// @group UnitTests : buildCombinedReviewPrompt
describe('buildCombinedReviewPrompt', () => {
  it('includes the PR title and description', () => {
    const prompt = provider.buildPrompt(makePR({ title: 'Fix bug', description: 'Fixes #123' }), []);
    expect(prompt).toContain('Fix bug');
    expect(prompt).toContain('Fixes #123');
  });

  it('uses fallback text when description is empty', () => {
    const prompt = provider.buildPrompt(makePR({ description: '' }), []);
    expect(prompt).toContain('No description provided.');
  });

  it('includes a file section for each file', () => {
    const files = [makeFile('src/a.ts'), makeFile('src/b.ts')];
    const prompt = provider.buildPrompt(makePR(), files);
    expect(prompt).toContain('src/a.ts');
    expect(prompt).toContain('src/b.ts');
  });

  it('shows no-file placeholder when files array is empty', () => {
    const prompt = provider.buildPrompt(makePR(), []);
    expect(prompt).toContain('_No file changes available._');
  });

  it('omits the skipped-files note when totalFiles equals files.length', () => {
    const files = [makeFile()];
    const prompt = provider.buildPrompt(makePR(), files, 1);
    expect(prompt).not.toContain('Only the first');
  });

  it('omits the skipped-files note when totalFiles is undefined', () => {
    const prompt = provider.buildPrompt(makePR(), [makeFile()]);
    expect(prompt).not.toContain('Only the first');
  });

  it('shows a skipped-files note when totalFiles exceeds files in prompt', () => {
    const files = [makeFile('src/a.ts'), makeFile('src/b.ts')];
    const prompt = provider.buildPrompt(makePR(), files, 15);
    expect(prompt).toContain('Only the first 2 of 15 files');
  });

  it('embeds diff content when present', () => {
    const file = makeFile('src/x.ts', {
      diff: [{
        oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: [
          { type: 'delete', content: '-old line' },
          { type: 'add',    content: '+new line' },
        ],
      }],
    });
    const prompt = provider.buildPrompt(makePR(), [file]);
    expect(prompt).toContain('-old line');
    expect(prompt).toContain('+new line');
  });
});

// @group UnitTests : reviewPR — combined response is markdown, not a JSON issue list
describe('reviewPR', () => {
  it('always returns an empty issues array', async () => {
    const queryProvider = new class extends TestProvider {
      async query() { return '## Overall Summary\nLooks good.\n### `src/foo.ts`\n- Minor nit'; }
    }();
    const { issues } = await queryProvider.reviewPR(makePR(), [makeFile()]);
    expect(issues).toEqual([]);
  });

  it('returns a non-empty summary extracted from the response', async () => {
    const queryProvider = new class extends TestProvider {
      async query() { return '## Overall Summary\nThe code is clean and well-tested.\n### `src/x.ts`\n- OK'; }
    }();
    const { summary } = await queryProvider.reviewPR(makePR(), [makeFile()]);
    expect(summary.length).toBeGreaterThan(0);
  });
});

// @group UnitTests : getReviewMarkdown
describe('getReviewMarkdown', () => {
  it('prepends a header with PR id and title', async () => {
    const queryProvider = new class extends TestProvider {
      async query() { return 'review body'; }
    }();
    const md = await queryProvider.getReviewMarkdown(makePR({ id: '7', title: 'Add tests' }), [makeFile()]);
    expect(md).toContain('PR #7');
    expect(md).toContain('Add tests');
    expect(md).toContain('review body');
  });
});

// @group UnitTests : parseReviewResponse
describe('parseReviewResponse', () => {
  const file = makeFile();

  it('parses a valid JSON array of issues', () => {
    const response = JSON.stringify([
      { severity: 'error', message: 'Null dereference', line: 10, category: 'Bug', suggestedFix: 'Add null check' },
      { severity: 'warning', message: 'Unused import', line: 1, category: 'Quality' },
    ]);
    const issues = provider.parse(response, file);
    expect(issues).toHaveLength(2);
    expect(issues[0].severity).toBe('error');
    expect(issues[0].message).toBe('Null dereference');
    expect(issues[0].suggestedFix).toBe('Add null check');
    expect(issues[1].severity).toBe('warning');
    expect(issues[1].suggestedFix).toBeUndefined();
  });

  it('fills in defaults for missing fields', () => {
    const response = '[{"message":"oops"}]';
    const [issue] = provider.parse(response, file);
    expect(issue.severity).toBe('info');
    expect(issue.line).toBe(0);
    expect(issue.category).toBe('General');
  });

  it('falls back to keyword scan when response is not JSON', () => {
    const response = 'There is an error on line 5\nThis is a warning about style';
    const issues = provider.parse(response, file);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.some((i: ReviewIssue) => i.severity === 'error')).toBe(true);
  });

  it('keyword scan marks non-error matches as "warning"', () => {
    const response = 'There is a warning here\nAnother issue found';
    const issues = provider.parse(response, file);
    expect(issues.every((i: ReviewIssue) => i.severity === 'warning')).toBe(true);
  });

  it('returns an empty array when response has no JSON and no keywords', () => {
    const response = 'Looks great! Ship it.';
    expect(provider.parse(response, file)).toEqual([]);
  });

  it('returns an empty array for an empty string', () => {
    expect(provider.parse('', file)).toEqual([]);
  });

  it('handles a JSON array embedded in surrounding text', () => {
    const response = 'Here is my review:\n[{"severity":"info","message":"ok","line":0,"category":"Quality"}]\nDone.';
    const issues = provider.parse(response, file);
    expect(issues).toHaveLength(1);
    expect(issues[0].severity).toBe('info');
  });
});
