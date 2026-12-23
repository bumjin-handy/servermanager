export type AuthType = "password" | "privateKey";
export type FavoriteType = "command" | "path" | "localPath" | "remotePath" | "configPath";

/** Path favorites for the local file-manager site (not tied to an SSH server). */
export const LOCAL_FAVORITES_SERVER_ID = "__local__";

export interface Server {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authType: AuthType;
  /** Path for .env file recommendation/validation (not used for credentials). */
  envFilePath: string;
  envKey: string;
  /** Remote log paths for log-collect (`tail -f`), one path per entry */
  logCollectPaths: string[];
}

export interface Favorite {
  id: string;
  serverId: string;
  type: FavoriteType;
  label: string;
  value: string;
  sortOrder: number;
}

export interface AppSettingsView {
  defaultEnvDir: string;
  resolvedDefaultEnvDir: string;
  aiBaseUrl: string;
  aiModel: string;
}

/** A registered OpenAI-compatible API endpoint. API keys are never stored here. */
export interface AiProvider {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
}

export type LinkedProgramPreset = "cursor" | "vscode" | "editplus" | "dbeaver";

export interface LinkedProgram {
  id: string;
  name: string;
  executablePath: string;
  preset: LinkedProgramPreset | "";
  argTemplate: string;
  hidden?: boolean;
}

export type ChatRole = "user" | "assistant" | "system";

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface AiChatChunkEvent {
  requestId: string;
  delta: string;
}

export interface AiChatDoneEvent {
  requestId: string;
}

export interface AiChatErrorEvent {
  requestId: string;
  message: string;
}

export interface AiAttachment {
  kind: "file" | "log";
  path: string;
  label: string;
  content: string;
}

export interface RemoteFileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modified?: number | null;
}

export type PaneKind = "terminal" | "files" | "favorites" | "local";

export interface WorkspacePane {
  id: string;
  kind: PaneKind;
  sessionId?: string;
  title: string;
}

export interface SshOutputEvent {
  sessionId: string;
  data: string;
}

export interface SshClosedEvent {
  sessionId: string;
  reason: string;
}

export interface LocalTermOutputEvent {
  termId: string;
  data: string;
}

export interface LocalTermClosedEvent {
  termId: string;
  reason: string;
}

export interface LogStreamOutputEvent {
  streamId: string;
  data: string;
}

export interface LogStreamClosedEvent {
  streamId: string;
  /** `closed`, `stopped`, or `exit <code>` */
  reason: string;
}

export interface TransferProgressEvent {
  transferId: string;
  bytes: number;
  total: number;
}

export interface RemoteTextContent {
  path: string;
  content: string;
  size: number;
  truncated: boolean;
}
