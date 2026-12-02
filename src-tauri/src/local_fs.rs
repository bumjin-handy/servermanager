use crate::fs_plan::{removal_order, PlanEntry, RelEntry};
use crate::models::RemoteFileEntry;
use anyhow::{bail, Context, Result};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

/// Virtual root that lists all local drives / mount points.
pub const COMPUTER_ROOT: &str = "";

fn path_string(path: &Path) -> String {
    path.to_string_lossy().to_string()
}

pub fn home_dir() -> Result<PathBuf> {
    dirs::home_dir().context("로컬 홈 디렉터리를 찾을 수 없습니다")
}

pub fn ensure_dir(path: &Path) -> Result<()> {
    fs::create_dir_all(path).with_context(|| format!("디렉터리 생성 실패: {}", path.display()))
}

pub fn write_text(path: &Path, content: &str) -> Result<()> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            ensure_dir(parent)?;
        }
    }
    fs::write(path, content).with_context(|| format!("파일 쓰기 실패: {}", path.display()))
}

pub fn rename(from: &Path, to: &Path) -> Result<()> {
    if to.exists() {
        bail!("같은 이름이 이미 있습니다: {}", to.display());
    }
    fs::rename(from, to).with_context(|| format!("이름 변경 실패: {}", from.display()))
}

/// Every descendant of `root` (not including `root`). Symlinks are not followed.
fn descendants(root: &Path) -> Result<Vec<PlanEntry>> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(&dir).with_context(|| format!("읽기 실패: {}", dir.display()))? {
            let entry = entry.context("디렉터리 항목 읽기 실패")?;
            let is_dir = entry.file_type().context("파일 종류 읽기 실패")?.is_dir();
            let path = entry.path();
            if is_dir {
                stack.push(path.clone());
            }
            out.push(PlanEntry {
                path: path_string(&path),
                is_dir,
            });
        }
    }
    Ok(out)
}

/// Maximum folder depth a recursive transfer walks before giving up.
pub const MAX_WALK_DEPTH: usize = 64;

/// Walks `root` for a folder upload. Symlinks are skipped so link cycles cannot loop.
pub fn walk(root: &Path) -> Result<Vec<RelEntry>> {
    let mut out = Vec::new();
    let mut stack = vec![(root.to_path_buf(), String::new(), 0usize)];
    while let Some((dir, prefix, depth)) = stack.pop() {
        if depth >= MAX_WALK_DEPTH {
            bail!("폴더가 너무 깊습니다({MAX_WALK_DEPTH}단계 초과): {}", dir.display());
        }
        for entry in fs::read_dir(&dir).with_context(|| format!("읽기 실패: {}", dir.display()))? {
            let entry = entry.context("디렉터리 항목 읽기 실패")?;
            let kind = entry.file_type().context("파일 종류 읽기 실패")?;
            if kind.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let rel = if prefix.is_empty() {
                name
            } else {
                format!("{prefix}/{name}")
            };
            if kind.is_dir() {
                stack.push((entry.path(), rel.clone(), depth + 1));
                out.push(RelEntry { rel, is_dir: true, size: 0 });
            } else {
                let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
                out.push(RelEntry { rel, is_dir: false, size });
            }
        }
    }
    Ok(out)
}

/// Number of entries (files and folders) below `path`; 0 for a file.
pub fn count(path: &Path) -> Result<u64> {
    let meta = fs::symlink_metadata(path).with_context(|| format!("경로 확인 실패: {}", path.display()))?;
    if !meta.is_dir() {
        return Ok(0);
    }
    Ok(descendants(path)?.len() as u64)
}

pub fn remove(path: &Path, recursive: bool) -> Result<()> {
    let meta = fs::symlink_metadata(path).with_context(|| format!("경로 확인 실패: {}", path.display()))?;
    if !meta.is_dir() {
        return fs::remove_file(path).with_context(|| format!("파일 삭제 실패: {}", path.display()));
    }
    if recursive {
        for entry in removal_order(&descendants(path)?) {
            let p = Path::new(&entry.path);
            if entry.is_dir {
                fs::remove_dir(p)
            } else {
                fs::remove_file(p)
            }
            .with_context(|| format!("삭제 실패: {}", entry.path))?;
        }
    }
    fs::remove_dir(path)
        .with_context(|| format!("폴더 삭제 실패(비어 있지 않을 수 있습니다): {}", path.display()))
}

pub fn list_drives() -> Result<Vec<RemoteFileEntry>> {
    #[cfg(windows)]
    {
        let mut drives = Vec::new();
        for letter in b'A'..=b'Z' {
            let root = format!("{}:\\", letter as char);
            let path = PathBuf::from(&root);
            if path.exists() {
                drives.push(RemoteFileEntry {
                    name: format!("{}:", letter as char),
                    path: root,
                    is_dir: true,
                    size: 0,
                    modified: None,
                });
            }
        }
        if drives.is_empty() {
            bail!("사용 가능한 로컬 드라이브를 찾지 못했습니다");
        }
        Ok(drives)
    }
    #[cfg(not(windows))]
    {
        Ok(vec![RemoteFileEntry {
            name: "/".to_string(),
            path: "/".to_string(),
            is_dir: true,
            size: 0,
            modified: None,
        }])
    }
}

pub fn list_dir(path: &Path) -> Result<Vec<RemoteFileEntry>> {
    let raw = path.to_string_lossy();
    if raw.is_empty() {
        return list_drives();
    }

    if !path.exists() {
        bail!("경로가 없습니다: {}", path.display());
    }
    if !path.is_dir() {
        bail!("디렉터리가 아닙니다: {}", path.display());
    }

    let mut entries = Vec::new();
    for entry in fs::read_dir(path).with_context(|| format!("읽기 실패: {}", path.display()))? {
        let entry = entry.context("디렉터리 항목 읽기 실패")?;
        let meta = entry.metadata().context("메타데이터 읽기 실패")?;
        let name = entry.file_name().to_string_lossy().to_string();
        if name == "." || name == ".." {
            continue;
        }
        entries.push(RemoteFileEntry {
            name,
            path: path_string(&entry.path()),
            is_dir: meta.is_dir(),
            size: if meta.is_file() { meta.len() } else { 0 },
            modified: meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs()),
        });
    }

    entries.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });
    Ok(entries)
}

/// Returns parent path. Drive roots (`C:\` / `C:/`) become the virtual computer root (`""`).
pub fn parent_path(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    let trimmed = normalized.trim_end_matches('/');

    if trimmed.is_empty() {
        return COMPUTER_ROOT.to_string();
    }

    #[cfg(windows)]
    {
        if trimmed.len() == 2 && trimmed.as_bytes()[1] == b':' {
            return COMPUTER_ROOT.to_string();
        }
    }

    let p = PathBuf::from(if cfg!(windows) {
        normalized.replace('/', "\\")
    } else {
        normalized.clone()
    });

    match p.parent() {
        Some(parent) => {
            let s = path_string(parent);
            if s.is_empty() {
                COMPUTER_ROOT.to_string()
            } else if cfg!(windows) {
                let t = s.trim_end_matches(['\\', '/']);
                if t.len() == 2 && t.as_bytes().get(1) == Some(&b':') {
                    format!("{}\\", t)
                } else {
                    s
                }
            } else {
                s
            }
        }
        None => COMPUTER_ROOT.to_string(),
    }
}

/// Open a local path in an external editor or app.
/// `editor`: `cursor` | `vscode` | `editplus` | `dbeaver`
pub fn open_with_editor(path: &Path, editor: &str) -> Result<()> {
    if !path.exists() {
        bail!("경로가 없습니다: {}", path.display());
    }

    let candidates = editor_candidates(editor)?;
    let mut last_err = None;
    for program in candidates {
        match spawn_external(&program, path, editor) {
            Ok(()) => return Ok(()),
            Err(e) => last_err = Some(e),
        }
    }

    bail!(
        "{} 실행 실패: {}",
        editor_label(editor),
        last_err
            .map(|e| e.to_string())
            .unwrap_or_else(|| "실행 파일을 찾을 수 없습니다".into())
    )
}

fn editor_label(editor: &str) -> &'static str {
    match editor {
        "cursor" => "Cursor",
        "vscode" => "VS Code",
        "editplus" => "EditPlus",
        "dbeaver" => "DBeaver",
        _ => "에디터",
    }
}

fn editor_candidates(editor: &str) -> Result<Vec<PathBuf>> {
    let mut list = Vec::new();
    match editor {
        "cursor" => {
            list.push(PathBuf::from("cursor"));
            if let Some(local) = dirs::data_local_dir() {
                list.push(
                    local
                        .join("Programs")
                        .join("cursor")
                        .join("resources")
                        .join("app")
                        .join("bin")
                        .join(if cfg!(windows) { "cursor.cmd" } else { "cursor" }),
                );
            }
        }
        "vscode" => {
            list.push(PathBuf::from("code"));
            if let Some(local) = dirs::data_local_dir() {
                list.push(
                    local
                        .join("Programs")
                        .join("Microsoft VS Code")
                        .join("bin")
                        .join(if cfg!(windows) { "code.cmd" } else { "code" }),
                );
            }
            #[cfg(windows)]
            {
                list.push(PathBuf::from(
                    r"C:\Program Files\Microsoft VS Code\bin\code.cmd",
                ));
            }
        }
        "editplus" => {
            list.push(PathBuf::from("editplus"));
            #[cfg(windows)]
            {
                list.push(PathBuf::from(r"C:\Program Files\EditPlus\editplus.exe"));
                list.push(PathBuf::from(r"C:\Program Files (x86)\EditPlus\editplus.exe"));
                if let Some(local) = dirs::data_local_dir() {
                    list.push(local.join("Programs").join("EditPlus").join("editplus.exe"));
                }
            }
        }
        "dbeaver" => {
            list.push(PathBuf::from("dbeaver"));
            #[cfg(windows)]
            {
                list.push(PathBuf::from(r"C:\Program Files\DBeaver\dbeaver.exe"));
                if let Some(local) = dirs::data_local_dir() {
                    list.push(local.join("DBeaver").join("dbeaver.exe"));
                }
            }
        }
        _ => bail!("지원하지 않는 에디터입니다: {editor}"),
    }
    Ok(list)
}

pub fn open_with_program(file: &Path, executable: &Path, args: &[String]) -> Result<()> {
    if !file.exists() {
        bail!("경로가 없습니다: {}", file.display());
    }
    if !executable.exists() {
        bail!("실행 파일이 없습니다: {}", executable.display());
    }
    spawn_program(executable, args)
}

fn spawn_program(program: &Path, args: &[String]) -> Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "start", "", "/B"])
            .arg(program)
            .creation_flags(CREATE_NO_WINDOW);
        for arg in args {
            cmd.arg(arg);
        }
        cmd.spawn()
            .with_context(|| format!("실행 실패: {}", program.display()))?;
        return Ok(());
    }

    #[cfg(not(windows))]
    {
        let mut cmd = Command::new(program);
        for arg in args {
            cmd.arg(arg);
        }
        cmd.spawn()
            .with_context(|| format!("실행 실패: {}", program.display()))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sm-localfs-{}-{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("sub/deep")).unwrap();
        fs::write(dir.join("a.txt"), "a").unwrap();
        fs::write(dir.join("sub/b.txt"), "b").unwrap();
        fs::write(dir.join("sub/deep/c.txt"), "c").unwrap();
        dir
    }

    #[test]
    fn count_and_recursive_remove() {
        let dir = scratch("remove");
        assert_eq!(count(&dir).unwrap(), 5);
        assert_eq!(count(&dir.join("a.txt")).unwrap(), 0);
        assert!(remove(&dir.join("sub"), false).is_err());
        remove(&dir.join("sub"), true).unwrap();
        assert!(!dir.join("sub").exists());
        remove(&dir.join("a.txt"), false).unwrap();
        remove(&dir, false).unwrap();
        assert!(!dir.exists());
    }

    #[test]
    fn walk_lists_relative_entries_with_sizes() {
        let dir = scratch("walk");
        fs::create_dir_all(dir.join("empty")).unwrap();
        let mut got = walk(&dir).unwrap();
        got.sort_by(|a, b| a.rel.cmp(&b.rel));
        let rels: Vec<(&str, bool, u64)> =
            got.iter().map(|e| (e.rel.as_str(), e.is_dir, e.size)).collect();
        assert_eq!(
            rels,
            vec![
                ("a.txt", false, 1),
                ("empty", true, 0),
                ("sub", true, 0),
                ("sub/b.txt", false, 1),
                ("sub/deep", true, 0),
                ("sub/deep/c.txt", false, 1),
            ]
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn rename_refuses_existing_target() {
        let dir = scratch("rename");
        assert!(rename(&dir.join("a.txt"), &dir.join("sub")).is_err());
        rename(&dir.join("a.txt"), &dir.join("z.txt")).unwrap();
        assert!(dir.join("z.txt").exists() && !dir.join("a.txt").exists());
        fs::remove_dir_all(&dir).unwrap();
    }
}

fn spawn_external(program: &Path, path: &Path, app: &str) -> Result<()> {
    // PATH에만 있는 이름(cursor/code/dbeaver)은 exists()가 false여도 시도한다.
    let is_bare_name = program.components().count() == 1;
    if !is_bare_name && !program.exists() {
        bail!("없음: {}", program.display());
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "start", "", "/B"])
            .arg(program)
            .creation_flags(CREATE_NO_WINDOW);
        if app == "dbeaver" {
            cmd.arg("-f").arg(path);
        } else {
            cmd.arg(path);
        }
        cmd.spawn()
            .with_context(|| format!("실행 실패: {}", program.display()))?;
        return Ok(());
    }

    #[cfg(not(windows))]
    {
        let mut cmd = Command::new(program);
        if app == "dbeaver" {
            cmd.args(["-f", &path.to_string_lossy()]);
        } else {
            cmd.arg(path);
        }
        cmd.spawn()
            .with_context(|| format!("실행 실패: {}", program.display()))?;
        Ok(())
    }
}
