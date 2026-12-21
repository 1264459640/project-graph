use axum::Router;
use rmcp::{
    model::{
        CallToolRequestParams, CallToolResult, ContentBlock, Implementation, ListToolsResult,
        PaginatedRequestParams, ServerCapabilities, ServerInfo, Tool,
    },
    service::RequestContext,
    ErrorData as McpError, RoleServer, ServerHandler,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::net::{SocketAddr, TcpListener};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::{oneshot, Mutex as AsyncMutex};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

const DESKTOP_MCP_ADDRESS: &str = "127.0.0.1:47615";
const DESKTOP_MCP_URL: &str = "http://127.0.0.1:47615/mcp";
const DESKTOP_MCP_INVOCATION_EVENT: &str = "desktop-mcp-invocation";
const DESKTOP_MCP_LIST_TIMEOUT: Duration = Duration::from_secs(30);
const DESKTOP_MCP_CALL_TIMEOUT: Duration = Duration::from_secs(120);
const DESKTOP_MCP_DIALOG_TIMEOUT: Duration = Duration::from_secs(600);

type EventEmitter = dyn Fn(Value) -> Result<(), ()> + Send + Sync;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub(crate) enum DesktopMcpErrorCode {
    PortConflict,
    ServerStopped,
    StatusUnavailable,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopMcpStatus {
    running: bool,
    url: &'static str,
    error: Option<String>,
    error_code: Option<DesktopMcpErrorCode>,
}

#[derive(Debug)]
enum BridgeInvocationError {
    Unavailable(String),
    TimedOut,
    Cancelled,
}

impl BridgeInvocationError {
    fn code(&self) -> &'static str {
        match self {
            Self::Unavailable(_) => "DESKTOP_MCP_FRONTEND_UNAVAILABLE",
            Self::TimedOut => "DESKTOP_MCP_TIMEOUT",
            Self::Cancelled => "CANCELLED",
        }
    }

    fn message(&self) -> String {
        match self {
            Self::Unavailable(message) => message.clone(),
            Self::TimedOut => {
                "Project Graph did not finish the desktop MCP request in time.".to_string()
            }
            Self::Cancelled => "The desktop MCP request was cancelled.".to_string(),
        }
    }
}

struct DesktopMcpBridge {
    pending: Mutex<HashMap<String, oneshot::Sender<Value>>>,
    emit: Arc<EventEmitter>,
    next_request_id: AtomicU64,
    frontend_ready: AtomicBool,
}

impl DesktopMcpBridge {
    #[cfg(test)]
    fn with_emitter(emit: impl Fn(Value) -> Result<(), ()> + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Self {
            pending: Mutex::new(HashMap::new()),
            emit: Arc::new(emit),
            next_request_id: AtomicU64::new(1),
            frontend_ready: AtomicBool::new(true),
        })
    }

    fn for_app(app: AppHandle) -> Arc<Self> {
        Arc::new(Self {
            pending: Mutex::new(HashMap::new()),
            emit: Arc::new(move |event| {
                app.emit_to("main", DESKTOP_MCP_INVOCATION_EVENT, event)
                    .map_err(|_| ())
            }),
            next_request_id: AtomicU64::new(1),
            frontend_ready: AtomicBool::new(false),
        })
    }

    fn mark_frontend_ready(&self) {
        self.frontend_ready.store(true, Ordering::Release);
    }

    fn respond(&self, request_id: &str, response: Value) -> bool {
        let sender = self
            .pending
            .lock()
            .ok()
            .and_then(|mut pending| pending.remove(request_id));
        sender.is_some_and(|sender| sender.send(response).is_ok())
    }

    async fn invoke(
        &self,
        operation: &str,
        tool_name: Option<&str>,
        input: Value,
        timeout: Duration,
        cancellation_token: CancellationToken,
    ) -> Result<Value, BridgeInvocationError> {
        if cancellation_token.is_cancelled() {
            return Err(BridgeInvocationError::Cancelled);
        }

        let started_at = Instant::now();
        let ready_deadline = started_at + timeout.min(Duration::from_secs(15));
        while !self.frontend_ready.load(Ordering::Acquire) {
            if cancellation_token.is_cancelled() {
                return Err(BridgeInvocationError::Cancelled);
            }
            if Instant::now() >= ready_deadline {
                return Err(BridgeInvocationError::Unavailable(
                    "Project Graph main window is not ready for desktop MCP requests.".into(),
                ));
            }
            tokio::select! {
                biased;
                _ = cancellation_token.cancelled() => return Err(BridgeInvocationError::Cancelled),
                _ = tokio::time::sleep(Duration::from_millis(10)) => {}
            }
        }
        let Some(remaining_timeout) = timeout.checked_sub(started_at.elapsed()) else {
            return Err(BridgeInvocationError::TimedOut);
        };

        let request_id = self.next_request_id();
        let (response_sender, response_receiver) = oneshot::channel();
        {
            let mut pending = self.pending.lock().map_err(|_| {
                BridgeInvocationError::Unavailable(
                    "Desktop MCP request registry is unavailable.".into(),
                )
            })?;
            pending.insert(request_id.clone(), response_sender);
        }

        let event = json!({
            "kind": "invoke",
            "requestId": request_id,
            "operation": operation,
            "toolName": tool_name,
            "input": input,
        });
        if (self.emit)(event).is_err() {
            self.remove_pending(&request_id);
            return Err(BridgeInvocationError::Unavailable(
                "Project Graph main window is not available for desktop MCP requests.".into(),
            ));
        }

        let outcome = tokio::select! {
            biased;
            _ = cancellation_token.cancelled() => Err(BridgeInvocationError::Cancelled),
            response = response_receiver => response.map_err(|_| {
                BridgeInvocationError::Unavailable(
                    "Project Graph main window closed before answering the desktop MCP request.".into(),
                )
            }),
            _ = tokio::time::sleep(remaining_timeout) => Err(BridgeInvocationError::TimedOut),
        };

        if outcome.is_err() {
            self.remove_pending(&request_id);
            let _ = (self.emit)(json!({
                "kind": "cancel",
                "requestId": request_id,
            }));
        }
        outcome
    }

    fn remove_pending(&self, request_id: &str) {
        if let Ok(mut pending) = self.pending.lock() {
            pending.remove(request_id);
        }
    }

    fn next_request_id(&self) -> String {
        let sequence = self.next_request_id.fetch_add(1, Ordering::Relaxed);
        let timestamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or_default();
        format!("desktop-mcp-{}-{timestamp}-{sequence}", std::process::id())
    }
}

pub(crate) struct DesktopMcpServerManager {
    bridge: Arc<DesktopMcpBridge>,
    address: SocketAddr,
    lifecycle: AsyncMutex<()>,
    state: Arc<Mutex<DesktopMcpServerState>>,
}

struct DesktopMcpServerState {
    running: Option<RunningDesktopMcpServer>,
    next_generation: u64,
    status: DesktopMcpStatus,
}

struct RunningDesktopMcpServer {
    cancellation_token: CancellationToken,
    task: JoinHandle<()>,
    generation: u64,
}

impl DesktopMcpServerManager {
    pub(crate) fn new(app: AppHandle) -> Arc<Self> {
        let address: SocketAddr = DESKTOP_MCP_ADDRESS
            .parse()
            .expect("desktop MCP listen address must be valid");
        Arc::new(Self::with_bridge(DesktopMcpBridge::for_app(app), address))
    }

    fn with_bridge(bridge: Arc<DesktopMcpBridge>, address: SocketAddr) -> Self {
        Self {
            bridge,
            address,
            lifecycle: AsyncMutex::new(()),
            state: Arc::new(Mutex::new(DesktopMcpServerState {
                running: None,
                next_generation: 0,
                status: DesktopMcpStatus {
                    running: false,
                    url: DESKTOP_MCP_URL,
                    error: None,
                    error_code: None,
                },
            })),
        }
    }

    #[cfg(test)]
    fn for_test(bridge: Arc<DesktopMcpBridge>, address: SocketAddr) -> Arc<Self> {
        Arc::new(Self::with_bridge(bridge, address))
    }

    pub(crate) async fn set_enabled(&self, enabled: bool) -> DesktopMcpStatus {
        let _lifecycle = self.lifecycle.lock().await;
        if enabled {
            self.start_locked()
        } else {
            self.stop_locked().await
        }
    }

    fn start_locked(&self) -> DesktopMcpStatus {
        let mut state = match self.state.lock() {
            Ok(state) => state,
            Err(_) => return self.poisoned_status(),
        };
        if state.running.is_some() {
            return state.status.clone();
        }

        let listener = match bind_loopback_listener(self.address) {
            Ok(listener) => listener,
            Err(error) => {
                let message = format!(
                    "Desktop MCP could not bind {}: {error}. Stop the program using this port and retry.",
                    self.address
                );
                eprintln!("[desktop-mcp] {message}");
                state.status.running = false;
                state.status.error = Some(message);
                state.status.error_code = Some(DesktopMcpErrorCode::PortConflict);
                return state.status.clone();
            }
        };

        let generation = state.next_generation.wrapping_add(1);
        state.next_generation = generation;
        let cancellation_token = CancellationToken::new();
        let server_token = cancellation_token.clone();
        let server_bridge = Arc::clone(&self.bridge);
        let server_state = Arc::clone(&self.state);
        let allowed_hosts = vec![self.address.to_string()];
        let (start_sender, start_receiver) = oneshot::channel();
        let task = tokio::spawn(async move {
            if start_receiver.await.is_err() {
                return;
            }
            let result = serve_listener(
                listener,
                server_bridge,
                server_token.clone(),
                allowed_hosts,
                allowed_origins(),
            )
            .await;
            if let Ok(mut state) = server_state.lock() {
                let is_current = state
                    .running
                    .as_ref()
                    .is_some_and(|running| running.generation == generation);
                if is_current {
                    state.running = None;
                    state.status.running = false;
                    if let Err(error) = result {
                        let message = format!("Desktop MCP server stopped unexpectedly: {error}");
                        eprintln!("[desktop-mcp] {message}");
                        state.status.error = Some(message);
                        state.status.error_code = Some(DesktopMcpErrorCode::ServerStopped);
                    } else if !server_token.is_cancelled() && state.status.error.is_none() {
                        state.status.error =
                            Some("Desktop MCP server stopped before it was disabled.".into());
                        state.status.error_code = Some(DesktopMcpErrorCode::ServerStopped);
                    }
                }
            }
        });

        state.running = Some(RunningDesktopMcpServer {
            cancellation_token,
            task,
            generation,
        });
        state.status.running = true;
        state.status.error = None;
        state.status.error_code = None;
        let status = state.status.clone();
        drop(state);
        let _ = start_sender.send(());
        status
    }

    async fn stop_locked(&self) -> DesktopMcpStatus {
        let running = match self.state.lock() {
            Ok(mut state) => {
                state.status.running = false;
                state.status.error = None;
                state.status.error_code = None;
                state.running.take()
            }
            Err(_) => return self.poisoned_status(),
        };

        if let Some(mut running) = running {
            running.cancellation_token.cancel();
            if tokio::time::timeout(Duration::from_secs(2), &mut running.task)
                .await
                .is_err()
            {
                running.task.abort();
                let _ = running.task.await;
            }
        }
        self.status()
    }

    fn respond(&self, request_id: &str, response: Value) -> bool {
        self.bridge.respond(request_id, response)
    }

    fn mark_frontend_ready(&self) -> bool {
        self.bridge.mark_frontend_ready();
        true
    }

    pub(crate) fn shutdown(&self) {
        let running = match self.state.lock() {
            Ok(mut state) => {
                state.status.running = false;
                state.status.error = None;
                state.status.error_code = None;
                state.running.take()
            }
            Err(_) => None,
        };
        if let Some(running) = running {
            running.cancellation_token.cancel();
            running.task.abort();
        }
    }

    fn status(&self) -> DesktopMcpStatus {
        self.state
            .lock()
            .map(|state| state.status.clone())
            .unwrap_or_else(|_| self.poisoned_status())
    }

    fn poisoned_status(&self) -> DesktopMcpStatus {
        DesktopMcpStatus {
            running: false,
            url: DESKTOP_MCP_URL,
            error: Some("Desktop MCP status is unavailable.".into()),
            error_code: Some(DesktopMcpErrorCode::StatusUnavailable),
        }
    }
}

fn bind_loopback_listener(address: SocketAddr) -> std::io::Result<TcpListener> {
    if !address.ip().is_loopback() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "desktop MCP must bind to a loopback address",
        ));
    }
    let listener = TcpListener::bind(address)?;
    listener.set_nonblocking(true)?;
    Ok(listener)
}

fn allowed_origins() -> Vec<String> {
    vec![
        "http://tauri.localhost".into(),
        "https://tauri.localhost".into(),
        "tauri://localhost".into(),
        "http://localhost:1420".into(),
    ]
}

async fn serve_listener(
    listener: TcpListener,
    bridge: Arc<DesktopMcpBridge>,
    cancellation_token: CancellationToken,
    allowed_hosts: Vec<String>,
    allowed_origins: Vec<String>,
) -> Result<(), String> {
    let listener = tokio::net::TcpListener::from_std(listener)
        .map_err(|error| format!("could not initialize the loopback listener: {error}"))?;
    let config = rmcp::transport::streamable_http_server::StreamableHttpServerConfig::default()
        .with_allowed_hosts(allowed_hosts)
        .with_allowed_origins(allowed_origins)
        .with_stateful_mode(true)
        .with_cancellation_token(cancellation_token.clone());
    let service = rmcp::transport::streamable_http_server::StreamableHttpService::new(
        move || {
            Ok(DesktopMcpServer {
                bridge: Arc::clone(&bridge),
            })
        },
        Arc::new(
            rmcp::transport::streamable_http_server::session::local::LocalSessionManager::default(),
        ),
        config,
    );
    let router = Router::new().nest_service("/mcp", service);
    axum::serve(listener, router)
        .with_graceful_shutdown(async move {
            cancellation_token.cancelled_owned().await;
        })
        .await
        .map_err(|error| error.to_string())
}

#[derive(Clone)]
struct DesktopMcpServer {
    bridge: Arc<DesktopMcpBridge>,
}

impl ServerHandler for DesktopMcpServer {
    fn get_info(&self) -> ServerInfo {
        ServerInfo::new(
            ServerCapabilities::builder()
                .enable_tools()
                .build(),
        )
        .with_server_info(
            Implementation::new("project-graph", env!("CARGO_PKG_VERSION"))
                .with_title("Project Graph Desktop"),
        )
        .with_instructions(
            "Operate the Project Graph desktop application. Discover open projects first, then switch explicitly by stable project id before calling project-scoped tools.",
        )
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, McpError> {
        let response = self
            .bridge
            .invoke(
                "tools/list",
                None,
                json!({}),
                DESKTOP_MCP_LIST_TIMEOUT,
                context.ct,
            )
            .await
            .map_err(|error| McpError::internal_error(error.message(), None))?;

        let value = frontend_success_value(&response)
            .map_err(|message| McpError::internal_error(message, None))?;
        let raw_tools = value
            .get("tools")
            .and_then(Value::as_array)
            .ok_or_else(|| {
                McpError::internal_error(
                    "Project Graph returned an invalid desktop MCP tool list.",
                    None,
                )
            })?;
        let mut tools = Vec::with_capacity(raw_tools.len());
        let mut names = HashSet::with_capacity(raw_tools.len());
        for raw_tool in raw_tools {
            let tool: Tool = serde_json::from_value(raw_tool.clone()).map_err(|error| {
                McpError::internal_error(
                    format!(
                        "Project Graph returned an invalid desktop MCP tool definition: {error}"
                    ),
                    None,
                )
            })?;
            if !names.insert(tool.name.to_string()) {
                return Err(McpError::internal_error(
                    format!(
                        "Project Graph returned duplicate desktop MCP tool: {}",
                        tool.name
                    ),
                    None,
                ));
            }
            tools.push(tool);
        }
        Ok(ListToolsResult {
            tools,
            ..Default::default()
        })
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, McpError> {
        let tool_name = request.name.to_string();
        let timeout = if matches!(
            tool_name.as_str(),
            "open_project" | "save_project" | "close_project"
        ) {
            DESKTOP_MCP_DIALOG_TIMEOUT
        } else {
            DESKTOP_MCP_CALL_TIMEOUT
        };
        let input = Value::Object(request.arguments.unwrap_or_default());
        let response = self
            .bridge
            .invoke("tools/call", Some(&tool_name), input, timeout, context.ct)
            .await;

        Ok(match response {
            Ok(response) => frontend_call_tool_result(response),
            Err(error) => CallToolResult::structured_error(json!({
                "error": {
                    "code": error.code(),
                    "message": error.message(),
                }
            })),
        })
    }
}

fn frontend_success_value(response: &Value) -> Result<&Value, String> {
    if response.get("ok").and_then(Value::as_bool) != Some(true) {
        let message = response
            .pointer("/error/message")
            .and_then(Value::as_str)
            .unwrap_or("Project Graph rejected the desktop MCP request.");
        return Err(message.to_string());
    }
    response
        .get("value")
        .ok_or_else(|| "Project Graph returned no desktop MCP response value.".to_string())
}

fn frontend_call_tool_result(response: Value) -> CallToolResult {
    if response.get("ok").and_then(Value::as_bool) != Some(true) {
        let error = response.get("error").cloned().unwrap_or_else(|| {
            json!({
                "code": "DESKTOP_MCP_INVALID_RESPONSE",
                "message": "Project Graph returned an invalid desktop MCP error response."
            })
        });
        return CallToolResult::structured_error(json!({ "error": error }));
    }

    let Some(value) = response.get("value") else {
        return CallToolResult::structured_error(json!({
            "error": {
                "code": "DESKTOP_MCP_INVALID_RESPONSE",
                "message": "Project Graph returned no desktop MCP result."
            }
        }));
    };
    let structured = match value.get("structured").cloned() {
        Some(Value::Object(object)) => Value::Object(object),
        Some(other) => json!({ "result": other }),
        None => json!({}),
    };
    let mut content = parse_content_blocks(value.get("content"));
    if content.is_empty() {
        content.push(ContentBlock::text(structured.to_string()));
    }
    let mut result = CallToolResult::success(content);
    result.structured_content = Some(structured);
    result
}

fn parse_content_blocks(content: Option<&Value>) -> Vec<ContentBlock> {
    let Some(items) = content.and_then(Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| match item.get("type").and_then(Value::as_str) {
            Some("text") => item
                .get("text")
                .and_then(Value::as_str)
                .map(ContentBlock::text),
            Some("image") => {
                let data = item.get("data").and_then(Value::as_str)?;
                let mime_type = item.get("mimeType").and_then(Value::as_str)?;
                Some(ContentBlock::image(data, mime_type))
            }
            _ => None,
        })
        .collect()
}

#[tauri::command]
pub(crate) fn respond_desktop_mcp_request(
    manager: State<'_, Arc<DesktopMcpServerManager>>,
    request_id: String,
    response: Value,
) -> bool {
    manager.respond(&request_id, response)
}

#[tauri::command]
pub(crate) fn notify_desktop_mcp_frontend_ready(
    manager: State<'_, Arc<DesktopMcpServerManager>>,
) -> bool {
    manager.mark_frontend_ready()
}

#[tauri::command]
pub(crate) fn get_desktop_mcp_status(
    manager: State<'_, Arc<DesktopMcpServerManager>>,
) -> DesktopMcpStatus {
    manager.status()
}

#[tauri::command]
pub(crate) async fn set_desktop_mcp_enabled(
    manager: State<'_, Arc<DesktopMcpServerManager>>,
    enabled: bool,
) -> Result<DesktopMcpStatus, String> {
    let manager = Arc::clone(manager.inner());
    Ok(manager.set_enabled(enabled).await)
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::{BodyExt, Full};
    use hyper::{body::Bytes, Request, StatusCode};
    use hyper_util::rt::TokioIo;
    use tokio::net::TcpStream;
    use tokio::sync::mpsc;

    static DESKTOP_MCP_LIFECYCLE_TEST_LOCK: AsyncMutex<()> = AsyncMutex::const_new(());

    fn bridge_with_channel() -> (Arc<DesktopMcpBridge>, mpsc::UnboundedReceiver<Value>) {
        let (sender, receiver) = mpsc::unbounded_channel();
        let bridge =
            DesktopMcpBridge::with_emitter(move |event| sender.send(event).map_err(|_| ()));
        (bridge, receiver)
    }

    #[tokio::test]
    async fn bridge_correlates_concurrent_responses_and_cancels_only_the_target() {
        let (bridge, mut events) = bridge_with_channel();
        let first_bridge = Arc::clone(&bridge);
        let first = tokio::spawn(async move {
            first_bridge
                .invoke(
                    "tools/call",
                    Some("get_current_project"),
                    json!({}),
                    Duration::from_secs(5),
                    CancellationToken::new(),
                )
                .await
        });
        let second_bridge = Arc::clone(&bridge);
        let second = tokio::spawn(async move {
            second_bridge
                .invoke(
                    "tools/call",
                    Some("list_open_projects"),
                    json!({}),
                    Duration::from_secs(5),
                    CancellationToken::new(),
                )
                .await
        });

        let first_event = events.recv().await.unwrap();
        let second_event = events.recv().await.unwrap();
        let first_id = first_event["requestId"].as_str().unwrap().to_string();
        let second_id = second_event["requestId"].as_str().unwrap().to_string();
        assert_ne!(first_id, second_id);

        assert!(bridge.respond(&second_id, json!({ "ok": true, "value": "second" })));
        assert!(bridge.respond(&first_id, json!({ "ok": true, "value": "first" })));
        assert_eq!(
            first.await.unwrap().unwrap(),
            json!({ "ok": true, "value": "first" })
        );
        assert_eq!(
            second.await.unwrap().unwrap(),
            json!({ "ok": true, "value": "second" })
        );
    }

    #[tokio::test]
    async fn bridge_emits_cancellation_and_removes_pending_request() {
        let (bridge, mut events) = bridge_with_channel();
        let cancellation_token = CancellationToken::new();
        let invocation_bridge = Arc::clone(&bridge);
        let invocation_token = cancellation_token.clone();
        let invocation = tokio::spawn(async move {
            invocation_bridge
                .invoke(
                    "tools/call",
                    Some("get_current_project"),
                    json!({}),
                    Duration::from_secs(5),
                    invocation_token,
                )
                .await
        });

        let invocation_event = events.recv().await.unwrap();
        let request_id = invocation_event["requestId"].as_str().unwrap().to_string();
        cancellation_token.cancel();
        assert!(matches!(
            invocation.await.unwrap(),
            Err(BridgeInvocationError::Cancelled)
        ));
        let cancel_event = events.recv().await.unwrap();
        assert_eq!(cancel_event["kind"], "cancel");
        assert_eq!(cancel_event["requestId"], request_id);
        assert!(!bridge.respond(&request_id, json!({ "ok": true, "value": null })));
    }

    #[tokio::test]
    async fn bridge_times_out_when_the_frontend_does_not_answer() {
        let (bridge, mut events) = bridge_with_channel();
        let error = bridge
            .invoke(
                "tools/list",
                None,
                json!({}),
                Duration::from_millis(20),
                CancellationToken::new(),
            )
            .await
            .unwrap_err();
        assert!(matches!(error, BridgeInvocationError::TimedOut));
        assert_eq!(events.recv().await.unwrap()["kind"], "invoke");
        assert_eq!(events.recv().await.unwrap()["kind"], "cancel");
    }

    #[test]
    fn desktop_mcp_refuses_to_bind_a_non_loopback_address() {
        let address: SocketAddr = "0.0.0.0:47615".parse().unwrap();
        let error = bind_loopback_listener(address).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::InvalidInput);
    }

    #[test]
    fn desktop_mcp_reports_an_occupied_port_without_panicking() {
        let occupied = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = occupied.local_addr().unwrap();
        let error = bind_loopback_listener(address).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::AddrInUse);
    }

    #[test]
    fn desktop_mcp_status_serializes_stable_error_codes_as_camel_case() {
        let cases = [
            (DesktopMcpErrorCode::PortConflict, "PORT_CONFLICT"),
            (DesktopMcpErrorCode::ServerStopped, "SERVER_STOPPED"),
            (DesktopMcpErrorCode::StatusUnavailable, "STATUS_UNAVAILABLE"),
        ];
        for (error_code, expected) in cases {
            let status = DesktopMcpStatus {
                running: false,
                url: DESKTOP_MCP_URL,
                error: Some("diagnostic detail".into()),
                error_code: Some(error_code),
            };
            let value = serde_json::to_value(status).unwrap();
            assert_eq!(value["error"], "diagnostic detail");
            assert_eq!(value["errorCode"], expected);
            assert!(value.get("error_code").is_none());
        }
    }

    #[tokio::test]
    async fn desktop_mcp_reports_poisoned_status_with_stable_error_code() {
        let manager =
            DesktopMcpServerManager::for_test(test_bridge(), "127.0.0.1:47615".parse().unwrap());
        let state = Arc::clone(&manager.state);
        let _ = std::thread::spawn(move || {
            let _guard = state.lock().unwrap();
            panic!("poison desktop MCP state for test");
        })
        .join();

        let status = manager.status();
        assert!(!status.running);
        assert!(status.error.is_some());
        assert_eq!(
            status.error_code,
            Some(DesktopMcpErrorCode::StatusUnavailable)
        );
    }

    #[tokio::test]
    async fn desktop_mcp_shutdown_releases_port_before_returning() {
        let _lifecycle = DESKTOP_MCP_LIFECYCLE_TEST_LOCK.lock().await;
        let reserved = bind_loopback_listener("127.0.0.1:0".parse().unwrap()).unwrap();
        let address = reserved.local_addr().unwrap();
        drop(reserved);
        let manager = DesktopMcpServerManager::for_test(test_bridge(), address);

        let initial = manager.status();
        assert!(!initial.running);
        assert!(initial.error.is_none());
        assert!(initial.error_code.is_none());
        assert!(bind_loopback_listener(address).is_ok());
        let started = manager.set_enabled(true).await;
        assert!(started.running);
        assert!(started.error.is_none());
        assert!(started.error_code.is_none());
        assert!(TcpStream::connect(address).await.is_ok());

        let stopped = manager.set_enabled(false).await;
        assert!(!stopped.running);
        assert!(stopped.error.is_none());
        assert!(stopped.error_code.is_none());

        assert!(
            bind_loopback_listener(address).is_ok(),
            "the loopback port must be released before stop returns"
        );
    }

    #[tokio::test]
    async fn desktop_mcp_enable_is_idempotent_and_can_restart() {
        let _lifecycle = DESKTOP_MCP_LIFECYCLE_TEST_LOCK.lock().await;
        let reserved = bind_loopback_listener("127.0.0.1:0".parse().unwrap()).unwrap();
        let address = reserved.local_addr().unwrap();
        drop(reserved);
        let manager = DesktopMcpServerManager::for_test(test_bridge(), address);

        assert!(manager.set_enabled(true).await.running);
        assert!(manager.set_enabled(true).await.running);
        assert!(TcpStream::connect(address).await.is_ok());
        assert!(!manager.set_enabled(false).await.running);
        assert!(bind_loopback_listener(address).is_ok());

        let restarted = manager.set_enabled(true).await;
        assert!(restarted.running);
        assert!(restarted.error.is_none());
        assert!(TcpStream::connect(address).await.is_ok());
        assert!(!manager.set_enabled(false).await.running);
        assert!(bind_loopback_listener(address).is_ok());
    }

    #[tokio::test]
    async fn desktop_mcp_can_retry_after_port_conflict_is_resolved() {
        let _lifecycle = DESKTOP_MCP_LIFECYCLE_TEST_LOCK.lock().await;
        let occupied = bind_loopback_listener("127.0.0.1:0".parse().unwrap()).unwrap();
        let address = occupied.local_addr().unwrap();
        let manager = DesktopMcpServerManager::for_test(test_bridge(), address);

        let failed = manager.set_enabled(true).await;
        assert!(!failed.running);
        assert!(failed
            .error
            .as_deref()
            .is_some_and(|error| error.contains("could not bind")));
        assert_eq!(failed.error_code, Some(DesktopMcpErrorCode::PortConflict));

        drop(occupied);
        let retried = manager.set_enabled(true).await;
        assert!(retried.running);
        assert!(retried.error.is_none());
        assert!(retried.error_code.is_none());
        assert!(TcpStream::connect(address).await.is_ok());
        let stopped = manager.set_enabled(false).await;
        assert!(!stopped.running);
        assert!(stopped.error.is_none());
        assert!(stopped.error_code.is_none());
        assert!(bind_loopback_listener(address).is_ok());
    }

    #[test]
    fn frontend_results_preserve_structured_content_and_images() {
        let result = frontend_call_tool_result(json!({
            "ok": true,
            "value": {
                "structured": { "projectId": "project-1", "format": "png" },
                "content": [
                    { "type": "text", "text": "Exported" },
                    { "type": "image", "data": "iVBORw0KGgo=", "mimeType": "image/png" }
                ]
            }
        }));
        assert_eq!(result.is_error, Some(false));
        assert_eq!(result.content.len(), 2);
        assert_eq!(
            result.structured_content,
            Some(json!({ "projectId": "project-1", "format": "png" }))
        );
    }

    #[test]
    fn frontend_errors_become_mcp_tool_errors() {
        let result = frontend_call_tool_result(json!({
            "ok": false,
            "error": { "code": "NO_ACTIVE_PROJECT", "message": "No active project." }
        }));
        assert_eq!(result.is_error, Some(true));
        assert_eq!(
            result
                .structured_content
                .as_ref()
                .and_then(|value| value.pointer("/error/code"))
                .and_then(Value::as_str),
            Some("NO_ACTIVE_PROJECT")
        );
    }

    fn test_tool(index: usize) -> Value {
        json!({
            "name": format!("tool_{index}"),
            "description": "Test tool",
            "inputSchema": { "type": "object", "properties": {} },
            "outputSchema": { "type": "object", "properties": {} },
            "annotations": {
                "readOnlyHint": true,
                "destructiveHint": false,
                "idempotentHint": true,
                "openWorldHint": false
            }
        })
    }

    fn test_bridge() -> Arc<DesktopMcpBridge> {
        let (bridge, events) = bridge_with_channel();
        let responder_bridge = Arc::clone(&bridge);
        tokio::spawn(async move {
            let mut events = events;
            while let Some(event) = events.recv().await {
                if event["kind"] != "invoke" {
                    continue;
                }
                let request_id = event["requestId"].as_str().unwrap().to_string();
                let response = match event["operation"].as_str().unwrap() {
                    "tools/list" => json!({
                        "ok": true,
                        "value": { "tools": (0..51).map(test_tool).collect::<Vec<_>>() }
                    }),
                    "tools/call" if event["toolName"] == "export_image" => json!({
                        "ok": true,
                        "value": {
                            "structured": { "format": "png", "byteLength": 8 },
                            "content": [
                                { "type": "text", "text": "Exported PNG" },
                                { "type": "image", "data": "iVBORw0KGgo=", "mimeType": "image/png" }
                            ]
                        }
                    }),
                    "tools/call" if event["toolName"] == "get_current_project" => json!({
                        "ok": false,
                        "error": { "code": "NO_ACTIVE_PROJECT", "message": "No active project." }
                    }),
                    _ => json!({ "ok": true, "value": { "structured": { "ok": true } } }),
                };
                responder_bridge.respond(&request_id, response);
            }
        });
        bridge
    }

    async fn start_test_server() -> (
        SocketAddr,
        CancellationToken,
        tokio::task::JoinHandle<Result<(), String>>,
    ) {
        let listener = bind_loopback_listener("127.0.0.1:0".parse().unwrap()).unwrap();
        let address = listener.local_addr().unwrap();
        let bridge = test_bridge();
        let cancellation_token = CancellationToken::new();
        let server_token = cancellation_token.clone();
        let server = tokio::spawn(async move {
            serve_listener(
                listener,
                bridge,
                server_token,
                vec![address.to_string()],
                allowed_origins(),
            )
            .await
        });
        tokio::time::sleep(Duration::from_millis(50)).await;
        (address, cancellation_token, server)
    }

    struct HttpResponse {
        status: StatusCode,
        headers: hyper::HeaderMap,
        body: String,
    }

    impl HttpResponse {
        fn header(&self, name: &str) -> Option<&str> {
            self.headers.get(name).and_then(|value| value.to_str().ok())
        }

        fn jsonrpc(&self, id: i64) -> Value {
            extract_jsonrpc_message(&self.body, id)
        }
    }

    async fn post_json(
        address: SocketAddr,
        body: &Value,
        extra_headers: &[(&str, &str)],
    ) -> HttpResponse {
        let stream = TcpStream::connect(address).await.unwrap();
        let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(stream))
            .await
            .unwrap();
        let connection_task = tokio::spawn(async move { connection.await });
        let uri = format!("http://{address}/mcp");
        let mut builder = Request::builder()
            .method("POST")
            .uri(uri)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream")
            .header("Connection", "close");
        for (name, value) in extra_headers {
            builder = builder.header(*name, *value);
        }
        let request = builder
            .body(Full::new(Bytes::from(body.to_string())))
            .unwrap();
        let response = sender.send_request(request).await.unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        connection_task.abort();
        HttpResponse {
            status,
            headers,
            body: String::from_utf8(body.to_vec()).unwrap(),
        }
    }

    fn extract_jsonrpc_message(body: &str, id: i64) -> Value {
        if let Ok(value) = serde_json::from_str::<Value>(body) {
            if value.get("id") == Some(&json!(id)) {
                return value;
            }
        }
        for line in body.lines() {
            let Some(data) = line.strip_prefix("data:") else {
                continue;
            };
            if let Ok(value) = serde_json::from_str::<Value>(data.trim()) {
                if value.get("id") == Some(&json!(id)) {
                    return value;
                }
            }
        }
        panic!("JSON-RPC message {id} was not found in response: {body}");
    }

    async fn post_request(address: SocketAddr, body: &Value) -> HttpResponse {
        post_json(address, body, &[]).await
    }

    async fn initialize_session(address: SocketAddr) -> String {
        let response = post_request(
            address,
            &json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-03-26",
                    "capabilities": {},
                    "clientInfo": { "name": "desktop-mcp-test", "version": "1.0.0" }
                }
            }),
        )
        .await;
        assert_eq!(response.status, 200);
        let session_id = response.header("mcp-session-id").unwrap().to_string();
        let message = response.jsonrpc(1);
        assert_eq!(message["result"]["serverInfo"]["name"], "project-graph");
        assert!(message["result"]["capabilities"]["tools"].is_object());

        let initialized = post_json(
            address,
            &json!({
                "jsonrpc": "2.0",
                "method": "notifications/initialized"
            }),
            &[("Mcp-Session-Id", &session_id)],
        )
        .await;
        assert!(initialized.status.is_success());
        session_id
    }

    #[tokio::test]
    async fn streamable_http_lists_all_tools_and_calls_with_images_and_errors() {
        let (address, cancellation_token, server) = start_test_server().await;
        let session_id = initialize_session(address).await;

        let list_response = post_json(
            address,
            &json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/list",
                "params": {}
            }),
            &[
                ("Mcp-Session-Id", &session_id),
                ("MCP-Protocol-Version", "2025-03-26"),
            ],
        )
        .await;
        assert_eq!(list_response.status, 200);
        let list_message = list_response.jsonrpc(2);
        assert_eq!(
            list_message["result"]["tools"].as_array().unwrap().len(),
            51
        );

        let image_response = post_json(
            address,
            &json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": { "name": "export_image", "arguments": {} }
            }),
            &[
                ("Mcp-Session-Id", &session_id),
                ("MCP-Protocol-Version", "2025-03-26"),
            ],
        )
        .await;
        assert_eq!(image_response.status, 200);
        let image_message = image_response.jsonrpc(3);
        assert_eq!(image_message["result"]["isError"], false);
        assert_eq!(image_message["result"]["content"][1]["type"], "image");
        assert_eq!(
            image_message["result"]["structuredContent"]["format"],
            "png"
        );

        let error_response = post_json(
            address,
            &json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": { "name": "get_current_project", "arguments": {} }
            }),
            &[
                ("Mcp-Session-Id", &session_id),
                ("MCP-Protocol-Version", "2025-03-26"),
            ],
        )
        .await;
        let error_message = error_response.jsonrpc(4);
        assert_eq!(error_message["result"]["isError"], true);
        assert_eq!(
            error_message["result"]["structuredContent"]["error"]["code"],
            "NO_ACTIVE_PROJECT"
        );

        cancellation_token.cancel();
        tokio::time::timeout(Duration::from_secs(2), server)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(bind_loopback_listener(address).is_ok());
    }

    #[tokio::test]
    async fn streamable_http_rejects_untrusted_host_and_origin_but_allows_native_originless_clients(
    ) {
        let (address, cancellation_token, server) = start_test_server().await;
        let body = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": { "name": "desktop-mcp-security-test", "version": "1.0.0" }
            }
        });

        let bad_host = post_json(address, &body, &[("Host", "attacker.example")]).await;
        assert!(!bad_host.status.is_success());

        let bad_origin = post_json(address, &body, &[("Origin", "https://attacker.example")]).await;
        assert!(!bad_origin.status.is_success());

        let desktop_origin =
            post_json(address, &body, &[("Origin", "http://tauri.localhost")]).await;
        assert_eq!(desktop_origin.status, 200);

        let native_client = post_request(address, &body).await;
        assert_eq!(native_client.status, 200);

        cancellation_token.cancel();
        tokio::time::timeout(Duration::from_secs(2), server)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(bind_loopback_listener(address).is_ok());
    }
}
