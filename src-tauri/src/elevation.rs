//! Whether this process holds an administrator token.

use std::sync::OnceLock;

/// Whether the process is running elevated.
///
/// The answer is read once and kept, because the token cannot change while the
/// process lives and the lookup starts a program.
///
/// @returns True when the process is elevated.
pub fn is_elevated() -> bool {
    static ELEVATED: OnceLock<bool> = OnceLock::new();
    *ELEVATED.get_or_init(read)
}

/// Reads the integrity level from the groups of the process's token.
///
/// `whoami` is asked rather than the token directly: this crate forbids
/// `unsafe`, and the safe token APIs need a dependency for one bit. The
/// integrity-level SIDs are stable across languages, which the labels are not.
///
/// @returns True for a high or system mandatory level.
#[cfg(windows)]
fn read() -> bool {
    use crate::spawn::hide_console;
    use std::process::{Command, Stdio};

    let mut command = Command::new("whoami");
    command.args(["/groups"]).stdin(Stdio::null());
    hide_console(&mut command);
    let Ok(output) = command.output() else {
        return false;
    };
    let groups = String::from_utf8_lossy(&output.stdout);
    groups.contains("S-1-16-12288") || groups.contains("S-1-16-16384")
}

/// Reports no elevation away from Windows.
///
/// @returns False.
#[cfg(not(windows))]
fn read() -> bool {
    false
}
