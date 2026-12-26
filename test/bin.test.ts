import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Builds the package and runs the compiled CLI as a separate process, the way `bin` installs it.
const root = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  bin?: Record<string, string>;
};
const bin = join(root, pkg.bin?.["version-bumper"] ?? "missing-bin-field");
let dir = "";

beforeAll(() => {
  const tsc = join(root, "node_modules", "typescript", "bin", "tsc");
  const built = spawnSync(process.execPath, [tsc, "-p", "tsconfig.build.json"], {
    cwd: root,
    encoding: "utf8",
  });
  expect(built.status, built.stdout).toBe(0);
  dir = mkdtempSync(join(tmpdir(), "bin-test-"));
}, 120_000);

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

interface Result {
  status: number | null;
  stdout: string;
  stderr: string;
}

function cli(args: string[], input = ""): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], { cwd: dir, timeout: 20_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", reject);
    child.on("close", (status) => {
      resolve({ status, stdout, stderr });
    });
    child.stdin.end(input);
  });
}

function write(name: string, content: string): void {
  writeFileSync(join(dir, name), content);
}

// Runs src/bin.ts in this process, so the coverage gate sees the entry point too.
async function entry(args: string[]): Promise<Result> {
  const argv = process.argv;
  const exitCode = process.exitCode;
  let stdout = "";
  let stderr = "";
  const out = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    stdout += String(chunk);
    return true;
  });
  const error = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
  process.argv = ["node", "bin.js", ...args];
  try {
    vi.resetModules();
    await import("../src/bin.js");
    return { status: Number(process.exitCode), stdout, stderr };
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
    out.mockRestore();
    error.mockRestore();
  }
}

describe("compiled CLI", () => {
  it("is installed by the bin field and starts with a shebang", () => {
    expect(existsSync(bin)).toBe(true);
    expect(readFileSync(bin, "utf8").startsWith("#!/usr/bin/env node\n")).toBe(true);
  });

  it("writes the bumped version", async () => {
    write("package.json", '{\n  "name": "a",\n  "version": "1.0.0"\n}\n');
    const r = await cli(["--bump", "a=minor", "--write", "package.json"]);
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(dir, "package.json"), "utf8")).toContain("1.1.0");
  });

  it("exits 2 without --bump", async () => {
    const r = await cli([]);
    expect(r.status, r.stderr).toBe(2);
    expect(r.stderr).toContain("missing --bump");
  });

  it("runs from the source entry point", async () => {
    write("entry.json", '{"name":"a","version":"1.0.0"}');
    const ok = await entry(["--bump", "a=minor", "--write", join(dir, "entry.json")]);
    expect(ok.status, ok.stderr).toBe(0);
    expect(readFileSync(join(dir, "entry.json"), "utf8")).toContain("1.1.0");
    const bad = await entry([]);
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain("missing --bump");
  });
});
