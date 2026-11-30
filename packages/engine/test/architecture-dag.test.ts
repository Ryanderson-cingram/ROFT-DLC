/**
 * 架构守门测试：验证 `packages/engine/src/**\/*.ts` 的运行时模块依赖图为严格有向无环图（DAG）。
 *
 * 只统计运行时 `import` / `export ... from`（忽略纯类型 `import type` / `export type` 与注释），
 * 用 Tarjan 强连通分量算法检测任何长度 ≥ 2 的环以及自环，确保 Phase 5 重构后彻底保持零循环依赖。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTsFiles(full));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) out.push(full);
  }
  return out.sort();
}

/**
 * 解析相对路径运行时导入：
 * - `.json` 静态数据文件：校验存在后不计入 TS 模块边（无循环可能）；
 * - `.ts` / `.js`（映射回同路径 `.ts`）/ 无后缀（尝试 `.ts` 与 `/index.ts`）：返回规范化后的 `.ts` 目标路径；
 * - 无法解析的相对导入：直接抛错，杜绝因缺后缀而静默漏检循环依赖。
 */
function resolveRelativeImport(fromFile: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  const base = path.normalize(path.join(path.dirname(fromFile), spec));
  if (base.endsWith(".json")) {
    if (!fs.existsSync(base)) {
      throw new Error(`Unresolved JSON import "${spec}" in ${path.relative(SRC_ROOT, fromFile)}`);
    }
    return null;
  }
  const candidates = base.endsWith(".ts")
    ? [base]
    : base.endsWith(".js")
      ? [`${base.slice(0, -3)}.ts`, base]
      : [`${base}.ts`, path.join(base, "index.ts")];
  for (const c of candidates) {
    if (c.endsWith(".ts") && fs.existsSync(c)) return c;
  }
  throw new Error(`Unresolved relative runtime import "${spec}" in ${path.relative(SRC_ROOT, fromFile)}`);
}

/**
 * 使用 TypeScript AST（`ts.createSourceFile`）解析所有运行时相对依赖边：
 * - `import ... from "..."` / `import "..."`（忽略 `import type` 与全部为 type specifier 的具名导入）
 * - `export ... from "..."`（忽略 `export type` 与全部为 type specifier 的具名重导出）
 * - 动态 `import("...")` 调用
 */
function runtimeImportsOf(file: string): string[] {
  const src = fs.readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const deps: string[] = [];

  const record = (spec: string) => {
    const resolved = resolveRelativeImport(file, spec);
    if (resolved) deps.push(resolved);
  };

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const isTypeOnly =
        clause?.isTypeOnly === true ||
        (clause !== undefined &&
          !clause.name &&
          clause.namedBindings !== undefined &&
          ts.isNamedImports(clause.namedBindings) &&
          clause.namedBindings.elements.length > 0 &&
          clause.namedBindings.elements.every((el) => el.isTypeOnly));
      if (!isTypeOnly && ts.isStringLiteral(node.moduleSpecifier)) {
        record(node.moduleSpecifier.text);
      }
    } else if (ts.isExportDeclaration(node)) {
      const isTypeOnly =
        node.isTypeOnly ||
        (node.exportClause !== undefined &&
          ts.isNamedExports(node.exportClause) &&
          node.exportClause.elements.length > 0 &&
          node.exportClause.elements.every((el) => el.isTypeOnly));
      if (!isTypeOnly && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        record(node.moduleSpecifier.text);
      }
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0 &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      record(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return [...new Set(deps)].sort();
}

/** Tarjan SCC：返回所有环（SCC 节点数 > 1 或存在自环）。 */
function findCycles(files: string[], edges: Map<string, string[]>): string[][] {
  let nextIdx = 0;
  const index = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];

  function strongConnect(v: string) {
    index.set(v, nextIdx);
    lowlink.set(v, nextIdx);
    nextIdx++;
    stack.push(v);
    onStack.add(v);

    for (const w of edges.get(v) ?? []) {
      if (w === v) {
        cycles.push([v, v]);
        continue;
      }
      if (!index.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, index.get(w)!));
      }
    }

    if (lowlink.get(v) === index.get(v)) {
      const comp: string[] = [];
      while (true) {
        const w = stack.pop()!;
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      if (comp.length > 1) cycles.push(comp.reverse());
    }
  }

  for (const f of files) {
    if (!index.has(f)) strongConnect(f);
  }
  return cycles;
}

describe("引擎架构 DAG 守门（零运行时循环依赖）", () => {
  it("packages/engine/src/**/*.ts 中不存在任何运行时 import 循环", () => {
    const files = listTsFiles(SRC_ROOT);
    expect(files.length).toBeGreaterThan(20);

    const edges = new Map<string, string[]>();
    for (const f of files) {
      edges.set(f, runtimeImportsOf(f));
    }

    const cycles = findCycles(files, edges);
    const formatted = cycles.map((comp) => {
      const set = new Set(comp);
      const lines = comp.map((f) => {
        const rel = path.relative(SRC_ROOT, f);
        const inside = (edges.get(f) ?? [])
          .filter((d) => set.has(d))
          .map((d) => path.relative(SRC_ROOT, d));
        return `  ${rel} -> ${inside.join(", ")}`;
      });
      return `Cycle (${comp.length}):\n${lines.join("\n")}`;
    });

    expect(cycles, formatted.join("\n\n")).toEqual([]);
  });

  it("skills/data.ts 是纯叶节点，不依赖任何动作、窗口或处理器模块", () => {
    const dataFile = path.join(SRC_ROOT, "skills/data.ts");
    expect(runtimeImportsOf(dataFile)).toEqual([]);
  });

  it("runtime/stack.ts 是纯叶节点，不依赖 runtime/stepper.ts 或任何动作模块", () => {
    const stackFile = path.join(SRC_ROOT, "runtime/stack.ts");
    expect(runtimeImportsOf(stackFile)).toEqual([]);
  });

  it("相对路径解析器不静默跳过无后缀 / .js / 目录导入，并对无法解析的相对路径显式报错", () => {
    const indexFile = path.join(SRC_ROOT, "index.ts");
    expect(resolveRelativeImport(indexFile, "./config")).toBe(path.join(SRC_ROOT, "config.ts"));
    expect(resolveRelativeImport(indexFile, "./config.js")).toBe(path.join(SRC_ROOT, "config.ts"));
    expect(resolveRelativeImport(path.join(SRC_ROOT, "skills/data.ts"), "./skill-defs.json")).toBeNull();
    expect(() => resolveRelativeImport(indexFile, "./nonexistent-module")).toThrow(/Unresolved relative runtime import/);
  });
});
