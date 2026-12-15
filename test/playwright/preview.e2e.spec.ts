import { expect, test } from "@playwright/test";
import { getIndexHtml } from "../../src/web/templates.js";
import { markdownToHtml } from "../../src/formatter.js";

test.beforeEach(async ({ page }) => {
  await page.route("http://bootcamp.test/", (route) =>
    route.fulfill({ contentType: "text/html", body: getIndexHtml() })
  );
  await page.goto("http://bootcamp.test/");
  await page.evaluate("currentJobId = 'fixture'");
});

test("renders Markdown safely and keeps exact source available", async ({ page }) => {
  const source =
    '# Reading guide\n\n**Start here** with `npm test`.\n\n| Task | Command |\n| --- | --- |\n| Test | npm test |\n\n<script>window.pwned = true</script>\n<img src="https://evil.test/pixel" onerror="window.pwned=true">\n<a href="javascript:alert(1)" onclick="alert(1)">Unsafe</a>\n\n[Docs](https://example.com)';
  const outgoing: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("evil.test")) outgoing.push(request.url());
  });
  await page.route("**/files/**", (route) =>
    route.fulfill({ json: { content: source, html: markdownToHtml(source) } })
  );
  await page.evaluate("viewFile('GUIDE.md')");
  await expect(page.locator("#renderedContent h1")).toHaveText("Reading guide");
  await expect(page.locator("#renderedContent table")).toBeVisible();
  await expect(
    page.locator(
      '#renderedContent script, #renderedContent img, #renderedContent [onclick], #renderedContent [href^="javascript:"]'
    )
  ).toHaveCount(0);
  await expect(page.locator('#renderedContent a[href="https://example.com"]')).toHaveAttribute(
    "rel",
    "noopener noreferrer"
  );
  expect(await page.evaluate("window.pwned")).toBeUndefined();
  expect(outgoing).toEqual([]);
  await page.getByRole("button", { name: "Source", exact: true }).click();
  await expect(page.locator("#modalContent")).toBeVisible();
  expect(await page.locator("#modalContent").textContent()).toBe(source);
  await page.getByRole("button", { name: "Rendered", exact: true }).click();
  await expect(page.locator("#modalContent")).toBeHidden();
  expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth")).toBe(true);
  await page.screenshot({
    path: `test-results/preview-${test.info().project.name}.png`,
    fullPage: true,
  });
});

test("closing a delayed preview prevents stale content from replacing the next file", async ({
  page,
}) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requested!: () => void;
  const started = new Promise<void>((resolve) => {
    requested = resolve;
  });
  await page.route("**/files/**", async (route) => {
    if (route.request().url().includes("SLOW.md")) {
      requested();
      await gate;
      await route
        .fulfill({ json: { content: "Old content", html: "<h1>Old content</h1>" } })
        .catch(() => {});
    } else {
      await route.fulfill({ json: { content: "New content", html: "<h1>New content</h1>" } });
    }
  });
  // Simulate a transport that has already buffered its response and cannot
  // honour cancellation. Assert both the abort signal and the stale-result guard.
  await page.evaluate(`
    const originalFetch = window.fetch;
    window.fetch = (url, options) => {
      if (String(url).includes('SLOW.md')) {
        options.signal.addEventListener('abort', () => { window.previewAborted = true; });
        return originalFetch(url, { ...options, signal: undefined });
      }
      return originalFetch(url, options);
    };
    window.slowPreview = viewFile('SLOW.md');
    void 0;
  `);
  await started;
  await expect(page.locator("#copyBtn")).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.evaluate("void viewFile('NEW.md')");
  await expect(page.locator("#renderedContent")).toHaveText("New content");
  release();
  await page.evaluate("window.slowPreview");
  expect(await page.evaluate("window.previewAborted")).toBe(true);
  await expect(page.locator("#modalTitle")).toHaveText("NEW.md");
  await expect(page.locator("#renderedContent")).toHaveText("New content");
  expect(await page.evaluate("currentFile.name")).toBe("NEW.md");
});

test("failed loads disable actions and a subsequent preview recovers", async ({ page }) => {
  await page.route("**/files/**", (route) =>
    route.fulfill({ status: 500, json: { error: "unavailable" } })
  );
  await page.evaluate("viewFile('BROKEN.md')");
  await expect(page.locator("#modalContent")).toContainText("Couldn't load BROKEN.md");
  await expect(page.locator("#copyBtn")).toBeDisabled();
  await expect(page.locator("#downloadBtn")).toBeDisabled();
  await expect(page.locator("#previewControls")).toBeHidden();
  await page.keyboard.press("Escape");
  await page.unroute("**/files/**");
  await page.route("**/files/**", (route) =>
    route.fulfill({ json: { content: '{"ok":true}', html: null } })
  );
  await page.evaluate("viewFile('facts.json')");
  await expect(page.locator("#modalContent")).toHaveText('{"ok":true}');
  await expect(page.locator("#copyBtn")).toBeEnabled();
  await expect(page.locator("#previewControls")).toBeHidden();
});

test("links between generated files preserve the original keyboard trigger", async ({ page }) => {
  await page.evaluate(() => {
    const files = document.getElementById("files")!;
    document.getElementById("results")!.classList.add("show");
    for (const name of ["ONE.md", "TWO.md"]) {
      const button = document.createElement("button");
      button.dataset.file = name;
      button.textContent = name;
      button.addEventListener("click", () => {
        void (window as unknown as { viewFile: (name: string) => Promise<void> }).viewFile(name);
      });
      files.append(button);
    }
  });
  await page.route("**/files/**", (route) =>
    route.fulfill({
      json: {
        content: "Guide",
        html: route.request().url().includes("ONE.md")
          ? '<a href="./TWO.md">Next guide</a>'
          : "<h1>Second guide</h1>",
      },
    })
  );
  await page.getByRole("button", { name: "ONE.md", exact: true }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("link", { name: "Next guide" }).click();
  await expect(page.locator("#renderedContent h1")).toHaveText("Second guide");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "ONE.md", exact: true })).toBeFocused();
});

test("table of contents links focus headings and diagrams retain readable source", async ({
  page,
}) => {
  const source =
    "# Guide\n\n[Setup](#setup)\n\n## Setup\n\n```mermaid\nflowchart TD\n  A --> B\n```";
  await page.route("**/files/**", (route) =>
    route.fulfill({ json: { content: source, html: markdownToHtml(source) } })
  );
  await page.evaluate("viewFile('GUIDE.md')");
  await page.getByRole("link", { name: "Setup" }).click();
  await expect(page.locator("#renderedContent h2")).toBeFocused();
  await expect(page.locator("#renderedContent svg.mermaid-svg")).toBeVisible();
  await expect(page.locator("#renderedContent pre")).toContainText("flowchart TD\n  A --> B");
  await page.keyboard.press("Tab");
  await expect(page.locator("#renderedContent .mermaid-canvas")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator("#renderedContent details.mermaid-source summary")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator("#copyBtn")).toBeFocused();
});

test("cross-document links focus the requested section after loading", async ({ page }) => {
  await page.evaluate(() => {
    const files = document.getElementById("files")!;
    for (const name of ["ONE.md", "TWO.md"]) {
      const button = document.createElement("button");
      button.dataset.file = name;
      files.append(button);
    }
  });
  await page.route("**/files/**", (route) => {
    const source = route.request().url().includes("ONE.md")
      ? "# First guide\n\n[Setup details](./TWO.md#setup%2D1)"
      : "# Second guide\n\n## Setup\n\nFirst setup.\n\n## Setup\n\nSecond setup.";
    return route.fulfill({ json: { content: source, html: markdownToHtml(source) } });
  });
  await page.evaluate("viewFile('ONE.md')");
  await page.getByRole("link", { name: "Setup details" }).click();
  await expect(page.locator("#modalTitle")).toHaveText("TWO.md");
  await expect(page.locator('#renderedContent [data-anchor="setup-1"]')).toBeFocused();
  await expect(page.locator("#copyBtn")).toBeEnabled();
  await page.keyboard.press("Tab");
  await expect(page.locator("#copyBtn")).toBeFocused({ timeout: 1000 });
  await page.keyboard.press("Shift+Tab");
  await expect(page.locator("#renderedContent")).toBeFocused();
});

test("failed previews can be retried inside the dialog", async ({ page }) => {
  let requests = 0;
  await page.route("**/files/**", (route) => {
    requests++;
    return requests === 1
      ? route.fulfill({ status: 503, json: { error: "temporarily unavailable" } })
      : route.fulfill({ json: { content: "# Recovered", html: "<h1>Recovered</h1>" } });
  });
  await page.evaluate("viewFile('GUIDE.md')");
  await expect(page.locator("#modalContent")).toContainText("Couldn't load GUIDE.md");
  const retry = page.getByRole("button", { name: "Retry preview", exact: true });
  await expect(retry).toBeVisible();
  await page.screenshot({
    path: `test-results/retry-preview-${test.info().project.name}.png`,
    fullPage: true,
  });
  await retry.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#renderedContent h1")).toHaveText("Recovered");
  await expect(retry).toBeHidden();
  await expect(page.locator("#copyBtn")).toBeEnabled();
  await expect(page.locator("#downloadBtn")).toBeEnabled();
  expect(requests).toBe(2);
  await page.screenshot({
    path: `test-results/recovered-preview-${test.info().project.name}.png`,
    fullPage: true,
  });
});

test("renders Mermaid diagrams as CSP-safe inline SVG with source disclosure", async ({ page }) => {
  const source = [
    "# Architecture",
    "",
    "```mermaid",
    "graph TD",
    '  CLI["CLI <script>alert(1)</script>"] --> Core["Analysis Core"]',
    '  Core --> Output[("Onboarding Kit")]',
    "```",
  ].join("\n");
  await page.route("**/files/**", (route) =>
    route.fulfill({ json: { content: source, html: markdownToHtml(source) } })
  );
  await page.evaluate("viewFile('ARCHITECTURE.md')");
  const figure = page.locator("#renderedContent figure.mermaid-diagram");
  await expect(figure).toBeVisible();
  const svg = figure.locator("svg.mermaid-svg");
  await expect(svg).toBeVisible();
  await expect(svg.locator("g.mermaid-node")).toHaveCount(3);
  await expect(svg.locator("path.mermaid-edge")).toHaveCount(2);
  await expect(svg).toContainText("Analysis Core");
  await expect(figure.locator("script")).toHaveCount(0);
  await expect(figure.locator("[style]")).toHaveCount(0);
  await figure.locator("details.mermaid-source summary").click();
  await expect(figure.locator("details.mermaid-source pre")).toContainText("graph TD");
});

test("renders subgraph dependency edges without phantom subgraph nodes", async ({ page }) => {
  const source = [
    "# Dependencies",
    "",
    "```mermaid",
    "graph TD",
    '  subgraph "my-app"',
    '    APP[("my-app")]',
    "  end",
    '  subgraph DependencyCategories["Dependency Categories"]',
    "    direction TB",
    '    subgraph Framework["Framework"]',
    "      direction TB",
    '      express["express"]',
    "    end",
    '    subgraph Testing["Testing"]',
    "      direction TB",
    '      vitest["vitest"]',
    "    end",
    "    Framework ~~~ Testing",
    "  end",
    "  APP --> DependencyCategories",
    "```",
  ].join("\n");
  await page.route("**/files/**", (route) =>
    route.fulfill({ json: { content: source, html: markdownToHtml(source) } })
  );
  await page.evaluate("viewFile('DEPENDENCIES.md')");
  const svg = page.locator("#renderedContent svg.mermaid-svg");
  await expect(svg).toBeVisible();
  await expect(svg.locator("g.mermaid-node")).toHaveCount(3);
  await expect(svg.locator("g.mermaid-node text")).toHaveText(["my-app", "express", "vitest"]);
  await expect(svg.locator("path.mermaid-edge")).toHaveCount(1);

  const [appY, expressY] = await svg
    .locator("g.mermaid-node rect")
    .evaluateAll((rects) => rects.slice(0, 2).map((rect) => Number(rect.getAttribute("y"))));
  expect(expressY).toBeGreaterThan(appY);
});
