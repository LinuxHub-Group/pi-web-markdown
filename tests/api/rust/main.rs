// Test the actual desktop startup path with a minimal embedded UI.
use pi_md_server as server;

use std::io::{self, BufRead};
use std::path::PathBuf;

fn main() {
    let mut args = std::env::args_os().skip(1).map(PathBuf::from);
    let root = args.next().unwrap();
    let standalone = args.next().unwrap();
    let next = args.next().unwrap();
    let library_open = std::env::args_os().nth(4).is_none();
    let (port, state) = server::start(root, Some(0), library_open, |path| {
        (path == "index.html").then_some(include_bytes!("../../../index.html").as_slice())
    })
    .unwrap();
    state.allow_dir(&standalone);
    println!("[pi-md] open http://127.0.0.1:{port}");

    // Simulate the host without adding a control route or accepting arbitrary paths.
    for line in io::stdin().lock().lines() {
        assert_eq!(line.unwrap(), "switch");
        state.set_root(&next).unwrap();
        println!("[pi-md] switched");
    }
}
