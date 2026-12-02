import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { api } from "../api";
import type { RemoteTextContent } from "../types";
import { DirTree } from "./DirTree";
import { FileTable } from "./FileTable";
import { NameInputModal } from "./NameInputModal";
import { PathFavoritesBar } from "./PathFavoritesBar";
import { createFolder, deleteEntries, renameEntry, type FileSite } from "../lib/fileOps";
import { toast } from "../lib/toast";
import { TextViewerModal } from "./TextViewerModal";
import {
  LOCAL_FILE_DRAG_MIME,
  MULTI_DRAG_MIME,
  REMOTE_FILE_DRAG_MIME,
  encodeLocalDrag,
  encodeMultiDrag,
  encodeRemoteDrag,
  fileNameFromPath,
  isWindowsOs,
  parseDragText,
  parseMultiDrag,
  toNativeLocalPath,
  type FileEntry,
  type RemoteDragPayload,
} from "./fileManagerShared";

type Kind = "local" | "remote";

interface Props {
  kind: Kind;
  title: string;
  serverId?: string;
  homePath: string;
  refreshNonce?: number;
  selected: FileEntry[];
  onPathChange: (path: string) => void;
  onSelect: (entries: FileEntry[]) => void;
  onStatus: (msg: string | null, isError?: boolean) => void;
  dropEnabled?: boolean;
  dropHint?: string;
  onDropItems?: (
    source: "local" | "remote" | "os",
    items: { path: string; name: string; isDir?: boolean }[],
  ) => void;
}

function hasTransferTypes(types: readonly string[], kind: Kind) {
  const list = Array.from(types);
  if (kind === "local") {
    // Accept remote-file drag (or OS files). Ignore same-side local drags.
    if (list.includes(LOCAL_FILE_DRAG_MIME) && !list.includes(REMOTE_FILE_DRAG_MIME)) {
      return false;
    }
    return (
      list.includes(REMOTE_FILE_DRAG_MIME) ||
      list.includes("Files") ||
      list.includes("text/plain")
    );
  }
  if (list.includes(REMOTE_FILE_DRAG_MIME) && !list.includes(LOCAL_FILE_DRAG_MIME)) {
    return false;
  }
  return (
    list.includes(LOCAL_FILE_DRAG_MIME) ||
    list.includes("Files") ||
    list.includes("text/plain")
  );
}

export function SiteExplorer({
  kind,
  title,
  serverId,
  homePath,
  refreshNonce = 0,
  selected,
  onPathChange,
  onSelect,
  onStatus,
  dropEnabled,
  dropHint,
  onDropItems,
}: Props) {
  const [path, setPath] = useState(homePath);
  const [pathInput, setPathInput] = useState(homePath);
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [localRoots, setLocalRoots] = useState<{ path: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [textView, setTextView] = useState<RemoteTextContent | null>(null);
  const [textLoading, setTextLoading] = useState(false);
  const [nameModal, setNameModal] = useState<
    { mode: "mkdir" } | { mode: "rename"; entry: FileEntry } | null
  >(null);
  const dragDepth = useRef(0);

  const load = useCallback(
    async (p: string) => {
      setBusy(true);
      try {
        const list =
          kind === "local"
            ? p === ""
              ? await api.localDrives()
              : await api.localList(p)
            : await api.sftpList(serverId!, p);
        setEntries(list);
        const displayPath =
          kind === "local" && p !== "" ? toNativeLocalPath(p) : p;
        setPath(displayPath);
        setPathInput(p === "" ? "내 PC" : displayPath);
        onPathChange(displayPath);
        onSelect([]);
      } catch (e) {
        onStatus(String(e), true);
      } finally {
        setBusy(false);
      }
    },
    [kind, serverId, onPathChange, onSelect, onStatus],
  );

  useEffect(() => {
    if (kind !== "local") return;
    let cancelled = false;
    void (async () => {
      try {
        const drives = await api.localDrives();
        if (cancelled) return;
        setLocalRoots(drives.map((d) => ({ path: d.path, name: d.name })));
      } catch (e) {
        if (!cancelled) onStatus(String(e), true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [kind, onStatus]);

  useEffect(() => {
    void load(homePath);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount / home change only
  }, [homePath]);

  useEffect(() => {
    if (refreshNonce === 0) return;
    void load(path);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshNonce]);

  const goHome = () => void load(homePath);

  const goComputer = () => {
    if (kind === "local") void load("");
  };

  const goUp = async () => {
    if (kind === "local") {
      if (path === "") return;
      const parent = await api.localParent(path);
      await load(parent);
      return;
    }
    if (path === "/") return;
    const parent = await api.parentRemotePath(path);
    if (parent && parent !== path) await load(parent);
  };

  const onDragStart = (e: DragEvent, entry: FileEntry) => {
    if (kind === "local") {
      e.dataTransfer.setData(LOCAL_FILE_DRAG_MIME, entry.path);
      e.dataTransfer.setData("text/plain", encodeLocalDrag(entry.path));
    } else if (serverId) {
      const payload: RemoteDragPayload = {
        serverId,
        path: entry.path,
        name: entry.name,
      };
      e.dataTransfer.setData(REMOTE_FILE_DRAG_MIME, JSON.stringify(payload));
      e.dataTransfer.setData("text/plain", encodeRemoteDrag(payload));
    }
    // 선택한 파일과 폴더 여러 개를 함께 끌 수 있다(드래그한 항목이 선택에 포함된 경우).
    const dragged = selected.some((s) => s.path === entry.path) ? selected : [entry];
    e.dataTransfer.setData(
      MULTI_DRAG_MIME,
      encodeMultiDrag({
        source: kind,
        items: dragged.map((d) => ({ path: d.path, name: d.name, isDir: d.isDir })),
      }),
    );
    e.dataTransfer.effectAllowed = "copy";
  };

  const clearDragOver = () => {
    dragDepth.current = 0;
    setDragOver(false);
  };

  const onDragEnter = (e: DragEvent) => {
    if (!dropEnabled) return;
    if (!hasTransferTypes(e.dataTransfer.types, kind)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepth.current += 1;
    e.dataTransfer.dropEffect = "copy";
    setDragOver(true);
  };

  const onDragOver = (e: DragEvent) => {
    if (!dropEnabled) return;
    if (!hasTransferTypes(e.dataTransfer.types, kind)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "copy";
    setDragOver(true);
  };

  const onDragLeave = (e: DragEvent) => {
    if (!dropEnabled) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragOver(false);
  };

  const onDrop = (e: DragEvent) => {
    if (!dropEnabled || !onDropItems) return;
    e.preventDefault();
    e.stopPropagation();
    clearDragOver();

    const multi = parseMultiDrag(e.dataTransfer.getData(MULTI_DRAG_MIME));
    if (multi) {
      // 같은 쪽으로의 드롭은 무시한다.
      if (multi.source !== kind) onDropItems(multi.source, multi.items);
      return;
    }

    const customLocal = e.dataTransfer.getData(LOCAL_FILE_DRAG_MIME);
    if (customLocal && kind === "remote") {
      onDropItems("local", [{ path: customLocal, name: fileNameFromPath(customLocal) }]);
      return;
    }

    const remoteRaw = e.dataTransfer.getData(REMOTE_FILE_DRAG_MIME);
    if (remoteRaw && kind === "local") {
      try {
        const payload = JSON.parse(remoteRaw) as RemoteDragPayload;
        onDropItems("remote", [{ path: payload.path, name: payload.name }]);
      } catch {
        onStatus("원격 드래그 데이터를 해석할 수 없습니다", true);
      }
      return;
    }

    const plain = e.dataTransfer.getData("text/plain");
    if (plain) {
      const parsed = parseDragText(plain);
      if (parsed) {
        if (parsed.source === "local" && kind === "remote") {
          onDropItems("local", [{ path: parsed.path, name: fileNameFromPath(parsed.path) }]);
          return;
        }
        if (parsed.source === "remote" && kind === "local") {
          onDropItems("remote", [{ path: parsed.path, name: parsed.name }]);
          return;
        }
        // Same-side drop ignored
        return;
      }
    }

    if (kind === "remote") {
      const files = Array.from(e.dataTransfer.files ?? []) as (File & { path?: string })[];
      const dtItems = Array.from(e.dataTransfer.items ?? []);
      const items = files
        .map((f, i) => ({
          path: f.path,
          name: f.name,
          isDir: dtItems[i]?.webkitGetAsEntry?.()?.isDirectory ?? false,
        }))
        .filter((f): f is { path: string; name: string; isDir: boolean } => !!f.path);
      if (items.length > 0) onDropItems("os", items);
    }
  };

  const submitPath = () => {
    const raw = pathInput.trim();
    if (kind === "local" && (raw === "" || raw === "내 PC")) {
      void load("");
      return;
    }
    void load(kind === "local" ? toNativeLocalPath(raw) : raw);
  };

  const openRemoteAsText = async (entry: FileEntry) => {
    if (kind !== "remote" || !serverId || entry.isDir) return;
    setTextLoading(true);
    try {
      const content = await api.sftpReadText(serverId, entry.path);
      setTextView(content);
    } catch (e) {
      onStatus(String(e), true);
    } finally {
      setTextLoading(false);
    }
  };

  const site: FileSite =
    kind === "remote" ? { kind: "remote", serverId: serverId! } : { kind: "local" };
  const nameCheck = { caseInsensitive: kind === "local" && isWindowsOs() };
  const selectedPaths = useMemo(() => new Set(selected.map((e) => e.path)), [selected]);
  const canEditHere = !(kind === "local" && path === "");

  const runOp = async (label: string, op: () => Promise<void>) => {
    try {
      await op();
      toast.success(`${label} 완료`);
    } catch (e) {
      toast.error(`${label} 실패: ${String(e)}`);
    } finally {
      await load(path);
    }
  };

  const doNewFolder = (name: string) =>
    void runOp("새 폴더", () => createFolder(site, path, name));

  const doRename = (entry: FileEntry, name: string) =>
    void runOp("이름 변경", () => renameEntry(site, entry, name));

  const doDelete = async (targets: FileEntry[]) => {
    if (targets.length === 0) return;
    try {
      const result = await deleteEntries(site, targets);
      if (result.status === "deleted") {
        if (result.failed.length === 0) {
          toast.success(
            targets.length === 1 ? `삭제 완료: ${targets[0].name}` : `${result.deleted}개 항목 삭제 완료`,
          );
        } else {
          const first = result.failed[0];
          toast.error(
            `삭제 ${result.deleted}개 완료, ${result.failed.length}개 실패 (${first.name}: ${first.error})`,
          );
        }
      }
    } catch (e) {
      toast.error(`삭제 실패: ${String(e)}`);
    } finally {
      await load(path);
    }
  };

  const openNewFolder = () => canEditHere && setNameModal({ mode: "mkdir" });
  const openRename = (entry: FileEntry) => setNameModal({ mode: "rename", entry });

  return (
    <div className={`fm-site fm-site-${kind}`}>
      <div className="fm-site-header">
        <strong>{title}</strong>
        <span className="fm-site-sub">
          {kind === "local" ? "로컬 · 전체 드라이브" : "원격 (SFTP)"}
        </span>
      </div>
      <div className="fm-toolbar">
        {kind === "local" && (
          <button className="btn" type="button" disabled={busy} onClick={goComputer}>
            내 PC
          </button>
        )}
        <button className="btn" type="button" disabled={busy} onClick={goHome}>
          홈
        </button>
        <button className="btn" type="button" disabled={busy} onClick={() => void goUp()}>
          상위
        </button>
        <button className="btn" type="button" disabled={busy} onClick={() => void load(path)}>
          새로고침
        </button>
        <button
          className="btn"
          type="button"
          disabled={busy || !canEditHere}
          onClick={openNewFolder}
        >
          새 폴더
        </button>
        <button
          className="btn"
          type="button"
          disabled={busy || selected.length !== 1}
          title={selected.length > 1 ? "이름 변경은 항목 하나만 선택했을 때 사용할 수 있습니다" : undefined}
          onClick={() => selected.length === 1 && openRename(selected[0])}
        >
          이름 변경
        </button>
        <button
          className="btn"
          type="button"
          disabled={busy || selected.length === 0}
          onClick={() => void doDelete(selected)}
        >
          삭제
        </button>
        <input
          className="path-bar"
          value={pathInput}
          placeholder={kind === "local" ? "C:/ 또는 경로 입력" : undefined}
          onChange={(e) => setPathInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") submitPath();
          }}
        />
      </div>
      <PathFavoritesBar
        kind={kind}
        serverId={serverId}
        currentPath={path}
        onNavigate={(p) => void load(p)}
        onStatus={onStatus}
      />
      <div
        className={`fm-site-body${dragOver ? " drag-over" : ""}`}
        onDragEnter={dropEnabled ? onDragEnter : undefined}
        onDragOver={dropEnabled ? onDragOver : undefined}
        onDragLeave={dropEnabled ? onDragLeave : undefined}
        onDrop={dropEnabled ? onDrop : undefined}
      >
        {dragOver && dropHint && <div className="drop-overlay">{dropHint}</div>}
        <Group orientation="horizontal" id={`site-${kind}-${serverId || "local"}`}>
          <Panel id="tree" defaultSize="30" minSize="16">
            <DirTree
              kind={kind}
              serverId={serverId}
              rootPath={kind === "remote" ? homePath : undefined}
              roots={kind === "local" ? localRoots : undefined}
              currentPath={path}
              onNavigate={(p) => void load(p)}
            />
          </Panel>
          <Separator className="resize-handle" />
          <Panel id="files" defaultSize="70" minSize="40">
            <FileTable
              entries={entries}
              selectedPaths={selectedPaths}
              busy={busy || textLoading}
              emptyHint={
                textLoading
                  ? "파일 여는 중…"
                  : busy
                    ? "불러오는 중…"
                    : "폴더가 비어 있습니다"
              }
              enableOpenMenu={kind === "remote"}
              onSelectionChange={(paths) => {
                const wanted = new Set(paths);
                onSelect(entries.filter((e) => wanted.has(e.path)));
              }}
              onOpen={(entry) => {
                if (entry.isDir) void load(entry.path);
                else if (kind === "remote") void openRemoteAsText(entry);
                else onSelect([entry]);
              }}
              onOpenAsText={(entry) => void openRemoteAsText(entry)}
              onNewFolder={canEditHere ? openNewFolder : undefined}
              onRename={openRename}
              onDelete={(targets) => void doDelete(targets)}
              onDragStart={onDragStart}
            />
          </Panel>
        </Group>
      </div>

      {nameModal && (
        <NameInputModal
          title={nameModal.mode === "mkdir" ? "새 폴더" : "이름 변경"}
          label={nameModal.mode === "mkdir" ? "폴더 이름" : "새 이름"}
          initialValue={nameModal.mode === "rename" ? nameModal.entry.name : ""}
          submitLabel={nameModal.mode === "mkdir" ? "만들기" : "변경"}
          existingNames={entries.map((e) => e.name)}
          checkOptions={
            nameModal.mode === "rename"
              ? { ...nameCheck, current: nameModal.entry.name }
              : nameCheck
          }
          onSubmit={(name) => {
            const modal = nameModal;
            setNameModal(null);
            if (modal.mode === "mkdir") doNewFolder(name);
            else doRename(modal.entry, name);
          }}
          onCancel={() => setNameModal(null)}
        />
      )}

      {textView && (
        <TextViewerModal
          path={textView.path}
          content={textView.content}
          size={textView.size}
          truncated={textView.truncated}
          onClose={() => setTextView(null)}
        />
      )}
    </div>
  );
}
