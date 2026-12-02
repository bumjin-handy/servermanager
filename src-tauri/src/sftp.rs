use crate::fs_plan::{build_plan, map_path, removal_order, PlanEntry, RelEntry};
use crate::local_fs::{self, MAX_WALK_DEPTH};
use std::path::Path;
use crate::models::{RemoteFileEntry, Server, TransferProgressEvent};
use crate::ssh::{connect_authenticated, ClientHandler};
use anyhow::{bail, Context, Result};
use russh::client::Handle;
use russh_sftp::client::SftpSession;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::sync::Mutex;

struct SftpConn {
    _handle: Handle<ClientHandler>,
    sftp: SftpSession,
}

/// Per-transfer cancel flags keyed by the frontend-provided transfer id.
#[derive(Default)]
pub struct CancelRegistry {
    flags: std::sync::Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl CancelRegistry {
    pub fn register(&self, id: &str) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut map) = self.flags.lock() {
            map.insert(id.to_string(), Arc::clone(&flag));
        }
        flag
    }

    /// Returns false when no transfer with this id is running.
    pub fn cancel(&self, id: &str) -> bool {
        match self.flags.lock() {
            Ok(map) => match map.get(id) {
                Some(flag) => {
                    flag.store(true, Ordering::SeqCst);
                    true
                }
                None => false,
            },
            Err(_) => false,
        }
    }

    pub fn finish(&self, id: &str) {
        if let Ok(mut map) = self.flags.lock() {
            map.remove(id);
        }
    }
}

const CANCELLED_MSG: &str = "전송이 취소되었습니다";

/// Progress offset for one file inside a folder transfer. `total` is the whole folder's
/// byte count; `None` means the file is transferred alone and reports its own size.
#[derive(Clone, Copy)]
struct Span {
    base: u64,
    total: Option<u64>,
}
impl Span {
    fn single() -> Self {
        Self { base: 0, total: None }
    }
}

pub struct SftpManager {
    connections: Mutex<HashMap<String, Arc<SftpConn>>>,
    transfers: CancelRegistry,
}

impl SftpManager {
    pub fn new() -> Self {
        Self {
            connections: Mutex::new(HashMap::new()),
            transfers: CancelRegistry::default(),
        }
    }

    pub fn cancel_transfer(&self, transfer_id: &str) -> bool {
        self.transfers.cancel(transfer_id)
    }

    pub async fn open(&self, server_id: String, server: Server, secret: String) -> Result<()> {
        self.close(&server_id).await;
        let handle = connect_authenticated(&server, &secret).await?;
        let channel = handle
            .channel_open_session()
            .await
            .context("SFTP 채널 열기 실패")?;
        channel
            .request_subsystem(true, "sftp")
            .await
            .context("SFTP 서브시스템 요청 실패")?;
        let sftp = SftpSession::new(channel.into_stream())
            .await
            .context("SFTP 세션 생성 실패")?;
        let mut map = self.connections.lock().await;
        map.insert(
            server_id,
            Arc::new(SftpConn {
                _handle: handle,
                sftp,
            }),
        );
        Ok(())
    }

    /// Clones the session out of the map so the map lock is not held during I/O.
    async fn conn(&self, server_id: &str) -> Result<Arc<SftpConn>> {
        let map = self.connections.lock().await;
        match map.get(server_id) {
            Some(conn) => Ok(Arc::clone(conn)),
            None => bail!("SFTP 연결이 없습니다. 먼저 연결하세요"),
        }
    }

    pub async fn close(&self, server_id: &str) {
        let mut map = self.connections.lock().await;
        map.remove(server_id);
    }

    pub async fn home_dir(&self, server_id: &str) -> Result<String> {
        let conn = self.conn(server_id).await?;
        // SFTP REALPATH(".") resolves to the session start directory (usually $HOME).
        let home = match conn.sftp.canonicalize(".").await {
            Ok(path) => path,
            Err(_) => conn
                .sftp
                .canonicalize("")
                .await
                .context("홈 디렉터리 조회 실패")?,
        };
        let home = home.trim().trim_end_matches('/').to_string();
        if home.is_empty() {
            Ok("/".to_string())
        } else {
            Ok(home)
        }
    }

    pub async fn list(&self, server_id: &str, path: &str) -> Result<Vec<RemoteFileEntry>> {
        let conn = self.conn(server_id).await?;
        let remote_path = if path.is_empty() { "/" } else { path };
        let mut entries = Vec::new();
        let dir = conn
            .sftp
            .read_dir(remote_path)
            .await
            .with_context(|| format!("디렉터리 읽기 실패: {remote_path}"))?;
        for entry in dir {
            let name = entry.file_name();
            let meta = entry.metadata();
            let is_dir = meta.file_type().is_dir();
            let size = meta.size.unwrap_or(0);
            let full = entry.path();
            entries.push(RemoteFileEntry {
                name,
                path: full,
                is_dir,
                size,
                modified: meta.mtime.map(u64::from),
            });
        }
        entries.sort_by(|a, b| match (a.is_dir, b.is_dir) {
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
        });
        Ok(entries)
    }

    pub async fn download(
        &self,
        app: AppHandle,
        server_id: &str,
        remote_path: &str,
        local_path: &str,
        transfer_id: &str,
    ) -> Result<()> {
        let cancel = self.transfers.register(transfer_id);
        let result = self
            .download_inner(
                app,
                server_id,
                remote_path,
                local_path,
                transfer_id,
                &cancel,
                Span::single(),
            )
            .await
            .map(|_| ());
        self.transfers.finish(transfer_id);
        if result.is_err() && cancel.load(Ordering::SeqCst) {
            let _ = tokio::fs::remove_file(local_path).await;
            bail!(CANCELLED_MSG);
        }
        result
    }

    async fn download_inner(
        &self,
        app: AppHandle,
        server_id: &str,
        remote_path: &str,
        local_path: &str,
        transfer_id: &str,
        cancel: &AtomicBool,
        span: Span,
    ) -> Result<u64> {
        let conn = self.conn(server_id).await?;
        let mut remote = conn
            .sftp
            .open(remote_path)
            .await
            .with_context(|| format!("원격 파일 열기 실패: {remote_path}"))?;
        let meta = conn.sftp.metadata(remote_path).await.ok();
        let total = span.total.unwrap_or_else(|| meta.and_then(|m| m.size).unwrap_or(0));
        let mut local = tokio::fs::File::create(local_path)
            .await
            .with_context(|| format!("로컬 파일 생성 실패: {local_path}"))?;
        let mut buf = vec![0u8; 64 * 1024];
        let mut bytes: u64 = 0;
        loop {
            if cancel.load(Ordering::SeqCst) {
                bail!(CANCELLED_MSG);
            }
            let n = remote.read(&mut buf).await.context("원격 읽기 실패")?;
            if n == 0 {
                break;
            }
            local.write_all(&buf[..n]).await.context("로컬 쓰기 실패")?;
            bytes += n as u64;
            let _ = app.emit(
                "transfer-progress",
                TransferProgressEvent {
                    transfer_id: transfer_id.to_string(),
                    bytes: span.base + bytes,
                    total,
                },
            );
        }
        local.flush().await.ok();
        Ok(bytes)
    }

    pub async fn upload(
        &self,
        app: AppHandle,
        server_id: &str,
        local_path: &str,
        remote_path: &str,
        transfer_id: &str,
    ) -> Result<()> {
        let cancel = self.transfers.register(transfer_id);
        let result = self
            .upload_inner(
                app,
                server_id,
                local_path,
                remote_path,
                transfer_id,
                &cancel,
                Span::single(),
            )
            .await
            .map(|_| ());
        self.transfers.finish(transfer_id);
        if result.is_err() && cancel.load(Ordering::SeqCst) {
            if let Ok(conn) = self.conn(server_id).await {
                let _ = conn.sftp.remove_file(remote_path).await;
            }
            bail!(CANCELLED_MSG);
        }
        result
    }

    async fn upload_inner(
        &self,
        app: AppHandle,
        server_id: &str,
        local_path: &str,
        remote_path: &str,
        transfer_id: &str,
        cancel: &AtomicBool,
        span: Span,
    ) -> Result<u64> {
        let conn = self.conn(server_id).await?;
        let mut local = tokio::fs::File::open(local_path)
            .await
            .with_context(|| format!("로컬 파일 열기 실패: {local_path}"))?;
        let total = match span.total {
            Some(t) => t,
            None => local.metadata().await.map(|m| m.len()).unwrap_or(0),
        };
        let mut remote = conn
            .sftp
            .create(remote_path)
            .await
            .with_context(|| format!("원격 파일 생성 실패: {remote_path}"))?;
        let mut buf = vec![0u8; 64 * 1024];
        let mut bytes: u64 = 0;
        loop {
            if cancel.load(Ordering::SeqCst) {
                bail!(CANCELLED_MSG);
            }
            let n = local.read(&mut buf).await.context("로컬 읽기 실패")?;
            if n == 0 {
                break;
            }
            remote
                .write_all(&buf[..n])
                .await
                .context("원격 쓰기 실패")?;
            bytes += n as u64;
            let _ = app.emit(
                "transfer-progress",
                TransferProgressEvent {
                    transfer_id: transfer_id.to_string(),
                    bytes: span.base + bytes,
                    total,
                },
            );
        }
        remote.flush().await.ok();
        Ok(bytes)
    }

    /// Walks a remote folder for download. Symlinks are skipped so link cycles cannot loop.
    async fn walk_remote(conn: &SftpConn, root: &str) -> Result<Vec<RelEntry>> {
        let mut out = Vec::new();
        let mut stack = vec![(root.to_string(), String::new(), 0usize)];
        while let Some((dir, prefix, depth)) = stack.pop() {
            if depth >= MAX_WALK_DEPTH {
                bail!("폴더가 너무 깊습니다({MAX_WALK_DEPTH}단계 초과): {dir}");
            }
            let items = conn
                .sftp
                .read_dir(dir.as_str())
                .await
                .with_context(|| format!("디렉터리 읽기 실패: {dir}"))?;
            for item in items {
                let meta = item.metadata();
                let kind = meta.file_type();
                if kind.is_symlink() {
                    continue;
                }
                let name = item.file_name();
                let rel = if prefix.is_empty() {
                    name
                } else {
                    format!("{prefix}/{name}")
                };
                if kind.is_dir() {
                    stack.push((item.path(), rel.clone(), depth + 1));
                    out.push(RelEntry { rel, is_dir: true, size: 0 });
                } else {
                    out.push(RelEntry {
                        rel,
                        is_dir: false,
                        size: meta.size.unwrap_or(0),
                    });
                }
            }
        }
        Ok(out)
    }

    /// Uploads a local folder to `remote_root` (created if missing). Existing files are overwritten.
    pub async fn upload_dir(
        &self,
        app: AppHandle,
        server_id: &str,
        local_root: &str,
        remote_root: &str,
        transfer_id: &str,
    ) -> Result<()> {
        let cancel = self.transfers.register(transfer_id);
        let mut current: Option<String> = None;
        let result = self
            .upload_dir_inner(app, server_id, local_root, remote_root, transfer_id, &cancel, &mut current)
            .await;
        self.transfers.finish(transfer_id);
        if result.is_err() && cancel.load(Ordering::SeqCst) {
            if let (Some(path), Ok(conn)) = (current, self.conn(server_id).await) {
                let _ = conn.sftp.remove_file(path).await;
            }
            bail!(CANCELLED_MSG);
        }
        result
    }

    #[allow(clippy::too_many_arguments)]
    async fn upload_dir_inner(
        &self,
        app: AppHandle,
        server_id: &str,
        local_root: &str,
        remote_root: &str,
        transfer_id: &str,
        cancel: &AtomicBool,
        current: &mut Option<String>,
    ) -> Result<()> {
        let conn = self.conn(server_id).await?;
        let walked = local_fs::walk(Path::new(local_root))?;
        let plan = build_plan(&walked);
        for dir in &plan.dirs {
            if cancel.load(Ordering::SeqCst) {
                bail!(CANCELLED_MSG);
            }
            let path = map_path(remote_root, dir, '/');
            if conn.sftp.try_exists(path.as_str()).await.unwrap_or(false) {
                continue;
            }
            conn.sftp
                .create_dir(path.as_str())
                .await
                .with_context(|| format!("폴더 생성 실패: {path}"))?;
        }
        let mut done = 0u64;
        for file in &plan.files {
            let local = map_path(local_root, &file.rel, std::path::MAIN_SEPARATOR);
            let remote = map_path(remote_root, &file.rel, '/');
            *current = Some(remote.clone());
            let span = Span { base: done, total: Some(plan.total_bytes) };
            done += self
                .upload_inner(app.clone(), server_id, &local, &remote, transfer_id, cancel, span)
                .await?;
            *current = None;
        }
        Ok(())
    }

    /// Downloads a remote folder to `local_root` (created if missing). Existing files are overwritten.
    pub async fn download_dir(
        &self,
        app: AppHandle,
        server_id: &str,
        remote_root: &str,
        local_root: &str,
        transfer_id: &str,
    ) -> Result<()> {
        let cancel = self.transfers.register(transfer_id);
        let mut current: Option<String> = None;
        let result = self
            .download_dir_inner(app, server_id, remote_root, local_root, transfer_id, &cancel, &mut current)
            .await;
        self.transfers.finish(transfer_id);
        if result.is_err() && cancel.load(Ordering::SeqCst) {
            if let Some(path) = current {
                let _ = tokio::fs::remove_file(path).await;
            }
            bail!(CANCELLED_MSG);
        }
        result
    }

    #[allow(clippy::too_many_arguments)]
    async fn download_dir_inner(
        &self,
        app: AppHandle,
        server_id: &str,
        remote_root: &str,
        local_root: &str,
        transfer_id: &str,
        cancel: &AtomicBool,
        current: &mut Option<String>,
    ) -> Result<()> {
        let conn = self.conn(server_id).await?;
        let walked = Self::walk_remote(&conn, remote_root).await?;
        let plan = build_plan(&walked);
        for dir in &plan.dirs {
            if cancel.load(Ordering::SeqCst) {
                bail!(CANCELLED_MSG);
            }
            let path = map_path(local_root, dir, std::path::MAIN_SEPARATOR);
            tokio::fs::create_dir_all(&path)
                .await
                .with_context(|| format!("로컬 폴더 생성 실패: {path}"))?;
        }
        let mut done = 0u64;
        for file in &plan.files {
            let remote = map_path(remote_root, &file.rel, '/');
            let local = map_path(local_root, &file.rel, std::path::MAIN_SEPARATOR);
            *current = Some(local.clone());
            let span = Span { base: done, total: Some(plan.total_bytes) };
            done += self
                .download_inner(app.clone(), server_id, &remote, &local, transfer_id, cancel, span)
                .await?;
            *current = None;
        }
        Ok(())
    }

    pub async fn mkdir(&self, server_id: &str, path: &str) -> Result<()> {
        let conn = self.conn(server_id).await?;
        conn.sftp
            .create_dir(path)
            .await
            .with_context(|| format!("폴더 생성 실패: {path}"))
    }

    pub async fn rename(&self, server_id: &str, from: &str, to: &str) -> Result<()> {
        let conn = self.conn(server_id).await?;
        if conn.sftp.try_exists(to).await.unwrap_or(false) {
            bail!("같은 이름이 이미 있습니다: {to}");
        }
        conn.sftp
            .rename(from, to)
            .await
            .with_context(|| format!("이름 변경 실패: {from}"))
    }

    /// Lists every descendant of `root` (not including `root`). Symlinks are not followed.
    async fn descendants(conn: &SftpConn, root: &str) -> Result<Vec<PlanEntry>> {
        let mut out = Vec::new();
        let mut stack = vec![root.to_string()];
        while let Some(dir) = stack.pop() {
            let items = conn
                .sftp
                .read_dir(dir.as_str())
                .await
                .with_context(|| format!("디렉터리 읽기 실패: {dir}"))?;
            for item in items {
                let is_dir = item.metadata().file_type().is_dir();
                let path = item.path();
                if is_dir {
                    stack.push(path.clone());
                }
                out.push(PlanEntry { path, is_dir });
            }
        }
        Ok(out)
    }

    /// Number of entries (files and folders) below `path`; 0 for a file.
    pub async fn count(&self, server_id: &str, path: &str) -> Result<u64> {
        let conn = self.conn(server_id).await?;
        let meta = conn
            .sftp
            .symlink_metadata(path)
            .await
            .with_context(|| format!("메타데이터 읽기 실패: {path}"))?;
        if !meta.file_type().is_dir() {
            return Ok(0);
        }
        Ok(Self::descendants(&conn, path).await?.len() as u64)
    }

    pub async fn remove(&self, server_id: &str, path: &str, recursive: bool) -> Result<()> {
        let conn = self.conn(server_id).await?;
        let meta = conn
            .sftp
            .symlink_metadata(path)
            .await
            .with_context(|| format!("메타데이터 읽기 실패: {path}"))?;
        if !meta.file_type().is_dir() {
            return conn
                .sftp
                .remove_file(path)
                .await
                .with_context(|| format!("파일 삭제 실패: {path}"));
        }
        if recursive {
            let tree = Self::descendants(&conn, path).await?;
            for entry in removal_order(&tree) {
                let result = if entry.is_dir {
                    conn.sftp.remove_dir(entry.path.as_str()).await
                } else {
                    conn.sftp.remove_file(entry.path.as_str()).await
                };
                result.with_context(|| format!("삭제 실패: {}", entry.path))?;
            }
        }
        conn.sftp
            .remove_dir(path)
            .await
            .with_context(|| format!("폴더 삭제 실패(비어 있지 않을 수 있습니다): {path}"))
    }

    /// Read remote file as text (lossy UTF-8). Caps at `max_bytes`.
    pub async fn read_text(
        &self,
        server_id: &str,
        remote_path: &str,
        max_bytes: u64,
    ) -> Result<(String, u64, bool)> {
        let conn = self.conn(server_id).await?;
        let meta = conn
            .sftp
            .metadata(remote_path)
            .await
            .with_context(|| format!("메타데이터 읽기 실패: {remote_path}"))?;
        if meta.file_type().is_dir() {
            bail!("디렉터리는 텍스트로 열 수 없습니다");
        }
        let size = meta.size.unwrap_or(0);
        let mut remote = conn
            .sftp
            .open(remote_path)
            .await
            .with_context(|| format!("원격 파일 열기 실패: {remote_path}"))?;
        let limit = max_bytes.min(if size > 0 { size } else { max_bytes }) as usize;
        let mut buf = vec![0u8; 64 * 1024];
        let mut data: Vec<u8> = Vec::new();
        let mut truncated = false;
        loop {
            if data.len() >= limit {
                truncated = size as usize > data.len() || size == 0;
                break;
            }
            let want = (limit - data.len()).min(buf.len());
            let n = remote
                .read(&mut buf[..want])
                .await
                .context("원격 읽기 실패")?;
            if n == 0 {
                break;
            }
            data.extend_from_slice(&buf[..n]);
        }
        if size > data.len() as u64 {
            truncated = true;
        }
        let content = String::from_utf8_lossy(&data).into_owned();
        Ok((content, size, truncated))
    }

    /// Read the last `max_bytes` of a remote file as text (lossy UTF-8).
    /// Returns (content, file size, started_mid_file). A cut-off first line is dropped.
    pub async fn read_tail(
        &self,
        server_id: &str,
        remote_path: &str,
        max_bytes: u64,
    ) -> Result<(String, u64, bool)> {
        let conn = self.conn(server_id).await?;
        let meta = conn
            .sftp
            .metadata(remote_path)
            .await
            .with_context(|| format!("메타데이터 읽기 실패: {remote_path}"))?;
        if meta.file_type().is_dir() {
            bail!("디렉터리는 읽을 수 없습니다");
        }
        let size = meta.size.unwrap_or(0);
        let start = tail_start(size, max_bytes);
        let mut remote = conn
            .sftp
            .open(remote_path)
            .await
            .with_context(|| format!("원격 파일 열기 실패: {remote_path}"))?;
        if start > 0 {
            remote
                .seek(std::io::SeekFrom::Start(start))
                .await
                .context("원격 위치 이동 실패")?;
        }
        let mut data: Vec<u8> = Vec::new();
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            let n = remote.read(&mut buf).await.context("원격 읽기 실패")?;
            if n == 0 {
                break;
            }
            data.extend_from_slice(&buf[..n]);
        }
        let started_mid = start > 0;
        let content =
            String::from_utf8_lossy(drop_partial_first_line(&data, started_mid)).into_owned();
        Ok((content, size, started_mid))
    }

    /// Create/truncate remote file and write UTF-8 text.
    pub async fn write_text(
        &self,
        server_id: &str,
        remote_path: &str,
        content: &str,
    ) -> Result<()> {
        let conn = self.conn(server_id).await?;
        let mut remote = conn
            .sftp
            .create(remote_path)
            .await
            .with_context(|| format!("원격 파일 생성/열기 실패: {remote_path}"))?;
        remote
            .write_all(content.as_bytes())
            .await
            .context("원격 쓰기 실패")?;
        remote.flush().await.ok();
        Ok(())
    }
}

/// Byte offset where a tail read of `max_bytes` starts for a file of `size` bytes.
pub fn tail_start(size: u64, max_bytes: u64) -> u64 {
    size.saturating_sub(max_bytes)
}

/// When a tail read began mid-file, its first line is probably cut off: drop it.
/// A chunk with no newline is kept whole, since there is nothing complete to fall back to.
pub fn drop_partial_first_line(data: &[u8], started_mid_file: bool) -> &[u8] {
    if !started_mid_file {
        return data;
    }
    match data.iter().position(|b| *b == b'\n') {
        Some(idx) => &data[idx + 1..],
        None => data,
    }
}

/// Parent of a remote POSIX path. Backslashes are treated as separators; the root's parent is the root.
pub fn parent_path(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    let trimmed = normalized.trim_end_matches('/');
    match trimmed.rfind('/') {
        None | Some(0) => "/".to_string(),
        Some(idx) => trimmed[..idx].to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::{drop_partial_first_line, parent_path, tail_start, CancelRegistry};
    use std::sync::atomic::Ordering;

    #[test]
    fn tail_start_is_zero_for_small_files() {
        assert_eq!(tail_start(100, 2048), 0);
        assert_eq!(tail_start(2048, 2048), 0);
    }

    #[test]
    fn tail_start_offsets_from_end_for_large_files() {
        assert_eq!(tail_start(10_000_000, 2_097_152), 7_902_848);
    }

    #[test]
    fn partial_first_line_dropped_only_when_started_mid_file() {
        assert_eq!(drop_partial_first_line(b"cut\nfull\nlast\n", true), b"full\nlast\n");
        assert_eq!(drop_partial_first_line(b"first\nsecond\n", false), b"first\nsecond\n");
    }

    #[test]
    fn partial_first_line_kept_when_no_newline() {
        assert_eq!(drop_partial_first_line(b"one long line", true), b"one long line");
    }

    #[test]
    fn cancel_sets_flag_only_for_registered_transfer() {
        let reg = CancelRegistry::default();
        let a = reg.register("a");
        let b = reg.register("b");
        assert!(reg.cancel("a"));
        assert!(a.load(Ordering::SeqCst));
        assert!(!b.load(Ordering::SeqCst));
    }

    #[test]
    fn cancel_unknown_or_finished_transfer_is_noop() {
        let reg = CancelRegistry::default();
        assert!(!reg.cancel("nope"));
        let flag = reg.register("x");
        reg.finish("x");
        assert!(!reg.cancel("x"));
        assert!(!flag.load(Ordering::SeqCst));
    }

    #[test]
    fn parent_of_nested_path() {
        assert_eq!(parent_path("/home/user/logs"), "/home/user");
        assert_eq!(parent_path("/home/user"), "/home");
    }

    #[test]
    fn parent_walks_up_to_root_and_stops() {
        assert_eq!(parent_path("/home"), "/");
        assert_eq!(parent_path("/"), "/");
        assert_eq!(parent_path(""), "/");
    }

    #[test]
    fn parent_ignores_trailing_slash_and_backslash() {
        assert_eq!(parent_path("/home/user/"), "/home");
        assert_eq!(parent_path("/home\\user"), "/home");
        assert_eq!(parent_path("//"), "/");
    }
}
