import type { ScanResult } from "./types.js";

/** Explain why a scan is partial, or return null when it covered everything. */
export function describePartialScan(
  scan: Pick<ScanResult, "scanTruncated" | "scanWalkIncomplete">,
  maxFiles: number
): string | null {
  const reasons: string[] = [];
  if (scan.scanTruncated) {
    reasons.push(
      `The scan stopped at its limit of ${maxFiles} files and directories; rerun with a higher --max-files.`
    );
  }
  if (scan.scanWalkIncomplete) {
    reasons.push("Some files or directories could not be read; check their permissions.");
  }
  return reasons.length > 0 ? reasons.join(" ") : null;
}

/**
 * Put a notice under a generated Markdown document's title. Each document is
 * read on its own, and one built from part of a repository can otherwise state
 * that code, tests, or CI are missing when they simply were not scanned.
 */
export function withPartialScanNotice(content: string, reason: string | null): string {
  if (!reason) return content;
  const notice = `> **Partial kit:** ${reason.replace("--max-files", "`--max-files`")} Anything described as missing here may exist.`;
  const title = /^# .*(?:\r?\n|$)/.exec(content);
  return title
    ? `${title[0].trimEnd()}\n\n${notice}\n\n${content.slice(title[0].length).trimStart()}`
    : `${notice}\n\n${content}`;
}
