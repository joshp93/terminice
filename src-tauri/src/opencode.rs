//! OpenCode sessions driven over the Agent Client Protocol.

use crate::path::find_in_path;
use crate::spawn::hide_console;
use serde::Serialize;
use std::collections::HashMap;
use std::ffi::OsStr;
use std::io::{BufRead, BufReader, Write};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::ipc::Channel;
use uuid::Uuid;

/// Events an OpenCode session emits to the frontend.
#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum OpenCodeEvent {
    /// One newline-delimited JSON-RPC message on the session's stdout.
    Line { line: String },
    /// One line of diagnostics on the session's stderr.
    Stderr { line: String },
    /// The session ended, with its exit code when one is available.
    Exit { code: Option<i32> },
}

impl OpenCodeEvent {
    fn line(line: String) -> Self {
        OpenCodeEvent::Line { line }
    }

    fn stderr(line: String) -> Self {
        OpenCodeEvent::Stderr { line }
    }
}

struct Session {
    /// Held behind its own lock so a write that blocks cannot hold up the
    /// registry, and so writes to the same session still serialise.
    stdin: Arc<Mutex<ChildStdin>>,
}

/// Registry of live OpenCode sessions.
#[derive(Default)]
pub struct OpenCodeSessions(Mutex<HashMap<String, Session>>);

/// Starts an OpenCode ACP session and streams its events to `on_event`.
///
/// Returns the identifier used by the other OpenCode commands. Dropping the
/// session closes the child's stdin, which ends it.
#[tauri::command]
pub fn start_opencode(
    state: tauri::State<'_, OpenCodeSessions>,
    node: tauri::State<'_, crate::node::NodeEnvironment>,
    on_event: Channel<OpenCodeEvent>,
    cwd: Option<String>,
    detect_node: bool,
) -> Result<String, String> {
    let environment = node.vars(detect_node);
    let program = opencode_binary(&environment)?;
    log::info!("starting opencode ({program}) in {:?}", cwd);
    let mut command = interpreter_command(&program);
    command.arg("acp");
    if let Some(dir) = cwd {
        command.current_dir(dir);
    }
    hide_console(&mut command);
    // OpenCode ships its own runtime, but its tools can still run node-based
    // commands, so the same version-manager lookup the Claude session uses is
    // applied here too.
    command.envs(
        environment
            .iter()
            .map(|(key, value)| (key.as_str(), value.as_str())),
    );
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = command.spawn().map_err(|error| {
        log::error!("could not start {program}: {error}");
        format!("could not start {program}: {error}")
    })?;

    let stdin = child
        .stdin
        .take()
        .ok_or("opencode stdin was not captured")?;
    let stdout = child
        .stdout
        .take()
        .ok_or("opencode stdout was not captured")?;
    let stderr = child
        .stderr
        .take()
        .ok_or("opencode stderr was not captured")?;
    let id = Uuid::new_v4().to_string();

    pump_lines(stdout, on_event.clone(), OpenCodeEvent::line, "stdout");
    let stderr_pump = pump_lines(stderr, on_event.clone(), OpenCodeEvent::stderr, "stderr");

    thread::spawn(move || {
        let code = child.wait().ok().and_then(|status| status.code());
        // The pump reads what the process last said before it exited, and the
        // window is told about the exit only after that has been delivered, so
        // a failure is not reported without the lines that explain it.
        let _ = stderr_pump.join();
        match code {
            Some(0) | None => log::info!("the opencode process ended with exit code {code:?}"),
            Some(code) => log::error!("the opencode process ended with exit code {code}"),
        }
        let _ = on_event.send(OpenCodeEvent::Exit { code });
    });

    state.0.lock().map_err(|error| error.to_string())?.insert(
        id.clone(),
        Session {
            stdin: Arc::new(Mutex::new(stdin)),
        },
    );

    Ok(id)
}

/// Writes one newline-terminated JSON-RPC message to an OpenCode session.
///
/// The registry is only held long enough to clone the session's writer, because
/// a write blocks for as long as the child declines to read.
#[tauri::command]
pub fn send_opencode_line(
    state: tauri::State<'_, OpenCodeSessions>,
    id: String,
    line: String,
) -> Result<(), String> {
    let writer = {
        let sessions = state.0.lock().map_err(|error| error.to_string())?;
        sessions
            .get(&id)
            .ok_or_else(|| format!("unknown opencode session: {id}"))?
            .stdin
            .clone()
    };

    let mut stdin = writer.lock().map_err(|error| error.to_string())?;
    stdin.write_all(line.as_bytes()).map_err(|error| {
        log::error!("could not write to opencode: {error}");
        error.to_string()
    })?;
    stdin.write_all(b"\n").map_err(|error| error.to_string())?;
    stdin.flush().map_err(|error| {
        log::error!("could not flush an opencode message: {error}");
        error.to_string()
    })
}

/// Stops tracking an OpenCode session, which ends it by closing its stdin.
#[tauri::command]
pub fn close_opencode(state: tauri::State<'_, OpenCodeSessions>, id: String) -> Result<(), String> {
    state
        .0
        .lock()
        .map_err(|error| error.to_string())?
        .remove(&id);
    Ok(())
}

/// Pumps one of a session's streams into its events.
///
/// @param source - The stream to read.
/// @param on_event - The channel the lines are sent to.
/// @param wrap - Builds the event for one line.
/// @param label - The stream's name, for the log.
/// @returns The thread doing the reading, which ends when the stream does.
fn pump_lines<R>(
    source: R,
    on_event: Channel<OpenCodeEvent>,
    wrap: fn(String) -> OpenCodeEvent,
    label: &'static str,
) -> thread::JoinHandle<()>
where
    R: std::io::Read + Send + 'static,
{
    thread::spawn(move || {
        for line in BufReader::new(source).lines() {
            match line {
                Ok(line) => {
                    if label == "stderr" {
                        log::warn!("opencode stderr: {line}");
                    }
                    if on_event.send(wrap(line)).is_err() {
                        log::debug!("the window stopped listening to opencode {label}");
                        break;
                    }
                }
                Err(error) => {
                    log::debug!("opencode {label} could not be read: {error}");
                    break;
                }
            }
        }
    })
}

fn interpreter_command(program: &str) -> Command {
    if program.ends_with(".cmd") || program.ends_with(".bat") {
        let mut command = Command::new("cmd");
        command.arg("/c").arg(program);
        command
    } else {
        Command::new(program)
    }
}

#[cfg(windows)]
const OPENCODE_BINARY_NAMES: &[&str] =
    &["opencode.exe", "opencode.cmd", "opencode.bat", "opencode"];

#[cfg(not(windows))]
const OPENCODE_BINARY_NAMES: &[&str] = &["opencode"];

/// Finds the OpenCode CLI a session should run.
///
/// The `PATH` the session will be started with is searched first, because a
/// Start-menu launch inherits Explorer's rather than the shell's: a version
/// manager can supply a newer OpenCode than the one that happens to be installed
/// somewhere Explorer's `PATH` points at, and the two must not disagree with what
/// the same session would use from a terminal.
///
/// @param environment - The variables the session is started with.
/// @returns The program to run, or a message naming what to install.
fn opencode_binary(environment: &[(String, String)]) -> Result<String, String> {
    if let Ok(explicit) = std::env::var("TERMINICE_OPENCODE_BINARY") {
        if !explicit.is_empty() {
            return Ok(explicit);
        }
    }

    let path = environment
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("PATH"))
        .map(|(_, value)| OsStr::new(value));

    OPENCODE_BINARY_NAMES
        .iter()
        .find_map(|name| find_in_path(name, path))
        .ok_or_else(|| {
            "Could not find the `opencode` CLI on PATH. Install OpenCode, or point \
             TERMINICE_OPENCODE_BINARY at its full path."
                .to_string()
        })
}
