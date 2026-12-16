/**
 * Tests for dependency analysis
 */

import { describe, it, expect, afterEach } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { markdownToHtml } from "../src/formatter.js";
import {
  extractDependencies,
  generateDependencyDiagram,
  generateDependencyDocs,
  type DependencyAnalysis,
} from "../src/deps.js";

describe("generateDependencyDiagram", () => {
  const mockDeps: DependencyAnalysis = {
    packageManager: "npm",
    totalCount: 15,
    runtime: [
      { name: "react", version: "^18.0.0", type: "runtime" },
      { name: "next", version: "^14.0.0", type: "runtime" },
      { name: "zod", version: "^3.0.0", type: "runtime" },
    ],
    dev: [
      { name: "typescript", version: "^5.0.0", type: "dev" },
      { name: "vitest", version: "^1.0.0", type: "dev" },
    ],
    peer: [],
    categories: [
      { name: "React Ecosystem", deps: ["react", "next"] },
      { name: "Utilities", deps: ["zod"] },
      { name: "TypeScript", deps: ["typescript"] },
      { name: "Testing", deps: ["vitest"] },
    ],
  };

  it("should generate valid Mermaid diagram", () => {
    const diagram = generateDependencyDiagram(mockDeps, "my-project");

    expect(diagram).toContain("graph TD");
    expect(diagram).toContain("my-project");
    expect(diagram).toContain("APP");
  });

  it("should include category subgraphs", () => {
    const diagram = generateDependencyDiagram(mockDeps, "test-app");

    expect(diagram).toContain("React Ecosystem");
    expect(diagram).toContain("Utilities");
  });

  it("should show dependencies in categories", () => {
    const diagram = generateDependencyDiagram(mockDeps, "test-app");

    expect(diagram).toContain("react");
    expect(diagram).toContain("zod");
  });
});

describe("generateDependencyDocs", () => {
  const mockDeps: DependencyAnalysis = {
    packageManager: "npm",
    totalCount: 10,
    runtime: [
      { name: "express", version: "^4.0.0", type: "runtime" },
      { name: "zod", version: "^3.0.0", type: "runtime" },
    ],
    dev: [{ name: "typescript", version: "^5.0.0", type: "dev" }],
    peer: [],
    categories: [{ name: "API & HTTP", deps: ["express"] }],
  };

  it("should generate markdown documentation", () => {
    const docs = generateDependencyDocs(mockDeps, "my-api");

    expect(docs).toContain("# Dependency Overview");
    expect(docs).toContain("my-api");
  });

  it("preserves version alternatives and literal backslashes through dependency tables", () => {
    const docs = generateDependencyDocs(
      {
        ...mockDeps,
        runtime: [{ name: "runtime-package", version: "^1.0.0 || ^2.0.0", type: "runtime" }],
        dev: [{ name: "dev-package", version: String.raw`file:..\local\|notes`, type: "dev" }],
      },
      "Project"
    );
    expect(docs).toContain(String.raw`| runtime-package | ^1.0.0 \|\| ^2.0.0 |`);
    const html = markdownToHtml(docs);
    expect(html).toContain("<tr><td>runtime-package</td><td>^1.0.0 || ^2.0.0</td></tr>");
    expect(html).toContain(
      String.raw`<tr><td>dev-package</td><td><code>file:..\local\|notes</code></td></tr>`
    );
  });

  it("should include summary table", () => {
    const docs = generateDependencyDocs(mockDeps, "my-api");

    expect(docs).toContain("## Summary");
    expect(docs).toContain("| Runtime | 2 |");
    expect(docs).toContain("| Development | 1 |");
  });

  it("should include Mermaid diagram", () => {
    const docs = generateDependencyDocs(mockDeps, "my-api");

    expect(docs).toContain("```mermaid");
    expect(docs).toContain("graph TD");
    expect(docs).toContain("```");
  });

  it("should list runtime dependencies", () => {
    const docs = generateDependencyDocs(mockDeps, "my-api");

    expect(docs).toContain("## Runtime Dependencies");
    expect(docs).toContain("express");
    expect(docs).toContain("^4.0.0");
  });

  it("should list dev dependencies", () => {
    const docs = generateDependencyDocs(mockDeps, "my-api");

    expect(docs).toContain("## Development Dependencies");
    expect(docs).toContain("typescript");
  });

  it("should categorize dependencies", () => {
    const docs = generateDependencyDocs(mockDeps, "my-api");

    expect(docs).toContain("## By Category");
    expect(docs).toContain("### API & HTTP");
  });
});

describe("DependencyAnalysis types", () => {
  it("should handle empty dependencies", () => {
    const emptyDeps: DependencyAnalysis = {
      packageManager: "npm",
      totalCount: 0,
      runtime: [],
      dev: [],
      peer: [],
      categories: [],
    };

    const docs = generateDependencyDocs(emptyDeps, "empty-project");

    expect(docs).toContain("No runtime dependencies found");
    expect(docs).toContain("No development dependencies found");
  });
});

describe(".NET and Java dependency extraction", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
  });

  it("extracts NuGet dependencies from .csproj and Directory.Packages.props", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bootcamp-deps-dotnet-"));
    dirs.push(dir);
    await writeFile(
      join(dir, "Directory.Packages.props"),
      `<Project><ItemGroup><PackageVersion Include="Serilog" Version="4.1.0" /></ItemGroup></Project>`,
      "utf8"
    );
    await writeFile(
      join(dir, "App.csproj"),
      `<Project Sdk="Microsoft.NET.Sdk">
        <!-- <PackageReference Include="Commented.Out" Version="1.0.0" /> -->
        <ItemGroup>
          <PackageReference Include="Serilog" />
          <PackageReference Include="Newtonsoft.Json" Version="13.0.3" />
          <PackageReference Include="xunit" Version="2.9.2" PrivateAssets="all" />
        </ItemGroup>
      </Project>`,
      "utf8"
    );
    const deps = await extractDependencies(dir);
    expect(deps).not.toBeNull();
    expect(deps!.packageManager).toBe("nuget");
    expect(deps!.runtime).toEqual([
      { name: "Serilog", version: "4.1.0", type: "runtime", sourceFile: "App.csproj" },
      {
        name: "Newtonsoft.Json",
        version: "13.0.3",
        type: "runtime",
        sourceFile: "App.csproj",
      },
      { name: "xunit", version: "2.9.2", type: "runtime", sourceFile: "App.csproj" },
    ]);
    expect(deps!.dev).toEqual([]);
  });

  it("uses parent Directory.Packages.props versions within the repository boundary", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bootcamp-deps-cpm-parent-"));
    dirs.push(dir);
    await mkdir(join(dir, "packages/api"), { recursive: true });
    await writeFile(
      join(dir, "Directory.Packages.props"),
      `<Project><ItemGroup><PackageVersion Include="Serilog" Version="4.1.0" /></ItemGroup></Project>`,
      "utf8"
    );
    await writeFile(
      join(dir, "packages/api/App.csproj"),
      `<Project><ItemGroup><PackageReference Include="Serilog" /></ItemGroup></Project>`,
      "utf8"
    );
    const deps = await extractDependencies(join(dir, "packages/api"), {
      repositoryRoot: dir,
    });
    expect(deps?.runtime).toEqual([
      {
        name: "Serilog",
        version: "4.1.0",
        type: "runtime",
        sourceFile: "packages/api/App.csproj",
      },
    ]);
  });

  it("extracts Maven pom.xml dependencies with property substitution and ignores dependencyManagement", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bootcamp-deps-maven-"));
    dirs.push(dir);
    await writeFile(
      join(dir, "pom.xml"),
      `<project>
        <properties><jackson.version>2.18.1</jackson.version></properties>
        <dependencyManagement>
          <dependencies>
            <dependency><groupId>org.ignored</groupId><artifactId>bom</artifactId><version>1.0</version></dependency>
          </dependencies>
        </dependencyManagement>
        <dependencies>
          <dependency><groupId>com.fasterxml.jackson.core</groupId><artifactId>jackson-databind</artifactId><version>\${jackson.version}</version></dependency>
          <dependency><groupId>org.junit.jupiter</groupId><artifactId>junit-jupiter</artifactId><version>5.11.0</version><scope>test</scope></dependency>
        </dependencies>
      </project>`,
      "utf8"
    );
    const deps = await extractDependencies(dir);
    expect(deps!.packageManager).toBe("maven");
    expect(deps!.runtime).toEqual([
      { name: "com.fasterxml.jackson.core:jackson-databind", version: "2.18.1", type: "runtime" },
    ]);
    expect(deps!.dev).toEqual([
      { name: "org.junit.jupiter:junit-jupiter", version: "5.11.0", type: "dev" },
    ]);
  });

  it("excludes Maven build and reporting plugin dependencies while preserving project and profile dependencies", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bootcamp-deps-maven-plugins-"));
    dirs.push(dir);
    await writeFile(
      join(dir, "pom.xml"),
      `<project>
        <properties>
          <build.version>1.0.0</build.version>
          <slf4j.version>2.0.16</slf4j.version>
        </properties>
        <dependencies>
          <dependency><groupId>org.slf4j</groupId><artifactId>slf4j-api</artifactId><version>\${slf4j.version}</version></dependency>
        </dependencies>
        <build>
          <plugins>
            <plugin>
              <groupId>org.apache.maven.plugins</groupId>
              <artifactId>maven-checkstyle-plugin</artifactId>
              <version>3.6.0</version>
              <dependencies>
                <dependency><groupId>com.puppycrawl.tools</groupId><artifactId>checkstyle</artifactId><version>10.18.2</version></dependency>
              </dependencies>
            </plugin>
          </plugins>
        </build>
        <reporting>
          <plugins>
            <plugin>
              <groupId>org.apache.maven.plugins</groupId>
              <artifactId>maven-jxr-plugin</artifactId>
              <dependencies>
                <dependency><groupId>org.example</groupId><artifactId>report-helper</artifactId><version>1.0.0</version></dependency>
              </dependencies>
            </plugin>
          </plugins>
        </reporting>
        <profiles>
          <profile>
            <id>postgres</id>
            <dependencies>
              <dependency><groupId>org.postgresql</groupId><artifactId>postgresql</artifactId><version>42.7.4</version></dependency>
            </dependencies>
          </profile>
        </profiles>
      </project>`,
      "utf8"
    );
    const deps = await extractDependencies(dir);
    expect(deps).not.toBeNull();
    expect(deps!.packageManager).toBe("maven");
    expect(deps!.runtime).toEqual([
      { name: "org.slf4j:slf4j-api", version: "2.0.16", type: "runtime" },
      { name: "org.postgresql:postgresql", version: "42.7.4", type: "runtime" },
    ]);
    expect(deps!.dev).toEqual([]);
  });

  it("extracts Gradle build.gradle.kts string and map dependencies while ignoring comments", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bootcamp-deps-gradle-"));
    dirs.push(dir);
    await writeFile(
      join(dir, "build.gradle.kts"),
      `dependencies {
        // implementation("com.ignored:commented:1.0.0")
        implementation("org.springframework.boot:spring-boot-starter-web:3.4.0")
        implementation(group = "com.google.guava", name = "guava", version = "33.3.1-jre")
        testImplementation("org.junit.jupiter:junit-jupiter:5.11.0")
      }`,
      "utf8"
    );
    const deps = await extractDependencies(dir);
    expect(deps!.packageManager).toBe("gradle");
    expect(deps!.runtime.map((d) => `${d.name}@${d.version}`)).toEqual([
      "org.springframework.boot:spring-boot-starter-web@3.4.0",
      "com.google.guava:guava@33.3.1-jre",
    ]);
    expect(deps!.dev).toEqual([
      { name: "org.junit.jupiter:junit-jupiter", version: "5.11.0", type: "dev" },
    ]);
  });

  it("accepts bare Groovy named-argument dependency declarations", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bootcamp-deps-gradle-groovy-"));
    dirs.push(dir);
    await writeFile(
      join(dir, "build.gradle"),
      `dependencies {
        implementation group: 'com.google.guava', name: 'guava', version: '33.3.1-jre'
      }`,
      "utf8"
    );
    const deps = await extractDependencies(dir);
    expect(deps?.runtime).toEqual([
      {
        name: "com.google.guava:guava",
        version: "33.3.1-jre",
        type: "runtime",
      },
    ]);
  });
});
