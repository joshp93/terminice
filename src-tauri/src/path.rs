//! Locating executables on the user's `PATH`.

use std::env;
use std::ffi::OsStr;

/// Finds an executable by name on the `PATH`.
///
/// @param name - The file name to look for.
/// @returns The absolute path when a matching file exists, otherwise `None`.
pub fn find_on_path(name: &str) -> Option<String> {
    find_in_path(name, None)
}

/// Finds an executable by name on a given `PATH` value.
///
/// The value is the `PATH` a child process would be started with, which lets a
/// lookup use the environment a version manager supplied rather than only the
/// one this process inherited.
///
/// @param name - The file name to look for.
/// @param path - The `PATH` to search, or none for the process's own.
/// @returns The absolute path when a matching file exists, otherwise `None`.
pub fn find_in_path(name: &str, path: Option<&OsStr>) -> Option<String> {
    let value = path.map(OsStr::to_owned).or_else(|| env::var_os("PATH"))?;
    if value.is_empty() {
        return None;
    }
    env::split_paths(&value)
        .map(|dir| dir.join(name))
        .find(|candidate| candidate.is_file())
        .map(|candidate| candidate.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::find_in_path;
    use std::ffi::OsStr;
    use std::path::PathBuf;

    /// A directory of this test's own, removed when the guard is dropped.
    struct Scratch(PathBuf);

    impl Scratch {
        fn new() -> Self {
            let directory =
                std::env::temp_dir().join(format!("terminice-path-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&directory).expect("the scratch folder");
            Self(directory)
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.0).ok();
        }
    }

    #[test]
    fn finds_a_program_in_the_given_path_only() {
        let dir = Scratch::new();
        let program = dir.0.join("opencode.cmd");
        std::fs::write(&program, "").expect("the program");

        assert_eq!(
            find_in_path("opencode.cmd", Some(dir.0.as_os_str())),
            Some(program.to_string_lossy().into_owned())
        );
        assert_eq!(find_in_path("missing.cmd", Some(dir.0.as_os_str())), None);
    }

    #[test]
    fn an_empty_path_finds_nothing() {
        assert_eq!(find_in_path("opencode.cmd", Some(OsStr::new(""))), None);
    }
}
