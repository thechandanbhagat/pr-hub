import { FileChange, PRDetails, ReviewIssue } from '../providers/base/types';

/**
 * Interface for AI providers that can perform code reviews
 */
export interface IAIProvider {
  /**
   * Check if the provider is available and configured
   */
  isAvailable(): Promise<boolean>;

  /**
   * Get the provider name
   */
  getName(): string;

  /**
   * Send a prompt to the AI and get a response
   */
  query(prompt: string): Promise<string>;

  /**
   * Review a file and return issues
   */
  reviewFile(file: FileChange, prContext: PRDetails): Promise<ReviewIssue[]>;

  /**
   * Review entire PR
   */
  reviewPR(prDetails: PRDetails, files: FileChange[]): Promise<{
    issues: ReviewIssue[];
    summary: string;
  }>;
}

/**
 * Base AI Provider with common functionality
 */
export abstract class BaseAIProvider implements IAIProvider {
  abstract isAvailable(): Promise<boolean>;
  abstract getName(): string;
  abstract query(prompt: string): Promise<string>;

  async reviewFile(file: FileChange, prContext: PRDetails): Promise<ReviewIssue[]> {
    const prompt = this.buildFileReviewPrompt(file, prContext);
    const response = await this.query(prompt);
    return this.parseReviewResponse(response, file);
  }

  async reviewPR(prDetails: PRDetails, files: FileChange[]): Promise<{
    issues: ReviewIssue[];
    summary: string;
  }> {
    const allIssues: ReviewIssue[] = [];
    
    // Review summary
    const summaryPrompt = this.buildPRSummaryPrompt(prDetails, files);
    const summary = await this.query(summaryPrompt);

    // Review each file (limit to first 10)
    for (const file of files.slice(0, 10)) {
      try {
        const fileIssues = await this.reviewFile(file, prDetails);
        allIssues.push(...fileIssues);
      } catch (error) {
        console.warn(`Failed to review ${file.path}:`, error);
      }
    }

    return { issues: allIssues, summary };
  }

  protected buildFileReviewPrompt(file: FileChange, prContext: PRDetails): string {
    return `Review this code change from Pull Request: ${prContext.title}

File: ${file.path}
Change Type: ${file.changeType}
Lines: +${file.additions} -${file.deletions}

${file.diff ? `Changes:\n${file.diff.map(h => h.lines.map(l => l.content).join('\n')).join('\n')}` : 'No diff available'}

Please analyze this code change and identify:
1. Potential bugs or errors
2. Security vulnerabilities
3. Performance issues
4. Code quality concerns
5. Best practice violations

Format your response as JSON array of issues:
[
  {
    "severity": "error|warning|info",
    "message": "Description of the issue",
    "line": <line_number>,
    "category": "Bug|Security|Performance|Quality",
    "suggestedFix": "How to fix it"
  }
]`;
  }

  protected buildPRSummaryPrompt(prDetails: PRDetails, files: FileChange[]): string {
    const fileList = files.map(f => `- ${f.path} (+${f.additions} -${f.deletions})`).join('\n');
    
    return `Provide a summary review for this Pull Request:

Title: ${prDetails.title}
Description: ${prDetails.description || 'No description'}
Files Changed: ${files.length}

${fileList}

Please provide a concise summary covering:
1. Overall code quality
2. Major concerns or risks
3. Positive aspects
4. Recommendations

Keep the summary under 300 words.`;
  }

  protected parseReviewResponse(response: string, file: FileChange): ReviewIssue[] {
    const issues: ReviewIssue[] = [];

    try {
      // Try to extract JSON from response
      const jsonMatch = response.match(/\[[\s\S]*\]/);
      if (jsonMatch) {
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
      }

      // Fallback: parse line by line
      const lines = response.split('\n');
      for (const line of lines) {
        if (line.includes('error') || line.includes('warning') || line.includes('issue')) {
          issues.push({
            severity: line.toLowerCase().includes('error') ? 'error' : 'warning',
            message: line.trim(),
            line: 0,
            category: 'General'
          });
        }
      }
    } catch (error) {
      console.error('Failed to parse review response:', error);
    }

    return issues;
  }
}
