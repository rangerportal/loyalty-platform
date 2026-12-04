// Shared helpers for the API functions.
import type { NeonQueryFunction } from "@neondatabase/serverless";

export type Sql = NeonQueryFunction<false, false>;
export type Row = Record<string, any>;

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function body(req: Request): Promise<Row> {
  try { return (await req.json()) ?? {}; } catch { throw new HttpError(400, "Invalid request"); }
}

export function str(v: unknown, field: string, { min = 1, max = 200 } = {}): string {
  const s = typeof v === "string" ? v.trim() : "";
  if (s.length < min) throw new HttpError(400, min > 1 && s.length ? `${field} must be at least ${min} characters` : `${field} is required`);
  if (s.length > max) throw new HttpError(400, `${field} is too long`);
  return s;
}

export function optStr(v: unknown, max = 200): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s ? s.slice(0, max) : null;
}

export function num(v: unknown, field: string, minV: number, maxV: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (v === "" || v === null || !Number.isFinite(n) || n < minV || n > maxV) {
    throw new HttpError(400, `${field} must be between ${minV.toLocaleString("en-IN")} and ${maxV.toLocaleString("en-IN")}`);
  }
  return n;
}

export function dateOrNull(v: unknown, field: string): string | null {
  if (v === null || v === "" || v === undefined) return null;
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(Date.parse(v))) {
    throw new HttpError(400, `${field} must be a valid date`);
  }
  return v;
}

/** 10-digit Indian mobile from "+91 98765-43210", "098…", etc. */
export function normalizePhone(p: unknown): string | null {
  let d = String(p ?? "").replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}

/** Reject cross-site writes: JSON only, and same origin when the browser says where it came from. */
export function checkWriteOrigin(req: Request, url: URL) {
  if (req.method === "GET" || req.method === "HEAD") return;
  const type = req.headers.get("content-type") ?? "";
  const origin = req.headers.get("origin");
  if (!type.includes("application/json") || (origin && origin !== url.origin)) {
    throw new HttpError(403, "Invalid request");
  }
}
