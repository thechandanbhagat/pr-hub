"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const vitest_1 = require("vitest");
const AIProvider_1 = require("../../../src/ai/AIProvider");
// @group TestHelpers : Concrete subclass that exposes protected methods for testing
class TestProvider extends AIProvider_1.BaseAIProvider {
    getName() { return 'test'; }
    async isAvailable() { return true; }
    async query(_prompt) { return ''; }
    // Expose protected methods under public aliases
    buildPrompt(pr, files, total) {
        return this.buildCombinedReviewPrompt(pr, files, total);
    }
    parse(response, file) {
        return this.parseReviewResponse(response, file);
    }
}
// @group TestHelpers : Factory helpers
function makePR(overrides = {}) {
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
function makeFile(path = 'src/foo.ts', overrides = {}) {
    return { path, changeType: 'edit', additions: 5, deletions: 2, ...overrides };
}
const provider = new TestProvider();
// @group UnitTests : buildCombinedReviewPrompt
(0, vitest_1.describe)('buildCombinedReviewPrompt', () => {
    (0, vitest_1.it)('includes the PR title and description', () => {
        const prompt = provider.buildPrompt(makePR({ title: 'Fix bug', description: 'Fixes #123' }), []);
        (0, vitest_1.expect)(prompt).toContain('Fix bug');
        (0, vitest_1.expect)(prompt).toContain('Fixes #123');
    });
    (0, vitest_1.it)('uses fallback text when description is empty', () => {
        const prompt = provider.buildPrompt(makePR({ description: '' }), []);
        (0, vitest_1.expect)(prompt).toContain('No description provided.');
    });
    (0, vitest_1.it)('includes a file section for each file', () => {
        const files = [makeFile('src/a.ts'), makeFile('src/b.ts')];
        const prompt = provider.buildPrompt(makePR(), files);
        (0, vitest_1.expect)(prompt).toContain('src/a.ts');
        (0, vitest_1.expect)(prompt).toContain('src/b.ts');
    });
    (0, vitest_1.it)('shows no-file placeholder when files array is empty', () => {
        const prompt = provider.buildPrompt(makePR(), []);
        (0, vitest_1.expect)(prompt).toContain('_No file changes available._');
    });
    (0, vitest_1.it)('omits the skipped-files note when totalFiles equals files.length', () => {
        const files = [makeFile()];
        const prompt = provider.buildPrompt(makePR(), files, 1);
        (0, vitest_1.expect)(prompt).not.toContain('Only the first');
    });
    (0, vitest_1.it)('omits the skipped-files note when totalFiles is undefined', () => {
        const prompt = provider.buildPrompt(makePR(), [makeFile()]);
        (0, vitest_1.expect)(prompt).not.toContain('Only the first');
    });
    (0, vitest_1.it)('shows a skipped-files note when totalFiles exceeds files in prompt', () => {
        const files = [makeFile('src/a.ts'), makeFile('src/b.ts')];
        const prompt = provider.buildPrompt(makePR(), files, 15);
        (0, vitest_1.expect)(prompt).toContain('Only the first 2 of 15 files');
    });
    (0, vitest_1.it)('embeds diff content when present', () => {
        const file = makeFile('src/x.ts', {
            diff: [{
                    oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: [
                        { type: 'delete', content: '-old line' },
                        { type: 'add', content: '+new line' },
                    ],
                }],
        });
        const prompt = provider.buildPrompt(makePR(), [file]);
        (0, vitest_1.expect)(prompt).toContain('-old line');
        (0, vitest_1.expect)(prompt).toContain('+new line');
    });
});
// @group UnitTests : reviewPR — combined response is markdown, not a JSON issue list
(0, vitest_1.describe)('reviewPR', () => {
    (0, vitest_1.it)('always returns an empty issues array', async () => {
        const queryProvider = new class extends TestProvider {
            async query() { return '## Overall Summary\nLooks good.\n### `src/foo.ts`\n- Minor nit'; }
        }();
        const { issues } = await queryProvider.reviewPR(makePR(), [makeFile()]);
        (0, vitest_1.expect)(issues).toEqual([]);
    });
    (0, vitest_1.it)('returns a non-empty summary extracted from the response', async () => {
        const queryProvider = new class extends TestProvider {
            async query() { return '## Overall Summary\nThe code is clean and well-tested.\n### `src/x.ts`\n- OK'; }
        }();
        const { summary } = await queryProvider.reviewPR(makePR(), [makeFile()]);
        (0, vitest_1.expect)(summary.length).toBeGreaterThan(0);
    });
});
// @group UnitTests : getReviewMarkdown
(0, vitest_1.describe)('getReviewMarkdown', () => {
    (0, vitest_1.it)('prepends a header with PR id and title', async () => {
        const queryProvider = new class extends TestProvider {
            async query() { return 'review body'; }
        }();
        const md = await queryProvider.getReviewMarkdown(makePR({ id: '7', title: 'Add tests' }), [makeFile()]);
        (0, vitest_1.expect)(md).toContain('PR #7');
        (0, vitest_1.expect)(md).toContain('Add tests');
        (0, vitest_1.expect)(md).toContain('review body');
    });
});
// @group UnitTests : parseReviewResponse
(0, vitest_1.describe)('parseReviewResponse', () => {
    const file = makeFile();
    (0, vitest_1.it)('parses a valid JSON array of issues', () => {
        const response = JSON.stringify([
            { severity: 'error', message: 'Null dereference', line: 10, category: 'Bug', suggestedFix: 'Add null check' },
            { severity: 'warning', message: 'Unused import', line: 1, category: 'Quality' },
        ]);
        const issues = provider.parse(response, file);
        (0, vitest_1.expect)(issues).toHaveLength(2);
        (0, vitest_1.expect)(issues[0].severity).toBe('error');
        (0, vitest_1.expect)(issues[0].message).toBe('Null dereference');
        (0, vitest_1.expect)(issues[0].suggestedFix).toBe('Add null check');
        (0, vitest_1.expect)(issues[1].severity).toBe('warning');
        (0, vitest_1.expect)(issues[1].suggestedFix).toBeUndefined();
    });
    (0, vitest_1.it)('fills in defaults for missing fields', () => {
        const response = '[{"message":"oops"}]';
        const [issue] = provider.parse(response, file);
        (0, vitest_1.expect)(issue.severity).toBe('info');
        (0, vitest_1.expect)(issue.line).toBe(0);
        (0, vitest_1.expect)(issue.category).toBe('General');
    });
    (0, vitest_1.it)('falls back to keyword scan when response is not JSON', () => {
        const response = 'There is an error on line 5\nThis is a warning about style';
        const issues = provider.parse(response, file);
        (0, vitest_1.expect)(issues.length).toBeGreaterThan(0);
        (0, vitest_1.expect)(issues.some((i) => i.severity === 'error')).toBe(true);
    });
    (0, vitest_1.it)('keyword scan marks non-error matches as "warning"', () => {
        const response = 'There is a warning here\nAnother issue found';
        const issues = provider.parse(response, file);
        (0, vitest_1.expect)(issues.every((i) => i.severity === 'warning')).toBe(true);
    });
    (0, vitest_1.it)('returns an empty array when response has no JSON and no keywords', () => {
        const response = 'Looks great! Ship it.';
        (0, vitest_1.expect)(provider.parse(response, file)).toEqual([]);
    });
    (0, vitest_1.it)('returns an empty array for an empty string', () => {
        (0, vitest_1.expect)(provider.parse('', file)).toEqual([]);
    });
    (0, vitest_1.it)('handles a JSON array embedded in surrounding text', () => {
        const response = 'Here is my review:\n[{"severity":"info","message":"ok","line":0,"category":"Quality"}]\nDone.';
        const issues = provider.parse(response, file);
        (0, vitest_1.expect)(issues).toHaveLength(1);
        (0, vitest_1.expect)(issues[0].severity).toBe('info');
    });
});
//# sourceMappingURL=AIProvider.test.js.map