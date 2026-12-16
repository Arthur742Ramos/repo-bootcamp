import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";

import { afterEach, describe, expect, it } from "vitest";

import { extractDependencies } from "../src/deps.js";
import type { FileInfo } from "../src/types.js";

const dirs: string[] = [];

async function repoWith(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "bootcamp-deps-selection-"));
  dirs.push(dir);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content, "utf8");
  }
  return dir;
}

function inventory(paths: string[]): FileInfo[] {
  return paths.map((path) => ({ path, size: 1, isDirectory: false }));
}

const project = (...refs: string[]): string =>
  `<Project><ItemGroup>${refs.join("")}</ItemGroup></Project>`;
const ref = (name: string, version?: string): string =>
  version
    ? `<PackageReference Include="${name}" Version="${version}" />`
    : `<PackageReference Include="${name}" />`;
const central = (...entries: [string, string][]): string =>
  `<Project><ItemGroup>${entries
    .map(([name, version]) => `<PackageVersion Include="${name}" Version="${version}" />`)
    .join("")}</ItemGroup></Project>`;

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("dependency classification across duplicate references", () => {
  it("keeps runtime usage when a test project references the package first", async () => {
    const dir = await repoWith({
      "Solution.sln": "",
      "Alpha.Tests/Alpha.Tests.csproj": project(ref("Serilog", "4.0.0"), ref("xunit", "2.9.2")),
      "Zeta/Zeta.csproj": project(ref("Serilog", "4.1.0")),
    });
    const deps = await extractDependencies(dir);
    expect(deps?.runtime).toEqual([
      { name: "Serilog", version: "4.1.0", type: "runtime", sourceFile: "Zeta/Zeta.csproj" },
    ]);
    expect(deps?.dev).toEqual([
      {
        name: "xunit",
        version: "2.9.2",
        type: "dev",
        sourceFile: "Alpha.Tests/Alpha.Tests.csproj",
      },
    ]);
    expect(deps?.totalCount).toBe(2);
  });

  it("keeps runtime usage when Gradle declares a test configuration first", async () => {
    const dir = await repoWith({
      "build.gradle.kts": `dependencies {
        testImplementation("com.google.guava:guava:33.3.1-jre")
        implementation("com.google.guava:guava:33.3.1-jre")
      }`,
    });
    const deps = await extractDependencies(dir);
    expect(deps?.runtime).toEqual([
      { name: "com.google.guava:guava", version: "33.3.1-jre", type: "runtime" },
    ]);
    expect(deps?.dev).toEqual([]);
  });
});

describe("effective selection for .NET and Java metadata", () => {
  it("ignores a selected-root Directory.Packages.props missing from the scan inventory", async () => {
    const dir = await repoWith({
      "Directory.Packages.props": central(["Serilog", "4.1.0"]),
      "App/App.csproj": project(ref("Serilog")),
    });
    const deps = await extractDependencies(dir, { files: inventory(["App/App.csproj"]) });
    expect(deps?.runtime).toEqual([
      { name: "Serilog", version: "*", type: "runtime", sourceFile: "App/App.csproj" },
    ]);
  });

  it("does not report central-only packages from an excluded Directory.Packages.props", async () => {
    const dir = await repoWith({ "Directory.Packages.props": central(["Serilog", "4.1.0"]) });
    expect(await extractDependencies(dir, { files: inventory([]) })).toBeNull();
    expect(await extractDependencies(dir, { exclude: ["Directory.Packages.props"] })).toBeNull();
  });

  it("falls back to an ancestor central file when the selected one is excluded", async () => {
    const dir = await repoWith({
      "Directory.Packages.props": central(["Serilog", "3.0.0"]),
      "packages/api/Directory.Packages.props": central(["Serilog", "4.1.0"]),
      "packages/api/App.csproj": project(ref("Serilog")),
    });
    const selected = join(dir, "packages/api");
    expect((await extractDependencies(selected, { repositoryRoot: dir }))?.runtime[0].version).toBe(
      "4.1.0"
    );
    const excluded = await extractDependencies(selected, {
      repositoryRoot: dir,
      exclude: ["Directory.Packages.props"],
    });
    expect(excluded?.runtime[0].version).toBe("3.0.0");
  });

  it("excludes .NET projects matched by --exclude globs", async () => {
    const dir = await repoWith({
      "Solution.sln": "",
      "src/App/App.csproj": project(ref("Serilog", "4.1.0")),
      "samples/Demo/Demo.csproj": project(ref("Newtonsoft.Json", "13.0.3")),
    });
    const deps = await extractDependencies(dir, { exclude: ["samples/**"] });
    expect(deps?.runtime.map((dep) => dep.name)).toEqual(["Serilog"]);
  });

  it("honors scan selection for Maven and Gradle build files", async () => {
    const dir = await repoWith({
      "pom.xml": `<project><dependencies><dependency><groupId>org.slf4j</groupId><artifactId>slf4j-api</artifactId><version>2.0.16</version></dependency></dependencies></project>`,
      "build.gradle": `dependencies { implementation 'com.google.guava:guava:33.3.1-jre' }`,
    });
    expect((await extractDependencies(dir))?.packageManager).toBe("maven");
    expect(
      (await extractDependencies(dir, { files: inventory(["build.gradle"]) }))?.packageManager
    ).toBe("gradle");
    expect((await extractDependencies(dir, { exclude: ["pom.xml"] }))?.packageManager).toBe(
      "gradle"
    );
    expect(await extractDependencies(dir, { exclude: ["pom.xml", "build.gradle"] })).toBeNull();
    expect(await extractDependencies(dir, { files: inventory([]) })).toBeNull();
  });
});

describe("bounded .NET project discovery", () => {
  it("finds nested projects after more than 500 unrelated entries", async () => {
    const files: Record<string, string> = {};
    for (let index = 0; index < 600; index++) {
      files[`assets/file-${String(index).padStart(3, "0")}.txt`] = "";
    }
    files["Solution.sln"] = "";
    files["src/deep/nested/App/App.csproj"] = project(ref("Serilog", "4.1.0"));
    const dir = await repoWith(files);
    const deps = await extractDependencies(dir);
    expect(deps?.runtime.map((dep) => dep.name)).toEqual(["Serilog"]);
    expect(deps?.discoveryTruncated).toBeUndefined();
  });

  it("reports truncation when more project files exist than the project cap", async () => {
    const dir = await repoWith({ "a/App.csproj": project(ref("Serilog", "4.1.0")) });
    const paths = ["a/App.csproj"];
    for (let index = 0; index < 500; index++) {
      paths.push(`p${String(index).padStart(3, "0")}/Missing.csproj`);
    }
    const deps = await extractDependencies(dir, { files: inventory(paths) });
    expect(deps?.runtime.map((dep) => dep.name)).toEqual(["Serilog"]);
    expect(deps?.discoveryTruncated).toBe(true);
  });
});

describe("per-project central package management", () => {
  it("resolves each project's nearest Directory.Packages.props", async () => {
    const dir = await repoWith({
      "Directory.Packages.props": central(["Serilog", "3.0.0"], ["Polly", "8.0.0"]),
      "src/Legacy/Directory.Packages.props": central(["Serilog", "2.12.0"]),
      "src/Legacy/Legacy.csproj": project(ref("Serilog")),
      "src/Modern/Modern.csproj": project(ref("Serilog"), ref("Polly")),
    });
    const deps = await extractDependencies(dir);
    expect(deps?.runtime).toEqual([
      {
        name: "Serilog",
        version: "2.12.0",
        type: "runtime",
        sourceFile: "src/Legacy/Legacy.csproj",
      },
      { name: "Polly", version: "8.0.0", type: "runtime", sourceFile: "src/Modern/Modern.csproj" },
    ]);
  });

  it("only reports a central-only file when it belongs to the selected root", async () => {
    const dir = await repoWith({
      "Directory.Packages.props": central(["Serilog", "4.1.0"]),
      "packages/web/package.json": JSON.stringify({ dependencies: { react: "^19.0.0" } }),
    });
    const web = await extractDependencies(join(dir, "packages/web"), { repositoryRoot: dir });
    expect(web?.packageManager).toBe("npm");
    expect(web?.packageManagers).toBeUndefined();
    expect(web?.runtime.map((dep) => dep.name)).toEqual(["react"]);

    const root = await extractDependencies(dir);
    expect(root?.runtime).toEqual([
      {
        name: "Serilog",
        version: "4.1.0",
        type: "runtime",
        sourceFile: "Directory.Packages.props",
      },
    ]);
  });
});

describe("nested packages.config discovery", () => {
  it("reads packages.config beside each project with its own source and scope", async () => {
    const dir = await repoWith({
      "Solution.sln": "",
      "src/App/packages.config": `<packages><package id="Newtonsoft.Json" version="13.0.3" /></packages>`,
      "tests/App.Tests/packages.config": `<packages><package id="NUnit" version="3.14.0" /></packages>`,
    });
    const deps = await extractDependencies(dir);
    expect(deps?.packageManager).toBe("nuget");
    expect(deps?.runtime).toEqual([
      {
        name: "Newtonsoft.Json",
        version: "13.0.3",
        type: "runtime",
        sourceFile: "src/App/packages.config",
      },
    ]);
    expect(deps?.dev).toEqual([
      {
        name: "NUnit",
        version: "3.14.0",
        type: "dev",
        sourceFile: "tests/App.Tests/packages.config",
      },
    ]);
  });
});

describe("standalone .NET discovery gating", () => {
  it("does not crawl subdirectories when no .NET marker is present", async () => {
    const dir = await repoWith({
      "requirements.txt": "requests==2.32.3\n",
      "vendor/Lib/Lib.csproj": project(ref("Serilog", "4.1.0")),
    });
    const deps = await extractDependencies(dir);
    expect(deps?.runtime.map((dep) => dep.name)).toEqual(["requests"]);
  });

  it("crawls a selected package when an ancestor up to the repository root has a marker", async () => {
    const dir = await repoWith({
      "Solution.sln": "",
      "src/App/App.csproj": project(ref("Serilog", "4.1.0")),
    });
    const deps = await extractDependencies(join(dir, "src"), { repositoryRoot: dir });
    expect(deps?.runtime.map((dep) => dep.name)).toEqual(["Serilog"]);
  });
});
