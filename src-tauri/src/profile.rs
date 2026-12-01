use std::path::PathBuf;

pub fn directory() -> Option<PathBuf> {
    std::env::var_os("PASSKY_PROFILE_DIR")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
}
