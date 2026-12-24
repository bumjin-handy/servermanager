import { FormEvent, useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { AppSettingsView } from "../types";
import { useModalBehavior } from "../hooks/useModalBehavior";

interface Props {
  onClose: () => void;
  onSaved: (cfg: AppSettingsView) => void;
}

export function SettingsModal({ onClose, onSaved }: Props) {
  const [defaultEnvDir, setDefaultEnvDir] = useState("");
  const [savedEnvDir, setSavedEnvDir] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api.getAppSettings().then((cfg) => {
      setDefaultEnvDir(cfg.defaultEnvDir);
      setSavedEnvDir(cfg.defaultEnvDir);
    });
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

  const modalRef = useRef<HTMLDivElement>(null);
  const dirty = defaultEnvDir !== savedEnvDir;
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
                AES-256 암호화로 보관되어 다음 실행부터 자동 접속됩니다.
              </div>
            </div>
          </div>
          <div className="form-actions">
            <button type="submit" className="btn primary" disabled={busy}>
              저장
            </button>
          </div>
        </form>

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
