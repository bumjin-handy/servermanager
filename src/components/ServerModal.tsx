import { FormEvent, useRef, useState } from "react";
import { api } from "../api";
import type { AuthType, Server } from "../types";
import { useModalBehavior } from "../hooks/useModalBehavior";
import { validateServerForm, type ServerFormErrors } from "../lib/serverList";

interface Props {
  initial?: Server | null;
  onClose: () => void;
  onSaved: (server: Server) => void;
}

export function ServerModal({ initial, onClose, onSaved }: Props) {
  const isEdit = Boolean(initial?.id);
  const [name, setName] = useState(initial?.name ?? "");
  const [host, setHost] = useState(initial?.host ?? "");
  const [port, setPort] = useState(String(initial?.port ?? 22));
  const [fieldErrors, setFieldErrors] = useState<ServerFormErrors>({});
  const [username, setUsername] = useState(initial?.username ?? "");
  const [authType, setAuthType] = useState<AuthType>(initial?.authType ?? "password");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const modalRef = useRef<HTMLFormElement>(null);
  const dirty =
    name !== (initial?.name ?? "") ||
    host !== (initial?.host ?? "") ||
    port !== String(initial?.port ?? 22) ||
    username !== (initial?.username ?? "") ||
    authType !== (initial?.authType ?? "password");
  const { onBackdropClick } = useModalBehavior(modalRef, onClose, { dirty });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const errors = validateServerForm({ name, host, port, username });
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;
    setSaving(true);
    setError(null);
    try {
      const envKey = authType === "privateKey" ? "SSH_PRIVATE_KEY" : "SSH_PASSWORD";
      const result = await api.upsertServer({
        id: initial?.id,
        name: name.trim(),
        host: host.trim(),
        port: Number(port.trim()),
        username: username.trim(),
        authType,
        envFilePath: "",
        envKey,
      });
      onSaved(result.server);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onBackdropClick}>
      <form ref={modalRef} className="modal" onClick={(e) => e.stopPropagation()} onSubmit={submit} noValidate>
        <h3>{isEdit ? "서버 수정" : "서버 추가"}</h3>
        <div className="form-grid">
          <div className="form-field">
            <label>이름</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="예: ProdApi"
            />
            {fieldErrors.name && <div className="form-error">{fieldErrors.name}</div>}
          </div>
          <div className="form-field">
            <label>호스트</label>
            <input value={host} onChange={(e) => setHost(e.target.value)} />
            {fieldErrors.host && <div className="form-error">{fieldErrors.host}</div>}
          </div>
          <div className="form-field">
            <label>포트</label>
            <input
              type="number"
              value={port}
              onChange={(e) => setPort(e.target.value)}
              min={1}
              max={65535}
            />
            {fieldErrors.port && <div className="form-error">{fieldErrors.port}</div>}
          </div>
          <div className="form-field">
            <label>사용자명</label>
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
            {fieldErrors.username && <div className="form-error">{fieldErrors.username}</div>}
          </div>
          <div className="form-field">
            <label>인증 방식</label>
            <select
              value={authType}
              onChange={(e) => {
                const next = e.target.value as AuthType;
                setAuthType(next);
              }}
            >
              <option value="password">비밀번호</option>
              <option value="privateKey">개인키</option>
            </select>
          </div>
          <div className="form-field">
            <label>자격 증명</label>
            <div className="msg" style={{ marginTop: 6, opacity: 0.9 }}>
              접속 시 암호 또는 개인키를 입력합니다. 입력창에서 "이 PC에 암호화하여 저장"을
              체크하면 다음 실행부터 자동 접속됩니다. (AES-256 암호화, OS 자격 증명 보호)
            </div>
          </div>
        </div>
        {error && <div className="msg error">{error}</div>}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            취소
          </button>
          <button type="submit" className="btn primary" disabled={saving}>
            {saving ? "저장 중" : "저장"}
          </button>
        </div>
      </form>
    </div>
  );
}