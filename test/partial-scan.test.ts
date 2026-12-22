import { describe, expect, it } from "vitest";
import { describePartialScan, withPartialScanNotice } from "../src/partial-scan.js";

describe("partial scan notice", () => {
  it("is absent for a complete scan", () => {
    expect(describePartialScan({ scanTruncated: false }, 10)).toBeNull();
    expect(withPartialScanNotice("# Title\n\nBody\n", null)).toBe("# Title\n\nBody\n");
  });

  it("names the limit, unreadable files, or both", () => {
    expect(describePartialScan({ scanTruncated: true }, 10)).toContain("limit of 10 files");
    expect(describePartialScan({ scanWalkIncomplete: true }, 10)).toBe(
      "Some files or directories could not be read; check their permissions."
    );
    const both = describePartialScan({ scanTruncated: true, scanWalkIncomplete: true }, 10);
    expect(both).toContain("--max-files");
    expect(both).toContain("could not be read");
  });

  it("sits directly under the title and keeps the rest of the document", () => {
    const reason = describePartialScan({ scanTruncated: true }, 10);
    const content = withPartialScanNotice("# Title\n\n## Section\n\n# Not the title\n", reason);
    expect(content).toMatch(/^# Title\n\n> \*\*Partial kit:\*\* .*`--max-files`.*\n\n## Section\n/);
    expect(content).toContain("# Not the title\n");
    expect(content.match(/Partial kit/g)).toHaveLength(1);
  });

  it("leads a document that has no title", () => {
    expect(withPartialScanNotice("Plain text\n", "Reason.")).toBe(
      "> **Partial kit:** Reason. Anything described as missing here may exist.\n\nPlain text\n"
    );
  });
});
