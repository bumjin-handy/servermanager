import { api } from "../api";
import { joinLocal, joinRemote, type FileEntry } from "../components/fileManagerShared";
import { confirmDialog } from "./confirm";
import { siblingPath } from "./fileNames";

export type FileSite = { kind: "local" } | { kind: "remote"; serverId: string };

export async function createFolder(site: FileSite, dir: string, name: string): Promise<void> {
  if (site.kind === "remote") {
    await api.sftpMkdir(site.serverId, joinRemote(dir, name));
  } else {
    await api.localMkdir(joinLocal(dir, name));
  }
}

export async function renameEntry(site: FileSite, entry: FileEntry, newName: string): Promise<void> {
  const to = siblingPath(entry.path, newName);
  if (site.kind === "remote") {
    await api.sftpRename(site.serverId, entry.path, to);
  } else {
    await api.localRename(entry.path, to);
  }
}

export interface DeleteManyResult {
  status: "deleted" | "cancelled";
  deleted: number;
  failed: { name: string; error: string }[];
}

/** 여러 항목을 확인창 한 번으로 삭제한다. 일부가 실패해도 나머지를 계속 지운다. */
export async function deleteEntries(
  site: FileSite,
  entries: readonly FileEntry[],
): Promise<DeleteManyResult> {
  if (entries.length === 1) {
    const status = await deleteEntry(site, entries[0]);
    return { status, deleted: status === "deleted" ? 1 : 0, failed: [] };
  }
  let nested = 0;
  for (const entry of entries) {
    if (!entry.isDir) continue;
    nested +=
      site.kind === "remote"
        ? await api.sftpCount(site.serverId, entry.path)
        : await api.localCount(entry.path);
  }
  const message =
    nested > 0
      ? `선택한 ${entries.length}개 항목과 폴더 안의 ${nested}개 항목을 모두 삭제할까요? 되돌릴 수 없습니다.`
      : `선택한 ${entries.length}개 항목을 삭제할까요? 되돌릴 수 없습니다.`;
  const ok = await confirmDialog({ title: "삭제", message, danger: true, confirmLabel: "삭제" });
  if (!ok) return { status: "cancelled", deleted: 0, failed: [] };
  const result: DeleteManyResult = { status: "deleted", deleted: 0, failed: [] };
  for (const entry of entries) {
    try {
      if (site.kind === "remote") {
        await api.sftpRemove(site.serverId, entry.path, entry.isDir);
      } else {
        await api.localRemove(entry.path, entry.isDir);
      }
      result.deleted += 1;
    } catch (e) {
      result.failed.push({ name: entry.name, error: String(e) });
    }
  }
  return result;
}

/** 확인을 받은 뒤 삭제한다. 폴더는 포함 항목 개수를 확인창에 보여준다. 실패는 그대로 던진다. */
export async function deleteEntry(site: FileSite, entry: FileEntry): Promise<"deleted" | "cancelled"> {
  let message = `"${entry.name}" 을(를) 삭제할까요?`;
  if (entry.isDir) {
    const count =
      site.kind === "remote"
        ? await api.sftpCount(site.serverId, entry.path)
        : await api.localCount(entry.path);
    message =
      count > 0
        ? `폴더 "${entry.name}" 과(와) 안에 든 ${count}개 항목을 모두 삭제할까요? 되돌릴 수 없습니다.`
        : `빈 폴더 "${entry.name}" 을(를) 삭제할까요?`;
  }
  const ok = await confirmDialog({ title: "삭제", message, danger: true, confirmLabel: "삭제" });
  if (!ok) return "cancelled";
  if (site.kind === "remote") {
    await api.sftpRemove(site.serverId, entry.path, entry.isDir);
  } else {
    await api.localRemove(entry.path, entry.isDir);
  }
  return "deleted";
}
