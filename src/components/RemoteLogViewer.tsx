/**
 * RemoteLogViewer — Hermes-style log viewer
 *
 * Features:
 *  - Browse server's logCollectPaths (+ manual path input)
 *  - Stream via `tail -F` on a PTY-less SSH exec channel (no prompt/banner/echo)
 *  - Search (highlight every match + jump), log-level filter, timestamp toggle
 *  - Line-count badge, auto-scroll toggle, clear, fullscreen, save dialog
 *  - Line selection mode: checkboxes, right-click menu and toolbar copy/save/SQL Bind
 *  - 원격 grep 검색: `grep -n -E` on the remote file; regex highlight, context lines
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import { List, useDynamicRowHeight, useListRef, type RowComponentProps } from "react-window";
import { save as dialogSave } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import type { Server } from "../types";
import { toNativeLocalPath } from "./fileManagerShared";
import { toast } from "../lib/toast";
import { useLogStream } from "../hooks/useLogStream";
import { useGrepSearch } from "../hooks/useGrepSearch";
import { useBatchedLines } from "../hooks/useBatchedLines";
import {
  clampMenuPosition,
  defaultLogFileName,
  nextMatchIndex,
  splitByMatches,
  splitByRegex,
  type GrepResultLine,
  type LogLevel,
  type ParsedLogLine,
} from "../lib/logParse";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
type LogLine = ParsedLogLine;
type ViewMode = "tail" | "grep";

interface Props {
  server: Server;
  onClose: () => void;
  onSendToSqlBind?: (text: string) => void;
  onSendToAi?: (text: string) => void;
  /** 로컬 Claude CLI로 현재 로그를 직접 전달. 선택 불필요. */
  onSendToCli?: (text: string) => void;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const LEVEL_COLORS: Record<LogLevel, string> = {
  ERROR: "#f85149",
  WARN:  "#e3b341",
  INFO:  "#3fb950",
  DEBUG: "#8b9bb0",
  ALL:   "#e6edf3",
};

const LEVEL_ORDER: Record<LogLevel, number> = { ALL: 0, DEBUG: 1, INFO: 2, WARN: 3, ERROR: 4 };

const ROW_HEIGHT = 18;
const DEFAULT_LIST_HEIGHT = 600;
const MAX_GREP_LINES = 10_000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function levelPassesFilter(lineLevel: LogLevel, filter: LogLevel): boolean {
  if (filter === "ALL") return true;
  return LEVEL_ORDER[lineLevel] >= LEVEL_ORDER[filter];
}

function highlightText(text: string, searchLower: string) {
  if (!searchLower) return text;
  return splitByMatches(text, searchLower).map((seg, i) =>
    seg.match ? (
      <mark key={i} className="log-highlight">{seg.text}</mark>
    ) : (
      seg.text
    )
  );
}

// ---------------------------------------------------------------------------
// LogRow (tail mode)
// ---------------------------------------------------------------------------
interface LogRowProps {
  rows: LogLine[];
  showTs: boolean;
  searchLower: string;
  currentMatchId: number | null;
  selectedIds: Set<number>;
  selectionMode: boolean;
  wordWrap: boolean;
  onToggle: (id: number) => void;
  onContext: (e: MouseEvent, line: LogLine) => void;
}

function LogRow({
  index,
  style,
  ariaAttributes,
  rows,
  showTs,
  searchLower,
  currentMatchId,
  selectedIds,
  selectionMode,
  wordWrap,
  onToggle,
  onContext,
}: RowComponentProps<LogRowProps>) {
  const line = rows[index];
  if (!line) return null;
  const isCurrentMatch = currentMatchId === line.seq;
  const display = showTs && line.ts
    ? line.text
    : line.ts
      ? line.text.slice(line.ts.length).trimStart()
      : line.text;
  const isSelected = selectedIds.has(line.seq);
  const rowStyle = wordWrap ? style : { ...style, width: "max-content", minWidth: "100%" };

  return (
    <div
      {...ariaAttributes}
      data-line-id={line.seq}
      className={`rlv-line${isCurrentMatch ? " rlv-line-current" : ""}${isSelected ? " rlv-line-selected" : ""}${selectionMode ? " rlv-line-selectable" : ""}`}
      style={{ ...rowStyle, color: LEVEL_COLORS[line.level] }}
      title={line.raw !== line.text ? line.raw : undefined}
      onClick={selectionMode ? () => onToggle(line.seq) : undefined}
      onContextMenu={selectionMode ? (e) => onContext(e, line) : undefined}
    >
      {selectionMode && (
        <>
          <input
            type="checkbox"
            className="rlv-line-check"
            checked={isSelected}
            onChange={() => onToggle(line.seq)}
            onClick={(e) => e.stopPropagation()}
            aria-label={`로그 ${line.seq}행 선택`}
          />
          <span className="rlv-line-ctx-zone" title="우클릭: 복사·저장·SQL Bind" />
        </>
      )}
      <span className="rlv-line-num">{line.seq}</span>
      <span className="rlv-line-text">{highlightText(display, searchLower)}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// GrepRow (grep mode)
// ---------------------------------------------------------------------------
interface GrepRowProps {
  rows: GrepResultLine[];
  pattern: string;
  selectedIds: Set<number>;
  selectionMode: boolean;
  onToggle: (id: number) => void;
  onContext: (e: MouseEvent, line: GrepResultLine) => void;
}

function GrepRow({
  index,
  style,
  ariaAttributes,
  rows,
  pattern,
  selectedIds,
  selectionMode,
  onToggle,
  onContext,
}: RowComponentProps<GrepRowProps>) {
  const line = rows[index];
  if (!line) return null;

  if (line.isSep) {
    return (
      <div {...ariaAttributes} style={style} className="rlv-line rlv-grep-sep">
        <span className="rlv-grep-sep-line" />
      </div>
    );
  }

  const isSelected = selectedIds.has(line.seq);
  const className = [
    "rlv-line",
    line.isMatch ? "rlv-grep-match" : "rlv-grep-ctx",
    isSelected ? "rlv-line-selected" : "",
    selectionMode ? "rlv-line-selectable" : "",
  ].filter(Boolean).join(" ");

  return (
    <div
      {...ariaAttributes}
      data-line-id={line.seq}
      className={className}
      style={style}
      onClick={selectionMode ? () => onToggle(line.seq) : undefined}
      onContextMenu={selectionMode ? (e) => onContext(e, line) : undefined}
    >
      {selectionMode && (
        <input
          type="checkbox"
          className="rlv-line-check"
          checked={isSelected}
          onChange={() => onToggle(line.seq)}
          onClick={(e) => e.stopPropagation()}
          aria-label={`결과 ${line.seq}번째 선택`}
        />
      )}
      {line.lineNum !== null && (
        <span className="rlv-grep-linenum">{line.lineNum}</span>
      )}
      <span className="rlv-line-text">
        {line.isMatch && pattern
          ? splitByRegex(line.text, pattern).map((seg, i) =>
              seg.match ? <mark key={i} className="log-highlight">{seg.text}</mark> : seg.text
            )
          : line.text}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------
export function RemoteLogViewer({ server, onClose, onSendToSqlBind, onSendToAi, onSendToCli }: Props) {
  // ── view mode ────────────────────────────────────────────────────────────
  const [mode, setMode] = useState<ViewMode>("tail");

  // ── tail state ───────────────────────────────────────────────────────────
  const [selectedPath, setSelectedPath] = useState<string>(() =>
    server.logCollectPaths?.[0] ?? ""
  );
  const [customPath, setCustomPath] = useState("");
  const { items: lines, push: appendLines, clear: clearLines } = useBatchedLines<LogLine>();
  const [search, setSearch] = useState("");
  const [levelFilter, setLevelFilter] = useState<LogLevel>("ALL");
  const [showTs, setShowTs] = useState(true);
  const [autoScroll, setAutoScroll] = useState(true);
  const [wordWrap, setWordWrap] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [matchIdx, setMatchIdx] = useState(-1);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);

  // ── grep state ───────────────────────────────────────────────────────────
  const [grepPattern, setGrepPattern] = useState("");
  const [grepContextLines, setGrepContextLines] = useState(0);
  const {
    items: grepLines,
    push: pushGrepLines,
    clear: clearGrepLines,
  } = useBatchedLines<GrepResultLine>(MAX_GREP_LINES);

  // ── refs ─────────────────────────────────────────────────────────────────
  const listRef = useListRef(null);
  const grepListRef = useListRef(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const ctxMenuRef = useRef<HTMLDivElement>(null);
  const dynamicRowHeight = useDynamicRowHeight({
    defaultRowHeight: ROW_HEIGHT,
    key: wordWrap ? "wrap" : "nowrap",
  });

  // ── hooks ─────────────────────────────────────────────────────────────────
  const {
    streaming,
    status: tailStatus,
    statusErr: tailStatusErr,
    setStatus: setTailStatus,
    start: startTail,
    stop: stopTail,
  } = useLogStream(server, appendLines);

  const {
    running: grepRunning,
    done: grepDone,
    status: grepStatus,
    statusErr: grepStatusErr,
    setStatus: setGrepStatus,
    search: runGrepSearch,
    stop: stopGrep,
  } = useGrepSearch(server, pushGrepLines);

  // ── computed ──────────────────────────────────────────────────────────────
  const activePath = customPath.trim() || selectedPath;

  // tail computed
  const searchLower = search.toLowerCase();
  const filteredLines = useMemo(() => {
    return lines.filter(
      (l) =>
        levelPassesFilter(l.level, levelFilter) &&
        (searchLower === "" || l.text.toLowerCase().includes(searchLower))
    );
  }, [lines, levelFilter, searchLower]);

  const matchCount = searchLower ? filteredLines.length : 0;
  const currentMatchId =
    searchLower && matchIdx >= 0 && matchIdx < filteredLines.length
      ? filteredLines[matchIdx].seq
      : null;

  // grep computed
  const grepMatchLines = useMemo(
    () => grepLines.filter((l) => !l.isSep),
    [grepLines],
  );

  // unified selected lines (works for both modes)
  const tailSelectedLines = useMemo(
    () => filteredLines.filter((l) => selectedIds.has(l.seq)),
    [filteredLines, selectedIds],
  );
  const grepSelectedLines = useMemo(
    () => grepMatchLines.filter((l) => selectedIds.has(l.seq)),
    [grepMatchLines, selectedIds],
  );
  const selectedLines: Array<{ text: string }> =
    mode === "tail" ? tailSelectedLines : grepSelectedLines;

  // ── auto-scroll (tail) ────────────────────────────────────────────────────
  useEffect(() => {
    if (mode === "tail" && autoScroll && filteredLines.length > 0) {
      listRef.current?.scrollToRow({ index: filteredLines.length - 1, align: "end" });
    }
  }, [filteredLines, autoScroll, mode, listRef]);

  // scroll to bottom of grep results when done
  useEffect(() => {
    if (mode === "grep" && grepDone && grepLines.length > 0) {
      // intentionally no auto-scroll; results are static
    }
  }, [grepDone, grepLines.length, mode]);

  useEffect(() => {
    setMatchIdx(-1);
  }, [searchLower]);

  // Drop selections for lines that no longer exist
  useEffect(() => {
    setSelectedIds((prev) => {
      const all = mode === "tail"
        ? new Set(lines.map((l) => l.seq))
        : new Set(grepMatchLines.map((l) => l.seq));
      const next = new Set([...prev].filter((id) => all.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [lines, grepMatchLines, mode]);

  // Stop streams and clear selection on mode switch
  useEffect(() => {
    setSelectedIds(new Set());
    setSelectionMode(false);
    setCtxMenu(null);
    if (mode === "grep") void stopTail();
    else void stopGrep();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [ctxMenu]);

  useLayoutEffect(() => {
    if (!ctxMenu || !ctxMenuRef.current) return;
    const rect = ctxMenuRef.current.getBoundingClientRect();
    const pos = clampMenuPosition(
      ctxMenu.x,
      ctxMenu.y,
      rect.width,
      rect.height,
      window.innerWidth,
      window.innerHeight
    );
    if (pos.x !== ctxMenu.x || pos.y !== ctxMenu.y) setCtxMenu(pos);
  }, [ctxMenu]);

  // ── stream controls ───────────────────────────────────────────────────────
  const startStream = async () => {
    clearLines();
    setAutoScroll(true);
    await startTail(activePath);
  };

  const runGrep = async () => {
    clearGrepLines();
    await runGrepSearch(activePath, grepPattern, grepContextLines);
  };

  // ── actions ───────────────────────────────────────────────────────────────
  const lineContent = (line: { text: string }) => line.text;

  const writeTextToClipboard = async (content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      return true;
    } catch {
      try {
        const textArea = document.createElement("textarea");
        textArea.value = content;
        textArea.style.position = "fixed";
        textArea.style.opacity = "0";
        document.body.appendChild(textArea);
        textArea.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(textArea);
        return ok;
      } catch {
        return false;
      }
    }
  };

  const saveTextToFile = async (content: string, title: string) => {
    const savePath = await dialogSave({
      defaultPath: defaultLogFileName(server.name),
      filters: [{ name: "Log", extensions: ["log", "txt"] }],
      title,
    });
    if (typeof savePath !== "string") return false;
    await api.localWriteText(toNativeLocalPath(savePath), content);
    return true;
  };

  const downloadLog = async () => {
    if (filteredLines.length === 0) return;
    const content = filteredLines.map(lineContent).join("\n");
    try {
      if (await saveTextToFile(content, "로그 저장")) toast.success("로그를 저장했습니다.");
    } catch (e) {
      toast.error(String(e));
    }
  };

  const downloadGrepResults = async () => {
    const content = grepMatchLines.map(lineContent).join("\n");
    if (!content) return;
    try {
      if (await saveTextToFile(content, "검색 결과 저장")) toast.success("검색 결과를 저장했습니다.");
    } catch (e) {
      toast.error(String(e));
    }
  };

  const toggleSelectionMode = () => {
    setSelectionMode((v) => {
      if (v) {
        setSelectedIds(new Set());
        setCtxMenu(null);
      }
      return !v;
    });
  };

  const toggleLineSelection = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllVisible = () => {
    if (mode === "tail") setSelectedIds(new Set(filteredLines.map((l) => l.seq)));
    else setSelectedIds(new Set(grepMatchLines.map((l) => l.seq)));
  };

  const copySelectedLines = async () => {
    if (selectedLines.length === 0) return;
    const content = selectedLines.map(lineContent).join("\n");
    const ok = await writeTextToClipboard(content);
    if (!ok) {
      toast.error("클립보드 복사에 실패했습니다.");
      return;
    }
    if (mode === "tail") setTailStatus(`${selectedLines.length}줄 복사됨`);
    else setGrepStatus(`${selectedLines.length}줄 복사됨`);
  };

  const saveSelectedLines = async () => {
    if (selectedLines.length === 0) return;
    const content = selectedLines.map(lineContent).join("\n");
    try {
      if (await saveTextToFile(content, "선택 로그 저장")) toast.success("선택한 로그를 저장했습니다.");
    } catch (e) {
      toast.error(String(e));
    }
  };

  const sendSelectedToSqlBind = async () => {
    if (selectedLines.length === 0 || !onSendToSqlBind) return;
    const content = selectedLines.map(lineContent).join("\n");
    const ok = await writeTextToClipboard(content);
    if (!ok) {
      toast.error("클립보드 복사에 실패했습니다.");
      return;
    }
    onSendToSqlBind(content);
    toast.info(`선택한 ${selectedLines.length}줄을 클립보드에 복사하고 SQL Bind 로 보냈습니다.`);
  };

  const sendSelectedToAi = () => {
    if (selectedLines.length === 0 || !onSendToAi) return;
    onSendToAi(selectedLines.map(lineContent).join("\n"));
  };

  /** 현재 보이는 로그(tail: filteredLines, grep: grepMatchLines)를 Claude CLI로 직접 전달. 선택 불필요. */
  const sendCurrentToCli = () => {
    if (!onSendToCli) return;
    const MAX = 300;
    let text: string;
    if (mode === "grep") {
      const src = grepMatchLines.slice(-MAX);
      text = src.map((l) => (l.lineNum != null ? `${l.lineNum}: ${l.text}` : l.text)).join("\n");
    } else {
      const src = filteredLines.slice(-MAX);
      text = src.map((l) => l.raw).join("\n");
    }
    if (!text.trim()) return;
    onSendToCli(text);
  };

  const onLineContextMenu = (e: MouseEvent, line: LogLine) => {
    if (!selectionMode) return;
    e.preventDefault();
    e.stopPropagation();
    if (selectedIds.size === 0) setSelectedIds(new Set([line.seq]));
    setCtxMenu({ x: e.clientX, y: e.clientY });
  };

  const onGrepLineContextMenu = (e: MouseEvent, line: GrepResultLine) => {
    if (!selectionMode || line.isSep) return;
    e.preventDefault();
    e.stopPropagation();
    if (selectedIds.size === 0) setSelectedIds(new Set([line.seq]));
    setCtxMenu({ x: e.clientX, y: e.clientY });
  };

  const runCtxAction = (action: () => void | Promise<void>) => {
    setCtxMenu(null);
    void action();
  };

  // ── search navigation (tail) ──────────────────────────────────────────────
  const jumpToMatch = (dir: 1 | -1) => {
    const next = nextMatchIndex(matchIdx, dir, matchCount);
    if (next < 0) return;
    setMatchIdx(next);
    setAutoScroll(false);
    listRef.current?.scrollToRow({ index: next, align: "center" });
  };

  // ── row props ─────────────────────────────────────────────────────────────
  const rowProps = useMemo<LogRowProps>(
    () => ({
      rows: filteredLines,
      showTs,
      searchLower,
      currentMatchId,
      selectedIds,
      selectionMode,
      wordWrap,
      onToggle: toggleLineSelection,
      onContext: onLineContextMenu,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filteredLines, showTs, searchLower, currentMatchId, selectedIds, selectionMode, wordWrap],
  );

  const grepRowProps = useMemo<GrepRowProps>(
    () => ({
      rows: grepLines,
      pattern: grepPattern,
      selectedIds,
      selectionMode,
      onToggle: toggleLineSelection,
      onContext: onGrepLineContextMenu,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [grepLines, grepPattern, selectedIds, selectionMode],
  );

  // ── derived status ────────────────────────────────────────────────────────
  const status = mode === "tail" ? tailStatus : grepStatus;
  const statusErr = mode === "tail" ? tailStatusErr : grepStatusErr;
  const isActive = mode === "tail" ? streaming : grepRunning;

  // ── layout ────────────────────────────────────────────────────────────────
  const wrapClass = fullscreen ? "rlv-wrap rlv-fullscreen" : "rlv-wrap";

  return (
    <div className={wrapClass}>
      {/* ── header bar ───────────────────────────────────────────────── */}
      <div className="rlv-header">
        <div className="rlv-title-row">
          <span className="rlv-title">로그 뷰어 — {server.name}</span>
          <div className="rlv-mode-toggle" role="group" aria-label="뷰어 모드">
            <button
              className={`rlv-mode-btn${mode === "tail" ? " is-active" : ""}`}
              onClick={() => setMode("tail")}
              title="실시간 tail -F 스트리밍"
            >
              실시간
            </button>
            <button
              className={`rlv-mode-btn${mode === "grep" ? " is-active" : ""}`}
              onClick={() => setMode("grep")}
              title="원격 파일에서 grep -n -E 검색"
            >
              원격 검색
            </button>
          </div>
        </div>

        {/* path selector */}
        <div className="rlv-path-row">
          {server.logCollectPaths?.length > 0 && (
            <select
              className="rlv-select"
              value={selectedPath}
              onChange={(e) => {
                setSelectedPath(e.target.value);
                setCustomPath("");
              }}
              disabled={isActive}
            >
              {server.logCollectPaths.map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          )}
          <input
            className="rlv-path-input"
            type="text"
            placeholder="직접 입력 (예: /var/log/app.log)"
            value={customPath}
            disabled={isActive}
            onChange={(e) => setCustomPath(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !isActive) {
                void (mode === "tail" ? startStream() : runGrep());
              }
            }}
          />
        </div>

        <div className="rlv-header-actions">
          {mode === "tail" ? (
            !streaming ? (
              <button className="btn primary rlv-btn" onClick={() => void startStream()}>
                ▶ 스트림
              </button>
            ) : (
              <button className="btn danger rlv-btn" onClick={() => void stopTail()}>
                ■ 중지
              </button>
            )
          ) : (
            !grepRunning ? (
              <button
                className="btn primary rlv-btn"
                onClick={() => void runGrep()}
                disabled={!activePath.trim() || !grepPattern.trim()}
              >
                🔍 검색
              </button>
            ) : (
              <button className="btn danger rlv-btn" onClick={() => void stopGrep()}>
                ■ 취소
              </button>
            )
          )}
          <button className="icon-btn rlv-btn" title="닫기" onClick={onClose}>
            ×
          </button>
        </div>
      </div>

      {/* ── log area ─────────────────────────────────────────────────── */}
      <div className="rlv-log-section">
        {/* ── toolbar ─────────────────────────────────────────────────── */}
        <div className="rlv-toolbar">
          {mode === "tail" ? (
            /* ── TAIL toolbar ─────────────────────────────────── */
            <>
              <span className="rlv-line-badge">
                줄 수: <strong>{filteredLines.length}</strong>
                {lines.length !== filteredLines.length && (
                  <span className="muted"> / {lines.length}</span>
                )}
              </span>

              <div className="rlv-select-group">
                <button
                  className={`rlv-select-toggle${selectionMode ? " is-active" : ""}`}
                  title={selectionMode ? "로그 선택 종료" : "로그 선택"}
                  onClick={toggleSelectionMode}
                >
                  로그선택
                </button>
                {selectionMode && (
                  <span className="rlv-line-badge">
                    선택: <strong>{selectedIds.size}</strong>
                  </span>
                )}
              </div>

              {selectionMode && (
                <>
                  <button
                    className="rlv-select-action"
                    title="표시된 로그 전체 선택"
                    disabled={filteredLines.length === 0}
                    onClick={selectAllVisible}
                  >
                    전체선택
                  </button>
                  <button
                    className="rlv-select-action"
                    title="선택한 로그 복사"
                    disabled={selectedLines.length === 0}
                    onClick={() => void copySelectedLines()}
                  >
                    복사
                  </button>
                  <button
                    className="rlv-select-action"
                    title="선택한 로그를 파일로 저장"
                    disabled={selectedLines.length === 0}
                    onClick={() => void saveSelectedLines()}
                  >
                    저장
                  </button>
                  {onSendToAi && (
                    <button
                      className="rlv-select-action rlv-select-action-ai"
                      title="선택한 로그를 AI 채팅으로 분석"
                      disabled={selectedLines.length === 0}
                      onClick={sendSelectedToAi}
                    >
                      AI 분석
                    </button>
                  )}
                </>
              )}

              <div className="rlv-toolbar-sep" />

              {/* search */}
              <div className="rlv-search-wrap">
                <input
                  ref={searchRef}
                  className="rlv-search"
                  type="text"
                  placeholder="로그 검색…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") jumpToMatch(e.shiftKey ? -1 : 1);
                  }}
                />
                {searchLower && (
                  <span className="rlv-match-count">
                    {matchCount > 0 ? `${matchIdx >= 0 ? matchIdx + 1 : 0}/${matchCount}` : "0"}
                  </span>
                )}
              </div>
              <button className="icon-btn rlv-icon-btn" title="이전 결과 (Shift+Enter)" onClick={() => jumpToMatch(-1)}>↑</button>
              <button className="icon-btn rlv-icon-btn" title="다음 결과 (Enter)" onClick={() => jumpToMatch(1)}>↓</button>

              {/* refresh */}
              <button
                className="icon-btn rlv-icon-btn"
                title="재시작"
                disabled={!activePath.trim()}
                onClick={() => void startStream()}
              >
                <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor">
                  <path d="M13.65 2.35A8 8 0 1 0 15 8h-1.5a6.5 6.5 0 1 1-1.4-4.05l-1.6 1.6H15V1l-1.35 1.35z"/>
                </svg>
              </button>

              {/* play/stop */}
              {streaming ? (
                <button className="icon-btn rlv-icon-btn" title="중지" onClick={() => void stopTail()}>
                  <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor"><rect x="3" y="3" width="10" height="10"/></svg>
                </button>
              ) : (
                <button className="icon-btn rlv-icon-btn" title="스트림 시작" onClick={() => void startStream()}>
                  <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor"><path d="M4 2l10 6-10 6V2z"/></svg>
                </button>
              )}

              {/* download */}
              <button
                className="icon-btn rlv-icon-btn"
                title="로그 다운로드"
                disabled={filteredLines.length === 0}
                onClick={() => void downloadLog()}
              >
                <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor">
                  <path d="M8 12l-4-4h2.5V3h3v5H12L8 12zm-5 2h10v1.5H3V14z"/>
                </svg>
              </button>

              <div className="rlv-toolbar-sep" />

              {/* level filter */}
              <select
                className="rlv-level-select"
                value={levelFilter}
                onChange={(e) => setLevelFilter(e.target.value as LogLevel)}
                title="레벨 필터"
              >
                <option value="ALL">ALL</option>
                <option value="DEBUG">DEBUG+</option>
                <option value="INFO">INFO+</option>
                <option value="WARN">WARN+</option>
                <option value="ERROR">ERROR</option>
              </select>

              {/* timestamp toggle */}
              <button
                className={`icon-btn rlv-icon-btn${showTs ? " rlv-icon-btn-active" : ""}`}
                title={showTs ? "타임스탬프 숨기기" : "타임스탬프 표시"}
                onClick={() => setShowTs((v) => !v)}
              >
                <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor">
                  <path d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1zm0 1.5a5.5 5.5 0 1 1 0 11A5.5 5.5 0 0 1 8 2.5zM7.25 5v3.31l2.22 2.22.97-.97L8.75 8V5h-1.5z"/>
                </svg>
              </button>

              {/* auto-scroll toggle */}
              <button
                className={`icon-btn rlv-icon-btn${autoScroll ? " rlv-icon-btn-active" : ""}`}
                title={autoScroll ? "자동 스크롤 OFF" : "자동 스크롤 ON"}
                onClick={() => setAutoScroll((v) => !v)}
              >
                <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor">
                  <path d="M8 11l-4-4h8l-4 4zM4 5h8v1.5H4V5z"/>
                </svg>
              </button>

              <label className="rlv-word-wrap-toggle" title="체크 시 긴 줄을 줄바꿈, 해제 시 가로 스크롤">
                <input
                  type="checkbox"
                  checked={wordWrap}
                  onChange={(e) => setWordWrap(e.target.checked)}
                />
                줄바꿈
              </label>

              {/* clear */}
              <button className="icon-btn rlv-icon-btn" title="로그 지우기" onClick={clearLines}>
                <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor">
                  <path d="M2 4h1l1 9h8l1-9h1V3H2v1zm3 0h6l-.9 8H5.9L5 4zm2-3h2v1H7V1z"/>
                </svg>
              </button>

              {/* fullscreen */}
              <button
                className={`icon-btn rlv-icon-btn${fullscreen ? " rlv-icon-btn-active" : ""}`}
                title={fullscreen ? "전체화면 종료" : "전체화면"}
                onClick={() => setFullscreen((v) => !v)}
              >
                {fullscreen ? (
                  <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor">
                    <path d="M5.5 1v3.5H2v1.5h5V1H5.5zm5 0H9v5h5V4.5h-3.5V1zM2 10v1.5h3.5V15H7v-5H2zm7 4.5V15h1.5v-3.5H14V10H9v5z"/>
                  </svg>
                ) : (
                  <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor">
                    <path d="M1 1h5v1.5H2.5V5H1V1zm9 0h5v4h-1.5V2.5H10V1zM1 11h1.5v2.5H5V15H1v-4zm13 2.5H11.5V15H15v-4h-1.5v2.5z"/>
                  </svg>
                )}
              </button>

              {/* Claude CLI 직접 분석 버튼 (선택 불필요) */}
              {onSendToCli && (
                <button
                  className="rlv-cli-btn"
                  title="현재 로그(최근 300줄)를 로컬 Claude CLI로 분석"
                  disabled={filteredLines.length === 0}
                  onClick={sendCurrentToCli}
                >
                  🖥 CLI 분석
                </button>
              )}
            </>
          ) : (
            /* ── GREP toolbar ─────────────────────────────────── */
            <>
              <span className="rlv-line-badge">
                {grepRunning
                  ? `검색 중… ${grepLines.length > 0 ? grepMatchLines.length + "줄" : ""}`
                  : grepMatchLines.length > 0
                    ? <>결과: <strong>{grepMatchLines.length}</strong>줄</>
                    : "결과 없음"}
              </span>

              <div className="rlv-select-group">
                <button
                  className={`rlv-select-toggle${selectionMode ? " is-active" : ""}`}
                  title={selectionMode ? "선택 종료" : "결과 선택"}
                  onClick={toggleSelectionMode}
                >
                  선택
                </button>
                {selectionMode && (
                  <span className="rlv-line-badge">
                    선택: <strong>{selectedIds.size}</strong>
                  </span>
                )}
              </div>

              {selectionMode && (
                <>
                  <button
                    className="rlv-select-action"
                    disabled={grepMatchLines.length === 0}
                    onClick={selectAllVisible}
                  >
                    전체선택
                  </button>
                  <button
                    className="rlv-select-action"
                    disabled={selectedLines.length === 0}
                    onClick={() => void copySelectedLines()}
                  >
                    복사
                  </button>
                  <button
                    className="rlv-select-action"
                    disabled={selectedLines.length === 0}
                    onClick={() => void saveSelectedLines()}
                  >
                    저장
                  </button>
                  {onSendToAi && (
                    <button
                      className="rlv-select-action rlv-select-action-ai"
                      title="선택한 결과를 AI 채팅으로 분석"
                      disabled={selectedLines.length === 0}
                      onClick={sendSelectedToAi}
                    >
                      AI 분석
                    </button>
                  )}
                </>
              )}

              <div className="rlv-toolbar-sep" />

              {/* pattern input */}
              <input
                className="rlv-grep-pattern"
                type="text"
                placeholder="grep 패턴 (정규식, 예: ERROR|Exception)"
                value={grepPattern}
                onChange={(e) => setGrepPattern(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !grepRunning && activePath.trim() && grepPattern.trim()) {
                    void runGrep();
                  }
                }}
                spellCheck={false}
              />

              {/* context lines */}
              <select
                className="rlv-grep-ctx-select"
                value={grepContextLines}
                onChange={(e) => setGrepContextLines(Number(e.target.value))}
                title="검색 결과 주변 컨텍스트 줄 수"
                disabled={grepRunning}
              >
                <option value="0">컨텍스트 없음</option>
                <option value="3">±3줄</option>
                <option value="5">±5줄</option>
                <option value="10">±10줄</option>
              </select>

              <div className="rlv-toolbar-sep" />

              {/* download all results */}
              <button
                className="icon-btn rlv-icon-btn"
                title="검색 결과 저장"
                disabled={grepMatchLines.length === 0}
                onClick={() => void downloadGrepResults()}
              >
                <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor">
                  <path d="M8 12l-4-4h2.5V3h3v5H12L8 12zm-5 2h10v1.5H3V14z"/>
                </svg>
              </button>

              {/* clear */}
              <button
                className="icon-btn rlv-icon-btn"
                title="결과 지우기"
                onClick={() => { clearGrepLines(); setGrepStatus(null); }}
              >
                <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor">
                  <path d="M2 4h1l1 9h8l1-9h1V3H2v1zm3 0h6l-.9 8H5.9L5 4zm2-3h2v1H7V1z"/>
                </svg>
              </button>

              {/* fullscreen */}
              <button
                className={`icon-btn rlv-icon-btn${fullscreen ? " rlv-icon-btn-active" : ""}`}
                title={fullscreen ? "전체화면 종료" : "전체화면"}
                onClick={() => setFullscreen((v) => !v)}
              >
                {fullscreen ? (
                  <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor">
                    <path d="M5.5 1v3.5H2v1.5h5V1H5.5zm5 0H9v5h5V4.5h-3.5V1zM2 10v1.5h3.5V15H7v-5H2zm7 4.5V15h1.5v-3.5H14V10H9v5z"/>
                  </svg>
                ) : (
                  <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor">
                    <path d="M1 1h5v1.5H2.5V5H1V1zm9 0h5v4h-1.5V2.5H10V1zM1 11h1.5v2.5H5V15H1v-4zm13 2.5H11.5V15H15v-4h-1.5v2.5z"/>
                  </svg>
                )}
              </button>

              {/* Claude CLI 직접 분석 (grep 결과) */}
              {onSendToCli && (
                <button
                  className="rlv-cli-btn"
                  title="grep 결과(최근 300줄)를 로컬 Claude CLI로 분석"
                  disabled={grepMatchLines.length === 0}
                  onClick={sendCurrentToCli}
                >
                  🖥 CLI 분석
                </button>
              )}
            </>
          )}
        </div>

        {/* log lines */}
        <div className={`rlv-lines${wordWrap ? " is-word-wrap" : " is-no-wrap"}`}>
          {mode === "tail" ? (
            filteredLines.length === 0 ? (
              <div className="rlv-empty">
                {streaming
                  ? "로그 대기 중…"
                  : activePath
                    ? "▶ 스트림을 시작하세요"
                    : "로그 경로를 선택하거나 입력하세요"}
              </div>
            ) : (
              <List
                className="rlv-list"
                listRef={listRef}
                rowComponent={LogRow}
                rowCount={filteredLines.length}
                rowHeight={wordWrap ? dynamicRowHeight : ROW_HEIGHT}
                rowProps={rowProps}
                rowKey={(index, data) => data.rows[index]?.seq ?? index}
                defaultHeight={DEFAULT_LIST_HEIGHT}
                overscanCount={10}
                style={{ position: "absolute", inset: 0, height: "100%", width: "100%", maxHeight: "none" }}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
                  if (atBottom !== autoScroll) setAutoScroll(atBottom);
                  setCtxMenu(null);
                }}
              />
            )
          ) : (
            grepLines.length === 0 ? (
              <div className="rlv-empty">
                {grepRunning
                  ? "검색 중…"
                  : activePath
                    ? "🔍 패턴을 입력하고 검색하세요"
                    : "로그 경로를 선택하거나 입력하세요"}
              </div>
            ) : (
              <List
                className="rlv-list"
                listRef={grepListRef}
                rowComponent={GrepRow}
                rowCount={grepLines.length}
                rowHeight={ROW_HEIGHT}
                rowProps={grepRowProps}
                rowKey={(index, data) => data.rows[index]?.seq ?? index}
                defaultHeight={DEFAULT_LIST_HEIGHT}
                overscanCount={10}
                style={{ position: "absolute", inset: 0, height: "100%", width: "100%", maxHeight: "none" }}
                onScroll={() => setCtxMenu(null)}
              />
            )
          )}
        </div>

        {/* status bar */}
        {status && (
          <div className={`rlv-status${statusErr ? " rlv-status-err" : ""}`}>
            {isActive && <span className="rlv-dot" />}
            {status}
          </div>
        )}
      </div>

      {ctxMenu && (
        <div
          ref={ctxMenuRef}
          className="context-menu rlv-ctx-menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="context-menu-item"
            onClick={() => runCtxAction(copySelectedLines)}
          >
            복사
          </button>
          <button
            type="button"
            className="context-menu-item"
            onClick={() => runCtxAction(saveSelectedLines)}
          >
            저장
          </button>
          {onSendToSqlBind && (
            <button
              type="button"
              className="context-menu-item"
              onClick={() => runCtxAction(sendSelectedToSqlBind)}
            >
              SQL Bind
            </button>
          )}
          {onSendToAi && (
            <button
              type="button"
              className="context-menu-item"
              onClick={() => runCtxAction(sendSelectedToAi)}
            >
              AI 분석
            </button>
          )}
        </div>
      )}
    </div>
  );
}
