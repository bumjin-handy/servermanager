use crate::models::{
    AuthType, LogStreamClosedEvent, LogStreamOutputEvent, Server, SshClosedEvent, SshOutputEvent,
};
use anyhow::{bail, Context, Result};
use russh::client::{self, Handle, Msg};
use russh::keys::{decode_secret_key, PrivateKeyWithHashAlg};
use russh::{Channel, ChannelMsg, Disconnect, Preferred, Sig};
use std::collections::HashMap;
use std::future::Future;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::sync::{mpsc, Mutex};

pub struct ClientHandler;

impl client::Handler for ClientHandler {
    type Error = russh::Error;

    fn check_server_key(
        &mut self,
        _server_public_key: &russh::keys::PublicKeyOrCertificate,
    ) -> impl Future<Output = Result<bool, Self::Error>> + Send {
        async { Ok(true) }
    }
}

struct LiveSession {
    write_tx: mpsc::UnboundedSender<Vec<u8>>,
    resize_tx: mpsc::UnboundedSender<(u32, u32)>,
    close_tx: mpsc::UnboundedSender<()>,
}

pub struct SshManager {
    sessions: Arc<Mutex<HashMap<String, LiveSession>>>,
    /// Running non-PTY exec streams (log viewer). Sending on the channel stops the stream.
    streams: Arc<Mutex<HashMap<String, mpsc::UnboundedSender<()>>>>,
}

impl SshManager {
    pub fn new() -> Self {
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
            streams: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Run `command` on an exec channel without a PTY, so no shell prompt,
    /// banner or input echo is mixed into the output. Output is emitted as
    /// `log-stream-output`; `log-stream-closed` is emitted once when it ends.
    pub async fn exec_stream(
        &self,
        app: AppHandle,
        stream_id: String,
        server: Server,
        secret: String,
        command: String,
    ) -> Result<()> {
        validate_exec_command(&command)?;
        let config = client::Config {
            preferred: Preferred::DEFAULT,
            ..Default::default()
        };
        let handle = connect_and_authenticate(Arc::new(config), &server, &secret).await?;
        let mut channel = handle
            .channel_open_session()
            .await
            .context("세션 채널 열기 실패")?;
        channel
            .exec(true, command.into_bytes())
            .await
            .context("명령 실행 실패")?;

        let (stop_tx, mut stop_rx) = mpsc::unbounded_channel::<()>();
        {
            let mut streams = self.streams.lock().await;
            if let Some(old) = streams.insert(stream_id.clone(), stop_tx) {
                let _ = old.send(());
            }
        }

        let streams = self.streams.clone();
        tokio::spawn(async move {
            let mut pending: Vec<u8> = Vec::new();
            let mut reason = "closed".to_string();
            loop {
                tokio::select! {
                    msg = channel.wait() => {
                        match msg {
                            Some(ChannelMsg::Data { ref data })
                            | Some(ChannelMsg::ExtendedData { ref data, .. }) => {
                                pending.extend_from_slice(data);
                                let text = take_valid_utf8(&mut pending);
                                if !text.is_empty() {
                                    let _ = app.emit(
                                        "log-stream-output",
                                        LogStreamOutputEvent {
                                            stream_id: stream_id.clone(),
                                            data: text,
                                        },
                                    );
                                }
                            }
                            Some(ChannelMsg::ExitStatus { exit_status }) => {
                                if exit_status != 0 {
                                    reason = format!("exit {exit_status}");
                                }
                            }
                            Some(ChannelMsg::Close) | None => break,
                            _ => {}
                        }
                    }
                    _ = stop_rx.recv() => {
                        reason = "stopped".to_string();
                        // Best effort: not every sshd honours signal requests;
                        // closing the channel and disconnecting ends `tail` anyway.
                        let _ = channel.signal(Sig::TERM).await;
                        let _ = channel.close().await;
                        break;
                    }
                }
            }
            // Dropping our receiver closes our sender, so only our own map entry
            // is removed (a newer stream with the same id keeps its entry).
            drop(stop_rx);
            {
                let mut map = streams.lock().await;
                if map.get(&stream_id).is_some_and(|tx| tx.is_closed()) {
                    map.remove(&stream_id);
                }
            }
            let _ = app.emit(
                "log-stream-closed",
                LogStreamClosedEvent {
                    stream_id: stream_id.clone(),
                    reason,
                },
            );
            let _ = handle.disconnect(Disconnect::ByApplication, "", "en").await;
        });
        Ok(())
    }

    pub async fn exec_stop(&self, stream_id: &str) {
        if let Some(tx) = self.streams.lock().await.remove(stream_id) {
            let _ = tx.send(());
        }
    }

    pub async fn open_session(
        &self,
        app: AppHandle,
        session_id: String,
        server: Server,
        secret: String,
        cols: u32,
        rows: u32,
    ) -> Result<()> {
        let config = client::Config {
            preferred: Preferred::DEFAULT,
            ..Default::default()
        };
        let handle = connect_and_authenticate(Arc::new(config), &server, &secret).await?;
        let mut channel = handle
            .channel_open_session()
            .await
            .context("세션 채널 열기 실패")?;

        channel
            .request_pty(false, "xterm-256color", cols, rows, 0, 0, &[])
            .await
            .context("PTY 요청 실패")?;
        channel.request_shell(true).await.context("셸 요청 실패")?;

        let (write_tx, mut write_rx) = mpsc::unbounded_channel::<Vec<u8>>();
        let (resize_tx, mut resize_rx) = mpsc::unbounded_channel::<(u32, u32)>();
        let (close_tx, mut close_rx) = mpsc::unbounded_channel::<()>();

        {
            let mut sessions = self.sessions.lock().await;
            sessions.insert(
                session_id.clone(),
                LiveSession {
                    write_tx,
                    resize_tx,
                    close_tx,
                },
            );
        }

        let sid = session_id.clone();
        let app_clone = app.clone();
        let sessions = self.sessions.clone();

        tokio::spawn(async move {
            let result = run_channel_loop(
                &app_clone,
                &sid,
                &mut channel,
                &mut write_rx,
                &mut resize_rx,
                &mut close_rx,
            )
            .await;

            {
                let mut map = sessions.lock().await;
                map.remove(&sid);
            }

            let reason = match result {
                Ok(()) => "closed".to_string(),
                Err(e) => e.to_string(),
            };
            let _ = app_clone.emit(
                "ssh-closed",
                SshClosedEvent {
                    session_id: sid.clone(),
                    reason,
                },
            );
            let _ = handle.disconnect(Disconnect::ByApplication, "", "en").await;
        });

        Ok(())
    }

    pub async fn write(&self, session_id: &str, data: Vec<u8>) -> Result<()> {
        let sessions = self.sessions.lock().await;
        let Some(session) = sessions.get(session_id) else {
            bail!("세션을 찾을 수 없습니다");
        };
        session
            .write_tx
            .send(data)
            .context("세션에 데이터 전송 실패")?;
        Ok(())
    }

    pub async fn resize(&self, session_id: &str, cols: u32, rows: u32) -> Result<()> {
        let sessions = self.sessions.lock().await;
        let Some(session) = sessions.get(session_id) else {
            bail!("세션을 찾을 수 없습니다");
        };
        session
            .resize_tx
            .send((cols, rows))
            .context("리사이즈 전송 실패")?;
        Ok(())
    }

    pub async fn close(&self, session_id: &str) -> Result<()> {
        let mut sessions = self.sessions.lock().await;
        if let Some(session) = sessions.remove(session_id) {
            let _ = session.close_tx.send(());
        }
        Ok(())
    }

    pub async fn remove(&self, session_id: &str) {
        let mut sessions = self.sessions.lock().await;
        sessions.remove(session_id);
    }
}

async fn run_channel_loop(
    app: &AppHandle,
    session_id: &str,
    channel: &mut Channel<Msg>,
    write_rx: &mut mpsc::UnboundedReceiver<Vec<u8>>,
    resize_rx: &mut mpsc::UnboundedReceiver<(u32, u32)>,
    close_rx: &mut mpsc::UnboundedReceiver<()>,
) -> Result<()> {
    loop {
        tokio::select! {
            msg = channel.wait() => {
                match msg {
                    Some(ChannelMsg::Data { ref data }) => {
                        let text = String::from_utf8_lossy(data).to_string();
                        let _ = app.emit(
                            "ssh-output",
                            SshOutputEvent {
                                session_id: session_id.to_string(),
                                data: text,
                            },
                        );
                    }
                    Some(ChannelMsg::ExtendedData { ref data, .. }) => {
                        let text = String::from_utf8_lossy(data).to_string();
                        let _ = app.emit(
                            "ssh-output",
                            SshOutputEvent {
                                session_id: session_id.to_string(),
                                data: text,
                            },
                        );
                    }
                    Some(ChannelMsg::ExitStatus { .. }) | None => {
                        break;
                    }
                    _ => {}
                }
            }
            data = write_rx.recv() => {
                match data {
                    Some(bytes) => {
                        channel.data(&bytes[..]).await.context("stdin 전송 실패")?;
                    }
                    None => break,
                }
            }
            size = resize_rx.recv() => {
                if let Some((cols, rows)) = size {
                    channel
                        .window_change(cols, rows, 0, 0)
                        .await
                        .context("window change 실패")?;
                }
            }
            _ = close_rx.recv() => {
                let _ = channel.close().await;
                break;
            }
        }
    }
    Ok(())
}

/// Reject commands that cannot be run on an exec channel.
fn validate_exec_command(command: &str) -> Result<()> {
    if command.trim().is_empty() {
        bail!("실행할 명령이 비어 있습니다");
    }
    if command.contains('\0') {
        bail!("명령에 NUL 문자를 포함할 수 없습니다");
    }
    Ok(())
}

/// Remove and return the longest decodable UTF-8 prefix of `buf`. An incomplete
/// multi-byte sequence at the end stays in `buf` for the next chunk; bytes that
/// can never be valid are replaced with U+FFFD.
fn take_valid_utf8(buf: &mut Vec<u8>) -> String {
    let mut out = String::new();
    loop {
        match std::str::from_utf8(buf) {
            Ok(s) => {
                out.push_str(s);
                buf.clear();
                return out;
            }
            Err(e) => {
                let valid = e.valid_up_to();
                // Safe: the prefix up to `valid` is valid UTF-8.
                out.push_str(std::str::from_utf8(&buf[..valid]).unwrap_or_default());
                match e.error_len() {
                    Some(n) => {
                        out.push(char::REPLACEMENT_CHARACTER);
                        buf.drain(..valid + n);
                    }
                    None => {
                        buf.drain(..valid);
                        return out;
                    }
                }
            }
        }
    }
}

/// Credential material chosen from the server's auth type.
enum AuthMethod {
    Password(String),
    PublicKey(russh::keys::PrivateKey),
}

/// Pick the authentication method for a server and parse the key when needed.
fn select_auth_method(auth_type: &AuthType, secret: &str) -> Result<AuthMethod> {
    match auth_type {
        AuthType::Password => Ok(AuthMethod::Password(secret.to_string())),
        AuthType::PrivateKey => {
            let key = decode_secret_key(secret, None).context("개인키 파싱 실패")?;
            Ok(AuthMethod::PublicKey(key))
        }
    }
}

/// Connect and authenticate. Shared by terminal sessions and SFTP.
async fn connect_and_authenticate(
    config: Arc<client::Config>,
    server: &Server,
    secret: &str,
) -> Result<Handle<ClientHandler>> {
    let method = select_auth_method(&server.auth_type, secret)?;
    let mut handle = client::connect(config, (server.host.as_str(), server.port), ClientHandler)
        .await
        .context("SSH 연결 실패")?;
    let auth_ok = match method {
        AuthMethod::Password(password) => handle
            .authenticate_password(server.username.clone(), password)
            .await
            .context("비밀번호 인증 실패")?,
        AuthMethod::PublicKey(key) => {
            let hash_alg = match handle.best_supported_rsa_hash().await {
                Ok(v) => v.flatten(),
                Err(_) => None,
            };
            handle
                .authenticate_publickey(
                    server.username.clone(),
                    PrivateKeyWithHashAlg::new(Arc::new(key), hash_alg),
                )
                .await
                .context("공개키 인증 실패")?
        }
    };
    if !auth_ok.success() {
        bail!("AUTH_FAILED: SSH 인증이 거부되었습니다. 암호 또는 개인키를 다시 입력하세요.");
    }
    Ok(handle)
}

/// Open an authenticated russh handle for SFTP reuse.
pub async fn connect_authenticated(server: &Server, secret: &str) -> Result<Handle<ClientHandler>> {
    connect_and_authenticate(Arc::new(client::Config::default()), server, secret).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Generates a throwaway ed25519 key in OpenSSH format at test runtime.
    fn generate_ed25519_key() -> String {
        use russh::keys::ssh_key::{Algorithm, LineEnding, PrivateKey};
        let key = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519)
            .expect("generate ed25519 key");
        key.to_openssh(LineEnding::LF)
            .expect("encode key")
            .to_string()
    }

    #[test]
    fn exec_command_validation() {
        assert!(validate_exec_command("tail -F '/var/log/it'\\''s.log'").is_ok());
        assert!(validate_exec_command("   ").is_err());
        assert!(validate_exec_command("a\0b").is_err());
    }

    #[test]
    fn utf8_split_across_chunks_is_kept() {
        let bytes = "가나".as_bytes();
        let mut buf = bytes[..4].to_vec();
        assert_eq!(take_valid_utf8(&mut buf), "가");
        assert_eq!(buf.len(), 1);
        buf.extend_from_slice(&bytes[4..]);
        assert_eq!(take_valid_utf8(&mut buf), "나");
        assert!(buf.is_empty());
    }

    #[test]
    fn invalid_utf8_is_replaced() {
        let mut buf = vec![b'a', 0xff, b'b'];
        assert_eq!(take_valid_utf8(&mut buf), "a\u{fffd}b");
        assert!(buf.is_empty());
    }

    #[test]
    fn password_auth_uses_secret_as_is() {
        match select_auth_method(&AuthType::Password, "not a key").unwrap() {
            AuthMethod::Password(p) => assert_eq!(p, "not a key"),
            _ => panic!("expected password"),
        }
    }

    #[test]
    fn private_key_auth_parses_openssh_key() {
        assert!(matches!(
            select_auth_method(&AuthType::PrivateKey, &generate_ed25519_key()).unwrap(),
            AuthMethod::PublicKey(_)
        ));
    }

    #[test]
    fn private_key_auth_rejects_garbage() {
        let err = select_auth_method(&AuthType::PrivateKey, "garbage")
            .err()
            .expect("should fail");
        assert!(err.to_string().contains("개인키 파싱 실패"));
    }

    #[test]
    fn password_is_not_parsed_as_key() {
        assert!(select_auth_method(&AuthType::Password, &generate_ed25519_key()).is_ok());
    }
}
