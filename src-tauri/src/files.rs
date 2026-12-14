//! File suggestions for the composer's `@` menu on backends that do not index
//! files themselves.

use crate::spawn::hide_console;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// The most paths offered for one query.
const LIMIT: usize = 15;

/// How deep the fallback directory walk goes.
const MAX_DEPTH: usize = 6;

/// The most paths one index holds.
const MAX_PATHS: usize = 50_000;

/// How long an index is reused before the directory is read again.
const INDEX_LIFETIME: Duration = Duration::from_secs(30);

/// Directories the fallback walk never enters.
const SKIP: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".venv",
    "__pycache__",
    ".cache",
    ".rustup",
    ".cargo",
    ".nuget",
    ".m2",
    ".gradle",
    ".android",
    ".bun",
    ".npm",
    ".pnpm-store",
    "AppData",
    "Application Data",
    "Local Settings",
    "Library",
];

/// One path in the index, with the normalized key its queries match against.
struct IndexedPath {
    path: String,
    key: String,
}

/// An index built for one directory, and when it was built.
struct Built {
    cwd: String,
    at: Instant,
    paths: Arc<Vec<IndexedPath>>,
}

impl Built {
    /// Whether this index answers for a directory right now.
    ///
    /// @param cwd - The directory being asked about.
    /// @returns True when the index was built for it and is still fresh.
    fn is_fresh_for(&self, cwd: &str) -> bool {
        self.cwd == cwd && self.at.elapsed() < INDEX_LIFETIME
    }
}

/// The cached index and any background refresh in progress.
#[derive(Default)]
struct Cache {
    built: Option<Built>,
    refreshing: Option<String>,
}

/// File lists already read, so typing after an `@` filters a list that exists
/// rather than walking the tree again.
#[derive(Default, Clone)]
pub struct FileIndex(Arc<Mutex<Cache>>);

impl FileIndex {
    /// The paths under a directory, reused while the index is fresh and served
    /// stale while a background refresh runs once it is not.
    ///
    /// @param root - The directory to read.
    /// @returns The paths, relative to `root`.
    fn paths(&self, root: &Path) -> Arc<Vec<IndexedPath>> {
        let cwd = root.to_string_lossy().into_owned();
        let mut held = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let existing = held
            .built
            .as_ref()
            .filter(|built| built.cwd == cwd)
            .map(|built| (built.is_fresh_for(&cwd), Arc::clone(&built.paths)));

        if let Some((fresh, paths)) = existing {
            if fresh {
                return paths;
            }

            if held.refreshing.as_deref() != Some(cwd.as_str()) {
                held.refreshing = Some(cwd.clone());
                let cache = Arc::clone(&self.0);
                let root = root.to_path_buf();
                let refresh_cwd = cwd.clone();
                std::thread::spawn(move || {
                    let paths = Arc::new(read_paths(&root));
                    let mut held = cache
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    if held.refreshing.as_deref() == Some(refresh_cwd.as_str()) {
                        held.refreshing = None;
                        if held
                            .built
                            .as_ref()
                            .is_some_and(|built| built.cwd == refresh_cwd)
                        {
                            held.built = Some(Built {
                                cwd: refresh_cwd,
                                at: Instant::now(),
                                paths,
                            });
                        }
                    }
                });
            }

            return paths;
        }

        let paths = Arc::new(read_paths(root));
        held.built = Some(Built {
            cwd,
            at: Instant::now(),
            paths: Arc::clone(&paths),
        });
        paths
    }
}

/// Suggests project files for what has been typed after an `@`.
///
/// The work runs off the window's thread, because reading a directory that is
/// not a git repository means walking it and that must not hold up the window.
///
/// @param state - The index the session's directory is cached in.
/// @param cwd - The session's working directory.
/// @param query - What has been typed after the `@`.
/// @returns Paths relative to `cwd`, limited and sorted, or the reason the
///   background walk could not be awaited.
#[tauri::command]
pub async fn suggest_files(
    state: tauri::State<'_, FileIndex>,
    cwd: String,
    query: String,
) -> Result<Vec<String>, String> {
    let index = state.inner().clone();
    Ok(
        tauri::async_runtime::spawn_blocking(move || suggestions(&index, &cwd, &query))
            .await
            .unwrap_or_default(),
    )
}

/// Builds the file index for a directory before the first `@` mention needs it.
///
/// @param state - The index the session's directory is cached in.
/// @param cwd - The session's working directory.
#[tauri::command]
pub async fn warm_file_index(
    state: tauri::State<'_, FileIndex>,
    cwd: String,
) -> Result<(), String> {
    let index = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let root = PathBuf::from(cwd);
        if root.is_dir() {
            index.paths(&root);
        }
    })
    .await
    .map_err(|error| error.to_string())
}

/// Suggests files for a query, reading the directory only when the index for it
/// is missing or stale.
///
/// @param index - The index to read or rebuild.
/// @param cwd - The session's working directory.
/// @param query - What has been typed after the `@`.
/// @returns Paths relative to `cwd`, limited and sorted.
fn suggestions(index: &FileIndex, cwd: &str, query: &str) -> Vec<String> {
    let root = PathBuf::from(cwd);
    if !root.is_dir() {
        return Vec::new();
    }

    let paths = index.paths(&root);
    let needle = query.trim().replace('\\', "/").to_lowercase();
    let mut matched: Vec<&str> = paths
        .iter()
        .filter(|entry| needle.is_empty() || entry.key.contains(&needle))
        .map(|entry| entry.path.as_str())
        .collect();
    matched.sort_unstable();
    matched.truncate(LIMIT);
    matched.into_iter().map(str::to_string).collect()
}

/// Lists the paths under a directory, from git when it can and from a walk
/// otherwise.
///
/// @param root - The directory to list.
/// @returns The paths, relative to `root`.
fn read_paths(root: &Path) -> Vec<IndexedPath> {
    let paths = git_files(root).unwrap_or_else(|| walk(root));
    paths
        .into_iter()
        .map(|path| {
            let key = path.replace('\\', "/").to_lowercase();
            IndexedPath { path, key }
        })
        .collect()
}

/// Lists the files git knows about, which honours the repository's ignore rules
/// and is what the agent's own tooling sees.
///
/// @param root - The directory to ask git about.
/// @returns The paths, or none when git is missing or the directory is not a
///   repository.
fn git_files(root: &Path) -> Option<Vec<String>> {
    let mut command = Command::new("git");
    command.arg("-C").arg(root).args([
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "-z",
    ]);
    hide_console(&mut command);
    let output = command.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    Some(
        text.split('\0')
            .filter(|path| !path.is_empty())
            .take(MAX_PATHS)
            .map(|path| path.to_string())
            .collect(),
    )
}

/// Walks a directory tree for its files.
///
/// @param root - The directory to walk.
/// @returns The paths, relative to `root`.
fn walk(root: &Path) -> Vec<String> {
    fn visit(root: &Path, dir: &Path, depth: usize, out: &mut Vec<String>) {
        if depth > MAX_DEPTH || out.len() >= MAX_PATHS {
            return;
        }
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            if out.len() >= MAX_PATHS {
                return;
            }
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            let is_directory = file_type.is_dir() || (file_type.is_symlink() && path.is_dir());
            if is_directory {
                if !SKIP.contains(&name.as_str()) {
                    visit(root, &path, depth + 1, out);
                }
            } else if let Ok(relative) = path.strip_prefix(root) {
                out.push(relative.to_string_lossy().into_owned());
            }
        }
    }

    let mut out = Vec::new();
    visit(root, root, 0, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::{suggestions, Built, FileIndex, INDEX_LIFETIME};
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    /// A directory of this test's own, removed when the guard is dropped.
    struct Scratch(PathBuf);

    impl Scratch {
        fn new() -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let directory = std::env::temp_dir().join(format!(
                "terminice-files-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::SeqCst)
            ));
            std::fs::create_dir_all(&directory).expect("the scratch folder");
            Self(directory)
        }

        fn path(&self) -> &Path {
            &self.0
        }

        fn cwd(&self) -> String {
            self.0.to_string_lossy().into_owned()
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.0).ok();
        }
    }

    #[test]
    fn suggests_matching_files_and_skips_heavy_directories() {
        let dir = Scratch::new();
        std::fs::create_dir_all(dir.path().join("src")).expect("the source folder");
        std::fs::create_dir_all(dir.path().join("node_modules")).expect("the skipped folder");
        std::fs::write(dir.path().join("src/main.rs"), "fn main() {}").expect("the source file");
        std::fs::write(dir.path().join("README.md"), "# readme").expect("the readme");
        std::fs::write(dir.path().join("node_modules/hidden.js"), "").expect("the skipped file");

        let index = FileIndex::default();
        assert_eq!(
            suggestions(&index, &dir.cwd(), "main"),
            vec![format!("src{}main.rs", std::path::MAIN_SEPARATOR)]
        );

        let all = suggestions(&index, &dir.cwd(), "");
        assert!(all.iter().any(|path| path.ends_with("README.md")));
        assert!(!all.iter().any(|path| path.contains("node_modules")));
    }

    #[test]
    fn skips_a_user_profile() {
        let dir = Scratch::new();
        std::fs::create_dir_all(dir.path().join("AppData/Local")).expect("the profile folder");
        std::fs::write(dir.path().join("AppData/Local/cache.js"), "").expect("the cached file");
        std::fs::write(dir.path().join("main.rs"), "").expect("the source file");

        assert!(suggestions(&FileIndex::default(), &dir.cwd(), "cache").is_empty());
    }

    #[test]
    fn an_index_answers_only_its_own_directory_and_only_while_fresh() {
        let built = Built {
            cwd: "D:\\apps\\demo".to_string(),
            at: Instant::now(),
            paths: Arc::new(Vec::new()),
        };
        assert!(built.is_fresh_for("D:\\apps\\demo"));
        assert!(!built.is_fresh_for("D:\\apps\\other"));

        let stale = Built {
            cwd: "D:\\apps\\demo".to_string(),
            at: Instant::now()
                .checked_sub(INDEX_LIFETIME + Duration::from_secs(1))
                .expect("the process has been running for a while"),
            paths: Arc::new(Vec::new()),
        };
        assert!(!stale.is_fresh_for("D:\\apps\\demo"));
    }

    #[test]
    fn a_fresh_index_is_reused_for_later_queries() {
        let dir = Scratch::new();
        std::fs::write(dir.path().join("first.rs"), "").expect("the first file");
        let index = FileIndex::default();

        assert!(suggestions(&index, &dir.cwd(), "second").is_empty());

        std::fs::write(dir.path().join("second.rs"), "").expect("the second file");

        assert!(suggestions(&index, &dir.cwd(), "second").is_empty());
    }
}
