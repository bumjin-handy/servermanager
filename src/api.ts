import { invoke } from "@tauri-apps/api/core";
import { v4 as uuid } from "uuid";
import {
  createSecretPrompter,
  type SecretPromptRequest,
  type SecretPromptResult,
  type SecretTarget,
} from "./lib/secretPrompt";
import type {
  Favorite,
  FavoriteType,
  AppSettingsView,
  AiProvider,
  LinkedProgram,
  RemoteFileEntry,
  RemoteTextContent,
  Server,
  AuthType,
  ChatMessage,
} from "./types";

export const SECRET_REQUIRED = "SECRET_REQUIRED";
export const AI_KEY_REQUIRED = "AI_KEY_REQUIRED";

export const api = {
  listServers: () => invoke<Server[]>("list_servers"),
  upsertServer: (input: {
    id?: string;
    name: string;
    host: string;
    port: number;
    username: string;
    authType: AuthType;
    envFilePath: string;
    envKey: string;
  }) => invoke<{ server: Server }>("upsert_server", { input }),
  deleteServer: (id: string) => invoke<void>("delete_server", { id }),
  saveLogCollectPaths: (serverId: string, paths: string[]) =>
    invoke<Server>("save_log_collect_paths", { serverId, paths }),

  setSessionSecret: (serverId: string, secret: string, remember = false) =>
    invoke<void>("set_session_secret", { serverId, secret, remember }),
  clearSessionSecret: (serverId: string) =>
    invoke<void>("clear_session_secret", { serverId }),
  hasSessionSecret: (serverId: string) =>
    invoke<boolean>("has_session_secret", { serverId }),

  listFavorites: (serverId: string) =>
    invoke<Favorite[]>("list_favorites", { serverId }),
  upsertFavorite: (input: {
    id?: string;
    serverId: string;
    type: FavoriteType;
    label: string;
    value: string;
    sortOrder: number;
  }) => invoke<Favorite>("upsert_favorite", { input }),
  deleteFavorite: (id: string) => invoke<void>("delete_favorite", { id }),

  getAppSettings: () => invoke<AppSettingsView>("get_app_settings"),
  saveAppSettings: (input: { defaultEnvDir: string }) =>
    invoke<void>("save_app_settings", { input }),

  listAiProviders: () => invoke<AiProvider[]>("list_ai_providers"),
  getActiveAiProviderId: () => invoke<string>("get_active_ai_provider_id"),
  upsertAiProvider: (input: {
    id?: string;
    name: string;
    baseUrl: string;
    model: string;
  }) => invoke<AiProvider>("upsert_ai_provider", { input }),
  deleteAiProvider: (id: string) => invoke<void>("delete_ai_provider", { id }),
  setActiveAiProvider: (id: string) =>
    invoke<void>("set_active_ai_provider", { id }),
  getApprovalIniDocsPath: () => invoke<string>("get_approval_ini_docs_path"),
  setApprovalIniDocsPath: (path: string) =>
    invoke<void>("set_approval_ini_docs_path", { path }),
  readLocalFileBase64: (path: string) => invoke<string>("read_local_file_base64", { path }),
  tcpCheck: (host: string, port: number) => invoke<boolean>("tcp_check", { host, port }),
  claudeCliSend: (requestId: string, prompt: string, content: string, workDir?: string) =>
    invoke<void>("claude_cli_send", { requestId, prompt, content, workDir: workDir ?? null }),
  localTermOpen: (termId: string, shell: string, cols: number, rows: number) =>
    invoke<void>("local_term_open", { termId, shell, cols, rows }),
  localTermWrite: (termId: string, data: number[]) =>
    invoke<void>("local_term_write", { termId, data }),
  localTermResize: (termId: string, cols: number, rows: number) =>
    invoke<void>("local_term_resize", { termId, cols, rows }),
  localTermClose: (termId: string) =>
    invoke<void>("local_term_close", { termId }),
  suggestEnvPath: (serverName: string, host?: string) =>
    invoke<string>("suggest_env_path", { serverName, host: host ?? null }),
  testEnvFile: (path: string) => invoke<string>("test_env_file", { path }),

  sshOpen: (serverId: string, sessionId: string, cols: number, rows: number) =>
    invoke<void>("ssh_open", { serverId, sessionId, cols, rows }),
  sshWrite: (sessionId: string, data: string) =>
    invoke<void>("ssh_write", { sessionId, data }),
  sshResize: (sessionId: string, cols: number, rows: number) =>
    invoke<void>("ssh_resize", { sessionId, cols, rows }),
  sshClose: (sessionId: string) => invoke<void>("ssh_close", { sessionId }),
  /** Run a command on a PTY-less exec channel; output arrives as `log-stream-output`. */
  sshExecStream: (serverId: string, streamId: string, command: string) =>
    invoke<void>("ssh_exec_stream", { serverId, streamId, command }),
  sshExecStop: (streamId: string) => invoke<void>("ssh_exec_stop", { streamId }),

  sftpOpen: (serverId: string) => invoke<void>("sftp_open", { serverId }),
  sftpClose: (serverId: string) => invoke<void>("sftp_close", { serverId }),
  sftpHome: (serverId: string) => invoke<string>("sftp_home", { serverId }),
  sftpList: (serverId: string, path: string) =>
    invoke<RemoteFileEntry[]>("sftp_list", { serverId, path }),
  sftpReadText: (serverId: string, path: string) =>
    invoke<RemoteTextContent>("sftp_read_text", { serverId, path }),
  sftpReadTail: (serverId: string, path: string, maxBytes: number) =>
    invoke<RemoteTextContent>("sftp_read_tail", { serverId, path, maxBytes }),
  sftpWriteText: (serverId: string, path: string, content: string) =>
    invoke<void>("sftp_write_text", { serverId, path, content }),
  sftpDownload: (
    serverId: string,
    remotePath: string,
    localPath: string,
    transferId: string = uuid(),
  ) => invoke<void>("sftp_download", { serverId, remotePath, localPath, transferId }),
  sftpUpload: (
    serverId: string,
    localPath: string,
    remotePath: string,
    transferId: string = uuid(),
  ) => invoke<void>("sftp_upload", { serverId, localPath, remotePath, transferId }),
  sftpUploadDir: (
    serverId: string,
    localPath: string,
    remotePath: string,
    transferId: string = uuid(),
  ) => invoke<void>("sftp_upload_dir", { serverId, localPath, remotePath, transferId }),
  sftpDownloadDir: (
    serverId: string,
    remotePath: string,
    localPath: string,
    transferId: string = uuid(),
  ) => invoke<void>("sftp_download_dir", { serverId, remotePath, localPath, transferId }),
  sftpCancelTransfer: (transferId: string) =>
    invoke<boolean>("sftp_cancel_transfer", { transferId }),
  parentRemotePath: (path: string) =>
    invoke<string>("parent_remote_path", { path }),
  localHome: () => invoke<string>("local_home"),
  localMkdir: (path: string) => invoke<void>("local_mkdir", { path }),
  localRename: (from: string, to: string) => invoke<void>("local_rename", { from, to }),
  localRemove: (path: string, recursive: boolean) =>
    invoke<void>("local_remove", { path, recursive }),
  localCount: (path: string) => invoke<number>("local_count", { path }),
  sftpMkdir: (serverId: string, path: string) => invoke<void>("sftp_mkdir", { serverId, path }),
  sftpRename: (serverId: string, from: string, to: string) =>
    invoke<void>("sftp_rename", { serverId, from, to }),
  sftpRemove: (serverId: string, path: string, recursive: boolean) =>
    invoke<void>("sftp_remove", { serverId, path, recursive }),
  sftpCount: (serverId: string, path: string) =>
    invoke<number>("sftp_count", { serverId, path }),
  localWriteText: (path: string, content: string) =>
    invoke<void>("local_write_text", { path, content }),
  localDrives: () => invoke<RemoteFileEntry[]>("local_drives"),
  localList: (path: string) =>
    invoke<RemoteFileEntry[]>("local_list", { path }),
  localParent: (path: string) => invoke<string>("local_parent", { path }),
  openLocalWithEditor: (
    path: string,
    editor: "cursor" | "vscode" | "editplus" | "dbeaver",
  ) => invoke<void>("open_local_with_editor", { path, editor }),
  openLocalWithProgram: (path: string, executable: string, args: string[]) =>
    invoke<void>("open_local_with_program", { path, executable, args }),
  listLinkedPrograms: () => invoke<LinkedProgram[]>("list_linked_programs"),
  saveLinkedPrograms: (programs: LinkedProgram[]) =>
    invoke<LinkedProgram[]>("save_linked_programs", { programs }),

  setAiApiKey: (key: string) => invoke<void>("set_ai_api_key", { key }),
  clearAiApiKey: () => invoke<void>("clear_ai_api_key"),
  hasAiApiKey: () => invoke<boolean>("has_ai_api_key"),
  aiChatStream: (requestId: string, messages: ChatMessage[]) =>
    invoke<void>("ai_chat_stream", { requestId, messages }),
  aiCancel: (requestId: string) => invoke<boolean>("ai_cancel", { requestId }),
};

export function isSecretRequired(error: unknown) {
  return String(error) === SECRET_REQUIRED;
}

export function isAiKeyRequired(error: unknown) {
  return String(error) === AI_KEY_REQUIRED;
}

export const AUTH_FAILED = "AUTH_FAILED";

export function isAuthFailed(error: unknown) {
  return String(error).includes(AUTH_FAILED);
}

let promptHandler: ((req: SecretPromptRequest) => Promise<SecretPromptResult>) | null = null;
export function registerPromptHandler(
  handler: (req: SecretPromptRequest) => Promise<SecretPromptResult>,
) {
  promptHandler = handler;
}
const prompter = createSecretPrompter({
  show: (req) => {
    if (!promptHandler) return Promise.reject(new Error("자격 증명 입력 창을 사용할 수 없습니다."));
    return promptHandler(req);
  },
  save: (serverId, value, remember) => api.setSessionSecret(serverId, value, remember),
});
export function promptForSessionSecret(
  target: SecretTarget,
  purpose?: string,
  retry?: { attempt: number; max: number },
) {
  return prompter.prompt(target, purpose, retry);
}
export async function runWithSessionSecret<T>(
  target: SecretTarget,
  action: () => Promise<T>,
  purpose?: string,
): Promise<T> {
  let attempt = 0;
  const maxAttempts = 3;
  while (true) {
    try {
      return await action();
    } catch (e) {
      if (isSecretRequired(e)) {
        await promptForSessionSecret(target, purpose);
        continue;
      }
      if (isAuthFailed(e)) {
        attempt++;
        await api.clearSessionSecret(target.id);
        if (attempt >= maxAttempts) {
          throw new Error("SSH 인증 실패 횟수가 3회를 초과하였습니다.");
        }
        await promptForSessionSecret(target, undefined, { attempt, max: maxAttempts });
        continue;
      }
      throw e;
    }
  }
}let aiPromptHandler: ((label: string) => Promise<string>) | null = null;

export function registerAiPromptHandler(handler: (label: string) => Promise<string>) {
  aiPromptHandler = handler;
}

export async function promptForAiApiKey(label = "AI API 키 (TokenRouter 등)") {
  if (aiPromptHandler) {
    try {
      const key = await aiPromptHandler(label);
      await api.setAiApiKey(key);
      return;
    } catch {
      throw new Error("API 키 입력이 취소되었습니다.");
    }
  }

  throw new Error("API 키 입력 창을 사용할 수 없습니다.");
}
export async function runWithAiApiKey<T>(
  action: () => Promise<T>,
  label?: string,
): Promise<T> {
  while (true) {
    try {
      return await action();
    } catch (e) {
      if (isAiKeyRequired(e)) {
        await promptForAiApiKey(label);
        continue;
      }
      throw e;
    }
  }
}