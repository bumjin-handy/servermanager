import { FormEvent, useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { AiProvider, AppSettingsView } from "../types";
import { confirmDialog } from "../lib/confirm";
import { useModalBehavior } from "../hooks/useModalBehavior";

interface Props {
  onClose: () => void;
  onSaved: (cfg: AppSettingsView) => void;
}

interface ProviderDraft {
  id?: string;
  name: string;
  baseUrl: string;
  model: string;
}

const EMPTY_DRAFT: ProviderDraft = { name: "", baseUrl: "", model: "" };

export function SettingsModal({ onClose, onSaved }: Props) {
  const [defaultEnvDir, setDefaultEnvDir] = useState("");
  const [savedEnvDir, setSavedEnvDir] = useState("");
  const [providers, setProviders] = useState<AiProvider[]>([]);
  const [activeId, setActiveId] = useState("");
  const [draft, setDraft] = useState<ProviderDraft>(EMPTY_DRAFT);
  const [editing, setEditing] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reloadProviders = async () => {
    const [list, active] = await Promise.all([
      api.listAiProviders(),
      api.getActiveAiProviderId(),
    ]);
    setProviders(list);
    setActiveId(active);
  };

  const reload = async () => {
    const cfg = await api.getAppSettings();
    setDefaultEnvDir(cfg.defaultEnvDir);
    setSavedEnvDir(cfg.defaultEnvDir);
    await reloadProviders();
  };

  useEffect(() => {
    void reload();
  }, []);

  const saveEnvDir = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      await api.saveAppSettings({ defaultEnvDir: defaultEnvDir.trim() });
      setMsg("설정을 저장했습니다.");
      const cfg = await api.getAppSettings();
      setSavedEnvDir(cfg.defaultEnvDir);
      onSaved(cfg);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const startAdd = () => {
    setDraft(EMPTY_DRAFT);
    setEditing(true);
    setMsg(null);
    setError(null);
  };

  const startEdit = (p: AiProvider) => {
    setDraft({ id: p.id, name: p.name, baseUrl: p.baseUrl, model: p.model });
    setEditing(true);
    setMsg(null);
    setError(null);
  };

  const cancelEdit = () => {
    setDraft(EMPTY_DRAFT);
    setEditing(false);
  };

  const saveProvider = async (e: FormEvent) => {
    e.preventDefault();
    if (!draft.name.trim() || !draft.baseUrl.trim() || !draft.model.trim()) return;
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      await api.upsertAiProvider({
        id: draft.id,
        name: draft.name.trim(),
        baseUrl: draft.baseUrl.trim(),
        model: draft.model.trim(),
      });
      await reloadProviders();
      cancelEdit();
      setMsg("프로바이더를 저장했습니다.");
      const cfg = await api.getAppSettings();
      onSaved(cfg);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const removeProvider = async (p: AiProvider) => {
    const ok = await confirmDialog({
      title: "프로바이더 삭제",
      message: `프로바이더 "${p.name}"을(를) 삭제할까요?`,
      danger: true,
      confirmLabel: "삭제",
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      await api.deleteAiProvider(p.id);
      await reloadProviders();
      const cfg = await api.getAppSettings();
      onSaved(cfg);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const selectActive = async (id: string) => {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      await api.setActiveAiProvider(id);
      setActiveId(id);
      const cfg = await api.getAppSettings();
      onSaved(cfg);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const modalRef = useRef<HTMLDivElement>(null);
  const dirty = editing || defaultEnvDir !== savedEnvDir;
  const { onBackdropClick } = useModalBehavior(modalRef, onClose, { dirty });

  return (
    <div className="modal-backdrop" onClick={onBackdropClick}>
      <div
        className="modal"
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-label="앱 설정"
        onClick={(e) => e.stopPropagation()}
      >
        <h3>앱 설정</h3>
        <form onSubmit={saveEnvDir}>
        <div className="form-grid">
          <div className="form-field">
            <label>.env 기본 디렉토리</label>
            <input
              value={defaultEnvDir}
              onChange={(e) => setDefaultEnvDir(e.target.value)}
              placeholder="서버별 .env 파일 경로 추천에 사용"
              aria-label=".env 기본 디렉토리"
            />
          </div>
          <div className="form-field">
            <label>자격 증명</label>
            <div className="msg" style={{ marginTop: 6, opacity: 0.9 }}>
              서버 암호/개인키는 접속 시 입력하며, "이 PC에 암호화하여 저장"을 체크하면
              AES-256 암호화로 보관되어 다음 실행부터 자동 접속됩니다. AI API 키는
              프로바이더별로 앱 실행 중 메모리에만 보관합니다.
            </div>
          </div>
        </div>
        <div className="form-actions">
          <button type="submit" className="btn primary" disabled={busy}>
            디렉토리 저장
          </button>
        </div>
        </form>

        <h4 style={{ margin: "16px 0 8px" }}>OpenAI 호환 API</h4>
        <div className="msg" style={{ opacity: 0.9, marginBottom: 8 }}>
          여러 OpenAI 호환 엔드포인트를 등록하고 활성 프로바이더를 선택하세요. AI 채팅은
          활성 프로바이더의 Base URL·모델을 사용합니다. API 키는 저장되지 않으며 첫 사용 시 입력합니다.
        </div>

        <div className="ai-provider-list">
          {providers.length === 0 && (
            <div className="msg" style={{ opacity: 0.8 }}>등록된 프로바이더가 없습니다.</div>
          )}
          {providers.map((p) => (
            <div
              key={p.id}
              className="ai-provider-row"
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "6px 4px",
                borderBottom: "1px solid rgba(255,255,255,0.08)",
              }}
            >
              <input
                type="radio"
                name="active-provider"
                checked={activeId === p.id}
                onChange={() => void selectActive(p.id)}
                disabled={busy}
                title="활성 프로바이더로 선택"
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>
                  {p.name}
                  {activeId === p.id && (
                    <span className="msg ok" style={{ marginLeft: 8, fontSize: 12 }}>활성</span>
                  )}
                </div>
                <div className="muted" style={{ fontSize: 12, wordBreak: "break-all" }}>
                  {p.baseUrl} · {p.model}
                </div>
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => startEdit(p)}
                disabled={busy}
              >
                편집
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => void removeProvider(p)}
                disabled={busy}
              >
                삭제
              </button>
            </div>
          ))}
        </div>

        {editing ? (
          <form
            className="ai-provider-editor"
            onSubmit={saveProvider}
            style={{
              marginTop: 10,
              padding: 10,
              border: "1px solid rgba(255,255,255,0.12)",
              borderRadius: 6,
            }}
          >
            <div className="form-grid">
              <div className="form-field">
                <label>이름</label>
                <input
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder="예: OpenAI, TokenRouter, Local LM Studio"
                  aria-label="프로바이더 이름"
                />
              </div>
              <div className="form-field">
                <label>Base URL</label>
                <input
                  value={draft.baseUrl}
                  onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
                  placeholder="https://api.openai.com/v1"
                  aria-label="Base URL"
                  spellCheck={false}
                />
              </div>
              <div className="form-field">
                <label>Model</label>
                <input
                  value={draft.model}
                  onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                  placeholder="gpt-4o-mini"
                  aria-label="Model"
                  spellCheck={false}
                />
              </div>
            </div>
            <div className="form-actions" style={{ marginTop: 8 }}>
              <button type="button" className="btn" onClick={cancelEdit} disabled={busy}>
                취소
              </button>
              <button
                type="submit"
                className="btn primary"
                disabled={busy || !draft.name.trim() || !draft.baseUrl.trim() || !draft.model.trim()}
              >
                {draft.id ? "저장" : "추가"}
              </button>
            </div>
          </form>
        ) : (
          <div style={{ marginTop: 8 }}>
            <button type="button" className="btn" onClick={startAdd} disabled={busy}>
              + 프로바이더 추가
            </button>
          </div>
        )}

        {msg && <div className="msg ok">{msg}</div>}
        {error && <div className="msg error">{error}</div>}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            닫기
          </button>
        </div>
      </div>
    </div>
  );
}
