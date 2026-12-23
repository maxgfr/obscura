//! Writing a result without losing anything: it goes to a temporary file
//! beside its destination, and takes its place only once it is whole.

use anyhow::{bail, Context, Result};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufWriter, ErrorKind, Write};
use std::path::{Path, PathBuf};

pub struct Output {
    w: BufWriter<File>,
    target: PathBuf,
    /// The temporary file, until it takes the target's place.
    tmp: Option<PathBuf>,
    force: bool,
}

/// Whether two paths lead to one file, however they are spelled (links, `./x`, case).
pub fn same_file(a: &Path, b: &Path) -> bool {
    match (fs::metadata(a), fs::metadata(b)) {
        #[cfg(unix)]
        (Ok(a), Ok(b)) => {
            use std::os::unix::fs::MetadataExt;
            a.dev() == b.dev() && a.ino() == b.ino()
        }
        #[cfg(not(unix))]
        (Ok(_), Ok(_)) => matches!((fs::canonicalize(a), fs::canonicalize(b)), (Ok(a), Ok(b)) if a == b),
        _ => false,
    }
}

fn exists(path: &Path) -> bool {
    // A link that leads nowhere counts: something is there.
    fs::symlink_metadata(path).is_ok()
}

fn refuse_existing(path: &Path, force: bool) -> Result<()> {
    if !force && exists(path) {
        bail!("{} exists (use --force to overwrite)", path.display());
    }
    Ok(())
}

impl Output {
    pub fn create(path: &Path, force: bool) -> Result<Output> {
        refuse_existing(path, force)?;
        let cannot = || format!("cannot write {}", path.display());
        // Through a link, the file it leads to is replaced, not the link.
        let target = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let old = fs::metadata(&target).ok();
        if old.as_ref().is_some_and(|m| !m.is_file()) {
            // A pipe or a device (/dev/stdout) is written to as it is.
            let file = OpenOptions::new().write(true).open(&target).with_context(cannot)?;
            return Ok(Output { w: BufWriter::with_capacity(1 << 20, file), target, tmp: None, force });
        }
        let name = target.file_name().with_context(cannot)?.to_string_lossy().into_owned();
        for n in 0..100 {
            let tmp = target.with_file_name(format!(".{name}.{}-{n}.tmp", std::process::id()));
            match OpenOptions::new().write(true).create_new(true).open(&tmp) {
                Ok(file) => {
                    let out = Output { w: BufWriter::with_capacity(1 << 20, file), target, tmp: Some(tmp), force };
                    if let (Some(old), Some(tmp)) = (old, &out.tmp) {
                        // No more readable than the file it replaces.
                        fs::set_permissions(tmp, old.permissions()).with_context(cannot)?;
                    }
                    return Ok(out);
                }
                Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e).with_context(cannot),
            }
        }
        bail!("{}: too many temporary files beside it", cannot())
    }

    /// The result is whole: puts it at its place.
    pub fn finish(mut self) -> Result<()> {
        self.w.flush()?;
        if let Some(tmp) = &self.tmp {
            self.w.get_ref().sync_all()?;
            refuse_existing(&self.target, self.force)?;
            fs::rename(tmp, &self.target).with_context(|| format!("cannot write {}", self.target.display()))?;
            self.tmp = None;
        }
        Ok(())
    }
}

impl Write for Output {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.w.write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.w.flush()
    }
}

impl Drop for Output {
    fn drop(&mut self) {
        if let Some(tmp) = &self.tmp {
            let _ = fs::remove_file(tmp);
        }
    }
}
