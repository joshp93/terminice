//! terminice — a chat client for Claude Code.

mod browser;
mod claude;
mod elevation;
mod files;
mod history;
mod home;
mod logging;
mod mic;
mod node;
mod opencode;
mod path;
mod resample;
mod sessions;
mod settings;
mod shell;
mod spawn;
mod speech;
mod startup;
mod version;
mod voice;
mod webview_profile;
mod window_colour;

/// Starts the terminice application.
pub fn run() {
    logging::init();

    tauri::Builder::default()
        .manage(claude::ClaudeSessions::default())
        .manage(opencode::OpenCodeSessions::default())
        .manage(node::NodeEnvironment::default())
        .manage(files::FileIndex::default())
        .manage(shell::ShellCommands::default())
        .manage(voice::Voice::default())
        .manage(window_colour::WindowColours::default())
        .setup(|app| {
            // The window is built here rather than from the config directly,
            // because its WebView2 profile depends on the integrity level this
            // process runs at. WebView2 shares one browser per profile, and a
            // browser started by the other level refuses this one's input.
            let config = app
                .config()
                .app
                .windows
                .first()
                .cloned()
                .ok_or("no window is configured")?;
            let mut window = tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?;
            if let Some(directory) = webview_profile::directory(app.handle()) {
                log::info!(
                    "webview profile {} (elevated: {})",
                    directory.display(),
                    elevation::is_elevated()
                );
                window = window.data_directory(directory);
            }
            window.build()?;

            // The settings file is the one thing the frontend and a hand-edit
            // both write, so it is watched rather than only read at startup.
            settings::watch_settings(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            startup::startup_directory_command,
            version::app_version,
            logging::open_logs_folder,
            logging::log_message,
            claude::start_claude,
            claude::send_claude_line,
            claude::close_claude,
            opencode::start_opencode,
            opencode::send_opencode_line,
            opencode::close_opencode,
            files::suggest_files,
            files::warm_file_index,
            sessions::list_sessions,
            sessions::read_session_replay,
            sessions::remember_interrupted,
            sessions::forget_interrupted,
            sessions::take_interrupted,
            shell::run_shell_command,
            shell::stop_shell_command,
            browser::open_external_url,
            history::load_user_history,
            history::save_user_history,
            settings::load_settings,
            settings::save_settings,
            voice::voice_status,
            voice::start_voice_recording,
            voice::stop_voice_recording,
            voice::download_voice_model,
            window_colour::claim_window_colour,
        ])
        .run(tauri::generate_context!())
        .expect("error while running terminice");
}
