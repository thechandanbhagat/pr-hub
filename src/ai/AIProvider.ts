import { FileChange, PRDetails, ReviewIssue } from '../providers/base/types';
import { ReviewLogger } from '../utils/ReviewLogger';

// @group Types : AI provider interfaces and base implementation

/**
 * Interface for AI providers that can perform code reviews
 */
export interface IAIProvider {
  isAvailable(): Promise<boolean>;
  getName(): string;
  query(prompt: string): Promise<string>;
  queryStream(prompt: string, onChunk: (chunk: string) => void): Promise<void>;
  reviewFile(file: FileChange, prContext: PRDetails): Promise<ReviewIssue[]>;
  reviewPR(prDetails: PRDetails, files: FileChange[]): Promise<{ issues: ReviewIssue[]; summary: string }>;
  reviewPRStream(prDetails: PRDetails, files: FileChange[], onChunk: (chunk: string) => void): Promise<void>;
  /** Single-request, returns raw markdown — preferred over reviewPRStream */
  getReviewMarkdown(prDetails: PRDetails, files: FileChange[]): Promise<string>;
}

// @group Constants : Limits to keep prompts within model token budgets
/** Maximum diff lines included per file before truncation. */
const MAX_DIFF_LINES_PER_FILE = 120;
/** Maximum number of files included in a single combined review prompt. */
const MAX_FILES_PER_REVIEW = 10;

/**
 * Base AI Provider with common functionality.
 *
 * ## Request budget
 * Both `reviewPR` and `reviewPRStream` now issue exactly **ONE** API call that
 * covers the PR summary AND all file reviews.  The previous design issued N+1
 * calls (1 summary + 1 per file), which burned premium quota rapidly when using
 * paid models such as Claude Opus.
 */
export abstract class BaseAIProvider implements IAIProvider {
  abstract isAvailable(): Promise<boolean>;
  abstract getName(): string;
  abstract query(prompt: string): Promise<string>;

  // @group Streaming : Default streaming implementation
  async queryStream(prompt: string, onChunk: (chunk: string) => void): Promise<void> {
    const result = await this.query(prompt);
    onChunk(result);
  }

  // @group Review : Single-file review (used when called individually)
  async reviewFile(file: FileChange, prContext: PRDetails): Promise<ReviewIssue[]> {
    const prompt = this.buildFileReviewPrompt(file, prContext);
    const response = await this.query(prompt);
    return this.parseReviewResponse(response, file);
  }

  // @group Review : Full PR review — ONE combined request
  async reviewPR(
    prDetails: PRDetails,
    files: FileChange[]
  ): Promise<{ issues: ReviewIssue[]; summary: string }> {
    const limitedFiles = files.slice(0, MAX_FILES_PER_REVIEW);
    const prompt = this.buildCombinedReviewPrompt(prDetails, limitedFiles, files.length);
    const response = await this.query(prompt);

    // The combined prompt returns markdown, not a JSON issue array.
    // Per-file issue parsing is only valid for single-file reviewFile() calls.
    const summary = this.extractSummarySection(response) || response.slice(0, 600);
    return { issues: [], summary };
  }

  // @group Review : Single non-streaming request — preferred entry point
  async getReviewMarkdown(prDetails: PRDetails, files: FileChange[]): Promise<string> {
    const limitedFiles = files.slice(0, MAX_FILES_PER_REVIEW);
    const skipped = files.length - limitedFiles.length;

    if (skipped > 0) {
      ReviewLogger.log(`Reviewing first ${MAX_FILES_PER_REVIEW} of ${files.length} files`, 'info');
    }

    const prompt = this.buildCombinedReviewPrompt(prDetails, limitedFiles, files.length);
    ReviewLogger.log(`Prompt: ${prompt.length.toLocaleString()} chars, ${limitedFiles.length} file(s)`, 'request');

    const response = await this.query(prompt);

    const header = `# AI Review: PR #${prDetails.id} — ${prDetails.title}\n\n`;
    return header + response;
  }

  // @group Review : Streaming wrapper (delegates to getReviewMarkdown)
  async reviewPRStream(
    prDetails: PRDetails,
    files: FileChange[],
    onChunk: (chunk: string) => void
  ): Promise<void> {
    const text = await this.getReviewMarkdown(prDetails, files);
    onChunk(text);
  }

  // @group PromptBuilders : Build a single prompt covering summary + all files
  protected buildCombinedReviewPrompt(prDetails: PRDetails, files: FileChange[], totalFiles?: number): string {
    const fileSection = files.length > 0
      ? files.map(f => this.buildFileSection(f)).join('\n\n')
      : '_No file changes available._';

    const skippedNote = totalFiles && totalFiles > files.length
      ? `\n> Note: Only the first ${files.length} of ${totalFiles} files are shown.`
      : '';

    return `You are an expert code reviewer. Review the following pull request in one pass.

## Pull Request
**Title:** ${prDetails.title}
**Description:** ${prDetails.description || 'No description provided.'}
**Files changed:** ${files.length}${skippedNote}

## Instructions
1. Write a concise **Overall Summary** (3–5 sentences) covering code quality, risks, and key positives.
2. For each file, write a **### \`<filename>\`** section with bullet-point feedback (bugs, security, performance, style). Skip files with no significant issues.
3. End with a **Recommendations** section listing the top 3 actions the author should take.

Keep the total response under 800 words. Be direct and actionable.

---

${fileSection}`;
  }

  private buildFileSection(file: FileChange): string {
    const diffText = this.extractDiff(file);
    return `### \`${file.path}\` (+${file.additions} -${file.deletions}) [${file.changeType}]

${diffText}`;
  }

  private extractDiff(file: FileChange): string {
    if (!file.diff || file.diff.length === 0) {
      return '_No diff available_';
    }

    const lines: string[] = [];
    for (const hunk of file.diff) {
      for (const line of hunk.lines) {
        lines.push(line.content);
        if (lines.length >= MAX_DIFF_LINES_PER_FILE) {
          lines.push(`… (diff truncated at ${MAX_DIFF_LINES_PER_FILE} lines)`);
          return '```diff\n' + lines.join('\n') + '\n```';
        }
      }
    }
    return '```diff\n' + lines.join('\n') + '\n```';
  }

  // @group PromptBuilders : Single-file review prompt (used by reviewFile)
  protected buildFileReviewPrompt(file: FileChange, prContext: PRDetails): string {
    return `Review this code change from PR: ${prContext.title}

File: ${file.path} | ${file.changeType} | +${file.additions} -${file.deletions}

${this.extractDiff(file)}

Respond as a JSON array of issues:
[{ "severity": "error|warning|info", "message": "...", "line": <n>, "category": "Bug|Security|Performance|Quality", "suggestedFix": "..." }]`;
  }

  // @group Parsing : Extract the summary block from a combined response
  private extractSummarySection(response: string): string {
    const match = response.match(/Overall Summary[\s\S]*?(?=\n###|\n##|$)/i);
    return match ? match[0].replace(/^.*Overall Summary[:\s]*/i, '').trim() : '';
  }

  // @group Parsing : Parse JSON issue array from a model response
  protected parseReviewResponse(response: string, file: FileChange): ReviewIssue[] {
    const jsonMatch = response.match(/\[[\s\S]*?\]/);
    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[0]);
        if (Array.isArray(parsed)) {
          return parsed.map(issue => ({
            severity: issue.severity || 'info',
            message: issue.message || '',
            line: issue.line || 0,
            category: issue.category || 'General',
            suggestedFix: issue.suggestedFix
          }));
        }
      } catch {
        // JSON matched but failed to parse — fall through to keyword scan
      }
    }

    // Keyword scan: applies when there is no JSON array, or the JSON was malformed
    return response
      .split('\n')
      .filter(line => /\b(error|warning|issue|bug|vulnerability)\b/i.test(line))
      .map(line => ({
        severity: /\berror\b/i.test(line) ? 'error' : 'warning' as const,
        message: line.trim(),
        line: 0,
        category: 'General'
      }));
  }
}
