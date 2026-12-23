/**
 * claude_cli.rs — 로컬 claude CLI를 AI 채팅 백엔드로 사용
 *
 * 콘텐츠(화면 캡처 or 로그 텍스트)를 stdin으로 넘기고,
 * `claude --print --output-format stream-json --include-partial-messages --verbose`
 * 출력을 파싱해 기존 ai-chat-chunk / ai-chat-done / ai-chat-error 이벤트로 변환.
 *
 * 세션 영속 없음(--no-session-persistence): 단발성 분석 용도.
 */
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

use crate::ai::{AiChatChunkEvent, AiChatDoneEvent, AiChatErrorEvent};

// ─── stream-json 파서 ───────────────────────────────────────────────────────

#[derive(serde::Deserialize)]
struct StreamLine {
    #[serde(rename = "type")]
    kind: String,
    event: Option<StreamEvent>,
    is_error: Option<bool>,
}

#[derive(serde::Deserialize)]
struct StreamEvent {
    #[serde(rename = "type")]
    kind: String,
    delta: Option<Delta>,
}

#[derive(serde::Deserialize)]
struct Delta {
    #[serde(rename = "type")]
    kind: String,
    text: Option<String>,
}

fn parse_text_delta(line: &str) -> Option<String> {
    let p: StreamLine = serde_json::from_str(line).ok()?;
    if p.kind == "stream_event" {
        let ev = p.event?;
        if ev.kind == "content_block_delta" {
            let d = ev.delta?;
            if d.kind == "text_delta" {
                return d.text.filter(|s| !s.is_empty());
            }
        }
    }
    None
}

fn is_result_line(line: &str) -> Option<bool> {
    let p: StreamLine = serde_json::from_str(line).ok()?;
    if p.kind == "result" {
        return Some(p.is_error.unwrap_or(false));
    }
    None
}

// ─── 공개 API ───────────────────────────────────────────────────────────────

/// content 를 stdin으로 claude CLI에 전달하고 결과를 스트리밍한다.
/// prompt는 "이 내용을 분석해줘" 등의 지시문; content는 로그/화면 텍스트.
/// work_dir이 Some이면 해당 디렉토리를 cwd로 설정하여 프로젝트 컨텍스트(CLAUDE.md 등) 활용.
pub async fn send(
    app: AppHandle,
    request_id: String,
    prompt: String,
    content: String,
    work_dir: Option<String>,
    cancel: Arc<AtomicBool>,
) -> Result<(), String> {
    // stdin에 쓸 전체 텍스트 = 지시문 + 구분선 + 콘텐츠
    let full_prompt = if content.trim().is_empty() {
        prompt.clone()
    } else {
        format!("{prompt}\n\n---\n\n{content}")
    };

    let mut cmd = Command::new("claude");
    cmd.arg("--print")
        .arg("--output-format")
        .arg("stream-json")
        .arg("--include-partial-messages")
        .arg("--verbose")
        .arg("--no-session-persistence")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());

    if let Some(dir) = &work_dir {
        let path = std::path::Path::new(dir);
        if path.is_dir() {
            cmd.current_dir(path);
        }
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("claude CLI를 찾을 수 없습니다: {e}\n\n'claude' 명령이 PATH에 있는지 확인하세요."))?;

    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(full_prompt.as_bytes()).await;
    }

    let stdout = child.stdout.take().ok_or("claude stdout 없음")?;
    let mut lines = BufReader::new(stdout).lines();

    loop {
        if cancel.load(Ordering::SeqCst) {
            let _ = child.kill().await;
            let _ = app.emit("ai-chat-done", AiChatDoneEvent { request_id });
            return Ok(());
        }

        match lines.next_line().await {
            Ok(Some(line)) => {
                if let Some(text) = parse_text_delta(&line) {
                    let _ = app.emit(
                        "ai-chat-chunk",
                        AiChatChunkEvent {
                            request_id: request_id.clone(),
                            delta: text,
                        },
                    );
                }
                if let Some(is_err) = is_result_line(&line) {
                    let _ = child.wait().await;
                    if is_err {
                        let _ = app.emit(
                            "ai-chat-error",
                            AiChatErrorEvent {
                                request_id: request_id.clone(),
                                message: "claude CLI가 오류를 반환했습니다.".to_string(),
                            },
                        );
                        return Err("claude CLI error".to_string());
                    }
                    let _ = app.emit("ai-chat-done", AiChatDoneEvent { request_id });
                    return Ok(());
                }
            }
            Ok(None) => {
                let _ = app.emit("ai-chat-done", AiChatDoneEvent { request_id });
                break;
            }
            Err(e) => {
                let _ = app.emit(
                    "ai-chat-error",
                    AiChatErrorEvent {
                        request_id: request_id.clone(),
                        message: format!("stdout 읽기 실패: {e}"),
                    },
                );
                return Err(e.to_string());
            }
        }
    }
    Ok(())
}
