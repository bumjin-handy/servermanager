mod ai;
mod claude_cli;
mod credential_vault;
mod fs_plan;
mod local_fs;
mod local_terminal;
mod models;
mod sftp;
mod ssh;
mod store;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

use models::{
    AiProvider, AuthType, Favorite, FavoriteType, LinkedProgram, RemoteFileEntry,
    RemoteTextContent, Server,
};
use sftp::SftpManager;
use ssh::SshManager;
use store::Store;
use credential_vault::CredentialVault;
use local_terminal::LocalTermManager;

/// Returned when password/key is not yet in process memory for this server.
pub const SECRET_REQUIRED: &str = "SECRET_REQUIRED";

struct AppState {
    store: Mutex<Store>,
    ssh: SshManager,
    sftp: SftpManager,
    /// Per-server secrets kept only in RAM for this app process.
    session_secrets: Mutex<HashMap<String, String>>,
    /// AES-encrypted credential vault on disk (DPAPI-protected key).
    vault: Mutex<CredentialVault>,
    /// AI API keys per provider id, kept only in RAM for this app process.
    ai_api_keys: Mutex<HashMap<String, String>>,
    /// Cancel flags for running AI chat requests, keyed by request id.
    ai_cancels: sftp::CancelRegistry,
    /// 로컬 PTY 터미널 세션 관리자.
    local_terms: LocalTermManager,
}

fn err_string(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn app_data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|e| format!("앱 데이터 경로 오류: {e}"))
}

/// 로컬 claude CLI로 콘텐츠(화면/로그)를 분석한다.
/// 결과는 ai-chat-chunk / ai-chat-done / ai-chat-error 이벤트로 스트리밍된다.
#[tauri::command]
async fn claude_cli_send(
    app: AppHandle,
    state: State<'_, AppState>,
    request_id: String,
    prompt: String,
    content: String,
    work_dir: Option<String>,
) -> Result<(), String> {
    let cancel = state.ai_cancels.register(&request_id);
    let result = claude_cli::send(app, request_id.clone(), prompt, content, work_dir, cancel).await;
    state.ai_cancels.finish(&request_id);
    result
}

/// TCP 연결 가능 여부를 3초 타임아웃으로 확인합니다.
#[tauri::command]
async fn tcp_check(host: String, port: u16) -> Result<bool, String> {
    use std::net::ToSocketAddrs;
    use std::time::Duration;
    use tokio::net::TcpStream;
    use tokio::time::timeout;

    let addr_str = format!("{}:{}", host, port);
    let addrs = addr_str
        .to_socket_addrs()
        .map_err(|e| e.to_string())?
        .collect::<Vec<_>>();
    for addr in addrs {
        if timeout(Duration::from_secs(3), TcpStream::connect(addr))
            .await
            .is_ok_and(|r| r.is_ok())
        {
            return Ok(true);
        }
    }
    Ok(false)
}

// ─── 로컬 터미널 커맨드 ──────────────────────────────────────────────────────

#[tauri::command]
fn local_term_open(
    app: AppHandle,
    state: State<'_, AppState>,
    term_id: String,
    shell: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    state.local_terms.open(app, term_id, shell, cols, rows)
}

#[tauri::command]
fn local_term_write(
    state: State<'_, AppState>,
    term_id: String,
    data: Vec<u8>,
) -> Result<(), String> {
    state.local_terms.write(&term_id, data)
}

#[tauri::command]
fn local_term_resize(
    state: State<'_, AppState>,
    term_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    state.local_terms.resize(&term_id, cols, rows)
}

#[tauri::command]
fn local_term_close(state: State<'_, AppState>, term_id: String) -> Result<(), String> {
    state.local_terms.close(&term_id);
    Ok(())
}

// ────────────────────────────────────────────────────────────────────────────

#[tauri::command]
fn list_servers(state: State<'_, AppState>) -> Result<Vec<Server>, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    Ok(store.list_servers())
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpsertServerInput {
    id: Option<String>,
    name: String,
    host: String,
    port: u16,
    username: String,
    auth_type: AuthType,
    #[serde(default)]
    env_file_path: String,
    #[serde(default)]
    env_key: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct UpsertServerResult {
    server: Server,
}

#[tauri::command]
fn upsert_server(
    state: State<'_, AppState>,
    input: UpsertServerInput,
) -> Result<UpsertServerResult, String> {
    let id = input
        .id
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| Uuid::new_v4().to_string());

    let env_key = if input.env_key.trim().is_empty() {
        match input.auth_type {
            AuthType::Password => "SSH_PASSWORD".to_string(),
            AuthType::PrivateKey => "SSH_PRIVATE_KEY".to_string(),
        }
    } else {
        input.env_key.trim().to_string()
    };

    let mut store = state.store.lock().map_err(|e| e.to_string())?;
    let log_collect_paths = store
        .get_server(&id)
        .map(|s| s.log_collect_paths)
        .unwrap_or_default();

    let server = Server {
        id,
        name: input.name,
        host: input.host,
        port: input.port,
        username: input.username,
        auth_type: input.auth_type,
        // Default credentials are prompted on first connection and kept only in memory.
        env_file_path: input.env_file_path.trim().to_string(),
        env_key,
        log_collect_paths,
    };
    let server = store.upsert_server(server).map_err(err_string)?;
    Ok(UpsertServerResult { server })
}

#[tauri::command]
fn save_log_collect_paths(
    state: State<'_, AppState>,
    server_id: String,
    paths: Vec<String>,
) -> Result<Server, String> {
    let mut store = state.store.lock().map_err(|e| e.to_string())?;
    let mut server = store
        .get_server(&server_id)
        .ok_or_else(|| "서버를 찾을 수 없습니다".to_string())?;
    server.log_collect_paths = paths
        .into_iter()
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .collect();
    store.upsert_server(server).map_err(err_string)
}

#[tauri::command]
fn delete_server(state: State<'_, AppState>, id: String) -> Result<(), String> {
    if let Ok(mut map) = state.session_secrets.lock() {
        map.remove(&id);
    }
    if let Ok(mut vault) = state.vault.lock() {
        let _ = vault.delete(&id);
    }
    let mut store = state.store.lock().map_err(|e| e.to_string())?;
    store.delete_server(&id).map_err(err_string)
}

#[tauri::command]
fn set_session_secret(
    state: State<'_, AppState>,
    server_id: String,
    secret: String,
    remember: Option<bool>,
) -> Result<(), String> {
    let secret = secret.trim().to_string();
    if secret.is_empty() {
        return Err("암호(또는 개인키)가 비어 있습니다".into());
    }
    if remember.unwrap_or(false) {
        let mut vault = state.vault.lock().map_err(|e| e.to_string())?;
        vault.save(&server_id, &secret).map_err(err_string)?;
    }
    let mut map = state.session_secrets.lock().map_err(|e| e.to_string())?;
    map.insert(server_id, secret);
    Ok(())
}

#[tauri::command]
fn clear_session_secret(state: State<'_, AppState>, server_id: String) -> Result<(), String> {
    if let Ok(mut vault) = state.vault.lock() {
        let _ = vault.delete(&server_id);
    }
    let mut map = state.session_secrets.lock().map_err(|e| e.to_string())?;
    map.remove(&server_id);
    Ok(())
}

#[tauri::command]
fn has_session_secret(state: State<'_, AppState>, server_id: String) -> Result<bool, String> {
    let map = state.session_secrets.lock().map_err(|e| e.to_string())?;
    Ok(map.get(&server_id).map(|s| !s.is_empty()).unwrap_or(false))
}

#[tauri::command]
fn list_favorites(state: State<'_, AppState>, server_id: String) -> Result<Vec<Favorite>, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    Ok(store.list_favorites(&server_id))
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpsertFavoriteInput {
    id: Option<String>,
    server_id: String,
    #[serde(rename = "type")]
    favorite_type: FavoriteType,
    label: String,
    value: String,
    sort_order: i32,
}

#[tauri::command]
fn upsert_favorite(
    state: State<'_, AppState>,
    input: UpsertFavoriteInput,
) -> Result<Favorite, String> {
    let favorite = Favorite {
        id: input
            .id
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| Uuid::new_v4().to_string()),
        server_id: input.server_id,
        favorite_type: input.favorite_type,
        label: input.label,
        value: input.value,
        sort_order: input.sort_order,
    };
    let mut store = state.store.lock().map_err(|e| e.to_string())?;
    store.upsert_favorite(favorite).map_err(err_string)
}

#[tauri::command]
fn delete_favorite(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let mut store = state.store.lock().map_err(|e| e.to_string())?;
    store.delete_favorite(&id).map_err(err_string)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AppSettingsView {
    default_env_dir: String,
    resolved_default_env_dir: String,
    /// Base URL of the active AI provider.
    ai_base_url: String,
    /// Model of the active AI provider.
    ai_model: String,
}

#[tauri::command]
fn get_app_settings(state: State<'_, AppState>) -> Result<AppSettingsView, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    let resolved = store.resolve_default_env_dir();
    Ok(AppSettingsView {
        default_env_dir: store.get_default_env_dir(),
        resolved_default_env_dir: resolved.display().to_string(),
        ai_base_url: store.get_ai_base_url(),
        ai_model: store.get_ai_model(),
    })
}

/// Backward-compatible alias used by older frontend calls.
#[tauri::command]
fn get_infisical_config(state: State<'_, AppState>) -> Result<AppSettingsView, String> {
    get_app_settings(state)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveAppSettingsInput {
    default_env_dir: String,
}

#[tauri::command]
fn save_app_settings(
    state: State<'_, AppState>,
    input: SaveAppSettingsInput,
) -> Result<(), String> {
    let mut store = state.store.lock().map_err(|e| e.to_string())?;
    store
        .set_default_env_dir(input.default_env_dir)
        .map_err(err_string)?;
    Ok(())
}

#[tauri::command]
fn list_ai_providers(state: State<'_, AppState>) -> Result<Vec<AiProvider>, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    Ok(store.list_ai_providers())
}

#[tauri::command]
fn get_active_ai_provider_id(state: State<'_, AppState>) -> Result<String, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    Ok(store.active_ai_provider_id())
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpsertAiProviderInput {
    id: Option<String>,
    name: String,
    base_url: String,
    model: String,
}

#[tauri::command]
fn upsert_ai_provider(
    state: State<'_, AppState>,
    input: UpsertAiProviderInput,
) -> Result<AiProvider, String> {
    let provider = AiProvider {
        id: input
            .id
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| Uuid::new_v4().to_string()),
        name: input.name.trim().to_string(),
        base_url: input.base_url.trim().to_string(),
        model: input.model.trim().to_string(),
    };
    let mut store = state.store.lock().map_err(|e| e.to_string())?;
    store.upsert_ai_provider(provider).map_err(err_string)
}

#[tauri::command]
fn delete_ai_provider(state: State<'_, AppState>, id: String) -> Result<(), String> {
    {
        let mut store = state.store.lock().map_err(|e| e.to_string())?;
        store.delete_ai_provider(&id).map_err(err_string)?;
    }
    if let Ok(mut keys) = state.ai_api_keys.lock() {
        keys.remove(&id);
    }
    Ok(())
}

#[tauri::command]
fn set_active_ai_provider(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let mut store = state.store.lock().map_err(|e| e.to_string())?;
    store.set_active_ai_provider(&id).map_err(err_string)
}

/// Id of the provider the session API key belongs to (the active provider).
fn active_provider_key_id(state: &AppState) -> Result<String, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    Ok(store.resolve_active_provider().id)
}

#[tauri::command]
fn set_ai_api_key(state: State<'_, AppState>, key: String) -> Result<(), String> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return Err("API 키가 비어 있습니다".to_string());
    }
    let provider_id = active_provider_key_id(&state)?;
    state
        .ai_api_keys
        .lock()
        .map_err(|e| e.to_string())?
        .insert(provider_id, trimmed.to_string());
    Ok(())
}

#[tauri::command]
fn clear_ai_api_key(state: State<'_, AppState>) -> Result<(), String> {
    let provider_id = active_provider_key_id(&state)?;
    state
        .ai_api_keys
        .lock()
        .map_err(|e| e.to_string())?
        .remove(&provider_id);
    Ok(())
}

#[tauri::command]
fn has_ai_api_key(state: State<'_, AppState>) -> Result<bool, String> {
    let provider_id = active_provider_key_id(&state)?;
    Ok(state
        .ai_api_keys
        .lock()
        .map_err(|e| e.to_string())?
        .contains_key(&provider_id))
}

#[tauri::command]
async fn ai_chat_stream(
    app: AppHandle,
    state: State<'_, AppState>,
    request_id: String,
    messages: Vec<ai::ChatMessage>,
) -> Result<(), String> {
    let provider = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        store.resolve_active_provider()
    };
    let api_key = state
        .ai_api_keys
        .lock()
        .map_err(|e| e.to_string())?
        .get(&provider.id)
        .cloned()
        .ok_or_else(|| ai::AI_KEY_REQUIRED.to_string())?;

    let cancel = state.ai_cancels.register(&request_id);
    let result = ai::chat_stream(
        app,
        &api_key,
        &provider.base_url,
        &provider.model,
        &request_id,
        messages,
        cancel,
    )
    .await;
    state.ai_cancels.finish(&request_id);
    result
}

#[tauri::command]
fn ai_cancel(state: State<'_, AppState>, request_id: String) -> bool {
    state.ai_cancels.cancel(&request_id)
}

#[tauri::command]
fn suggest_env_path(
    state: State<'_, AppState>,
    server_name: String,
    host: Option<String>,
) -> Result<String, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    Ok(store
        .suggest_env_file_path_with_host(&server_name, host.as_deref().unwrap_or(""))
        .display()
        .to_string())
}

#[tauri::command]
fn test_env_file(path: String) -> Result<String, String> {
    let path = PathBuf::from(path.trim());
    if path.as_os_str().is_empty() {
        return Err(".env 경로가 비어 있습니다".into());
    }
    if !path.is_file() {
        return Err(format!(".env 파일이 없습니다: {}", path.display()));
    }
    Ok(format!(".env 확인됨: {}", path.display()))
}

async fn fetch_server_secret(state: &AppState, server: &Server) -> Result<String, String> {
    {
        let map = state.session_secrets.lock().map_err(|e| e.to_string())?;
        if let Some(secret) = map.get(&server.id).filter(|s| !s.is_empty()) {
            return Ok(secret.clone());
        }
    }
    // Fall back to the encrypted vault so the user is not prompted again.
    let vault = state.vault.lock().map_err(|e| e.to_string())?;
    match vault.load_secret(&server.id).map_err(err_string)? {
        Some(secret) if !secret.is_empty() => {
            drop(vault);
            let mut map = state.session_secrets.lock().map_err(|e| e.to_string())?;
            map.insert(server.id.clone(), secret.clone());
            Ok(secret)
        }
        _ => Err(SECRET_REQUIRED.into()),
    }
}

#[tauri::command]
async fn ssh_open(
    app: AppHandle,
    state: State<'_, AppState>,
    server_id: String,
    session_id: String,
    cols: u32,
    rows: u32,
) -> Result<(), String> {
    let server = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        store
            .get_server(&server_id)
            .ok_or_else(|| "서버를 찾을 수 없습니다".to_string())?
    };
    let secret = fetch_server_secret(&state, &server).await?;
    state
        .ssh
        .open_session(app, session_id, server, secret, cols.max(20), rows.max(5))
        .await
        .map_err(err_string)
}

#[tauri::command]
async fn ssh_exec_stream(
    app: AppHandle,
    state: State<'_, AppState>,
    server_id: String,
    stream_id: String,
    command: String,
) -> Result<(), String> {
    let server = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        store
            .get_server(&server_id)
            .ok_or_else(|| "서버를 찾을 수 없습니다".to_string())?
    };
    let secret = fetch_server_secret(&state, &server).await?;
    state
        .ssh
        .exec_stream(app, stream_id, server, secret, command)
        .await
        .map_err(err_string)
}

#[tauri::command]
async fn ssh_exec_stop(state: State<'_, AppState>, stream_id: String) -> Result<(), String> {
    state.ssh.exec_stop(&stream_id).await;
    Ok(())
}

#[tauri::command]
async fn ssh_write(
    state: State<'_, AppState>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    state
        .ssh
        .write(&session_id, data.into_bytes())
        .await
        .map_err(err_string)
}

#[tauri::command]
async fn ssh_resize(
    state: State<'_, AppState>,
    session_id: String,
    cols: u32,
    rows: u32,
) -> Result<(), String> {
    state
        .ssh
        .resize(&session_id, cols.max(20), rows.max(5))
        .await
        .map_err(err_string)
}

#[tauri::command]
async fn ssh_close(state: State<'_, AppState>, session_id: String) -> Result<(), String> {
    state.ssh.close(&session_id).await.map_err(err_string)?;
    state.ssh.remove(&session_id).await;
    Ok(())
}

#[tauri::command]
async fn sftp_open(state: State<'_, AppState>, server_id: String) -> Result<(), String> {
    let server = {
        let store = state.store.lock().map_err(|e| e.to_string())?;
        store
            .get_server(&server_id)
            .ok_or_else(|| "서버를 찾을 수 없습니다".to_string())?
    };
    let secret = fetch_server_secret(&state, &server).await?;
    state
        .sftp
        .open(server_id, server, secret)
        .await
        .map_err(err_string)
}

#[tauri::command]
async fn sftp_close(state: State<'_, AppState>, server_id: String) -> Result<(), String> {
    state.sftp.close(&server_id).await;
    Ok(())
}

#[tauri::command]
async fn sftp_home(state: State<'_, AppState>, server_id: String) -> Result<String, String> {
    state.sftp.home_dir(&server_id).await.map_err(err_string)
}

#[tauri::command]
async fn sftp_list(
    state: State<'_, AppState>,
    server_id: String,
    path: String,
) -> Result<Vec<RemoteFileEntry>, String> {
    state.sftp.list(&server_id, &path).await.map_err(err_string)
}

const SFTP_TEXT_MAX_BYTES: u64 = 2 * 1024 * 1024; // 2 MiB

#[tauri::command]
async fn sftp_read_text(
    state: State<'_, AppState>,
    server_id: String,
    path: String,
) -> Result<RemoteTextContent, String> {
    let (content, size, truncated) = state
        .sftp
        .read_text(&server_id, &path, SFTP_TEXT_MAX_BYTES)
        .await
        .map_err(err_string)?;
    Ok(RemoteTextContent {
        path,
        content,
        size,
        truncated,
    })
}

/// Last `max_bytes` of a remote file; `truncated` is true when the start was skipped.
#[tauri::command]
async fn sftp_read_tail(
    state: State<'_, AppState>,
    server_id: String,
    path: String,
    max_bytes: u64,
) -> Result<RemoteTextContent, String> {
    let max_bytes = max_bytes.clamp(1, SFTP_TEXT_MAX_BYTES);
    let (content, size, truncated) = state
        .sftp
        .read_tail(&server_id, &path, max_bytes)
        .await
        .map_err(err_string)?;
    Ok(RemoteTextContent {
        path,
        content,
        size,
        truncated,
    })
}

#[tauri::command]
async fn sftp_write_text(
    state: State<'_, AppState>,
    server_id: String,
    path: String,
    content: String,
) -> Result<(), String> {
    if content.len() as u64 > SFTP_TEXT_MAX_BYTES {
        return Err(format!(
            "내용이 너무 큽니다 (최대 {} bytes)",
            SFTP_TEXT_MAX_BYTES
        ));
    }
    state
        .sftp
        .write_text(&server_id, &path, &content)
        .await
        .map_err(err_string)
}

#[tauri::command]
async fn sftp_download(
    app: AppHandle,
    state: State<'_, AppState>,
    server_id: String,
    remote_path: String,
    local_path: String,
    transfer_id: String,
) -> Result<(), String> {
    state
        .sftp
        .download(app, &server_id, &remote_path, &local_path, &transfer_id)
        .await
        .map_err(err_string)
}

#[tauri::command]
async fn sftp_upload(
    app: AppHandle,
    state: State<'_, AppState>,
    server_id: String,
    local_path: String,
    remote_path: String,
    transfer_id: String,
) -> Result<(), String> {
    state
        .sftp
        .upload(app, &server_id, &local_path, &remote_path, &transfer_id)
        .await
        .map_err(err_string)
}

#[tauri::command]
async fn sftp_upload_dir(
    app: AppHandle,
    state: State<'_, AppState>,
    server_id: String,
    local_path: String,
    remote_path: String,
    transfer_id: String,
) -> Result<(), String> {
    state
        .sftp
        .upload_dir(app, &server_id, &local_path, &remote_path, &transfer_id)
        .await
        .map_err(err_string)
}

#[tauri::command]
async fn sftp_download_dir(
    app: AppHandle,
    state: State<'_, AppState>,
    server_id: String,
    remote_path: String,
    local_path: String,
    transfer_id: String,
) -> Result<(), String> {
    state
        .sftp
        .download_dir(app, &server_id, &remote_path, &local_path, &transfer_id)
        .await
        .map_err(err_string)
}

#[tauri::command]
fn sftp_cancel_transfer(state: State<'_, AppState>, transfer_id: String) -> bool {
    state.sftp.cancel_transfer(&transfer_id)
}

#[tauri::command]
fn parent_remote_path(path: String) -> String {
    sftp::parent_path(&path)
}

#[tauri::command]
fn local_home() -> Result<String, String> {
    local_fs::home_dir()
        .map(|p| p.to_string_lossy().to_string())
        .map_err(err_string)
}

#[tauri::command]
fn local_mkdir(path: String) -> Result<(), String> {
    local_fs::ensure_dir(std::path::Path::new(&path)).map_err(err_string)
}

#[tauri::command]
fn local_rename(from: String, to: String) -> Result<(), String> {
    local_fs::rename(std::path::Path::new(&from), std::path::Path::new(&to)).map_err(err_string)
}

#[tauri::command]
fn local_remove(path: String, recursive: bool) -> Result<(), String> {
    local_fs::remove(std::path::Path::new(&path), recursive).map_err(err_string)
}

#[tauri::command]
fn local_count(path: String) -> Result<u64, String> {
    local_fs::count(std::path::Path::new(&path)).map_err(err_string)
}

#[tauri::command]
async fn sftp_mkdir(
    state: State<'_, AppState>,
    server_id: String,
    path: String,
) -> Result<(), String> {
    state.sftp.mkdir(&server_id, &path).await.map_err(err_string)
}

#[tauri::command]
async fn sftp_rename(
    state: State<'_, AppState>,
    server_id: String,
    from: String,
    to: String,
) -> Result<(), String> {
    state
        .sftp
        .rename(&server_id, &from, &to)
        .await
        .map_err(err_string)
}

#[tauri::command]
async fn sftp_remove(
    state: State<'_, AppState>,
    server_id: String,
    path: String,
    recursive: bool,
) -> Result<(), String> {
    state
        .sftp
        .remove(&server_id, &path, recursive)
        .await
        .map_err(err_string)
}

#[tauri::command]
async fn sftp_count(
    state: State<'_, AppState>,
    server_id: String,
    path: String,
) -> Result<u64, String> {
    state.sftp.count(&server_id, &path).await.map_err(err_string)
}

#[tauri::command]
fn local_write_text(path: String, content: String) -> Result<(), String> {
    local_fs::write_text(std::path::Path::new(&path), &content).map_err(err_string)
}

#[tauri::command]
fn local_drives() -> Result<Vec<RemoteFileEntry>, String> {
    local_fs::list_drives().map_err(err_string)
}

#[tauri::command]
fn local_list(path: String) -> Result<Vec<RemoteFileEntry>, String> {
    local_fs::list_dir(std::path::Path::new(&path)).map_err(err_string)
}

#[tauri::command]
fn local_parent(path: String) -> String {
    local_fs::parent_path(&path)
}

#[tauri::command]
fn open_local_with_editor(path: String, editor: String) -> Result<(), String> {
    local_fs::open_with_editor(std::path::Path::new(&path), &editor).map_err(err_string)
}

#[tauri::command]
fn open_local_with_program(
    path: String,
    executable: String,
    args: Vec<String>,
) -> Result<(), String> {
    local_fs::open_with_program(
        std::path::Path::new(&path),
        std::path::Path::new(&executable),
        &args,
    )
    .map_err(err_string)
}

#[tauri::command]
fn list_linked_programs(state: State<'_, AppState>) -> Result<Vec<LinkedProgram>, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    Ok(store.list_linked_programs())
}

#[tauri::command]
fn save_linked_programs(
    state: State<'_, AppState>,
    programs: Vec<LinkedProgram>,
) -> Result<Vec<LinkedProgram>, String> {
    let mut store = state.store.lock().map_err(|e| e.to_string())?;
    store.save_linked_programs(programs).map_err(err_string)
}

#[tauri::command]
fn get_approval_ini_docs_path(state: State<'_, AppState>) -> Result<String, String> {
    let store = state.store.lock().map_err(|e| e.to_string())?;
    Ok(store.get_approval_ini_docs_path())
}

#[tauri::command]
fn set_approval_ini_docs_path(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let mut store = state.store.lock().map_err(|e| e.to_string())?;
    store
        .set_approval_ini_docs_path(path)
        .map_err(err_string)
}

#[tauri::command]
fn read_local_file_base64(path: String) -> Result<String, String> {
    use base64::Engine;
    let bytes = std::fs::read(&path).map_err(|e| format!("파일 읽기 실패: {path}: {e}"))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory_server(id: &str) -> Server {
        Server {
            id: id.to_string(),
            name: "test".to_string(),
            host: "127.0.0.1".to_string(),
            port: 22,
            username: "tester".to_string(),
            auth_type: AuthType::Password,
            env_file_path: String::new(),
            env_key: String::new(),
            log_collect_paths: Vec::new(),
        }
    }

    fn test_state() -> AppState {
        let dir = std::env::temp_dir().join(format!("servermanager-test-{}", Uuid::new_v4()));
        AppState {
            store: Mutex::new(Store::load(dir.clone()).expect("store")),
            ssh: SshManager::new(),
            sftp: SftpManager::new(),
            session_secrets: Mutex::new(HashMap::new()),
            vault: Mutex::new(CredentialVault::load(dir).expect("vault")),
            ai_api_keys: Mutex::new(HashMap::new()),
            ai_cancels: sftp::CancelRegistry::default(),
            local_terms: LocalTermManager::default(),
        }
    }

    #[tokio::test]
    async fn memory_credentials_require_secret_before_first_connection() {
        let state = test_state();
        let server = memory_server("server-1");

        let err = fetch_server_secret(&state, &server).await.unwrap_err();

        assert_eq!(err, SECRET_REQUIRED);
    }

    #[tokio::test]
    async fn memory_credentials_reuse_secret_for_same_process() {
        let state = test_state();
        let server = memory_server("server-1");
        state
            .session_secrets
            .lock()
            .unwrap()
            .insert(server.id.clone(), "pw".to_string());

        let secret = fetch_server_secret(&state, &server).await.unwrap();

        assert_eq!(secret, "pw");
    }
}
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = env_logger::try_init();

    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let dir = app_data_dir(&app.handle().clone()).unwrap_or_else(|_| {
                dirs::data_local_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join("servermanager")
            });
            let mut store = Store::load(dir.clone()).map_err(|e| e.to_string())?;
            store.migrate_ai_providers().map_err(|e| e.to_string())?;
            let vault = CredentialVault::load(dir).map_err(|e| e.to_string())?;
            app.manage(AppState {
                store: Mutex::new(store),
                ssh: SshManager::new(),
                sftp: SftpManager::new(),
                session_secrets: Mutex::new(HashMap::new()),
                vault: Mutex::new(vault),
                ai_api_keys: Mutex::new(HashMap::new()),
                ai_cancels: sftp::CancelRegistry::default(),
                local_terms: LocalTermManager::default(),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_servers,
            upsert_server,
            delete_server,
            set_session_secret,
            clear_session_secret,
            has_session_secret,
            save_log_collect_paths,
            list_favorites,
            upsert_favorite,
            delete_favorite,
            get_app_settings,
            get_infisical_config,
            save_app_settings,
            list_ai_providers,
            get_active_ai_provider_id,
            upsert_ai_provider,
            delete_ai_provider,
            set_active_ai_provider,
            set_ai_api_key,
            clear_ai_api_key,
            has_ai_api_key,
            ai_chat_stream,
            ai_cancel,
            suggest_env_path,
            test_env_file,
            ssh_open,
            ssh_write,
            ssh_resize,
            ssh_close,
            ssh_exec_stream,
            ssh_exec_stop,
            sftp_open,
            sftp_close,
            sftp_home,
            sftp_list,
            sftp_read_text,
            sftp_read_tail,
            sftp_write_text,
            sftp_download,
            sftp_upload,
            sftp_upload_dir,
            sftp_download_dir,
        sftp_cancel_transfer,
            parent_remote_path,
            local_home,
            local_mkdir,
        local_rename,
        local_remove,
        local_count,
        sftp_mkdir,
        sftp_rename,
        sftp_remove,
        sftp_count,
            local_write_text,
            local_drives,
            local_list,
            local_parent,
            open_local_with_editor,
            open_local_with_program,
            list_linked_programs,
            save_linked_programs,
            get_approval_ini_docs_path,
            set_approval_ini_docs_path,
            read_local_file_base64,
            tcp_check,
            claude_cli_send,
            local_term_open,
            local_term_write,
            local_term_resize,
            local_term_close,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
