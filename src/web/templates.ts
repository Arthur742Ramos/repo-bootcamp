/**
 * Inline HTML for the demo page.
 * Client behavior lives in typed TypeScript under src/web/client/ and is
 * bundled into dist/web/client-bundle.js at build time.
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { DEFAULT_MAX_FILES } from "../scan-limits.js";
import { WEB_STYLES } from "./styles.js";

function escapeHtmlAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

let cachedClientScript: string | null = null;

function getWebClientScript(): string {
  if (cachedClientScript !== null) {
    return cachedClientScript;
  }

  // Production / built dist/: read pre-bundled JS with zero devDependency imports.
  const prebuiltUrl = new URL("./client-bundle.js", import.meta.url);
  if (existsSync(prebuiltUrl)) {
    cachedClientScript = readFileSync(prebuiltUrl, "utf8").replace(/<\/script/gi, "<\\/script");
    return cachedClientScript;
  }

  // Unbuilt source execution (vitest / tsx / playwright): compile once via esbuild.
  const entryPath = fileURLToPath(new URL("./client/app.ts", import.meta.url));
  const require = createRequire(import.meta.url);
  const esbuild = require("esbuild") as typeof import("esbuild");
  const result = esbuild.buildSync({
    entryPoints: [entryPath],
    bundle: true,
    format: "esm",
    treeShaking: false,
    platform: "browser",
    target: "es2022",
    minify: false,
    keepNames: true,
    write: false,
  });
  cachedClientScript = result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
  return cachedClientScript;
}

export function getIndexHtml(nonce?: string): string {
  const nonceAttribute = nonce ? ` nonce="${escapeHtmlAttribute(nonce)}"` : "";
  const clientScript = getWebClientScript();

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Repo Bootcamp</title>
  <style${nonceAttribute}>${WEB_STYLES}</style>
</head>
<body>
  <a class="skip-link" href="#mainContent">Skip to content</a>
  <main class="container" id="mainContent">
    <h1>Repo Bootcamp</h1>
    <p class="subtitle">Turn a public GitHub, GitLab, or Bitbucket repository into a Day-1 onboarding kit.</p>

    <form class="analyze-form" id="analyzeForm">
      <label class="field-label" for="repoUrl">Repository URL</label>
      <div class="input-group">
        <input
          type="text"
          id="repoUrl"
          placeholder="https://github.com/owner/repo"
          inputmode="url"
          autocomplete="url"
          autocapitalize="none"
          autocorrect="off"
          spellcheck="false"
          aria-required="true"
          aria-describedby="repoUrlHint repoUrlError"
        />
        <button type="submit" id="analyzeBtn">Analyze</button>
      </div>
      <div class="form-actions">
        <button class="secondary-btn danger" type="button" id="cancelBtn" hidden>Cancel analysis</button>
        <button class="secondary-btn" type="button" id="retryBtn" hidden>Retry analysis</button>
      </div>
      <p id="repoUrlHint" class="field-hint">HTTPS, SSH, scheme-less URLs, and owner/repo shorthand are supported.</p>
      <p id="repoUrlError" class="field-error" role="alert" hidden></p>
      <details class="advanced-options" id="advancedOptions">
        <summary>Run options</summary>
        <div class="options-grid">
          <div class="option-field">
            <label for="branch">Branch (optional)</label>
            <input id="branch" type="text" placeholder="main" autocomplete="off" spellcheck="false" />
          </div>
          <div class="option-field">
            <label for="focus">Focus</label>
            <select id="focus">
              <option value="all">All areas</option>
              <option value="onboarding">Onboarding</option>
              <option value="architecture">Architecture</option>
              <option value="contributing">Contributing</option>
            </select>
          </div>
          <div class="option-field">
            <label for="audience">Audience</label>
            <select id="audience">
              <option value="all">Everyone</option>
              <option value="backend">Backend</option>
              <option value="frontend">Frontend</option>
              <option value="sre">SRE / operations</option>
            </select>
          </div>
          <div class="option-field">
            <label for="maxFiles">Scan limit</label>
            <input id="maxFiles" type="number" min="1" max="${DEFAULT_MAX_FILES}" step="1" value="${DEFAULT_MAX_FILES}" inputmode="numeric" />
          </div>
          <div class="option-field package-directory">
            <label for="subdir">Package directory (optional)</label>
            <div class="package-input-row">
              <input id="subdir" type="text" placeholder="packages/app" maxlength="500" autocomplete="off" spellcheck="false" aria-describedby="subdirHint subdirError" />
              <button class="secondary-btn" type="button" id="findPackagesBtn">Find packages</button>
            </div>
            <p id="subdirHint" class="field-hint">Relative to the checkout. Leave blank for the repository root.</p>
            <p id="subdirError" class="field-error" role="alert" hidden></p>
            <label id="packageChoicesLabel" for="packageChoices" hidden>Discovered directories</label>
            <select id="packageChoices" aria-describedby="packageStatus" hidden></select>
            <p id="packageStatus" class="field-hint" role="status" aria-live="polite"></p>
          </div>
        </div>
      </details>
    </form>

    <div class="progress" id="progress" hidden role="region" aria-labelledby="progressTitle">
      <div class="progress-header">
        <span class="progress-title" id="progressTitle">Analysis progress</span>
        <span class="progress-meta" id="progressMeta"></span>
      </div>
      <ol class="phase-rail" id="phaseRail" aria-label="Analysis phases">
        <li class="phase-step" data-phase="parse"><span class="phase-dot">1</span><span>Parse</span></li>
        <li class="phase-step" data-phase="clone"><span class="phase-dot">2</span><span>Clone</span></li>
        <li class="phase-step" data-phase="scan"><span class="phase-dot">3</span><span>Scan</span></li>
        <li class="phase-step" data-phase="analyze"><span class="phase-dot">4</span><span>Analyze</span></li>
        <li class="phase-step" data-phase="generate"><span class="phase-dot">5</span><span>Generate</span></li>
        <li class="phase-step" data-phase="cleanup"><span class="phase-dot">6</span><span>Clean up</span></li>
      </ol>
      <div class="progress-items" id="progressItems" tabindex="0" role="log" aria-live="polite" aria-label="Analysis messages"></div>
    </div>
    <div id="statusMsg" role="status" class="sr-only"></div>

    <section class="empty-state" id="emptyState" aria-labelledby="emptyStateTitle">
      <h2 id="emptyStateTitle">From repository to first task</h2>
      <p>Repo Bootcamp investigates the codebase, streams each phase, and returns an interconnected onboarding kit you can inspect before downloading.</p>
      <dl class="empty-details">
        <dt>Input</dt>
        <dd>A public repository; the web demo always uses a shallow clone.</dd>
        <dt>Output</dt>
        <dd>Setup, architecture, codemap, starter tasks, security, health, metrics, and diagrams.</dd>
        <dt>Typical run</dt>
        <dd>Under 60 seconds, with progress visible throughout.</dd>
      </dl>
    </section>

    <section class="results" id="results" aria-labelledby="resultsHeading">
      <h2 id="resultsHeading" tabindex="-1">Analysis Readout</h2>
      <p class="score-guide" id="scoreGuide">Higher security scores are better; lower onboarding risk scores are better. Grades run from A (strongest) to F (weakest).</p>
      <details class="score-explain" id="scoreExplain">
        <summary>How these scores were earned</summary>
        <div class="score-explain-grid">
          <div>
            <h3>Security</h3>
            <p id="securityScoreExplain">Based on detected security patterns and protections in the scanned source files.</p>
          </div>
          <div>
            <h3>Onboarding risk</h3>
            <p id="riskScoreExplain">Lower is better. The score reflects documentation, tests, CI, dependency, and complexity signals.</p>
            <ul class="score-factors" id="riskFactors"></ul>
          </div>
        </div>
      </details>
      <div class="stats" id="stats" aria-describedby="scoreGuide"></div>
      <div class="result-summary">
        <section class="summary-panel" aria-labelledby="summaryHeading">
          <h3 id="summaryHeading">Start here</h3>
          <p id="summaryDescription">The analysis is complete. Use the commands below, then take the recommended first task.</p>
          <p class="result-meta" id="resultMeta"></p>
          <section class="setup-guidance" id="setupGuidance" aria-labelledby="setupHeading">
            <h4 id="setupHeading">Set up this repository</h4>
            <p id="setupContext"></p>
            <button class="next-step-action" type="button" id="setupGuideBtn" hidden>Open setup guide</button>
            <p id="setupFallback">Read the repository's README or contribution guide for prerequisites and installation before running commands.</p>
          </section>
          <div class="command-panel" id="cliCommandPanel">
            <div class="command-header">
              <h4>Continue in your terminal</h4>
              <span>Re-run this scan locally</span>
            </div>
            <div class="command-row">
              <span class="command-prefix" aria-hidden="true">$</span>
              <code id="cliCommand"></code>
              <button class="icon-btn" type="button" id="copyCommandBtn">Copy</button>
            </div>
          </div>
          <div class="quickstart-panel" id="quickstartPanel" hidden>
            <div class="quickstart-header">
              <h4>First commands</h4>
              <span>Check guidance before running</span>
            </div>
            <div class="quickstart-list" id="quickstartCommands"></div>
          </div>
          <div class="result-toolbar-actions summary-actions">
            <button class="secondary-btn" type="button" id="downloadAllBtn">Download kit</button>
            <button class="secondary-btn" type="button" id="issuesPreviewBtn" hidden>Download issue preview</button>
          </div>
          <details class="ask-panel" id="askPanel">
            <summary>Ask a follow-up question</summary>
            <form class="ask-form" id="askForm">
              <input id="askQuestion" type="text" maxlength="1000" placeholder="Where should I start reading?" aria-label="Ask a question about this repository" />
              <button class="secondary-btn" type="submit" id="askBtn">Ask</button>
            </form>
            <div class="ask-answer" id="askAnswer" role="status" hidden></div>
          </details>
        </section>
        <section class="summary-panel" aria-labelledby="nextStepsHeading">
          <h3 id="nextStepsHeading">Recommended next steps</h3>
          <ol class="next-steps" id="nextSteps"></ol>
        </section>
      </div>
      <section class="kit-search" aria-labelledby="kitSearchHeading">
        <h3 id="kitSearchHeading">Find answers in this kit</h3>
        <form id="kitSearchForm" class="ask-form" role="search" aria-label="Search generated kit">
          <label class="sr-only" for="kitSearchQuery">Search kit contents</label>
          <input id="kitSearchQuery" type="search" maxlength="200" placeholder="Search setup, commands, architecture…" aria-describedby="kitSearchHint" />
          <button class="secondary-btn" type="submit">Search kit</button>
          <button class="secondary-btn" type="button" id="clearKitSearch">Clear</button>
        </form>
        <p id="kitSearchHint" class="field-hint">Literal text search across Markdown, JSON, text, and Mermaid files. Opens the matching document; Markdown opens near the match.</p>
        <p id="kitSearchStatus" class="field-hint" role="status" aria-live="polite"></p>
        <button class="secondary-btn" type="button" id="retryKitSearch" hidden>Retry search</button>
        <ol id="kitSearchResults" class="kit-search-results"></ol>
      </section>
      <div class="result-toolbar">
        <div class="files-heading-copy">
          <h2 id="filesHeading">Generated Files</h2>
          <span class="file-count" id="fileCount" aria-live="polite"></span>
        </div>
        <input id="fileSearch" type="search" placeholder="Filter files…" aria-label="Filter generated files" />
      </div>
      <div class="files" id="files"></div>
      <p class="empty-filter" id="emptyFilter" hidden>No generated files match that filter.</p>
    </section>
  </main>

  <div
    class="modal"
    id="modal"
    role="dialog"
    aria-modal="true"
    aria-labelledby="modalTitle"
    aria-hidden="true"
  >
    <div class="modal-content">
      <div class="preview-toolbar" id="previewToolbar">
      <div class="modal-header">
        <h2 id="modalTitle"></h2>
        <div class="modal-actions">
          <button class="icon-btn" type="button" id="copyBtn" disabled>Copy</button>
          <button class="icon-btn" type="button" id="downloadBtn" disabled>Download</button>
          <button class="icon-btn" type="button" id="previewBackBtn" hidden>Back</button>
          <button class="close" type="button" id="closeBtn" aria-label="Close file preview">&times;</button>
        </div>
      </div>
      <div class="preview-controls" role="group" aria-label="File view" hidden id="previewControls">
        <button class="icon-btn" type="button" id="renderedBtn" aria-pressed="true">Rendered</button>
        <button class="icon-btn" type="button" id="sourceBtn" aria-pressed="false">Source</button>
      </div>
      <div class="preview-outline" id="previewOutline" hidden>
        <label for="previewSection">Jump to section</label>
        <select id="previewSection"><option value="">Choose a section…</option></select>
      </div>
      </div>
      <article id="renderedContent" class="markdown-preview" tabindex="0" aria-label="Rendered document" hidden></article>
      <pre id="modalContent" tabindex="0"></pre>
      <button class="icon-btn" type="button" id="retryPreviewBtn" hidden>Retry preview</button>
    </div>
  </div>

  <script${nonceAttribute}>
${clientScript}
  </script>
</body>
</html>`;
}
