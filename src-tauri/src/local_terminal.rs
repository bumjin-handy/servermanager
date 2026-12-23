/**
 * local_terminal.rs — 로컬 쉘 PTY 관리 (Windows ConPTY / Unix PTY)
 *
 * portable-pty 크레이트를 사용해 PowerShell / cmd.exe 등을 PTY로 실행한다.
 * 이벤트:
 *   local-term-output  { termId, data }  — 출력 스트림
 *   local-term-closed  { termId, reason } — 종료
 */
use portable_pty::{CommandBuilder, NativePtySystem, PtySize, PtySystem};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

// ─── 이벤트 ────────────────────────────────────────────────────────────────

#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LocalTermOutputEvent {
    pub term_id: String,
    pub data: String,
}

#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LocalTermClosedEvent {
    pub term_id: String,
    pub reason: String,
}

// ─── 내부 타입 ──────────────────────────────────────────────────────────────

// SAFETY: NativePtySystem 의 MasterPty 는 Windows(ConPTY HANDLE) / Unix(fd) 모두
// 복수 스레드에서 사용 가능. portable-pty 자체도 내부적으로 Arc 등으로 공유한다.
struct MasterHolder(Box<dyn portable_pty::MasterPty>);
unsafe impl Send for MasterHolder {}
unsafe impl Sync for MasterHolder {}

enum Msg {
    Data(Vec<u8>),
    Resize { cols: u16, rows: u16 },
    Close,
}

struct Session {
    tx: std::sync::mpsc::SyncSender<Msg>,
}

// ─── 공개 API ───────────────────────────────────────────────────────────────

pub struct LocalTermManager {
    sessions: Arc<Mutex<HashMap<String, Session>>>,
}

impl Default for LocalTermManager {
    fn default() -> Self {
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
        }
    }
}

impl LocalTermManager {
    /// 새 로컬 쉘을 열고 PTY 루프를 스레드에서 시작한다.
    pub fn open(
        &self,
        app: AppHandle,
        term_id: String,
        shell: String,
        cols: u16,
        rows: u16,
    ) -> Result<(), String> {
        let pty_system = NativePtySystem::default();
        let pair = pty_system
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| e.to_string())?;

        let mut cmd = CommandBuilder::new(&shell);
        if let Some(home) = dirs::home_dir() {
            cmd.cwd(home);
        }

        pair.slave
            .spawn_command(cmd)
            .map_err(|e| e.to_string())?;
        drop(pair.slave); // 이 프로세스의 slave 쪽은 닫는다

        let master = Arc::new(Mutex::new(MasterHolder(pair.master)));

        let mut writer = master
            .lock()
            .unwrap()
            .0
            .take_writer()
            .map_err(|e| e.to_string())?;
        let mut reader = master
            .lock()
            .unwrap()
            .0
            .try_clone_reader()
            .map_err(|e| e.to_string())?;

        let (tx, rx) = std::sync::mpsc::sync_channel::<Msg>(64);

        {
            let mut map = self.sessions.lock().unwrap();
            map.insert(term_id.clone(), Session { tx });
        }

        let master_w = master.clone();
        // 쓰기·리사이즈 스레드
        std::thread::spawn(move || {
            while let Ok(msg) = rx.recv() {
                match msg {
                    Msg::Data(data) => {
                        let _ = writer.write_all(&data);
                    }
                    Msg::Resize { cols, rows } => {
                        let m = master_w.lock().unwrap();
                        let _ = m.0.resize(PtySize {
                            rows,
                            cols,
                            pixel_width: 0,
                            pixel_height: 0,
                        });
                    }
                    Msg::Close => break,
                }
            }
        });

        let sessions = self.sessions.clone();
        let tid = term_id.clone();
        // 읽기 스레드 — 출력을 프론트엔드로 스트리밍
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            let reason = loop {
                match reader.read(&mut buf) {
                    Ok(0) => break "closed".to_string(),
                    Err(e) => break e.to_string(),
                    Ok(n) => {
                        let data = String::from_utf8_lossy(&buf[..n]).to_string();
                        let _ = app.emit(
                            "local-term-output",
                            LocalTermOutputEvent {
                                term_id: tid.clone(),
                                data,
                            },
                        );
                    }
                }
            };
            sessions.lock().unwrap().remove(&tid);
            let _ = app.emit(
                "local-term-closed",
                LocalTermClosedEvent {
                    term_id: tid,
                    reason,
                },
            );
        });

        Ok(())
    }

    pub fn write(&self, term_id: &str, data: Vec<u8>) -> Result<(), String> {
        let map = self.sessions.lock().unwrap();
        let s = map
            .get(term_id)
            .ok_or_else(|| "로컬 터미널 세션 없음".to_string())?;
        s.tx.send(Msg::Data(data)).map_err(|e| e.to_string())
    }

    pub fn resize(&self, term_id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let map = self.sessions.lock().unwrap();
        let s = map
            .get(term_id)
            .ok_or_else(|| "로컬 터미널 세션 없음".to_string())?;
        s.tx.send(Msg::Resize { cols, rows }).map_err(|e| e.to_string())
    }

    pub fn close(&self, term_id: &str) {
        let mut map = self.sessions.lock().unwrap();
        if let Some(s) = map.remove(term_id) {
            let _ = s.tx.send(Msg::Close);
        }
    }
}
