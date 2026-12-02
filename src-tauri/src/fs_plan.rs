/// One entry of a tree to delete. `is_dir` is false for files and symlinks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanEntry {
    pub path: String,
    pub is_dir: bool,
}

fn depth(path: &str) -> usize {
    path.split(['/', '\\']).filter(|s| !s.is_empty()).count()
}

/// Orders entries so every child is removed before its parent: deepest first,
/// files before directories at the same depth. The sort is stable for equal keys.
pub fn removal_order(entries: &[PlanEntry]) -> Vec<PlanEntry> {
    let mut out = entries.to_vec();
    out.sort_by(|a, b| {
        depth(&b.path)
            .cmp(&depth(&a.path))
            .then(a.is_dir.cmp(&b.is_dir))
    });
    out
}

/// One entry below a transfer root. `rel` is relative to the root and always uses `/`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RelEntry {
    pub rel: String,
    pub is_dir: bool,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlannedFile {
    pub rel: String,
    pub size: u64,
}

/// What a folder transfer will do: create `dirs` in order, then copy `files`.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TransferPlan {
    /// Relative folders to create, parents first. The first entry is `""` (the root itself).
    pub dirs: Vec<String>,
    pub files: Vec<PlannedFile>,
    pub total_bytes: u64,
    pub file_count: u64,
}

/// Builds the transfer plan for a walked tree. Ancestors of files are added to `dirs`
/// even when the walk did not list them, so a folder is always created before its contents.
pub fn build_plan(entries: &[RelEntry]) -> TransferPlan {
    let mut dirs: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
    let mut files = Vec::new();
    for entry in entries {
        let rel = entry.rel.trim_matches('/');
        if rel.is_empty() {
            continue;
        }
        let parts: Vec<&str> = rel.split('/').collect();
        let dir_parts = if entry.is_dir {
            &parts[..]
        } else {
            &parts[..parts.len() - 1]
        };
        for end in 1..=dir_parts.len() {
            dirs.insert(dir_parts[..end].join("/"));
        }
        if !entry.is_dir {
            files.push(PlannedFile {
                rel: rel.to_string(),
                size: entry.size,
            });
        }
    }
    let mut ordered: Vec<String> = dirs.into_iter().collect();
    ordered.sort_by(|a, b| {
        a.split('/')
            .count()
            .cmp(&b.split('/').count())
            .then(a.cmp(b))
    });
    ordered.insert(0, String::new());
    files.sort_by(|a, b| a.rel.cmp(&b.rel));
    let total_bytes = files.iter().map(|f| f.size).sum();
    let file_count = files.len() as u64;
    TransferPlan {
        dirs: ordered,
        files,
        total_bytes,
        file_count,
    }
}

/// Joins `base` and a `/`-separated relative path using `sep` (`/` for remote, `\` or `/` for local).
pub fn map_path(base: &str, rel: &str, sep: char) -> String {
    let rel = rel.trim_matches('/');
    let root_only = base.chars().all(|c| c == '/' || c == '\\');
    let trimmed = base.trim_end_matches(['/', '\\']);
    if rel.is_empty() {
        return if root_only && !base.is_empty() {
            sep.to_string()
        } else {
            base.to_string()
        };
    }
    let rel = rel.replace('/', &sep.to_string());
    format!("{trimmed}{sep}{rel}")
}

#[cfg(test)]
mod plan_tests {
    use super::*;

    fn d(rel: &str) -> RelEntry {
        RelEntry { rel: rel.into(), is_dir: true, size: 0 }
    }
    fn f(rel: &str, size: u64) -> RelEntry {
        RelEntry { rel: rel.into(), is_dir: false, size }
    }

    #[test]
    fn empty_folder_creates_only_the_root() {
        let plan = build_plan(&[]);
        assert_eq!(plan.dirs, vec![String::new()]);
        assert!(plan.files.is_empty());
        assert_eq!((plan.total_bytes, plan.file_count), (0, 0));
    }

    #[test]
    fn empty_subfolder_is_kept() {
        let plan = build_plan(&[d("empty"), f("a.txt", 3)]);
        assert_eq!(plan.dirs, vec!["", "empty"]);
        assert_eq!(plan.file_count, 1);
    }

    #[test]
    fn nested_folders_are_created_parents_first() {
        let plan = build_plan(&[f("a/b/c.txt", 5), d("a/b"), d("a"), d("z"), f("a/x.txt", 1)]);
        assert_eq!(plan.dirs, vec!["", "a", "z", "a/b"]);
        let files: Vec<&str> = plan.files.iter().map(|p| p.rel.as_str()).collect();
        assert_eq!(files, vec!["a/b/c.txt", "a/x.txt"]);
    }

    #[test]
    fn unlisted_ancestors_are_added() {
        let plan = build_plan(&[f("a/b/c.txt", 5)]);
        assert_eq!(plan.dirs, vec!["", "a", "a/b"]);
    }

    #[test]
    fn totals_sum_bytes_and_files() {
        let plan = build_plan(&[d("a"), f("a/1", 10), f("2", 32), f("a/3", 0)]);
        assert_eq!(plan.total_bytes, 42);
        assert_eq!(plan.file_count, 3);
    }

    #[test]
    fn map_path_uses_target_separator() {
        assert_eq!(map_path("/home/u/dst", "a/b.txt", '/'), "/home/u/dst/a/b.txt");
        assert_eq!(map_path("C:\\dst\\", "a/b.txt", '\\'), "C:\\dst\\a\\b.txt");
        assert_eq!(map_path("/", "a", '/'), "/a");
        assert_eq!(map_path("/home/u/dst/", "", '/'), "/home/u/dst/");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(path: &str, is_dir: bool) -> PlanEntry {
        PlanEntry {
            path: path.to_string(),
            is_dir,
        }
    }

    #[test]
    fn children_come_before_parents() {
        let tree = vec![
            e("/a", true),
            e("/a/b", true),
            e("/a/b/c.txt", false),
            e("/a/d.txt", false),
        ];
        let order: Vec<String> = removal_order(&tree).into_iter().map(|x| x.path).collect();
        assert_eq!(order, vec!["/a/b/c.txt", "/a/d.txt", "/a/b", "/a"]);
    }

    #[test]
    fn every_parent_is_after_all_its_descendants() {
        let tree = vec![
            e("/r", true),
            e("/r/x", true),
            e("/r/x/y", true),
            e("/r/x/y/f", false),
            e("/r/z", false),
        ];
        let order = removal_order(&tree);
        for (i, parent) in order.iter().enumerate().filter(|(_, p)| p.is_dir) {
            let prefix = format!("{}/", parent.path);
            for (j, other) in order.iter().enumerate() {
                if other.path.starts_with(&prefix) {
                    assert!(j < i, "{} must precede {}", other.path, parent.path);
                }
            }
        }
    }

    #[test]
    fn handles_windows_separators_and_empty_input() {
        assert!(removal_order(&[]).is_empty());
        let order = removal_order(&[e("C:\\a", true), e("C:\\a\\b.txt", false)]);
        assert_eq!(order[0].path, "C:\\a\\b.txt");
        assert_eq!(order[1].path, "C:\\a");
    }
}
