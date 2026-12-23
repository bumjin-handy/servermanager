use futures::StreamExt;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

pub const DEFAULT_AI_BASE_URL: &str = "https://api.tokenrouter.com/v1";
pub const DEFAULT_AI_MODEL: &str = "moonshotai/kimi-k3-free";
pub const AI_KEY_REQUIRED: &str = "AI_KEY_REQUIRED";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

#[derive(Serialize)]
struct ChatRequest {
    model: String,
    messages: Vec<ChatMessage>,
    stream: bool,
}

#[derive(Deserialize)]
struct StreamChunk {
    choices: Vec<StreamChoice>,
}

#[derive(Deserialize)]
struct StreamChoice {
    delta: StreamDelta,
}

#[derive(Deserialize)]
struct StreamDelta {
    content: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AiChatChunkEvent {
    pub request_id: String,
    pub delta: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AiChatDoneEvent {
    pub request_id: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AiChatErrorEvent {
    pub request_id: String,
    pub message: String,
}

pub async fn chat_stream(
    app: AppHandle,
    api_key: &str,
    base_url: &str,
    model: &str,
    request_id: &str,
    messages: Vec<ChatMessage>,
    cancel: Arc<AtomicBool>,
) -> Result<(), String> {
    let url = format!("{}/chat/completions", base_url.trim_end_matches('/'));
    let client = Client::new();
    let body = build_request(model, messages);
    let response = client
        .post(&url)
        .header("Authorization", format!("Bearer {api_key}"))
        .header("Content-Type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("AI API 연결 실패: {e}"))?;

    if !response.status().is_success() {
        let status = response.status();
        let text = response.text().await.unwrap_or_default();
        let msg = format!("AI API 오류 ({status}): {text}");
        let _ = app.emit(
            "ai-chat-error",
            AiChatErrorEvent {
                request_id: request_id.to_string(),
                message: msg.clone(),
            },
        );
        return Err(msg);
    }

    let mut stream = response.bytes_stream();
    let mut buffer = String::new();

    loop {
        let chunk = match next_unless_cancelled(&mut stream, &cancel).await {
            Polled::Item(Some(chunk)) => chunk,
            Polled::Item(None) => break,
            Polled::Cancelled => {
                // Dropping the stream closes the HTTP connection. Partial text stays in the UI.
                drop(stream);
                let _ = app.emit(
                    "ai-chat-done",
                    AiChatDoneEvent {
                        request_id: request_id.to_string(),
                    },
                );
                return Ok(());
            }
        };
        let chunk = chunk.map_err(|e| format!("AI 스트림 읽기 실패: {e}"))?;
        buffer.push_str(&String::from_utf8_lossy(&chunk));

        while let Some(pos) = buffer.find('\n') {
            let line = buffer[..pos].trim().to_string();
            buffer = buffer[pos + 1..].to_string();

            match parse_sse_line(&line) {
                SseEvent::Skip => {}
                SseEvent::Done => {
                    let _ = app.emit(
                        "ai-chat-done",
                        AiChatDoneEvent {
                            request_id: request_id.to_string(),
                        },
                    );
                    return Ok(());
                }
                SseEvent::Delta(content) => {
                    let _ = app.emit(
                        "ai-chat-chunk",
                        AiChatChunkEvent {
                            request_id: request_id.to_string(),
                            delta: content,
                        },
                    );
                }
            }
        }
    }
    let _ = app.emit(
        "ai-chat-done",
        AiChatDoneEvent {
            request_id: request_id.to_string(),
        },
    );
    Ok(())
}

#[derive(Debug, PartialEq)]
enum Polled<T> {
    Item(Option<T>),
    Cancelled,
}

/// Wait for the next stream item, waking every 200 ms to check the cancel flag so a
/// stalled response can still be stopped.
async fn next_unless_cancelled<S>(stream: &mut S, cancel: &AtomicBool) -> Polled<S::Item>
where
    S: futures::Stream + Unpin,
{
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Polled::Cancelled;
        }
        if let Ok(item) =
            tokio::time::timeout(Duration::from_millis(200), stream.next()).await
        {
            return Polled::Item(item);
        }
    }
}

#[derive(Debug, PartialEq)]
enum SseEvent {
    Skip,
    Done,
    Delta(String),
}

fn build_request(model: &str, messages: Vec<ChatMessage>) -> ChatRequest {
    ChatRequest {
        model: model.to_string(),
        messages,
        stream: true,
    }
}

fn parse_sse_line(line: &str) -> SseEvent {
    let line = line.trim();
    if line.is_empty() || line.starts_with(':') {
        return SseEvent::Skip;
    }
    let Some(data) = line.strip_prefix("data: ") else {
        return SseEvent::Skip;
    };
    if data == "[DONE]" {
        return SseEvent::Done;
    }
    match serde_json::from_str::<StreamChunk>(data) {
        Ok(parsed) => parsed
            .choices
            .first()
            .and_then(|c| c.delta.content.as_ref())
            .filter(|s| !s.is_empty())
            .map(|s| SseEvent::Delta(s.clone()))
            .unwrap_or(SseEvent::Skip),
        Err(_) => SseEvent::Skip,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_body_has_stream_and_messages() {
        let req = build_request(
            "m1",
            vec![ChatMessage {
                role: "user".into(),
                content: "hi".into(),
            }],
        );
        let v = serde_json::to_value(&req).unwrap();
        assert_eq!(v["model"], "m1");
        assert_eq!(v["stream"], true);
        assert_eq!(v["messages"][0]["role"], "user");
        assert_eq!(v["messages"][0]["content"], "hi");
    }

    #[test]
    fn sse_skips_blank_comment_and_non_data() {
        assert_eq!(parse_sse_line(""), SseEvent::Skip);
        assert_eq!(parse_sse_line(": keep-alive"), SseEvent::Skip);
        assert_eq!(parse_sse_line("event: x"), SseEvent::Skip);
    }

    #[tokio::test]
    async fn cancel_flag_stops_a_stalled_stream() {
        let mut stream = futures::stream::pending::<u8>();
        let cancel = AtomicBool::new(false);
        cancel.store(true, Ordering::SeqCst);
        assert_eq!(next_unless_cancelled(&mut stream, &cancel).await, Polled::Cancelled);
    }

    #[tokio::test]
    async fn cancel_flag_set_while_waiting_is_noticed() {
        let mut stream = futures::stream::pending::<u8>();
        let cancel = Arc::new(AtomicBool::new(false));
        let c2 = Arc::clone(&cancel);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(300)).await;
            c2.store(true, Ordering::SeqCst);
        });
        assert_eq!(next_unless_cancelled(&mut stream, &cancel).await, Polled::Cancelled);
    }

    #[tokio::test]
    async fn items_pass_through_when_not_cancelled() {
        let mut stream = futures::stream::iter(vec![7u8]);
        let cancel = AtomicBool::new(false);
        assert_eq!(next_unless_cancelled(&mut stream, &cancel).await, Polled::Item(Some(7)));
        assert_eq!(next_unless_cancelled(&mut stream, &cancel).await, Polled::Item(None));
    }

    #[test]
    fn sse_done_marker() {
        assert_eq!(parse_sse_line("data: [DONE]"), SseEvent::Done);
    }

    #[test]
    fn sse_delta_content() {
        let line = r#"data: {"choices":[{"delta":{"content":"안녕"}}]}"#;
        assert_eq!(parse_sse_line(line), SseEvent::Delta("안녕".into()));
    }

    #[test]
    fn sse_empty_or_invalid_delta_is_skipped() {
        assert_eq!(parse_sse_line(r#"data: {"choices":[{"delta":{"content":""}}]}"#), SseEvent::Skip);
        assert_eq!(parse_sse_line(r#"data: {"choices":[{"delta":{}}]}"#), SseEvent::Skip);
        assert_eq!(parse_sse_line(r#"data: {"choices":[]}"#), SseEvent::Skip);
        assert_eq!(parse_sse_line("data: not-json"), SseEvent::Skip);
    }
}
