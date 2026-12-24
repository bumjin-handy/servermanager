import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { api, type ScreenInfo } from "../api";

interface Props {
  onClose: () => void;
}

/** Physical pixels, monitor-relative */
interface Rect { x: number; y: number; w: number; h: number }

type Phase = "starting" | "selecting" | "preview";

export function ScreenCaptureModal({ onClose }: Props) {
  const [phase, setPhase] = useState<Phase>("starting");
  const [screens, setScreens] = useState<ScreenInfo[]>([]);
  const [capturedB64, setCapturedB64] = useState("");
  const [appBounds, setAppBounds] = useState<Rect | null>(null);

  const [selStart, setSelStart] = useState<{ x: number; y: number } | null>(null);
  const [selEnd, setSelEnd] = useState<{ x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const overlayImgRef = useRef<HTMLImageElement>(null);
  const confirmedAreaRef = useRef<Rect | null>(null);

  const [finalDataUrl, setFinalDataUrl] = useState("");
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    void api.listScreens().then(setScreens);
  }, []);

  useEffect(() => {
    if (screens.length > 0) void beginCapture();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screens]);

  // ── Helpers ───────────────────────────────────────────────────────────────

  const detectWindowMonitor = async (ss: ScreenInfo[]): Promise<number> => {
    const pos = await getCurrentWindow().outerPosition();
    for (let i = 0; i < ss.length; i++) {
      const s = ss[i];
      if (pos.x >= s.x && pos.x < s.x + s.width && pos.y >= s.y && pos.y < s.y + s.height) return i;
    }
    return 0;
  };

  const cropImage = (b64: string, r: Rect): Promise<string> =>
    new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = r.w;
        canvas.height = r.h;
        canvas.getContext("2d")!.drawImage(img, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
        resolve(canvas.toDataURL("image/png"));
      };
      img.src = `data:image/png;base64,${b64}`;
    });

  // ── Capture screen and enter selection phase ──────────────────────────────

  const beginCapture = async () => {
    setErr(null);
    try {
      const ss = screens.length > 0 ? screens : await api.listScreens();
      const targetIdx = await detectWindowMonitor(ss);
      const targetScreen = ss[targetIdx] ?? ss[0];

      const b64 = await api.captureScreen(targetIdx);
      setCapturedB64(b64);

      // Compute app-window bounds for pre-selection
      const win = getCurrentWindow();
      const pos = await win.outerPosition();
      const size = await win.outerSize();
      setAppBounds({
        x: pos.x - targetScreen.x,
        y: pos.y - targetScreen.y,
        w: size.width,
        h: size.height,
      });

      setSelStart(null);
      setSelEnd(null);
      confirmedAreaRef.current = null;
      setPhase("selecting");
    } catch (e) {
      setErr(String(e));
    }
  };

  // ── Area confirmed → crop → preview ──────────────────────────────────────

  const handleAreaConfirm = async () => {
    if (!selStart || !selEnd || !overlayImgRef.current) return;
    const img = overlayImgRef.current;
    const rect = img.getBoundingClientRect();
    const scaleX = img.naturalWidth / rect.width;
    const scaleY = img.naturalHeight / rect.height;

    const x1 = Math.max(0, Math.min(selStart.x, selEnd.x) - rect.left);
    const y1 = Math.max(0, Math.min(selStart.y, selEnd.y) - rect.top);
    const x2 = Math.min(rect.width, Math.max(selStart.x, selEnd.x) - rect.left);
    const y2 = Math.min(rect.height, Math.max(selStart.y, selEnd.y) - rect.top);
    if (x2 - x1 < 4 || y2 - y1 < 4) return;

    confirmedAreaRef.current = {
      x: Math.round(x1 * scaleX),
      y: Math.round(y1 * scaleY),
      w: Math.round((x2 - x1) * scaleX),
      h: Math.round((y2 - y1) * scaleY),
    };

    try {
      const dataUrl = await cropImage(capturedB64, confirmedAreaRef.current);
      setFinalDataUrl(dataUrl);
      setPhase("preview");
    } catch (e) {
      setErr(String(e));
    }
  };

  // ── Pre-select app window area when overlay image loads ───────────────────

  const handleOverlayLoad = () => {
    if (!appBounds || !overlayImgRef.current) return;
    const img = overlayImgRef.current;
    const rect = img.getBoundingClientRect();
    const sx = rect.width / img.naturalWidth;
    const sy = rect.height / img.naturalHeight;
    setSelStart({ x: rect.left + appBounds.x * sx, y: rect.top + appBounds.y * sy });
    setSelEnd({ x: rect.left + (appBounds.x + appBounds.w) * sx, y: rect.top + (appBounds.y + appBounds.h) * sy });
  };

  // ── Save / clipboard ──────────────────────────────────────────────────────

  const saveImage = async () => {
    if (!finalDataUrl) return;
    const dest = await saveDialog({
      defaultPath: `capture-${Date.now()}.png`,
      filters: [{ name: "PNG 이미지", extensions: ["png"] }],
    });
    if (!dest) return;
    await writeFile(dest, dataUrlToBytes(finalDataUrl));
  };

  const copyToClipboard = async () => {
    if (!finalDataUrl) return;
    const blob = new Blob([dataUrlToBytes(finalDataUrl)], { type: "image/png" });
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  };

  const retryCapture = async () => {
    setFinalDataUrl("");
    setPhase("starting");
    await beginCapture();
  };

  // ── Render: starting (silent, or error) ───────────────────────────────────

  if (phase === "starting") {
    if (!err) return null;
    return (
      <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
        <div className="modal screencap-modal" onClick={(e) => e.stopPropagation()}>
          <h3>📷 화면 캡처</h3>
          <div className="msg error">{err}</div>
          <div className="form-actions">
            <button className="btn primary" onClick={() => void retryCapture()}>다시 시도</button>
            <button className="btn" onClick={onClose}>닫기</button>
          </div>
        </div>
      </div>
    );
  }

  // ── Render: selection overlay ─────────────────────────────────────────────

  if (phase === "selecting") {
    const selBox =
      selStart && selEnd
        ? {
            left: Math.min(selStart.x, selEnd.x),
            top: Math.min(selStart.y, selEnd.y),
            width: Math.abs(selEnd.x - selStart.x),
            height: Math.abs(selEnd.y - selStart.y),
          }
        : null;

    return (
      <div
        className="screencap-selector"
        style={{ cursor: "crosshair" }}
        onMouseDown={(e) => {
          setDragging(true);
          setSelStart({ x: e.clientX, y: e.clientY });
          setSelEnd({ x: e.clientX, y: e.clientY });
        }}
        onMouseMove={(e) => { if (dragging) setSelEnd({ x: e.clientX, y: e.clientY }); }}
        onMouseUp={() => { setDragging(false); void handleAreaConfirm(); }}
        onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}
        tabIndex={0}
      >
        <img
          ref={overlayImgRef}
          src={`data:image/png;base64,${capturedB64}`}
          className="screencap-selector-img"
          draggable={false}
          alt=""
          onLoad={handleOverlayLoad}
        />
        {selBox && (
          <>
            <div className="screencap-sel-mask screencap-sel-mask-top" style={{ height: selBox.top }} />
            <div className="screencap-sel-mask screencap-sel-mask-bottom" style={{ top: selBox.top + selBox.height }} />
            <div className="screencap-sel-mask screencap-sel-mask-left"
              style={{ top: selBox.top, height: selBox.height, width: selBox.left }} />
            <div className="screencap-sel-mask screencap-sel-mask-right"
              style={{ top: selBox.top, height: selBox.height, left: selBox.left + selBox.width }} />
            <div className="screencap-sel-rect"
              style={{ left: selBox.left, top: selBox.top, width: selBox.width, height: selBox.height }} />
          </>
        )}
        <div className="screencap-selector-hint">드래그로 영역 선택 · Esc 취소</div>
      </div>
    );
  }

  // ── Render: preview ───────────────────────────────────────────────────────

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal screencap-preview-modal" onClick={(e) => e.stopPropagation()}>
        <div className="screencap-preview-header">
          <span>캡처 미리보기</span>
          <div className="screencap-preview-actions">
            <button className="btn primary" onClick={() => void saveImage()}>저장</button>
            <button className="btn" onClick={() => void copyToClipboard()}>클립보드 복사</button>
            <button className="btn" onClick={() => void retryCapture()}>다시 캡처</button>
            <button className="btn" onClick={onClose}>닫기</button>
          </div>
        </div>
        <div className="screencap-preview-body">
          <img src={finalDataUrl} alt="캡처 이미지" className="screencap-preview-img" />
        </div>
      </div>
    </div>
  );
}

function dataUrlToBytes(dataUrl: string): Uint8Array<ArrayBuffer> {
  const b64 = dataUrl.split(",")[1];
  const raw = atob(b64);
  const buf = new ArrayBuffer(raw.length);
  const view = new Uint8Array(buf);
  for (let i = 0; i < raw.length; i++) view[i] = raw.charCodeAt(i);
  return view;
}
