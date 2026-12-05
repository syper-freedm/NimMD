use std::{
    ffi::OsStr,
    io,
    os::unix::process::CommandExt,
    path::Path,
    process::{Command, Stdio},
};

fn app_bundle_root(executable: &Path) -> Option<&Path> {
    let macos = executable.parent()?;
    if macos.file_name() != Some(OsStr::new("MacOS")) {
        return None;
    }
    let contents = macos.parent()?;
    if contents.file_name() != Some(OsStr::new("Contents")) {
        return None;
    }
    let bundle = contents.parent()?;
    (bundle.extension() == Some(OsStr::new("app"))).then_some(bundle)
}

/// Запускает свежий экземпляр приложения без старых аргументов командной строки.
pub(crate) fn relaunch_current_app() -> io::Result<()> {
    let executable = tauri::process::current_binary(&tauri::Env::default())?;
    if let Some(bundle) = app_bundle_root(&executable) {
        // Не передаём -g и --args, чтобы обновлённое приложение открылось на переднем плане
        // и не повторяло аргументы первого запуска после переименования или удаления файла.
        let output = Command::new("/usr/bin/open")
            .arg("-n")
            .arg(bundle)
            .stdin(Stdio::null())
            .output()?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let detail = stderr.trim();
            return Err(io::Error::other(if detail.is_empty() {
                format!("Не удалось перезапустить NimMD (код {})", output.status)
            } else {
                format!("Не удалось перезапустить NimMD: {detail}")
            }));
        }
    } else {
        Command::new(&executable)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(0)
            .spawn()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::app_bundle_root;

    #[test]
    fn detects_app_bundle_root_from_executable_path() {
        assert_eq!(
            app_bundle_root(Path::new("/Applications/NimMD.app/Contents/MacOS/nimmd")),
            Some(Path::new("/Applications/NimMD.app"))
        );
        assert_eq!(
            app_bundle_root(Path::new(
                "/Users/me/Applications/NimMD.app/Contents/MacOS/NimMD"
            )),
            Some(Path::new("/Users/me/Applications/NimMD.app"))
        );
    }

    #[test]
    fn rejects_non_bundle_or_invalid_bundle_layout() {
        for path in [
            "/usr/local/bin/nimmd",
            "/Users/me/dev/NimMD/target/debug/nimmd",
            "/Applications/NimMD.app/Contents/Resources/helper",
            "/Applications/NimMD.app/Contents/MacOS/nested/nimmd",
            "/Applications/NotABundle/Contents/MacOS/nimmd",
            "/Applications/.app/Contents/MacOS/nimmd",
            "nimmd",
        ] {
            assert_eq!(app_bundle_root(Path::new(path)), None, "{path}");
        }
    }
}
