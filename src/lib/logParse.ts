/** Pure helpers for the remote log viewer (parsing, search, layout). */

export type LogLevel = "ALL" | "ERROR" | "WARN" | "INFO" | "DEBUG";

export interface ParsedLogLine {
  /** Receive-order number (1-based per stream). Stable across filters. */
  seq: number;
  /** Original text from SSH. */
  raw: string;
  /** ANSI-stripped text. */
  text: string;
  /** Leading timestamp, if any. */
  ts: string | null;
  level: LogLevel;
}

/** Strip ANSI colour / cursor escape codes. */
export function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;]*[mGKHF]/g, "").replace(/\x1b\[\?[0-9]+[hl]/g, "");
}

export function detectLevel(text: string): LogLevel {
  const t = text.toUpperCase();
  if (/\bERROR\b|\bFATAL\b|\bSEVERE\b/.test(t)) return "ERROR";
  if (/\bWARN(?:ING)?\b/.test(t)) return "WARN";
  if (/\bINFO\b/.test(t)) return "INFO";
  if (/\bDEBUG\b|\bTRACE\b/.test(t)) return "DEBUG";
  return "ALL";
}

/** Leading timestamp: ISO, log4j, dd/MM/yyyy and yyyy.MM.dd forms. */
const TS_RE =
  /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?|\d{2}[/:]\d{2}[/:]\d{4}\s+\d{2}:\d{2}:\d{2}|\d{4}\.\d{2}\.\d{2}\s+\d{2}:\d{2}:\d{2})/;

export function extractTs(text: string): { ts: string | null; rest: string } {
  const m = TS_RE.exec(text);
  if (!m) return { ts: null, rest: text };
  return { ts: m[1], rest: text.slice(m[1].length).trimStart() };
}

/**
 * Split `buffer + chunk` into complete lines. The trailing partial line is
 * returned as `rest` for the next call. Empty lines are skipped. Line numbers
 * continue from `lastSeq`; `nextSeq` is the last number used.
 */
export function parseLogChunk(
  buffer: string,
  chunk: string,
  lastSeq: number,
): { lines: ParsedLogLine[]; rest: string; nextSeq: number } {
  const parts = (buffer + chunk).split(/\r?\n/);
  const rest = parts.pop() ?? "";
  let seq = lastSeq;
  const lines: ParsedLogLine[] = [];
  for (const raw of parts) {
    if (raw.length === 0) continue;
    const text = stripAnsi(raw);
    seq += 1;
    lines.push({ seq, raw, text, ts: extractTs(text).ts, level: detectLevel(text) });
  }
  return { lines, rest, nextSeq: seq };
}

export interface TextSegment {
  text: string;
  match: boolean;
}

/** Split `text` into segments, marking every case-insensitive match of `query`. */
export function splitByMatches(text: string, query: string): TextSegment[] {
  if (!query) return [{ text, match: false }];
  const hay = text.toLowerCase();
  const needle = query.toLowerCase();
  const out: TextSegment[] = [];
  let pos = 0;
  for (;;) {
    const idx = hay.indexOf(needle, pos);
    if (idx < 0) break;
    if (idx > pos) out.push({ text: text.slice(pos, idx), match: false });
    out.push({ text: text.slice(idx, idx + needle.length), match: true });
    pos = idx + needle.length;
  }
  if (pos < text.length || out.length === 0) out.push({ text: text.slice(pos), match: false });
  return out;
}

/** Next match index when moving `dir` from `current` among `count` matches (wraps). */
export function nextMatchIndex(current: number, dir: 1 | -1, count: number): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return dir === 1 ? 0 : count - 1;
  return (current + dir + count) % count;
}

/** POSIX single-quote a value for a shell command. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** `tail -F` command for a remote log path. */
export function tailCommand(path: string): string {
  return `tail -F ${shellQuote(path.trim())}`;
}

/** Keep a `width`×`height` menu opened at (x, y) inside the viewport. */
export function clampMenuPosition(
  x: number,
  y: number,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = 4,
): { x: number; y: number } {
  const maxX = Math.max(margin, viewportWidth - width - margin);
  const maxY = Math.max(margin, viewportHeight - height - margin);
  return {
    x: Math.min(Math.max(x, margin), maxX),
    y: Math.min(Math.max(y, margin), maxY),
  };
}

/** Default save file name: `<server>_<yyyyMMdd-HHmmss>.log`. */
export function defaultLogFileName(serverName: string, date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(
    date.getHours(),
  )}${p(date.getMinutes())}${p(date.getSeconds())}`;
  const safe = serverName.trim().replace(/[\\/:*?"<>|]/g, "_") || "server";
  return `${safe}_${stamp}.log`;
}
