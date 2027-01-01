import type { BootcampOptions, RepoFacts, RepoInfo, ScanResult } from "./types.js";
import { collectGuidanceEvidence, type GuidanceEvidence } from "./evidence.js";

export interface AnalysisManifest {
  schemaVersion: 1;
  generatedAt: string;
  durationMs: number;
  repository: {
    fullName: string;
    url: string;
    branch: string;
    commitSha: string | null;
  };
  options: {
    focus: BootcampOptions["focus"];
    audience: BootcampOptions["audience"];
    format: string;
    maxFiles: number;
    style: string;
    subdir?: string;
    agent?: BootcampOptions["agent"];
  };
  scan: {
    filesScanned: number;
    /** The scan stopped at `options.maxFiles`, so the kit covers part of the repository. */
    scanTruncated: boolean;
    /** Some files or directories could not be read. */
    scanWalkIncomplete: boolean;
    keyFilesRead: number;
    languages: string[];
    frameworks: string[];
    packageManager: string | null;
  };
  analysis: {
    model: string;
    toolCalls: number;
    confidence: string;
    /** The model's own confidence, when path checking lowered it. */
    reportedConfidence?: string;
    /** Repository paths named during analysis that the checkout lacks. */
    pathCheck?: { checked: number; missing: Array<{ path: string; field: string }> };
    evidenceSources: string[];
    evidence: Array<{
      path: string;
      lineStart: number;
      lineEnd: number | null;
      kind: "repository-file";
      contentScope: "loaded-prefix" | "not-loaded";
    }>;
    guidanceEvidence: GuidanceEvidence;
  };
}

function collectFactSources(facts: RepoFacts): string[] {
  const sources = new Set<string>();
  const add = (values: string[] | undefined): void => {
    for (const value of values ?? []) {
      if (value.trim()) sources.add(value.trim());
    }
  };

  add(facts.sources);
  add(facts.quickstart?.sources);
  add(facts.structure?.sources);
  add(facts.ci?.sources);
  add(facts.contrib?.sources);
  add(facts.architecture?.sources);
  add(facts.runbook?.sources);
  for (const task of facts.firstTasks ?? []) add(task.files);
  return [...sources].sort();
}

export function createAnalysisManifest(params: {
  repoInfo: RepoInfo;
  scanResult: ScanResult;
  facts: RepoFacts;
  options: BootcampOptions;
  format: string;
  durationMs: number;
  model: string;
  toolCalls: number;
}): AnalysisManifest {
  const { repoInfo, scanResult, facts, options } = params;
  const evidenceSources = collectFactSources(facts);
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    durationMs: params.durationMs,
    repository: {
      fullName: repoInfo.fullName,
      url: repoInfo.url,
      branch: repoInfo.branch,
      commitSha: repoInfo.commitSha ?? null,
    },
    options: {
      focus: options.focus,
      audience: options.audience,
      format: params.format,
      maxFiles: options.maxFiles,
      style: options.style ?? "oss",
      ...(options.subdir ? { subdir: options.subdir } : {}),
      ...(options.agent ? { agent: options.agent } : {}),
    },
    scan: {
      filesScanned: scanResult.files.length,
      scanTruncated: scanResult.scanTruncated === true,
      scanWalkIncomplete: scanResult.scanWalkIncomplete === true,
      keyFilesRead: scanResult.keySourceFiles.size,
      languages: scanResult.stack.languages,
      frameworks: scanResult.stack.frameworks,
      packageManager: scanResult.stack.packageManager,
    },
    analysis: {
      model: params.model,
      toolCalls: params.toolCalls,
      confidence: facts.confidence ?? "unknown",
      ...(facts.pathCheck?.reportedConfidence &&
      facts.pathCheck.reportedConfidence !== facts.confidence
        ? { reportedConfidence: facts.pathCheck.reportedConfidence }
        : {}),
      ...(facts.pathCheck
        ? {
            pathCheck: {
              checked: facts.pathCheck.checked,
              missing: facts.pathCheck.missing.map((entry) => ({ ...entry })),
            },
          }
        : {}),
      evidenceSources,
      evidence: evidenceSources.map((path) => {
        const content = scanResult.keySourceFiles.get(path);
        return {
          path,
          lineStart: 1,
          lineEnd: content === undefined ? null : content.split(/\r?\n/).length,
          kind: "repository-file" as const,
          contentScope: content === undefined ? "not-loaded" : "loaded-prefix",
        };
      }),
      guidanceEvidence: collectGuidanceEvidence(facts, scanResult),
    },
  };
}
