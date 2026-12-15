/**
 * Coding-Agent Instructions Generator
 *
 * Emits concise, evidence-backed AGENTS.md / copilot-instructions.md files
 * using verified repository facts, detected runnable commands, real paths,
 * and CI/contribution guardrails.
 */

import { evidenceUrl, verifyCitation } from "./evidence.js";
import { markdownCodeSpan } from "./markdown-code.js";
import { sourcePathCode } from "./source-links.js";
import type { RepoFacts, RepoInfo, ScanResult } from "./types.js";

export type AgentInstructionsTarget = "agents" | "copilot" | "both";

export function parseAgentInstructionsTarget(
  value: string | boolean | undefined
): AgentInstructionsTarget | undefined {
  if (value === undefined || value === false) return undefined;
  if (value === true || value === "") return "both";
  const normalized = value.trim().toLowerCase();
  if (normalized === "agents" || normalized === "copilot" || normalized === "both") {
    return normalized;
  }
  throw new Error(
    `Invalid --agent-instructions value: ${JSON.stringify(value)}. Use: agents, copilot, or both.`
  );
}

/**
 * Generate a concise, evidence-backed AGENTS.md or copilot-instructions.md
 * document tailored for AI coding agents working in the repository.
 */
export function generateAgentInstructions(
  facts: RepoFacts,
  variant: "agents" | "copilot",
  scanResult?: Pick<ScanResult, "files" | "keySourceFiles" | "monorepo">,
  repoInfo?: RepoInfo
): string {
  const lines: string[] = [];
  const title = variant === "copilot" ? "# Copilot Instructions" : "# AGENTS.md";
  const installNote =
    variant === "copilot"
      ? "> Copy this file to `.github/copilot-instructions.md` in the target repository."
      : "> Copy this file to `AGENTS.md` at the root of the target repository.";

  lines.push(title, "");
  lines.push(installNote, "");

  // Overview
  lines.push("## Project Overview", "");
  lines.push(`- **Repository:** ${facts.repoName}`);
  lines.push(`- **Purpose:** ${facts.purpose}`);
  if (facts.description) {
    lines.push("", facts.description);
  }
  lines.push("");

  // Tech stack
  lines.push("## Tech Stack", "");
  if (facts.stack.languages.length > 0) {
    lines.push(`- **Languages:** ${facts.stack.languages.join(", ")}`);
  }
  if (facts.stack.frameworks.length > 0) {
    lines.push(`- **Frameworks:** ${facts.stack.frameworks.join(", ")}`);
  }
  if (facts.stack.buildSystem) {
    lines.push(`- **Build system:** ${facts.stack.buildSystem}`);
  }
  if (facts.stack.packageManager) {
    lines.push(`- **Package manager:** ${facts.stack.packageManager}`);
  }
  lines.push(`- **CI:** ${facts.stack.hasCi ? "Yes" : "None detected"}`);
  lines.push(`- **Docker:** ${facts.stack.hasDocker ? "Yes" : "No"}`);
  if (facts.quickstart.prerequisites.length > 0) {
    lines.push(`- **Prerequisites:** ${facts.quickstart.prerequisites.join(", ")}`);
  }
  lines.push("");

  // Verified runnable commands
  lines.push("## Commands", "");
  if (facts.quickstart.commands.length > 0) {
    lines.push("| Task | Command | Source |");
    lines.push("|------|---------|--------|");
    for (const cmd of facts.quickstart.commands.slice(0, 20)) {
      const evidence = verifyCitation(cmd.evidence, scanResult);
      const sourceCell =
        evidence.status === "matched"
          ? (() => {
              const range =
                evidence.lineStart === evidence.lineEnd
                  ? String(evidence.lineStart)
                  : `${evidence.lineStart}-${evidence.lineEnd}`;
              const label = sourcePathCode(`${evidence.path}:${range}`, true);
              const url = evidenceUrl(evidence, repoInfo);
              return url ? `[${label}](${url})` : label;
            })()
          : sourcePathCode(cmd.source || "detected", true);
      const safeName = cmd.name.replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
      const safeCmd = markdownCodeSpan(cmd.command.replace(/\|/g, "\\|").replace(/[\r\n]+/g, " "));
      lines.push(`| ${safeName} | ${safeCmd} | ${sourceCell} |`);
    }
  } else {
    lines.push("No runnable commands were automatically discovered; inspect the root manifests.");
  }
  lines.push("");

  // Repository layout & entrypoints
  lines.push("## Repository Layout", "");
  if (facts.structure.keyDirs.length > 0) {
    for (const dir of facts.structure.keyDirs.slice(0, 15)) {
      const keyFilesNote =
        dir.keyFiles && dir.keyFiles.length > 0
          ? ` (key files: ${dir.keyFiles
              .slice(0, 4)
              .map((f) => sourcePathCode(f))
              .join(", ")})`
          : "";
      lines.push(`- ${sourcePathCode(dir.path)} — ${dir.purpose}${keyFilesNote}`);
    }
    lines.push("");
  }
  if (facts.structure.entrypoints.length > 0) {
    lines.push("### Entrypoints", "");
    for (const ep of facts.structure.entrypoints.slice(0, 10)) {
      const desc = ep.description ? ` — ${ep.description}` : "";
      lines.push(`- ${sourcePathCode(ep.path)} (${ep.type})${desc}`);
    }
    lines.push("");
  }
  if (scanResult?.monorepo?.isMonorepo && scanResult.monorepo.workspacePackages.length > 0) {
    lines.push("### Workspace Packages", "");
    for (const pkg of scanResult.monorepo.workspacePackages.slice(0, 20)) {
      lines.push(`- ${sourcePathCode(pkg.path)} (${pkg.name})`);
    }
    lines.push("");
  }

  // Architecture
  lines.push("## Architecture", "");
  if (facts.architecture.overview) {
    lines.push(facts.architecture.overview, "");
  }
  if (facts.architecture.components.length > 0) {
    for (const comp of facts.architecture.components.slice(0, 12)) {
      const dir = comp.directory ? ` (${sourcePathCode(comp.directory)})` : "";
      lines.push(`- **${comp.name}**${dir}: ${comp.description}`);
    }
    lines.push("");
  }
  if (facts.architecture.keyAbstractions && facts.architecture.keyAbstractions.length > 0) {
    lines.push("### Key Abstractions", "");
    for (const abs of facts.architecture.keyAbstractions.slice(0, 10)) {
      lines.push(`- **${abs.name}**: ${abs.description}`);
    }
    lines.push("");
  }

  // CI & Contribution guardrails
  if (facts.ci.workflows.length > 0 || facts.ci.mainChecks.length > 0) {
    lines.push("## CI & Quality Gates", "");
    for (const wf of facts.ci.workflows.slice(0, 8)) {
      const steps = wf.mainSteps.length > 0 ? `: ${wf.mainSteps.slice(0, 5).join(", ")}` : "";
      lines.push(`- **${wf.name}** (${sourcePathCode(wf.file)})${steps}`);
    }
    if (facts.ci.mainChecks.length > 0) {
      lines.push("", `Main checks: ${facts.ci.mainChecks.slice(0, 8).join(", ")}.`);
    }
    lines.push("");
  }

  lines.push("## Working Conventions", "");
  if (facts.contrib.codeStyle) {
    lines.push(`- **Code style:** ${facts.contrib.codeStyle}`);
  }
  for (const step of facts.contrib.howToAddFeature.slice(0, 5)) {
    lines.push(`- **Adding features:** ${step}`);
  }
  for (const step of facts.contrib.howToAddTest.slice(0, 5)) {
    lines.push(`- **Testing:** ${step}`);
  }
  if (facts.quickstart.commonErrors && facts.quickstart.commonErrors.length > 0) {
    lines.push("", "### Known Pitfalls", "");
    for (const err of facts.quickstart.commonErrors.slice(0, 6)) {
      lines.push(`- **${err.error}** — ${err.fix}`);
    }
  }
  lines.push("");

  const refInfo = repoInfo?.commitSha
    ? `commit \`${repoInfo.commitSha.slice(0, 12)}\``
    : repoInfo?.branch
      ? `branch \`${repoInfo.branch}\``
      : "scanned checkout";
  lines.push(
    "---",
    "",
    `*Generated by Repo Bootcamp from verified repository evidence (${refInfo}). Review and tailor before committing.*`,
    ""
  );

  return lines.join("\n");
}
