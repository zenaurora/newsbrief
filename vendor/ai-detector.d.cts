/**
 * 手写类型声明，对应 vendored 的 ai-detector.cjs
 * （conorbronsdon/avoid-ai-writing detector/patterns.js，见 NOTICE.md）。
 * 只声明我们用到的字段，完整返回结构见上游 detector/README.md。
 */

interface AiDetectorIssue {
  type: string;
  text: string;
  severity: string;
  suggestion?: string | null;
  index?: number;
}

interface AiDetectorResult {
  /** 0~100，越高 AI 味越重（注意与 humanize.ts 的人味分方向相反） */
  score: number;
  /** Minimal / Some / Strong / Heavy，或 Empty / Too short / Text too long */
  label: string;
  issues: AiDetectorIssue[];
  stats: { wordCount?: number } & Record<string, unknown>;
  tooShort?: boolean;
  tooLong?: boolean;
  document_classification: string;
  class_probabilities: { human: number; mixed: number; ai: number };
  confidence_category: string;
}

declare const AIDetector: {
  analyzeText(
    text: string,
    options?: { contextMode?: "general" | "technical" | "marketing" | "personal" },
  ): AiDetectorResult;
  TYPE_LABELS: Record<string, string>;
  SEVERITY_LABELS: Record<string, string>;
};

export = AIDetector;
