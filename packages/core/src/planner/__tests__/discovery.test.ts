import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getDb } from "../../db/client";
import { runDiscovery } from "../../discovery";

describe("Zero-LLM Discovery Engine", () => {
  test("detects Next.js stacks, UI routes, API routes, Supabase tables + RLS, PRD requirements, and caches repeat scans", async () => {
    const repoDir = mkdtempSync(join(tmpdir(), "torve-qa-repo-"));
    const dbDir = mkdtempSync(join(tmpdir(), "torve-qa-disc-db-"));
    const db = getDb(join(dbDir, "disc.sqlite"));

    try {
      // Fixture files
      writeFileSync(
        join(repoDir, "package.json"),
        JSON.stringify({
          name: "fixture-saas",
          dependencies: {
            next: "15.0.0",
            react: "19.0.0",
            "@supabase/supabase-js": "^2.45.0",
          },
          devDependencies: {
            typescript: "^5.8.0",
            tailwindcss: "^4.0.0",
          },
        })
      );

      mkdirSync(join(repoDir, "app", "login"), { recursive: true });
      writeFileSync(
        join(repoDir, "app", "login", "page.tsx"),
        "export default function LoginPage() { return null; }"
      );

      mkdirSync(join(repoDir, "app", "api", "orders"), { recursive: true });
      writeFileSync(
        join(repoDir, "app", "api", "orders", "route.ts"),
        "export async function GET() { return new Response('ok'); }"
      );

      mkdirSync(join(repoDir, "supabase", "migrations"), { recursive: true });
      writeFileSync(
        join(repoDir, "supabase", "migrations", "001_init.sql"),
        `
          CREATE TABLE public.orders (
            id uuid PRIMARY KEY,
            user_id uuid NOT NULL,
            total_cents integer NOT NULL,
            status text NOT NULL
          );
          ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
        `
      );

      const prdPath = join(repoDir, "PRD.md");
      writeFileSync(
        prdPath,
        `
# Orders App PRD
- Users can log in with email and password
- Authenticated users can create and view their own orders
- User A must not access User B orders
        `
      );

      // First scan (fresh)
      const first = await runDiscovery({
        repoPath: repoDir,
        prdFilePath: prdPath,
        targetUrl: "http://localhost:3000",
        db,
      });

      expect(first.cached).toBe(false);
      expect(first.stacks).toContain("Next.js");
      expect(first.stacks).toContain("React");
      expect(first.stacks).toContain("Supabase");
      expect(first.stacks).toContain("TypeScript");
      expect(first.stacks).toContain("Tailwind");
      expect(first.routes.some((r) => r.path === "/login")).toBe(true);
      expect(first.apiEndpoints.some((e) => e.path === "/api/orders")).toBe(true);
      expect(first.dbTables.length).toBe(1);
      expect(first.dbTables[0].name).toBe("orders");
      expect(first.dbTables[0].hasRlsHint).toBe(true);
      expect(first.dbTables[0].columns).toContain("total_cents");
      expect(first.requirements.length).toBe(3);
      expect(first.requirements[0].id).toBe("REQ_01");
      expect(first.prodRisk.isLikelyProd).toBe(false);

      // Second scan (cache hit)
      const second = await runDiscovery({
        repoPath: repoDir,
        prdFilePath: prdPath,
        targetUrl: "http://localhost:3000",
        db,
      });

      expect(second.cached).toBe(true);
      expect(second.fingerprintHash).toBe(first.fingerprintHash);
    } finally {
      db.close();
      try {
        rmSync(repoDir, { recursive: true, force: true });
        rmSync(dbDir, { recursive: true, force: true });
      } catch {
        // Ignore Windows SQLite WAL handle timing
      }
    }
  });
});
