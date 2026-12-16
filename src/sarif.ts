/**
 * SARIF 2.1.0 Report Builder
 *
 * Converts deterministic security findings into an OASIS SARIF 2.1.0 log
 * compatible with GitHub Code Scanning and IDE diagnostics.
 */

import type { SecurityAnalysis, SecurityFinding, Severity } from "./security.js";

export type SarifLevel = "error" | "warning" | "note";

export interface SarifRule {
  id: string;
  name: string;
  shortDescription: { text: string };
  fullDescription?: { text: string };
  help?: { text: string };
  defaultConfiguration: { level: SarifLevel };
  properties: {
    category: string;
    severity: Severity;
    "security-severity": string;
    tags: string[];
  };
}

export interface SarifResult {
  ruleId: string;
  level: SarifLevel;
  message: { text: string };
  locations?: Array<{
    physicalLocation: {
      artifactLocation: { uri: string };
      region?: { startLine: number };
    };
  }>;
}

export interface SarifNotification {
  level: SarifLevel;
  message: { text: string };
}

export interface SarifInvocation {
  executionSuccessful: boolean;
  toolExecutionNotifications?: SarifNotification[];
}

export interface SarifLog {
  $schema: string;
  version: "2.1.0";
  runs: Array<{
    tool: {
      driver: {
        name: string;
        version: string;
        informationUri: string;
        rules: SarifRule[];
      };
    };
    invocations: SarifInvocation[];
    results: SarifResult[];
  }>;
}

export interface BuildSecuritySarifOptions {
  toolVersion: string;
  subdir?: string;
  /** True when the repository file walk was truncated before visiting all files. */
  scanTruncated?: boolean;
  /** True when one or more directories could not be traversed. */
  scanWalkIncomplete?: boolean;
}

const SARIF_SCHEMA_URL = "https://json.schemastore.org/sarif-2.1.0.json";
const TOOL_INFO_URI = "https://github.com/Arthur742Ramos/repo-bootcamp";

const SEVERITY_TO_LEVEL: Record<Severity, SarifLevel> = {
  critical: "error",
  high: "error",
  medium: "warning",
  low: "note",
  info: "note",
};

const SEVERITY_TO_CVSS: Record<Severity, string> = {
  critical: "9.5",
  high: "7.8",
  medium: "5.3",
  low: "3.1",
  info: "1.0",
};

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "finding"
  );
}

function buildRuleId(finding: SecurityFinding): string {
  return `bootcamp/security/${slugify(finding.category)}/${slugify(finding.title)}`;
}

function toArtifactUri(file: string, subdir?: string): string {
  const cleanFile = file
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+/, "");
  const cleanSubdir = subdir
    ?.replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/^\.$/, "");
  const relativePath = cleanSubdir ? `${cleanSubdir}/${cleanFile}` : cleanFile;
  return relativePath
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

/**
 * Build an OASIS SARIF 2.1.0 log from a SecurityAnalysis result.
 */
export function buildSecuritySarifLog(
  analysis: SecurityAnalysis,
  options: BuildSecuritySarifOptions
): SarifLog {
  const ruleMap = new Map<string, SarifRule>();
  const results: SarifResult[] = [];

  for (const finding of analysis.findings) {
    const ruleId = buildRuleId(finding);
    const level = SEVERITY_TO_LEVEL[finding.severity];

    if (!ruleMap.has(ruleId)) {
      ruleMap.set(ruleId, {
        id: ruleId,
        name: finding.title,
        shortDescription: { text: finding.title },
        fullDescription: { text: finding.description || finding.title },
        ...(finding.recommendation ? { help: { text: finding.recommendation } } : {}),
        defaultConfiguration: { level },
        properties: {
          category: finding.category,
          severity: finding.severity,
          "security-severity": SEVERITY_TO_CVSS[finding.severity],
          tags: ["security", slugify(finding.category)],
        },
      });
    }

    const messageText = finding.recommendation
      ? `${finding.description || finding.title} Recommendation: ${finding.recommendation}`
      : finding.description || finding.title;

    const result: SarifResult = {
      ruleId,
      level,
      message: { text: messageText },
    };

    if (finding.file) {
      const uri = toArtifactUri(finding.file, options.subdir);
      const startLine =
        typeof finding.line === "number" && Number.isInteger(finding.line) && finding.line >= 1
          ? finding.line
          : undefined;
      result.locations = [
        {
          physicalLocation: {
            artifactLocation: { uri },
            ...(startLine ? { region: { startLine } } : {}),
          },
        },
      ];
    }

    results.push(result);
  }

  const notifications: SarifNotification[] = [];
  if (options.scanTruncated) {
    notifications.push({
      level: "error",
      message: {
        text: "Repository file scan was truncated at --max-files; unexamined files may contain unreported findings.",
      },
    });
  }
  if (options.scanWalkIncomplete) {
    notifications.push({
      level: "error",
      message: {
        text: "Repository traversal skipped one or more unreadable directories; unexamined files may contain unreported findings.",
      },
    });
  }
  if (analysis.sourceFilesTruncated) {
    notifications.push({
      level: "error",
      message: {
        text: "Security analysis did not scan all eligible source files; findings are incomplete.",
      },
    });
  }

  const invocation: SarifInvocation =
    notifications.length > 0
      ? { executionSuccessful: false, toolExecutionNotifications: notifications }
      : { executionSuccessful: true };

  return {
    $schema: SARIF_SCHEMA_URL,
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "repo-bootcamp",
            version: options.toolVersion,
            informationUri: TOOL_INFO_URI,
            rules: [...ruleMap.values()],
          },
        },
        invocations: [invocation],
        results,
      },
    ],
  };
}
