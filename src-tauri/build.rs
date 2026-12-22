use std::path::Path;

fn main() {
    // The UI is embedded at compile time with include_dir!. Ensure the staged
    // folder exists even for a bare `cargo build` (it is gitignored and normally
    // produced by scripts/stage-tauri.mjs).
    let dist = Path::new("resources/dist");
    if !dist.join("index.html").is_file() {
        let _ = std::fs::create_dir_all(dist);
    }
    println!("cargo:rerun-if-changed=resources/dist");
    tauri_build::build();
}
