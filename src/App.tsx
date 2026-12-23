import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { v4 as uuid } from "uuid";
import { api, runWithSessionSecret, registerPromptHandler, registerAiPromptHandler } from "./api";
import { FavoritesPanel, type FavoriteRunTarget } from "./components/FavoritesPanel";
import { SnippetMenu } from "./components/SnippetMenu";
import { SecretPromptModal } from "./components/SecretPromptModal";
import { FilesPane } from "./components/FilesPane";
import {
  LogCollectPanel,
  buildLogCollectPlan,
  type LogCollectFilter,
  type LogCollectOutput,
} from "./components/LogCollectPanel";
import { RemoteLogViewer } from "./components/RemoteLogViewer";
import { ConfigPanel } from "./components/ConfigPanel";
import { AiChatPanel } from "./components/AiChatPanel";
import { ServerModal } from "./components/ServerModal";
import { SettingsModal } from "./components/SettingsModal";
import { LinkedProgramModal } from "./components/LinkedProgramModal";
import { SqlBindPanel } from "./components/SqlBindPanel";
import { ApprovalToolPanel } from "./components/ApprovalToolPanel";
import { ApprovalIniDocsPanel } from "./components/ApprovalIniDocsPanel";
import { sessionRegistry } from "./lib/sessionRegistry";
import { useServerHealthCheck } from "./hooks/useServerHealthCheck";
import { aggregateServerStatus } from "./lib/sessionStatus";
import { nextTerminalNumber } from "./lib/terminalKeys";
import {
  cloneServerInput,
  deleteServerMessage,
  filterServers,
  isFreshWorkspace,
} from "./lib/serverList";
import { SessionStatusDot, StatusDot } from "./components/StatusDot";
import { useSessionStatusVersion } from "./hooks/useSessionStatusVersion";
import { TerminalPane, type TerminalHandle, sendCtrlC, writeToSession } from "./components/TerminalPane";
import { LocalTermPane } from "./components/LocalTermPane";
import { joinLocal, toNativeLocalPath } from "./components/fileManagerShared";
import type { AuthType, ChatMessage, Server, WorkspacePane } from "./types";
import { openPath } from "@tauri-apps/plugin-opener";
import "./App.css";
import { ToastHost } from "./components/ToastHost";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { ToolbarMenu, type ToolbarMenuItem } from "./components/ToolbarMenu";
import { useGlobalShortcuts } from "./hooks/useGlobalShortcuts";
import { SHORTCUT_LABEL, withShortcut } from "./lib/shortcuts";
import { toast } from "./lib/toast";
import { confirmDialog } from "./lib/confirm";
import { closeFiles, closeOverlay, openOverlay, toggleOverlay, type OverlayKind } from "./lib/overlay";

interface ServerWorkspace {
  panes: WorkspacePane[];
  activePaneId: string | null;
  overlay: OverlayKind | null;
  aiMessages: ChatMessage[];
  logCollecting: boolean;
  logOutputs: LogCollectOutput[];
  logCollectStatus: string | null;
  logCollectError: boolean;
  logCollectSessionIds: string[];
  logCollectDir: string | null;
  logCollectMemo: string;
  pendingDownload: LogCollectOutput[] | null;
}

function isLogCollectPane(pane: WorkspacePane) {
  return pane.kind === "terminal" && (pane.title === "로그수집" || pane.title.startsWith("로그:"));
}

function createTerminalPane(index: number, title?: string): WorkspacePane {
  const sessionId = uuid();
  return {
    id: uuid(),
    kind: "terminal",
    sessionId,
    title: title ?? `터미널 ${index}`,
  };
}

function createEmptyWorkspace(): ServerWorkspace {
  const term = createTerminalPane(1);
  return {
    panes: [term],
    activePaneId: term.id,
    overlay: null,
    aiMessages: [],
    logCollecting: false,
    logOutputs: [],
    logCollectStatus: null,
    logCollectError: false,
    logCollectSessionIds: [],
    logCollectDir: null,
    logCollectMemo: "",
    pendingDownload: null,
  };
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function App() {
  const [servers, setServers] = useState<Server[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [workspaces, setWorkspaces] = useState<Record<string, ServerWorkspace>>({});
  /** 로그 뷰어 → AI 채팅으로 전달할 선택된 로그 텍스트. AiChatPanel 마운트 시 한 번 소비. */
  const pendingAiLogRef = useRef<string | null>(null);
  /** true면 AiChatPanel 마운트 시 Claude CLI 모드 자동 활성화. */
  const pendingCliModeRef = useRef(false);
  /** Servers whose FilesPane was opened once; it stays mounted (hidden) so SFTP and folders persist. */
  const filesMountedRef = useRef<Set<string>>(new Set());
  /** When a click first created each server's workspace; lets a double-click skip its extra terminal. */
  const workspaceCreatedAtRef = useRef<Map<string, number>>(new Map());
  const [serverFilter, setServerFilter] = useState("");
  const [showServerModal, setShowServerModal] = useState(false);
  const [editingServer, setEditingServer] = useState<Server | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showLinkedPrograms, setShowLinkedPrograms] = useState(false);
  const [showSqlBind, setShowSqlBind] = useState(false);
  const [sqlBindInitialLog, setSqlBindInitialLog] = useState<string | null>(null);
  const [showApprovalTool, setShowApprovalTool] = useState(false);
  const [showApprovalIniDocs, setShowApprovalIniDocs] = useState(false);
  const [exploreMenuOpen, setExploreMenuOpen] = useState(false);
  const [analyzeMenuOpen, setAnalyzeMenuOpen] = useState(false);
  const [bizMenuOpen, setBizMenuOpen] = useState(false);
  const [logMenuOpen, setLogMenuOpen] = useState(false);
  const [serverMenuOpen, setServerMenuOpen] = useState(false);
  const [settingsMenuOpen, setSettingsMenuOpen] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);

  const [secretPrompt, setSecretPrompt] = useState<{
    label: string;
    authType: AuthType;
    resolve: (val: { value: string; remember: boolean }) => void;
    reject: (err: Error) => void;
  } | null>(null);
  const [aiKeyPrompt, setAiKeyPrompt] = useState<{
    label: string;
    resolve: (val: string) => void;
    reject: (err: Error) => void;
  } | null>(null);

  useEffect(() => {
    registerPromptHandler(({ label, target }) => {
      return new Promise<{ value: string; remember: boolean }>((resolve, reject) => {
        setSecretPrompt({ label, authType: target.authType, resolve, reject });
      });
    });
    registerAiPromptHandler((label) => {
      return new Promise<string>((resolve, reject) => {
        setAiKeyPrompt({ label, resolve, reject });
      });
    });
  }, []);

  const selected = useMemo(
    () => servers.find((s) => s.id === selectedId) ?? null,
    [servers, selectedId],
  );

  const filteredServers = useMemo(
    () => filterServers(servers, serverFilter),
    [servers, serverFilter],
  );

  const ws = selectedId ? workspaces[selectedId] : undefined;
  useSessionStatusVersion();
  const serverHealthMap = useServerHealthCheck(servers);
  const serverStatus = (serverId: string) => {
    const sessionStatus = aggregateServerStatus(
      (workspaces[serverId]?.panes ?? []).flatMap((p) => (p.sessionId ? [p.sessionId] : [])),
      (id) => sessionRegistry.getStatus(id),
    );
    if (sessionStatus !== null) return sessionStatus;
    // 활성 세션 없을 때 TCP 체크 결과로 접근 불가 여부를 표시
    const health = serverHealthMap.get(serverId);
    if (health === "down") return "error";
    return null;
  };
  const panes = ws?.panes ?? [];
  const activePaneId = ws?.activePaneId ?? null;
  const overlay = ws?.overlay ?? null;
  const fileManagerOpen = overlay === "files";
  const logViewerOpen = overlay === "logViewer";
  const configOpen = overlay === "config";
  const aiChatOpen = overlay === "ai";
  const logCollectOpen = overlay === "logCollect";
  const logCollecting = ws?.logCollecting ?? false;
  const logOutputs = ws?.logOutputs ?? [];
  const logCollectStatus = ws?.logCollectStatus ?? null;
  const logCollectError = ws?.logCollectError ?? false;
  const logCollectDir = ws?.logCollectDir ?? null;
  const pendingDownload = ws?.pendingDownload ?? null;

  const patchWorkspace = useCallback(
    (serverId: string, updater: (current: ServerWorkspace) => ServerWorkspace) => {
      setWorkspaces((prev) => {
        const current = prev[serverId] ?? createEmptyWorkspace();
        return { ...prev, [serverId]: updater(current) };
      });
    },
    [],
  );

  const patchSelected = useCallback(
    (updater: (current: ServerWorkspace) => ServerWorkspace) => {
      if (!selectedId) return;
      patchWorkspace(selectedId, updater);
    },
    [selectedId, patchWorkspace],
  );

  const activeTerminalSessionId = useMemo(() => {
    const pane = panes.find((p) => p.id === activePaneId);
    if (pane?.kind === "terminal" && pane.sessionId) return pane.sessionId;
    const first = panes.find((p) => p.kind === "terminal" && p.sessionId);
    return first?.sessionId ?? null;
  }, [panes, activePaneId]);

  const reloadServers = useCallback(async () => {
    const list = await api.listServers();
    setServers(list);
    return list;
  }, []);

  const openEditServer = (server: Server) => {
    setEditingServer(server);
    setShowServerModal(true);
  };

  useEffect(() => {
    void (async () => {
      try {
        const [list] = await Promise.all([
          api.listServers(),
          api.getAppSettings(),
        ]);
        setServers(list);
        if (list[0]) {
          setSelectedId(list[0].id);
        }
      } catch (e) {
        setBootError(String(e));
      }
    })();
  }, []);

  // Lazily create a workspace on first visit; never reset on switch.
  useEffect(() => {
    if (!selectedId) return;
    setWorkspaces((prev) => {
      if (prev[selectedId]) return prev;
      return { ...prev, [selectedId]: createEmptyWorkspace() };
    });
  }, [selectedId]);

  const openWorkspaceFor = (server: Server) => {
    if (!workspaces[server.id] && !workspaceCreatedAtRef.current.has(server.id)) {
      workspaceCreatedAtRef.current.set(server.id, Date.now());
    }
    setWorkspaces((prev) =>
      prev[server.id] ? prev : { ...prev, [server.id]: createEmptyWorkspace() },
    );
    setSelectedId(server.id);
  };

  const addTerminalFor = (serverId: string) => {
    patchWorkspace(serverId, (current) => {
      const count = nextTerminalNumber(current.panes.map((p) => p.title));
      const pane = createTerminalPane(count);
      return {
        ...current,
        overlay: closeFiles(current.overlay),
        panes: [...current.panes, pane],
        activePaneId: pane.id,
      };
    });
  };

  const addTerminal = () => {
    if (!selectedId) return;
    addTerminalFor(selectedId);
  };

  /** Select server and open a new terminal pane (sidebar double-click). */
  const openNewTerminalFor = (server: Server) => {
    setSelectedId(server.id);
    // The first click of this double-click already created a workspace with a default terminal.
    if (isFreshWorkspace(workspaceCreatedAtRef.current.get(server.id), Date.now())) return;
    addTerminalFor(server.id);
  };

  const toggleFileManager = () => {
    patchSelected((current) => toggleOverlay(current, "files"));
  };

  const addFavoritesPane = () => {
    patchSelected((current) => {
      const existing = current.panes.find((p) => p.kind === "favorites");
      if (existing) {
        return { ...current, overlay: closeFiles(current.overlay), activePaneId: existing.id };
      }
      const pane: WorkspacePane = {
        id: uuid(),
        kind: "favorites",
        title: "즐겨찾기",
      };
      return {
        ...current,
        overlay: closeFiles(current.overlay),
        panes: [...current.panes, pane],
        activePaneId: pane.id,
      };
    });
  };

  const ensureParallelLogTerminals = (titles: string[]): string[] => {
    const panesToAdd = titles.map((title) => createTerminalPane(0, title));
    const sessionIds = panesToAdd.map((p) => p.sessionId!);
    patchSelected((current) => {
      const kept = current.panes.filter((p) => !isLogCollectPane(p));
      return {
        ...current,
        panes: [...kept, ...panesToAdd],
        activePaneId: panesToAdd[0]?.id ?? current.activePaneId,
        logCollectSessionIds: sessionIds,
      };
    });
    return sessionIds;
  };

  const saveLogPaths = async (paths: string[]) => {
    if (!selected) return;
    const server = await api.saveLogCollectPaths(selected.id, paths);
    setServers((prev) => prev.map((s) => (s.id === server.id ? server : s)));
    patchSelected((current) => ({
      ...current,
      logCollectStatus: "로그 경로를 저장했습니다",
      logCollectError: false,
    }));
  };

  const startLogCollect = async (
    paths: string[],
    filter: LogCollectFilter,
    memo: string,
  ) => {
    if (!selected) return;
    if (paths.length === 0) {
      patchSelected((current) => ({
        ...current,
        logCollectStatus: "로그 경로를 입력하세요",
        logCollectError: true,
      }));
      return;
    }
    patchSelected((current) => ({ ...current, overlay: closeFiles(current.overlay) }));
    await saveLogPaths(paths);

    const stamp = new Date();
    const { plan, collectDir, stamp: stampStr } = buildLogCollectPlan(
      paths,
      stamp,
      filter,
    );
    const sessionIds = ensureParallelLogTerminals(plan.map((p) => p.paneTitle));

    // Wait until every SSH session reports ready, then start all tails in parallel
    try {
      await Promise.all(sessionIds.map((id) => sessionRegistry.waitForReady(id)));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast.error(`로그 수집을 시작하지 못했습니다: ${msg}`);
      patchSelected((current) => ({
        ...current,
        logCollecting: false,
        logCollectStatus: `로그 수집 시작 실패: ${msg}`,
        logCollectError: true,
      }));
      return;
    }
    await Promise.all(
      plan.map((p, i) => writeToSession(sessionIds[i]!, p.command, true)),
    );

    const outputs: LogCollectOutput[] = plan.map((p) => ({
      source: p.source,
      outputFile: p.outputFile,
      fileName: p.fileName,
      stamp: stampStr,
    }));
    const filterNote = filter.pattern.trim()
      ? ` · 필터: ${filter.pattern.trim()}${filter.color ? " (색)" : ""}`
      : "";
    const memoNote = memo.trim() ? ` · 메모: ${memo.trim()}` : "";
    patchSelected((current) => ({
      ...current,
      logOutputs: outputs,
      logCollectDir: collectDir,
      logCollectMemo: memo.trim(),
      logCollecting: true,
      logCollectStatus: `${outputs.length}개 로그 병렬 수집 시작 · 저장: ${collectDir}${filterNote}${memoNote}`,
      logCollectError: false,
    }));
  };

  const closeLogCollectPanes = () => {
    patchSelected((current) => {
      const next = current.panes.filter((p) => !isLogCollectPane(p));
      const activeStillThere = next.some((p) => p.id === current.activePaneId);
      return {
        ...current,
        panes: next,
        activePaneId: activeStillThere ? current.activePaneId : (next[0]?.id ?? null),
        logCollectSessionIds: [],
      };
    });
  };

  const downloadCollectedLogs = async (
    outputs: LogCollectOutput[],
    localDir: string,
  ) => {
    if (!selected || outputs.length === 0 || !localDir.trim()) return;
    const stamp = outputs[0]!.stamp;
    const memo = (selectedId ? workspaces[selectedId]?.logCollectMemo : "") ?? "";
    patchSelected((current) => ({
      ...current,
      logCollectStatus: "로그 파일 다운로드 중…",
      logCollectError: false,
    }));
    try {
      await runWithSessionSecret(selected, () => api.sftpOpen(selected.id));
      const remoteHome = await api.sftpHome(selected.id);
      const dir = toNativeLocalPath(localDir).replace(/[/\\]+$/, "");
      await api.localMkdir(dir);

      for (const o of outputs) {
        const remotePath = `${remoteHome.replace(/\/$/, "")}/logs/${stamp}/${o.fileName}`;
        const localPath = joinLocal(dir, o.fileName);
        await api.sftpDownload(selected.id, remotePath, localPath);
      }

      if (memo.trim()) {
        const memoPath = joinLocal(dir, "memo.txt");
        const body = `${memo.trim()}\n`;
        await api.localWriteText(memoPath, body);
      }

      patchSelected((current) => ({
        ...current,
        logCollectStatus: `다운로드 완료 (${outputs.length}개) → ${dir}`,
      }));
    } catch (e) {
      patchSelected((current) => ({
        ...current,
        logCollectStatus: String(e),
        logCollectError: true,
      }));
    }
  };

  const stopLogCollect = async (): Promise<LogCollectOutput[]> => {
    if (!selectedId) return [];
    const current = workspaces[selectedId];
    if (!current) return [];

    const sessionIds =
      current.logCollectSessionIds.length > 0
        ? current.logCollectSessionIds
        : current.panes.filter(isLogCollectPane).map((p) => p.sessionId!).filter(Boolean);

    if (sessionIds.length === 0) {
      patchSelected((wsState) => ({
        ...wsState,
        logCollectStatus: "로그수집 터미널을 찾을 수 없습니다",
        logCollectError: true,
      }));
      return [];
    }

    const outputsSnapshot = [...current.logOutputs];

    // Ctrl+C to every collect session in parallel
    await Promise.all(sessionIds.map((id) => sendCtrlC(id)));
    // No remote ack exists for Ctrl+C on a PTY; a short delay lets the signal
    // reach the shell before the second Ctrl+C and before the panes are closed.
    await sleep(120);
    await Promise.all(sessionIds.map((id) => sendCtrlC(id)));
    await sleep(300);

    closeLogCollectPanes();
    patchSelected((wsState) => ({
      ...wsState,
      logCollecting: false,
      logCollectStatus:
        outputsSnapshot.length > 0
          ? `수집 종료 · 생성 파일: ${outputsSnapshot.map((o) => o.outputFile).join(", ")}`
          : "수집 종료",
      logCollectError: false,
    }));
    // Download only after explicit user confirmation in LogCollectPanel
    return outputsSnapshot;
  };

  const closePane = (id: string) => {
    if (!selectedId) return;
    const current = workspaces[selectedId];
    const closing = current?.panes.find((p) => p.id === id);
    if (closing && isLogCollectPane(closing) && current?.logCollecting) {
      void (async () => {
        const ok = await confirmDialog({
          title: "로그 수집 중지",
          message:
            "이 터미널을 닫으면 모든 로그 수집이 끝납니다. 수집을 끝내고 닫을까요?",
          danger: true,
          confirmLabel: "수집 끝내기",
        });
        if (!ok) return;
        const outs = await stopLogCollect();
        if (outs.length > 0) {
          patchSelected((wsState) => ({
            ...wsState,
            pendingDownload: outs,
            overlay: "logCollect",
          }));
        }
      })();
      return;
    }
    patchSelected((wsState) => {
      const next = wsState.panes.filter((p) => p.id !== id);
      return {
        ...wsState,
        panes: next,
        activePaneId:
          wsState.activePaneId === id ? (next[0]?.id ?? null) : wsState.activePaneId,
      };
    });
  };

  const openNewTerminalSession = async (): Promise<string | null> => {
    if (!selectedId) return null;
    const count = nextTerminalNumber((workspaces[selectedId]?.panes ?? []).map((p) => p.title));
    const pane = createTerminalPane(count);
    patchSelected((current) => ({
      ...current,
      overlay: closeFiles(current.overlay),
      panes: [...current.panes, pane],
      activePaneId: pane.id,
    }));
    const sessionId = pane.sessionId ?? null;
    if (!sessionId) return null;
    try {
      await sessionRegistry.waitForReady(sessionId);
    } catch (e) {
      toast.error(`새 터미널 연결 실패: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
    return sessionId;
  };

  const openLocalTermPane = () => {
    if (!selectedId) return;
    const termId = crypto.randomUUID();
    const shell = navigator.platform.startsWith("Win") ? "powershell.exe" : (import.meta.env.SHELL ?? "/bin/bash");
    const pane: import("./types").WorkspacePane = {
      id: crypto.randomUUID(),
      kind: "local",
      sessionId: termId,  // termId를 sessionId 슬롯에 보관
      title: `로컬 (${shell.split(/[/\\]/).pop()})`,
    };
    patchSelected((current) => ({
      ...current,
      overlay: closeFiles(current.overlay),
      panes: [...current.panes, pane],
      activePaneId: pane.id,
    }));
  };

  const onRunCommand = (
    value: string,
    run: boolean,
    target: FavoriteRunTarget = "current",
  ) => {
    void (async () => {
      if (target === "new") {
        const sessionId = await openNewTerminalSession();
        if (!sessionId) return;
        await writeToSession(sessionId, value, run);
        return;
      }
      if (!activeTerminalSessionId) return;
      await writeToSession(activeTerminalSessionId, value, run);
    })();
  };

  const onGoPath = (path: string, target: FavoriteRunTarget = "current") => {
    const escaped = path.replace(/"/g, '\\"');
    const cmd = `cd "${escaped}"`;
    void (async () => {
      if (target === "new") {
        const sessionId = await openNewTerminalSession();
        if (!sessionId) return;
        await writeToSession(sessionId, cmd, true);
        return;
      }
      if (!activeTerminalSessionId) return;
      await writeToSession(activeTerminalSessionId, cmd, true);
    })();
  };

  const openLocalExplorer = async () => {
    try {
      const home = await api.localHome();
      await openPath(toNativeLocalPath(home));
    } catch (e) {
      toast.error(`로컬 탐색기를 열 수 없습니다.\n${String(e)}`);
    }
  };

  const openSqlBindWithLog = (text: string) => {
    setSqlBindInitialLog(text);
    setShowSqlBind(true);
  };

  const closeSqlBind = () => {
    setShowSqlBind(false);
    setSqlBindInitialLog(null);
  };

  const closeServerWorkspace = async (serverId: string) => {
    const closing = workspaces[serverId];
    if (closing) {
      await Promise.all(
        closing.panes
          .filter((p) => p.sessionId)
          .map((p) => api.sshClose(p.sessionId!).catch(() => undefined)),
      );
      await api.sftpClose(serverId).catch(() => undefined);
      await api.clearSessionSecret(serverId).catch(() => undefined);
    }
    setWorkspaces((prev) => {
      const next = { ...prev };
      delete next[serverId];
      filesMountedRef.current.delete(serverId);
      return next;
    });
  };

  const deleteSelectedServer = async () => {
    if (!selected) return;
    const current = workspaces[selected.id];
    const ok = await confirmDialog({
      title: "서버 삭제",
      message: deleteServerMessage(selected.name, {
        terminals: current?.panes.filter((p) => p.kind === "terminal").length ?? 0,
        collecting: current?.logCollecting ?? false,
      }),
      danger: true,
      confirmLabel: "삭제",
    });
    if (!ok) return;
    const serverId = selected.id;
    try {
      await closeServerWorkspace(serverId);
      await api.deleteServer(serverId);
      workspaceCreatedAtRef.current.delete(serverId);
      const list = await reloadServers();
      setSelectedId(list[0]?.id ?? null);
    } catch (e) {
      toast.error(`서버를 삭제하지 못했습니다: ${String(e)}`);
    }
  };

  const cloneSelectedServer = async () => {
    if (!selected) return;
    try {
      const { server } = await api.upsertServer(
        cloneServerInput(selected, servers.map((s) => s.name)),
      );
      if (selected.logCollectPaths.length > 0) {
        await api.saveLogCollectPaths(server.id, selected.logCollectPaths);
      }
      await reloadServers();
      setSelectedId(server.id);
      toast.success(`"${server.name}" 서버를 복제했습니다. 접속 시 암호를 새로 입력하세요.`);
    } catch (e) {
      toast.error(`서버를 복제하지 못했습니다: ${String(e)}`);
    }
  };

  useGlobalShortcuts(
    {
      onNewTerminal: () => addTerminal(),
      onClosePane: () => {
        if (activePaneId) closePane(activePaneId);
      },
      onSwitchServer: (index) => {
        const target = filteredServers[index];
        if (target) openWorkspaceFor(target);
      },
      onToggleFiles: toggleFileManager,
      onToggleLogViewer: () => patchSelected((current) => toggleOverlay(current, "logViewer")),
      onCloseOverlay: () => patchSelected((current) => ({ ...current, overlay: null })),
    },
    { overlayOpen: overlay !== null },
  );

  const settingsMenuItems: ToolbarMenuItem[] = [
    { key: "settings", label: "앱 설정", onSelect: () => setShowSettings(true) },
    { key: "linkedPrograms", label: "연결 프로그램 관리", onSelect: () => setShowLinkedPrograms(true) },
  ];

  const renderServerWorkspace = (server: Server, workspace: ServerWorkspace, visible: boolean) => {
    const visiblePanes = workspace.panes.filter((p) => p.kind !== "files");
    if (workspace.overlay === "files") filesMountedRef.current.add(server.id);
    const filesMounted = filesMountedRef.current.has(server.id);

    // 터미널 화면 캡처 → Claude CLI 분석
    const termHandles = new Map<string, TerminalHandle | null>();
    const captureScreenToCli = (paneId: string) => {
      const handle = termHandles.get(paneId);
      if (!handle) return;
      const screen = handle.captureScreen();
      if (!screen.trim()) return;
      pendingAiLogRef.current = screen;
      pendingCliModeRef.current = true;
      patchWorkspace(server.id, (ws) => ({ ...ws, overlay: "ai" }));
    };
    return (
      <div
        key={server.id}
        className={`server-workspace${visible ? "" : " is-hidden"}`}
        aria-hidden={!visible}
      >
        <div
          className={`workspace${workspace.overlay === "files" ? " is-obscured" : ""}`}
          aria-hidden={workspace.overlay === "files"}
        >
          {workspace.panes.length === 0 ? (
            <div className="empty-state">
              <div>
                <p>패널이 없습니다. 새 터미널을 열어보세요.</p>
                <button
                  className="btn primary"
                  type="button"
                  onClick={() => {
                    if (visible) addTerminalFor(server.id);
                  }}
                >
                  새 터미널
                </button>
              </div>
            </div>
          ) : (
            <Group orientation="horizontal" id={`workspace-h-${server.id}`}>
              {visiblePanes.map((pane, index) => (
                <Fragment key={pane.id}>
                  {index > 0 && <Separator className="resize-handle" />}
                  <Panel
                    id={pane.id}
                    defaultSize={`${Math.max(20, Math.floor(100 / Math.max(1, visiblePanes.length)))}`}
                    minSize="15"
                  >
                    <div
                      className={`pane-shell${workspace.activePaneId === pane.id ? " active" : ""}`}
                      onMouseDown={() => {
                        if (!visible) return;
                        patchWorkspace(server.id, (current) => ({
                          ...current,
                          activePaneId: pane.id,
                        }));
                      }}
                    >
                      <div className="pane-header">
                        {pane.kind === "terminal" && pane.sessionId && (
                          <SessionStatusDot sessionId={pane.sessionId} />
                        )}
                        <span className="title">{pane.title}</span>
                        {pane.kind === "terminal" && (
                          <SnippetMenu serverId={server.id} onRun={onRunCommand} />
                        )}
                        {pane.kind === "terminal" && (
                          <button
                            type="button"
                            className="icon-btn"
                            title="화면 캡처 → Claude CLI로 분석"
                            onClick={() => captureScreenToCli(pane.id)}
                          >
                            🖥
                          </button>
                        )}
                        <button
                          className="icon-btn"
                          type="button"
                          title={withShortcut("닫기", SHORTCUT_LABEL.closePane)}
                          onClick={() => {
                            if (visible) closePane(pane.id);
                          }}
                        >
                          ×
                        </button>
                      </div>
                      {pane.kind === "terminal" && pane.sessionId && (
                        <TerminalPane
                          ref={(handle) => { termHandles.set(pane.id, handle); }}
                          server={server}
                          sessionId={pane.sessionId}
                          active={
                            visible &&
                            workspace.overlay !== "files" &&
                            workspace.activePaneId === pane.id
                          }
                        />
                      )}
                      {pane.kind === "local" && pane.sessionId && (
                        <LocalTermPane
                          termId={pane.sessionId}
                          shell={navigator.platform.startsWith("Win") ? "powershell.exe" : (import.meta.env.SHELL ?? "/bin/bash")}
                          active={
                            visible &&
                            workspace.overlay !== "files" &&
                            workspace.activePaneId === pane.id
                          }
                        />
                      )}
                      {pane.kind === "favorites" && (
                        <FavoritesPanel
                          serverId={server.id}
                          onRunCommand={onRunCommand}
                          onGoPath={onGoPath}
                        />
                      )}
                    </div>
                  </Panel>
                </Fragment>
              ))}
            </Group>
          )}
        </div>

        {filesMounted && (
          <div
            className="file-manager-layer"
            style={workspace.overlay === "files" ? undefined : { display: "none" }}
          >
            <div className="file-manager-layer-bar">
              <strong>파일 관리자</strong>
              <span className="muted">터미널 세션은 백그라운드에서 유지됩니다</span>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  if (!visible) return;
                  patchWorkspace(server.id, (current) => ({
                    ...current,
                    overlay: closeOverlay(current.overlay, "files"),
                  }));
                }}
              >
                닫기 (터미널로)
              </button>
            </div>
            <div className="file-manager-layer-body">
              <FilesPane server={server} />
            </div>
          </div>
        )}

        {workspace.overlay === "logViewer" && (
          <div className="log-viewer-layer">
            <RemoteLogViewer
              server={server}
              onClose={() => {
                if (!visible) return;
                patchWorkspace(server.id, (current) => ({
                  ...current,
                  overlay: closeOverlay(current.overlay, "logViewer"),
                }));
              }}
              onSendToSqlBind={openSqlBindWithLog}
              onSendToAi={(text) => {
                if (!visible) return;
                pendingAiLogRef.current = text;
                pendingCliModeRef.current = false;
                patchWorkspace(server.id, (ws) => ({ ...ws, overlay: "ai" }));
              }}
              onSendToCli={(text) => {
                if (!visible) return;
                pendingAiLogRef.current = text;
                pendingCliModeRef.current = true;
                patchWorkspace(server.id, (ws) => ({ ...ws, overlay: "ai" }));
              }}
            />
          </div>
        )}

        {workspace.overlay === "config" && (
          <div className="config-layer">
            <ConfigPanel
              server={server}
              onClose={() => {
                if (!visible) return;
                patchWorkspace(server.id, (current) => ({
                  ...current,
                  overlay: closeOverlay(current.overlay, "config"),
                }));
              }}
            />
          </div>
        )}

        {workspace.overlay === "ai" && (
          <div className="ai-chat-layer">
            <AiChatPanel
              server={server}
              messages={workspace.aiMessages}
              onMessagesChange={(aiMessages) => {
                if (!visible) return;
                patchWorkspace(server.id, (current) => ({ ...current, aiMessages }));
              }}
              onClose={() => {
                if (!visible) return;
                patchWorkspace(server.id, (current) => ({
                  ...current,
                  overlay: closeOverlay(current.overlay, "ai"),
                }));
              }}
              initialLogText={pendingAiLogRef.current ?? undefined}
              onClearInitialLog={() => { pendingAiLogRef.current = null; pendingCliModeRef.current = false; }}
              autoCliMode={pendingCliModeRef.current}
            />
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="sidebar-header">
          <h1>서버 목록</h1>
          <div className="sidebar-header-actions">
            <button
              className="icon-btn"
              type="button"
              title="서버 추가"
              onClick={() => {
                setEditingServer(null);
                setShowServerModal(true);
              }}
            >
              +
            </button>
            <button
              className="icon-btn"
              type="button"
              title="선택한 서버 복제"
              disabled={!selected}
              onClick={() => void cloneSelectedServer()}
            >
              ⧉
            </button>
          </div>
        </div>
        {servers.length > 0 && (
          <input
            className="server-filter"
            type="search"
            placeholder="서버 검색"
            aria-label="서버 검색"
            value={serverFilter}
            onChange={(e) => setServerFilter(e.target.value)}
            style={{ margin: "0 8px 8px", width: "calc(100% - 16px)" }}
          />
        )}
        <div className="server-list">
          {servers.length === 0 && (
            <div className="empty-state" style={{ height: "auto", paddingTop: 32 }}>
              <p>등록된 서버가 없습니다.</p>
            </div>
          )}
          {servers.length > 0 && filteredServers.length === 0 && (
            <div className="empty-state" style={{ height: "auto", paddingTop: 32 }}>
              <p>일치하는 서버가 없습니다.</p>
            </div>
          )}
          {filteredServers.map((server) => (
            <button
              key={server.id}
              type="button"
              className={`server-item${selectedId === server.id ? " active" : ""}`}
              onClick={() => openWorkspaceFor(server)}
              onDoubleClick={() => openNewTerminalFor(server)}
              onContextMenu={(e) => {
                e.preventDefault();
                openEditServer(server);
              }}
            >
              <StatusDot status={serverStatus(server.id)} />
              <span className="name">{server.name}</span>
              <span className="meta">
                {server.username}@{server.host}:{server.port}
              </span>
            </button>
          ))}
        </div>
        {!selected && (
          <div className="sidebar-footer">
            <ToolbarMenu
              wrapperClassName="toolbar-menu sidebar-settings-menu"
              label="설정 ▾"
              buttonClassName={`btn${settingsMenuOpen ? " primary" : ""}`}
              open={settingsMenuOpen}
              onOpenChange={setSettingsMenuOpen}
              items={settingsMenuItems}
            />
          </div>
        )}
      </aside>

      <main className="main">
        {bootError && (
          <div className="msg error" style={{ padding: 12 }}>
            {bootError}
          </div>
        )}
        {!selected ? (
          <div className="empty-state">
            <div>
              <h3>Server Manager</h3>
              <p>좌측에서 서버를 추가하거나 선택하세요.</p>
              <p className="sub">암호/개인키는 접속 시 입력하며, 저장을 선택하면 다음 실행부터 자동 접속됩니다.</p>
            </div>
          </div>
        ) : (
          <>
            <div className="toolbar">
              <h2>
                {selected.name}
                <span className="muted">
                  {selected.username}@{selected.host}:{selected.port}
                </span>
              </h2>
              {/* 가장 자주 쓰는 1차 액션 */}
              <button
                className="btn"
                type="button"
                title={withShortcut("새 터미널", SHORTCUT_LABEL.newTerminal)}
                onClick={addTerminal}
              >
                새 터미널
              </button>
              <button
                className="btn"
                type="button"
                title="로컬 터미널 열기 (PowerShell / cmd)"
                onClick={openLocalTermPane}
              >
                로컬 쉘
              </button>

              {/* ── 탐색: 파일·Config 관련 ── */}
              <ToolbarMenu
                label="탐색 ▾"
                buttonClassName={`btn${fileManagerOpen || configOpen || exploreMenuOpen ? " primary" : ""}`}
                open={exploreMenuOpen}
                onOpenChange={(open) => {
                  setExploreMenuOpen(open);
                  if (open) { setLogMenuOpen(false); setAnalyzeMenuOpen(false); setBizMenuOpen(false); setServerMenuOpen(false); setSettingsMenuOpen(false); }
                }}
                items={[
                  {
                    key: "files",
                    label: fileManagerOpen ? "파일 관리자 닫기" : "파일 관리자",
                    title: withShortcut("파일 관리자", SHORTCUT_LABEL.files),
                    onSelect: toggleFileManager,
                  },
                  { key: "localExplorer", label: "로컬 탐색기", onSelect: () => void openLocalExplorer() },
                  {
                    key: "config",
                    label: configOpen ? "Config 닫기" : "Config 편집기",
                    onSelect: () => patchSelected((current) => toggleOverlay(current, "config")),
                  },
                  { key: "favorites", label: "즐겨찾기 패널", onSelect: addFavoritesPane },
                ]}
              />

              {/* ── 로그: 수집·뷰어 ── */}
              <ToolbarMenu
                wrapperClassName="toolbar-menu toolbar-log-menu"
                label={`로그${logCollecting ? " ●" : ""} ▾`}
                buttonClassName={`btn${logCollectOpen || logCollecting || logViewerOpen || logMenuOpen ? " primary" : ""}`}
                open={logMenuOpen}
                onOpenChange={(open) => {
                  setLogMenuOpen(open);
                  if (open) { setExploreMenuOpen(false); setAnalyzeMenuOpen(false); setBizMenuOpen(false); setServerMenuOpen(false); setSettingsMenuOpen(false); }
                }}
                items={[
                  {
                    key: "logViewer",
                    label: logViewerOpen ? "로그 뷰어 닫기" : "로그 뷰어",
                    title: withShortcut("로그 뷰어", SHORTCUT_LABEL.logViewer),
                    onSelect: () => patchSelected((current) => toggleOverlay(current, "logViewer")),
                  },
                  {
                    key: "logCollect",
                    label: `로그수집${logCollecting ? " ●" : ""}`,
                    onSelect: () => patchSelected((current) => openOverlay(current, "logCollect")),
                  },
                ]}
              />

              {/* ── 분석: AI·SQL ── */}
              <ToolbarMenu
                label="분석 ▾"
                buttonClassName={`btn${aiChatOpen || showSqlBind || analyzeMenuOpen ? " primary" : ""}`}
                open={analyzeMenuOpen}
                onOpenChange={(open) => {
                  setAnalyzeMenuOpen(open);
                  if (open) { setExploreMenuOpen(false); setLogMenuOpen(false); setBizMenuOpen(false); setServerMenuOpen(false); setSettingsMenuOpen(false); }
                }}
                items={[
                  {
                    key: "ai",
                    label: aiChatOpen ? "AI 채팅 닫기" : "AI 채팅",
                    onSelect: () => patchSelected((current) => toggleOverlay(current, "ai")),
                  },
                  {
                    key: "sqlBind",
                    label: "SQL Bind",
                    onSelect: () => { setSqlBindInitialLog(null); setShowSqlBind(true); },
                  },
                ]}
              />

              {/* ── 업무: 결재 도구 ── */}
              <ToolbarMenu
                label="업무 ▾"
                buttonClassName={`btn${showApprovalTool || showApprovalIniDocs || bizMenuOpen ? " primary" : ""}`}
                open={bizMenuOpen}
                onOpenChange={(open) => {
                  setBizMenuOpen(open);
                  if (open) { setExploreMenuOpen(false); setLogMenuOpen(false); setAnalyzeMenuOpen(false); setServerMenuOpen(false); setSettingsMenuOpen(false); }
                }}
                items={[
                  { key: "approvalTool", label: "결재Tool", onSelect: () => setShowApprovalTool(true) },
                  { key: "approvalIni", label: "결재INI설명", onSelect: () => setShowApprovalIniDocs(true) },
                ]}
              />

              {/* ── 서버: 편집·삭제 ── */}
              <ToolbarMenu
                label="서버 ▾"
                buttonClassName={`btn${serverMenuOpen ? " primary" : ""}`}
                open={serverMenuOpen}
                onOpenChange={(open) => {
                  setServerMenuOpen(open);
                  if (open) { setExploreMenuOpen(false); setLogMenuOpen(false); setAnalyzeMenuOpen(false); setBizMenuOpen(false); setSettingsMenuOpen(false); }
                }}
                items={[
                  { key: "editServer", label: "서버 편집", onSelect: () => openEditServer(selected) },
                  { key: "deleteServer", label: "서버 삭제", danger: true, onSelect: () => void deleteSelectedServer() },
                ]}
              />

              {/* ── 설정 ── */}
              <ToolbarMenu
                label="설정 ▾"
                buttonClassName={`btn${settingsMenuOpen || showSettings || showLinkedPrograms ? " primary" : ""}`}
                open={settingsMenuOpen}
                onOpenChange={(open) => {
                  setSettingsMenuOpen(open);
                  if (open) { setExploreMenuOpen(false); setLogMenuOpen(false); setAnalyzeMenuOpen(false); setBizMenuOpen(false); setServerMenuOpen(false); }
                }}
                items={settingsMenuItems}
              />
            </div>
            <div className="main-body">
              {Object.entries(workspaces).map(([serverId, workspace]) => {
                const server = servers.find((s) => s.id === serverId);
                if (!server) return null;
                return renderServerWorkspace(server, workspace, serverId === selectedId);
              })}
            </div>
          </>
        )}
      </main>

      {showServerModal && (
        <ServerModal
          initial={editingServer}
          onClose={() => setShowServerModal(false)}
          onSaved={async (server) => {
            setShowServerModal(false);
            await reloadServers();
            setSelectedId(server.id);
          }}
        />
      )}

      {showSettings && (
        <SettingsModal
          onClose={() => setShowSettings(false)}
          onSaved={() => {}}
        />
      )}

      {showLinkedPrograms && (
        <LinkedProgramModal mode="manage" onClose={() => setShowLinkedPrograms(false)} />
      )}

      {showSqlBind && (
        <SqlBindPanel
          initialLogText={sqlBindInitialLog}
          onClose={closeSqlBind}
        />
      )}

      {showApprovalTool && selected && (
        <ApprovalToolPanel
          server={selected}
          onClose={() => setShowApprovalTool(false)}
        />
      )}
      {showApprovalIniDocs && (
        <ApprovalIniDocsPanel onClose={() => setShowApprovalIniDocs(false)} />
      )}

      <ToastHost />
      <ConfirmDialog />

      {secretPrompt && (
        <SecretPromptModal
          label={secretPrompt.label}
          authType={secretPrompt.authType}
          canSave
          onSubmit={(value, remember) => {
            secretPrompt.resolve({ value, remember });
            setSecretPrompt(null);
          }}
          onCancel={() => {
            secretPrompt.reject(new Error("cancel"));
            setSecretPrompt(null);
          }}
        />
      )}

      {aiKeyPrompt && (
        <SecretPromptModal
          label={aiKeyPrompt.label}
          canSave={false}
          onSubmit={(value) => {
            aiKeyPrompt.resolve(value);
            setAiKeyPrompt(null);
          }}
          onCancel={() => {
            aiKeyPrompt.reject(new Error("cancel"));
            setAiKeyPrompt(null);
          }}
        />
      )}

      {logCollectOpen && selected && (
        <LogCollectPanel
          server={selected}
          collecting={logCollecting}
          outputs={logOutputs}
          workingDirHint={logCollectDir}
          status={logCollectStatus}
          error={logCollectError}
          onClose={() =>
            patchSelected((current) => ({ ...current, overlay: closeOverlay(current.overlay, "logCollect") }))
          }
          onSavePaths={saveLogPaths}
          onStart={startLogCollect}
          onStop={stopLogCollect}
          onDownload={downloadCollectedLogs}
          pendingDownload={pendingDownload}
          onClearPendingDownload={() =>
            patchSelected((current) => ({ ...current, pendingDownload: null }))
          }
        />
      )}

    </div>
  );
}

export default App;
