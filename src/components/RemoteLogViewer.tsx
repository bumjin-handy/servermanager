/**
 * RemoteLogViewer — Hermes-style log viewer
 *
 * Features:
 *  - Browse server's logCollectPaths (+ manual path input)
 *  - Stream via `tail -F` on a PTY-less SSH exec channel (no prompt/banner/echo)
 *  - Search (highlight every match + jump), log-level filter, timestamp toggle
 *  - Line-count badge, auto-scroll toggle, clear, fullscreen, save dialog
 *  - Line selection mode: checkboxes, right-click menu and toolbar copy/save/SQL Bind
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
import { useBatchedLines } from "../hooks/useBatchedLines";
import {
  clampMenuPosition,
  defaultLogFileName,
  nextMatchIndex,
  splitByMatches,
  type LogLevel,
  type ParsedLogLine,
} from "../lib/logParse";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
/** A received log line; `seq` doubles as its id and stable line number. */
type LogLine = ParsedLogLine;

interface Props {
  server: Server;
  onClose: () => void;
  onSendToSqlBind?: (text: string) => void;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
/** Level rendering */
const LEVEL_COLORS: Record<LogLevel, string> = {
  ERROR: "#f85149",
  WARN:  "#e3b341",
  INFO:  "#3fb950",
  DEBUG: "#8b9bb0",
  ALL:   "#e6edf3",
};

const LEVEL_ORDER: Record<LogLevel, number> = { ALL: 0, DEBUG: 1, INFO: 2, WARN: 3, ERROR: 4 };

/** 한 줄 높이(px). font-size 12px * line-height 1.5 = 18px, 줄바꿈 끔 모드의 고정 높이. */
const ROW_HEIGHT = 18;
/** 가상 목록이 아직 크기를 재지 못했을 때(첫 렌더 등) 쓰는 높이. */
const DEFAULT_LIST_HEIGHT = 600;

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
  // 줄바꿈 끔 모드에서는 가장 긴 줄 너비까지 가로 스크롤이 되도록 행 너비를 내용에 맞춘다.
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
// Component
// ---------------------------------------------------------------------------
export function RemoteLogViewer({ server, onClose, onSendToSqlBind }: Props) {
  // ── state ──────────────────────────────────────────────────────────────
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

  const listRef = useListRef(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const ctxMenuRef = useRef<HTMLDivElement>(null);
  // 줄바꿈 모드에서만 쓰는 측정된 행 높이 캐시. 모드가 바뀌면 비운다.
  const dynamicRowHeight = useDynamicRowHeight({
    defaultRowHeight: ROW_HEIGHT,
    key: wordWrap ? "wrap" : "nowrap",
  });

  const {
    streaming,
    status,
    statusErr,
    setStatus,
    setStatusErr,
    start,
    stop: stopStream,
  } = useLogStream(server, appendLines);

  // ── computed ────────────────────────────────────────────────────────────
  const activePath = customPath.trim() || selectedPath;

  const searchLower = search.toLowerCase();
  const filteredLines = useMemo(() => {
    return lines.filter(
      (l) =>
        levelPassesFilter(l.level, levelFilter) &&
        (searchLower === "" || l.text.toLowerCase().includes(searchLower))
    );
  }, [lines, levelFilter, searchLower]);

  // While searching, every visible line is a match.
  const matchCount = searchLower ? filteredLines.length : 0;
  const currentMatchId =
    searchLower && matchIdx >= 0 && matchIdx < filteredLines.length
      ? filteredLines[matchIdx].seq
      : null;

  const selectedLines = useMemo(
    () => filteredLines.filter((l) => selectedIds.has(l.seq)),
    [filteredLines, selectedIds]
  );

  // ── auto-scroll ──────────────────────────────────────────────────────────
  useEffect(() => {
    if (autoScroll && filteredLines.length > 0) {
      listRef.current?.scrollToRow({ index: filteredLines.length - 1, align: "end" });
    }
  }, [filteredLines, autoScroll, listRef]);

  useEffect(() => {
    setMatchIdx(-1);
  }, [searchLower]);

  // Drop selections for lines that no longer exist
  useEffect(() => {
    setSelectedIds((prev) => {
      const lineIds = new Set(lines.map((l) => l.seq));
      const next = new Set([...prev].filter((id) => lineIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [lines]);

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

  // Keep the context menu inside the window once its size is known.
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

  // ── stream controls ──────────────────────────────────────────────────────
  const startStream = async () => {
    clearLines();
    setAutoScroll(true);
    await start(activePath);
  };

  const lineContent = (line: LogLine) => line.text;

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

  // ── download ──────────────────────────────────────────────────────────────
  const downloadLog = async () => {
    if (filteredLines.length === 0) return;
    const content = filteredLines.map(lineContent).join("\n");
    try {
      if (await saveTextToFile(content, "로그 저장")) toast.success("로그를 저장했습니다.");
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
    setSelectedIds(new Set(filteredLines.map((l) => l.seq)));
  };

  const copySelectedLines = async () => {
    if (selectedLines.length === 0) return;
    const content = selectedLines.map(lineContent).join("\n");
    const ok = await writeTextToClipboard(content);
    if (!ok) {
      toast.error("클립보드 복사에 실패했습니다.");
      return;
    }
    setStatus(`${selectedLines.length}줄 복사됨`);
    setStatusErr(false);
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

  const onLineContextMenu = (e: MouseEvent, line: LogLine) => {
    if (!selectionMode) return;
    e.preventDefault();
    e.stopPropagation();
    if (selectedIds.size === 0) setSelectedIds(new Set([line.seq]));
    setCtxMenu({ x: e.clientX, y: e.clientY });
  };

  const runCtxAction = (action: () => void | Promise<void>) => {
    setCtxMenu(null);
    void action();
  };

  // ── search navigation ────────────────────────────────────────────────────
  const jumpToMatch = (dir: 1 | -1) => {
    const next = nextMatchIndex(matchIdx, dir, matchCount);
    if (next < 0) return;
    setMatchIdx(next);
    setAutoScroll(false);
    listRef.current?.scrollToRow({ index: next, align: "center" });
  };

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
    // toggleLineSelection / onLineContextMenu 는 상태 setter 와 selectedIds 만 쓴다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filteredLines, showTs, searchLower, currentMatchId, selectedIds, selectionMode, wordWrap],
  );

  // ── layout ────────────────────────────────────────────────────────────────
  const wrapClass = fullscreen ? "rlv-wrap rlv-fullscreen" : "rlv-wrap";

  return (
    <div className={wrapClass}>
      {/* ── header bar ───────────────────────────────────────────────── */}
      <div className="rlv-header">
        <span className="rlv-title">로그 뷰어 — {server.name}</span>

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
              disabled={streaming}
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
            disabled={streaming}
            onChange={(e) => setCustomPath(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !streaming) void startStream();
            }}
          />
        </div>

        <div className="rlv-header-actions">
          {!streaming ? (
            <button className="btn primary rlv-btn" onClick={() => void startStream()}>
              ▶ 스트림
            </button>
          ) : (
            <button className="btn danger rlv-btn" onClick={() => void stopStream()}>
              ■ 중지
            </button>
          )}
          <button
            className="icon-btn rlv-btn"
            title="닫기"
            onClick={onClose}
          >
            ×
          </button>
        </div>
      </div>

      {/* ── log area ─────────────────────────────────────────────────── */}
      <div className="rlv-log-section">
        {/* toolbar */}
        <div className="rlv-toolbar">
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
          <button className="icon-btn rlv-icon-btn" title="이전 결과 (Shift+Enter)" onClick={() => jumpToMatch(-1)}>
            ↑
          </button>
          <button className="icon-btn rlv-icon-btn" title="다음 결과 (Enter)" onClick={() => jumpToMatch(1)}>
            ↓
          </button>

          {/* refresh (restart stream) */}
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
            <button className="icon-btn rlv-icon-btn" title="중지" onClick={() => void stopStream()}>
              <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor">
                <rect x="3" y="3" width="10" height="10"/>
              </svg>
            </button>
          ) : (
            <button className="icon-btn rlv-icon-btn" title="스트림 시작" onClick={() => void startStream()}>
              <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor">
                <path d="M4 2l10 6-10 6V2z"/>
              </svg>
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
          <button
            className="icon-btn rlv-icon-btn"
            title="로그 지우기"
            onClick={clearLines}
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
        </div>

        {/* log lines */}
        <div className={`rlv-lines${wordWrap ? " is-word-wrap" : " is-no-wrap"}`}>
          {filteredLines.length === 0 ? (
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
                // Scrolling up pauses auto-scroll; returning to the bottom resumes it.
                if (atBottom !== autoScroll) setAutoScroll(atBottom);
                setCtxMenu(null);
              }}
            />
          )}
        </div>

        {/* status bar */}
        {status && (
          <div className={`rlv-status${statusErr ? " rlv-status-err" : ""}`}>
            {streaming && <span className="rlv-dot" />}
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
        </div>
      )}
    </div>
  );
}
