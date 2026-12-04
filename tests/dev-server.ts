// Local dev server: serves public/ and the dashboard API against a local Postgres.
// Run: TEST_DATABASE_URL=... node --experimental-strip-types tests/dev-server.ts
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import pg from "pg";
import { handle } from "../netlify/functions/app.mts";
import { handle as handlePublic } from "../netlify/functions/public.mts";

const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
const sql: any = (s: TemplateStringsArray, ...v: unknown[]) => {
  let text = s[0]; v.forEach((_, i) => (text += `$${i + 1}` + s[i + 1]));
  return { q: { text, vals: v }, then: (ok: any, err: any) => pool.query(text, v).then((r) => r.rows).then(ok, err) };
};
sql.transaction = async (items: any[]) => { for (const it of items) await pool.query(it.q.text, it.q.vals); };
sql.query = (t: string, v: unknown[] = []) => pool.query(t, v).then((r) => r.rows);
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
const PORT = Number(process.env.PORT || 8888);

http.createServer(async (req, res) => {
  const url = new URL(req.url!, `http://localhost:${PORT}`);
  if (url.pathname.startsWith("/api/app/") || url.pathname.startsWith("/api/public/")) {
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
    const rq = new Request(url, { method: req.method, headers: req.headers as any,
      body: ["GET", "HEAD"].includes(req.method!) ? undefined : Buffer.concat(chunks) });
    const r = url.pathname.startsWith("/api/app/") ? await handle(rq, sql, "x".repeat(40)) : await handlePublic(rq, sql);
    res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer())); return;
  }
  let p = normalize(url.pathname).replace(/^(\.\.[/\\])+/, "");
  if (p.endsWith("/")) p += "index.html";
  try { const f = await readFile(join("public", p)); res.writeHead(200, { "content-type": TYPES[extname(p)] || "text/plain" }); res.end(f); }
  catch { res.writeHead(404); res.end("not found"); }
}).listen(PORT, () => console.log("dev server on " + PORT));
