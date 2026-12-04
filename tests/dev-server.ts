// Local dev server: serves public/ and the dashboard API against a local Postgres.
// Run: TEST_DATABASE_URL=... node --experimental-strip-types tests/dev-server.ts
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import pg from "pg";
import { handle } from "../netlify/functions/app.mts";

const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
const sql: any = (s: TemplateStringsArray, ...v: unknown[]) => {
  let text = s[0]; v.forEach((_, i) => (text += `$${i + 1}` + s[i + 1]));
  return { q: { text, vals: v }, then: (ok: any, err: any) => pool.query(text, v).then((r) => r.rows).then(ok, err) };
};
sql.transaction = async (items: any[]) => { for (const it of items) await pool.query(it.q.text, it.q.vals); };
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const PORT = Number(process.env.PORT || 8888);

http.createServer(async (req, res) => {
  const url = new URL(req.url!, `http://localhost:${PORT}`);
  if (url.pathname.startsWith("/api/app/")) {
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
    const r = await handle(new Request(url, { method: req.method, headers: req.headers as any,
      body: ["GET", "HEAD"].includes(req.method!) ? undefined : Buffer.concat(chunks) }), sql, "x".repeat(40));
    res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer())); return;
  }
  let p = normalize(url.pathname).replace(/^(\.\.[/\\])+/, "");
  if (p.endsWith("/")) p += "index.html";
  try { const f = await readFile(join("public", p)); res.writeHead(200, { "content-type": TYPES[extname(p)] || "text/plain" }); res.end(f); }
  catch { res.writeHead(404); res.end("not found"); }
}).listen(PORT, () => console.log("dev server on " + PORT));
