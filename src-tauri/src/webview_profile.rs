//! The WebView2 profile a window uses.

use crate::elevation;
use std::path::PathBuf;
use tauri::Manager;

/// The directory this process's WebView2 profile lives in.
///
/// WebView2 keys a browser process by its profile directory, and a process of
/// one integrity level cannot drive a browser started by another: the window
/// draws and updates, but clicks and keys never reach the page. A profile per
/// level keeps an elevated window and a normal one from sharing a browser, at
/// the cost of one profile each.
///
/// @param app - The application whose local data directory holds the profile.
/// @returns The profile directory, or none when that directory is unknown.
pub fn directory(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path()
        .app_local_data_dir()
        .ok()
        .map(|directory| directory.join(profile_name(elevation::is_elevated())))
}

/// The profile directory's name for one integrity level.
///
/// @param elevated - Whether the process holds an administrator token.
/// @returns The directory's name.
fn profile_name(elevated: bool) -> &'static str {
    if elevated {
        "EBWebView-elevated"
    } else {
        "EBWebView-standard"
    }
}

#[cfg(test)]
mod tests {
    use super::profile_name;

    #[test]
    fn each_integrity_level_gets_a_profile_of_its_own() {
        assert_eq!(profile_name(true), "EBWebView-elevated");
        assert_eq!(profile_name(false), "EBWebView-standard");
        assert_ne!(profile_name(true), profile_name(false));
    }
}
