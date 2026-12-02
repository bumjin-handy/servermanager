import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { v4 as uuid } from "uuid";
import type { Server } from "../types";
import { Group, Panel, Separator } from "react-resizable-panels";
import { api, runWithSessionSecret } from "../api";
import { SiteExplorer } from "./SiteExplorer";
import { OverwriteModal } from "./OverwriteModal";
import { TransferPanel } from "./TransferPanel";
import type { FileEntry } from "./fileManagerShared";
import { isWindowsOs, joinLocal, joinRemote } from "./fileManagerShared";
import { toast } from "../lib/toast";
import {
  cancelItem,
  createItem,
  decideConflict,
  failItem,
  finishItem,
  hasName,
  isTerminal,
  nextPolicy,
  startItem,
  updateProgress,
  type ConflictAnswer,
  type ConflictPolicy,
  type TransferDirection,
  type TransferItem,
} from "../lib/transferQueue";

interface TransferProgressEvent {
  transferId: string;
  bytes: number;
  total: number;
}

interface TransferFile {
  path: string;
  name: string;
  isDir?: boolean;
}

interface Props {
  server: Server;
}

export function FilesPane({ server }: Props) {
  const serverId = server.id;
  const serverRef = useRef(server);
  serverRef.current = server;
  const [localHome, setLocalHome] = useState<string | null>(null);
  const [remoteHome, setRemoteHome] = useState<string | null>(null);
  const [localPath, setLocalPath] = useState("");
  const [remotePath, setRemotePath] = useState("");
  const [localSelected, setLocalSelected] = useState<FileEntry[]>([]);
  const [remoteSelected, setRemoteSelected] = useState<FileEntry[]>([]);
  const [localNonce, setLocalNonce] = useState(0);
  const [remoteNonce, setRemoteNonce] = useState(0);
  const [status, setStatus] = useState<string | null>("연결 중…");
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [items, setItems] = useState<TransferItem[]>([]);
  const itemsRef = useRef<TransferItem[]>([]);
  const [conflict, setConflict] = useState<{
    name: string;
    destination: string;
    resolve: (answer: ConflictAnswer) => void;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setBusy(true);
      setError(false);
      setStatus("사이트 연결 중…");
      try {
        const homeLocal = await api.localHome();
        if (cancelled) return;
        setLocalHome(homeLocal);
        setLocalPath(homeLocal);

        await runWithSessionSecret(serverRef.current, () => api.sftpOpen(serverId));
        if (cancelled) return;
        const homeRemote = await api.sftpHome(serverId);
        if (cancelled) return;
        setRemoteHome(homeRemote);
        setRemotePath(homeRemote);
        setStatus(null);
      } catch (e) {
        if (!cancelled) {
          setError(true);
          setStatus(String(e));
        }
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [serverId]);

  const report = (msg: string | null, isError = false) => {
    setStatus(msg);
    setError(isError);
  };

  const updateItem = (id: string, fn: (item: TransferItem) => TransferItem) => {
    itemsRef.current = itemsRef.current.map((i) => (i.id === id ? fn(i) : i));
    setItems(itemsRef.current);
  };

  const removeItem = (id: string) => {
    itemsRef.current = itemsRef.current.filter((i) => i.id !== id);
    setItems(itemsRef.current);
  };

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void listen<TransferProgressEvent>("transfer-progress", (ev) => {
      const { transferId, bytes, total } = ev.payload;
      if (!itemsRef.current.some((i) => i.id === transferId)) return;
      updateItem(transferId, (i) => updateProgress(i, bytes, total, Date.now()));
    }).then((un) => {
      if (disposed) un();
      else unlisten = un;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const cancelTransfer = (id: string) => {
    updateItem(id, cancelItem);
    void api.sftpCancelTransfer(id).catch(() => undefined);
  };

  const clearFinished = () => {
    itemsRef.current = itemsRef.current.filter((i) => !isTerminal(i.status));
    setItems(itemsRef.current);
  };

  const askConflict = (name: string, destination: string) =>
    new Promise<ConflictAnswer>((resolve) => setConflict({ name, destination, resolve }));

  /**
   * 파일을 차례로 전송한다. 대상에 같은 이름이 있으면 덮어쓰기/건너뛰기를 묻고,
   * 하나가 실패해도 나머지를 계속하며 마지막에 요약 토스트를 보여준다.
   */
  const transferAll = async (
    direction: TransferDirection,
    files: TransferFile[],
    destination: string,
    existing: { names: string[]; caseInsensitive: boolean },
    run: (file: TransferFile, id: string) => Promise<unknown>,
    onDone: () => void,
  ) => {
    const verb = direction === "upload" ? "업로드" : "다운로드";
    const queued = files.map((f) => ({ file: f, item: createItem(uuid(), f.name, direction) }));
    itemsRef.current = [...itemsRef.current, ...queued.map((q) => q.item)];
    setItems(itemsRef.current);
    setBusy(true);
    let ok = 0;
    let skipped = 0;
    let failed = 0;
    let policy: ConflictPolicy = "ask";
    let aborted = false;
    try {
      for (const { file, item } of queued) {
        const current = () => itemsRef.current.find((i) => i.id === item.id);
        if (aborted) {
          updateItem(item.id, cancelItem);
          continue;
        }
        if (!current() || current()!.status !== "queued") continue;
        let decision = decideConflict(
          hasName(existing.names, file.name, existing.caseInsensitive),
          policy,
        );
        if (decision === "ask") {
          const answer = await askConflict(file.name, destination);
          policy = nextPolicy(policy, answer);
          if (answer.action === "cancel") {
            aborted = true;
            updateItem(item.id, cancelItem);
            continue;
          }
          decision = answer.action === "overwrite" ? "write" : "skip";
        }
        if (decision === "skip") {
          skipped += 1;
          removeItem(item.id);
          continue;
        }
        if (!current() || current()!.status !== "queued") continue; // 대기 중 취소됨
        updateItem(item.id, (i) => startItem(i, Date.now()));
        try {
          await run(file, item.id);
          updateItem(item.id, finishItem);
          ok += 1;
        } catch (e) {
          if (current()?.status === "cancelled") continue;
          failed += 1;
          updateItem(item.id, (i) => failItem(i, String(e)));
        }
      }
      const cancelled = queued.filter(({ item }) => itemsRef.current.find((i) => i.id === item.id)?.status === "cancelled").length;
      const parts = [`${ok}개 완료`];
      if (failed) parts.push(`${failed}개 실패`);
      if (skipped) parts.push(`${skipped}개 건너뜀`);
      if (cancelled) parts.push(`${cancelled}개 취소`);
      const summary = `${verb}: ${parts.join(", ")}`;
      if (failed) toast.error(summary);
      else toast.success(summary);
      if (ok > 0) onDone();
    } finally {
      setBusy(false);
    }
  };

  const uploadLocalToRemote = async (files: TransferFile[]) => {
    if (!remotePath || files.length === 0) return;
    const dest = remotePath;
    let names: string[] = [];
    try {
      names = (await api.sftpList(serverId, dest)).map((e) => e.name);
    } catch {
      // 목록을 못 읽어도 전송은 시도한다. 서버가 기존 파일을 덮어쓴다.
    }
    await transferAll(
      "upload",
      files,
      dest,
      { names, caseInsensitive: false },
      (f, id) =>
        f.isDir
          ? api.sftpUploadDir(serverId, f.path, joinRemote(dest, f.name), id)
          : api.sftpUpload(serverId, f.path, joinRemote(dest, f.name), id),
      () => setRemoteNonce((n) => n + 1),
    );
  };

  const downloadRemoteToLocal = async (files: TransferFile[]) => {
    if (!localPath) {
      report("다운로드할 로컬 폴더를 선택하세요 (내 PC 제외)", true);
      return;
    }
    const dest = localPath;
    let names: string[] = [];
    try {
      names = (await api.localList(dest)).map((e) => e.name);
    } catch {
      // 목록을 못 읽어도 전송은 시도한다.
    }
    await transferAll(
      "download",
      files,
      dest,
      { names, caseInsensitive: isWindowsOs() },
      (f, id) =>
        f.isDir
          ? api.sftpDownloadDir(serverId, f.path, joinLocal(dest, f.name), id)
          : api.sftpDownload(serverId, f.path, joinLocal(dest, f.name), id),
      () => setLocalNonce((n) => n + 1),
    );
  };

  return (
    <div className="fm-root">
      <div className="fm-topbar">
        <div className="fm-topbar-side">로컬 사이트</div>
        <div className="fm-transfer-btns">
          <button
            type="button"
            className="btn primary"
            disabled={busy || localSelected.length === 0}
            title="선택한 파일과 폴더를 원격 현재 폴더로 업로드"
            onClick={() => void uploadLocalToRemote(localSelected)}
          >
            업로드 →
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy || remoteSelected.length === 0}
            title="선택한 파일과 폴더를 로컬 현재 폴더로 다운로드"
            onClick={() => void downloadRemoteToLocal(remoteSelected)}
          >
            ← 다운로드
          </button>
        </div>
        <div className="fm-topbar-side right">원격 사이트</div>
      </div>

      <div className="fm-panes">
        <Group orientation="horizontal" id={`fm-${serverId}`}>
          <Panel id="local" defaultSize="50" minSize="28">
            {localHome ? (
              <SiteExplorer
                kind="local"
                title="로컬"
                homePath={localHome}
                refreshNonce={localNonce}
                selected={localSelected}
                onPathChange={setLocalPath}
                onSelect={setLocalSelected}
                onStatus={report}
                dropEnabled
                dropHint={`로컬에 저장: ${localPath || "(폴더 선택 필요)"}`}
                onDropItems={(source, dropped) => {
                  if (source === "remote") void downloadRemoteToLocal(dropped);
                }}
              />
            ) : (
              <div className="fm-loading">로컬 사이트 준비 중…</div>
            )}
          </Panel>
          <Separator className="resize-handle fm-main-sep" />
          <Panel id="remote" defaultSize="50" minSize="28">
            {remoteHome ? (
              <SiteExplorer
                kind="remote"
                title="원격"
                serverId={serverId}
                homePath={remoteHome}
                refreshNonce={remoteNonce}
                selected={remoteSelected}
                onPathChange={setRemotePath}
                onSelect={setRemoteSelected}
                onStatus={report}
                dropEnabled
                dropHint={`원격에 업로드: ${remotePath}`}
                onDropItems={(source, dropped) => {
                  if (source === "local" || source === "os") void uploadLocalToRemote(dropped);
                }}
              />
            ) : (
              <div className="fm-loading">원격 사이트 연결 중…</div>
            )}
          </Panel>
        </Group>
      </div>

      <TransferPanel items={items} onCancel={cancelTransfer} onClearFinished={clearFinished} />
      {conflict && (
        <OverwriteModal
          name={conflict.name}
          destination={conflict.destination}
          onAnswer={(answer) => {
            conflict.resolve(answer);
            setConflict(null);
          }}
        />
      )}
      <div className={`fm-statusbar${error ? " error" : ""}`}>
        {status ||
          `로컬 ${localPath || "—"}  ↔  원격 ${remotePath || "—"}  ·  파일을 반대쪽으로 드래그하여 전송`}
      </div>
    </div>
  );
}
