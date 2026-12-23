import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { v4 as uuid } from "uuid";
import { api, runWithAiApiKey, runWithSessionSecret } from "../api";
import type { AiAttachment, AiChatChunkEvent, AiChatDoneEvent, AiChatErrorEvent, ChatMessage, Server } from "../types";
import { fileNameFromPath } from "./fileManagerShared";

interface Props {
  server: Server;
  messages: ChatMessage[];
  onMessagesChange: (messages: ChatMessage[]) => void;
  onClose: () => void;
  /** 로그 뷰어에서 선택한 텍스트를 첨부로 자동 로드. */
  initialLogText?: string;
  /** initialLogText 소비 후 부모가 ref를 초기화할 수 있도록. */
  onClearInitialLog?: () => void;
  /** true면 마운트 시 Claude CLI 모드 자동 활성화 (로그 뷰어 🖥 CLI 분석 버튼에서 사용). */
  autoCliMode?: boolean;
}

const LOG_ANALYSIS_PROMPTS = [
  "이 로그를 분석해줘",
  "Exception을 유형별로 분류해줘",
  "오류 원인을 추론해줘",
  "주목해야 할 패턴을 찾아줘",
];

function buildSystemPrompt(server: Server): string {
  const env = server.envFilePath.trim() || "(none)";
  return [
    `You are assisting with server "${server.name}" (${server.username}@${server.host}:${server.port}).`,
    `Env file: ${env}, key: ${server.envKey}.`,
    "Do not ask for passwords or private keys.",
    "Reply in the same language the user uses when practical.",
  ].join(" ");
}

/** Bytes read from the end of a log file before cutting down to the requested line count. */
const LOG_TAIL_BYTES = 2 * 1024 * 1024;

function tailLines(content: string, maxLines: number): string {
  const lines = content.split("\n");
  if (lines.length <= maxLines) return content;
  return lines.slice(-maxLines).join("\n");
}

function formatAttachments(attachments: AiAttachment[]): string {
  if (attachments.length === 0) return "";
  return attachments
    .map((a) => {
      const header =
        a.kind === "log"
          ? `[Attached log: ${a.path}, last lines]\n`
          : `[Attached file: ${a.path}]\n`;
      return header + a.content;
    })
    .join("\n\n");
}

export function AiChatPanel({
  server,
  messages,
  onMessagesChange,
  onClose,
  initialLogText,
  onClearInitialLog,
  autoCliMode,
}: Props) {
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<AiAttachment[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [useClaudeCli, setUseClaudeCli] = useState(autoCliMode ?? false);
  const [cliWorkDir, setCliWorkDir] = useState(() => localStorage.getItem("claude-cli-work-dir") ?? "");
  const [logPath, setLogPath] = useState(server.logCollectPaths[0] ?? "");
  const [logLines, setLogLines] = useState("200");
  const [filePath, setFilePath] = useState("");
  const [attachBusy, setAttachBusy] = useState(false);
  const requestIdRef = useRef<string | null>(null);
  const messagesRef = useRef(messages);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const unsubsRef = useRef<UnlistenFn[]>([]);

  messagesRef.current = messages;

  // 로그 뷰어·화면캡처에서 전달된 초기 텍스트를 첫 렌더(또는 텍스트 교체) 시 한 번 소비
  useEffect(() => {
    if (!initialLogText) return;
    setAttachments([{
      kind: "log",
      path: "(로그 뷰어 선택)",
      label: "선택된 로그",
      content: initialLogText,
    }]);
    setInput("이 로그를 분석해줘");
    if (autoCliMode) setUseClaudeCli(true);
    onClearInitialLog?.();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialLogText]);

  const hasLogAttachment = attachments.some((a) => a.kind === "log");

  const scrollToBottom = useCallback(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, []);

  useEffect(() => {
    scrollToBottom();
  }, [messages, scrollToBottom]);

  useEffect(() => {
    return () => {
      unsubsRef.current.forEach((u) => void u());
      unsubsRef.current = [];
    };
  }, []);

  const appendAssistantDelta = useCallback(
    (delta: string) => {
      const current = messagesRef.current;
      const next = [...current];
      const last = next[next.length - 1];
      if (last?.role === "assistant") {
        next[next.length - 1] = { ...last, content: last.content + delta };
      } else {
        next.push({ role: "assistant", content: delta });
      }
      messagesRef.current = next;
      onMessagesChange(next);
    },
    [onMessagesChange],
  );

  const cleanupListeners = useCallback(() => {
    unsubsRef.current.forEach((u) => void u());
    unsubsRef.current = [];
  }, []);

  const stopStreaming = async () => {
    const requestId = requestIdRef.current;
    if (!requestId) return;
    try {
      await api.aiCancel(requestId);
    } catch (e) {
      setError(String(e));
    }
    // Drop listeners so late chunks are ignored; the partial reply stays in the chat.
    setStreaming(false);
    requestIdRef.current = null;
    cleanupListeners();
  };

  const attachRemoteFile = async (path: string) => {
    const trimmed = path.trim();
    if (!trimmed) return;
    setAttachBusy(true);
    setError(null);
    try {
      const content = await runWithSessionSecret(
        server,
        async () => {
          await api.sftpOpen(server.id);
          return api.sftpReadText(server.id, trimmed);
        },
        "SFTP",
      );
      setAttachments((prev) => [
        ...prev,
        {
          kind: "file",
          path: content.path,
          label: fileNameFromPath(content.path),
          content: content.content,
        },
      ]);
      setFilePath("");
    } catch (e) {
      setError(String(e));
    } finally {
      setAttachBusy(false);
    }
  };

  const attachRemoteLog = async () => {
    const trimmed = logPath.trim();
    if (!trimmed) return;
    const lines = Math.max(1, Math.min(5000, Number.parseInt(logLines, 10) || 200));
    setAttachBusy(true);
    setError(null);
    try {
      const content = await runWithSessionSecret(
        server,
        async () => {
          await api.sftpOpen(server.id);
          return api.sftpReadTail(server.id, trimmed, LOG_TAIL_BYTES);
        },
        "SFTP",
      );
      setAttachments((prev) => [
        ...prev,
        {
          kind: "log",
          path: content.path,
          label: `${fileNameFromPath(content.path)} (tail ${lines})`,
          content: tailLines(content.content, lines),
        },
      ]);
    } catch (e) {
      setError(String(e));
    } finally {
      setAttachBusy(false);
    }
  };

  /** 첨부 콘텐츠를 즉시 Claude CLI로 전달 (프롬프트는 버튼 라벨로 고정) */
  const sendToCli = async (prompt: string) => {
    if (streaming || attachments.length === 0) return;
    const content = formatAttachments(attachments);
    const userMessage: ChatMessage = { role: "user", content: `[Claude CLI] ${prompt}\n\n${content}` };
    const nextMessages = [...messages, userMessage];
    onMessagesChange([...nextMessages, { role: "assistant", content: "" }]);
    setAttachments([]);
    setStreaming(true);
    setError(null);

    const requestId = uuid();
    requestIdRef.current = requestId;
    unsubsRef.current.forEach((u) => void u());
    unsubsRef.current = [];

    const finish = () => { setStreaming(false); requestIdRef.current = null; cleanupListeners(); };
    const onChunk = await listen<AiChatChunkEvent>("ai-chat-chunk", (ev) => {
      if (ev.payload.requestId !== requestId) return;
      appendAssistantDelta(ev.payload.delta);
    });
    const onDone = await listen<AiChatDoneEvent>("ai-chat-done", (ev) => {
      if (ev.payload.requestId !== requestId) return;
      finish();
    });
    const onErr = await listen<AiChatErrorEvent>("ai-chat-error", (ev) => {
      if (ev.payload.requestId !== requestId) return;
      setError(ev.payload.message);
      finish();
    });
    unsubsRef.current = [onChunk, onDone, onErr];

    try {
      await api.claudeCliSend(requestId, prompt, content, cliWorkDir || undefined);
    } catch (e) {
      setError(String(e));
      finish();
      onMessagesChange(nextMessages);
    }
  };

  const sendMessage = async () => {
    const text = input.trim();
    if (!text || streaming) return;

    const attachmentBlock = formatAttachments(attachments);
    const userContent = attachmentBlock
      ? `${attachmentBlock}\n\n---\n\n${text}`
      : text;

    const userMessage: ChatMessage = { role: "user", content: userContent };
    const nextMessages = [...messages, userMessage];
    onMessagesChange([...nextMessages, { role: "assistant", content: "" }]);
    setInput("");
    setAttachments([]);
    setStreaming(true);
    setError(null);

    const requestId = uuid();
    requestIdRef.current = requestId;

    const apiMessages: ChatMessage[] = [
      { role: "system", content: buildSystemPrompt(server) },
      ...nextMessages.map((m) => ({ role: m.role, content: m.content })),
    ];

    unsubsRef.current.forEach((u) => void u());
    unsubsRef.current = [];

    const finish = () => {
      setStreaming(false);
      requestIdRef.current = null;
      cleanupListeners();
    };

    const onChunk = await listen<AiChatChunkEvent>("ai-chat-chunk", (event) => {
      if (event.payload.requestId !== requestId) return;
      appendAssistantDelta(event.payload.delta);
    });
    const onDone = await listen<AiChatDoneEvent>("ai-chat-done", (event) => {
      if (event.payload.requestId !== requestId) return;
      finish();
    });
    const onErr = await listen<AiChatErrorEvent>("ai-chat-error", (event) => {
      if (event.payload.requestId !== requestId) return;
      setError(event.payload.message);
      finish();
    });
    unsubsRef.current = [onChunk, onDone, onErr];

    try {
      if (useClaudeCli) {
        // Claude CLI 모드: 프롬프트 텍스트와 첨부 콘텐츠를 로컬 claude로 전달
        const cliContent = formatAttachments(attachments);
        await api.claudeCliSend(requestId, text, cliContent, cliWorkDir || undefined);
      } else {
        await runWithAiApiKey(
          () => api.aiChatStream(requestId, apiMessages),
          "AI API 키",
        );
      }
    } catch (e) {
      setError(String(e));
      finish();
      onMessagesChange(nextMessages);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void sendMessage();
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendMessage();
  };

  return (
    <div className="aichat-wrap">
      <div className="aichat-header">
        <span className="aichat-title">AI — {server.name}</span>
        <span className="muted aichat-sub">
          {server.username}@{server.host}:{server.port}
        </span>
        <div className="aichat-header-actions">
          <button
            type="button"
            className={`btn aichat-btn aichat-cli-toggle${useClaudeCli ? " is-active" : ""}`}
            title={useClaudeCli ? "로컬 Claude CLI 모드 (클릭해서 API 모드로 전환)" : "API 모드 (클릭해서 로컬 Claude CLI 모드로 전환)"}
            onClick={() => setUseClaudeCli((v) => !v)}
          >
            {useClaudeCli ? "🖥 CLI" : "☁ API"}
          </button>
          <button type="button" className="btn aichat-btn" onClick={onClose}>
            ×
          </button>
        </div>
      </div>

      <div className="aichat-notice">
        {useClaudeCli
          ? "🖥 로컬 Claude CLI 모드 — 콘텐츠는 로컬 PC에서만 처리되며 외부로 전송되지 않습니다."
          : "첨부한 파일·로그와 입력 내용은 AI API 서버로 전송됩니다. API 키는 앱 실행 중 메모리에만 보관됩니다."}
      </div>

      {useClaudeCli && (
        <div className="aichat-cli-workdir-row">
          <span className="aichat-cli-workdir-label" title="claude CLI가 이 디렉토리에서 실행됩니다. CLAUDE.md 등 프로젝트 컨텍스트를 활용하려면 소스 루트를 입력하세요.">
            📁 프로젝트 경로
          </span>
          <input
            className="aichat-cli-workdir-input"
            type="text"
            placeholder="비우면 기본 디렉토리 사용 (예: C:\project\myapp)"
            value={cliWorkDir}
            onChange={(e) => {
              setCliWorkDir(e.target.value);
              localStorage.setItem("claude-cli-work-dir", e.target.value);
            }}
            spellCheck={false}
          />
        </div>
      )}

      <div className="aichat-messages">
        {messages.length === 0 && (
          <div className="aichat-empty">
            서버 관련 질문을 입력하세요. 필요하면 아래에서 원격 파일·로그를 첨부할 수 있습니다.
          </div>
        )}
        {messages.map((msg, idx) => (
          <div
            key={idx}
            className={`aichat-msg aichat-msg-${msg.role}${msg.role === "assistant" && !msg.content && streaming ? " is-streaming" : ""}`}
          >
            <div className="aichat-msg-role">
              {msg.role === "user" ? "나" : msg.role === "assistant" ? "AI" : "시스템"}
            </div>
            <pre className="aichat-msg-body">{msg.content || (streaming ? "…" : "")}</pre>
          </div>
        ))}
        <div ref={messagesEndRef} />
      </div>

      {attachments.length > 0 && (
        <div className="aichat-attachments">
          {attachments.map((a, idx) => (
            <span key={`${a.path}-${idx}`} className="aichat-attach-chip">
              {a.kind === "log" ? "LOG" : "FILE"}: {a.label}
              <button
                type="button"
                className="aichat-attach-remove"
                onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      <div className="aichat-attach-bar">
        <div className="aichat-attach-row">
          <input
            className="aichat-attach-input"
            value={filePath}
            onChange={(e) => setFilePath(e.target.value)}
            placeholder="원격 파일 경로"
            spellCheck={false}
            disabled={attachBusy || streaming}
          />
          <button
            type="button"
            className="btn aichat-btn"
            disabled={attachBusy || streaming || !filePath.trim()}
            onClick={() => void attachRemoteFile(filePath)}
          >
            파일 첨부
          </button>
        </div>
        <div className="aichat-attach-row">
          <input
            className="aichat-attach-input"
            value={logPath}
            onChange={(e) => setLogPath(e.target.value)}
            placeholder="로그 파일 경로"
            spellCheck={false}
            disabled={attachBusy || streaming}
            list="aichat-log-paths"
          />
          <datalist id="aichat-log-paths">
            {server.logCollectPaths.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
          <input
            className="aichat-attach-lines"
            value={logLines}
            onChange={(e) => setLogLines(e.target.value)}
            title="tail 줄 수"
            disabled={attachBusy || streaming}
          />
          <button
            type="button"
            className="btn aichat-btn"
            disabled={attachBusy || streaming || !logPath.trim()}
            onClick={() => void attachRemoteLog()}
          >
            로그 첨부
          </button>
        </div>
      </div>

      <form className="aichat-input-row" onSubmit={onSubmit}>
        <textarea
          className="aichat-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="메시지 입력 (Enter 전송, Shift+Enter 줄바꿈)"
          rows={3}
          disabled={streaming}
        />
        {streaming ? (
          <button
            type="button"
            className="btn danger aichat-send"
            onClick={() => void stopStreaming()}
          >
            중지
          </button>
        ) : (
          <button type="submit" className="btn primary aichat-send" disabled={!input.trim()}>
            전송
          </button>
        )}
      </form>

      {hasLogAttachment && (
        <div className="aichat-prompt-chips">
          {LOG_ANALYSIS_PROMPTS.map((p) => (
            <button
              key={p}
              type="button"
              className="aichat-prompt-chip"
              onClick={() => setInput(p)}
            >
              {p}
            </button>
          ))}
          {/* Claude CLI 빠른 분석 버튼 */}
          {attachments.length > 0 && (
            <button
              type="button"
              className="aichat-prompt-chip aichat-cli-chip"
              disabled={streaming}
              title="로컬 claude CLI로 즉시 분석 (외부 전송 없음)"
              onClick={() => void sendToCli("이 로그를 분석해줘")}
            >
              🖥 Claude CLI로 분석
            </button>
          )}
        </div>
      )}

      {error && <div className="aichat-status aichat-status-err">{error}</div>}
    </div>
  );
}
