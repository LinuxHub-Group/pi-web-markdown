// The test runner stages the unmodified desktop server.rs next to this file.
mod server;

use std::io::{self, BufRead};
use std::path::PathBuf;

fn main() {
    let mut args = std::env::args_os().skip(1).map(PathBuf::from);
    let root = args.next().unwrap();
    let standalone = args.next().unwrap();
    let next = args.next().unwrap();
    let (port, state) = server::start(root, None).unwrap();
    state.allow_dir(&standalone);
    println!("[pi-md] open http://127.0.0.1:{port}");

    // Simulate the host without adding a control route or accepting arbitrary paths.
    for line in io::stdin().lock().lines() {
        assert_eq!(line.unwrap(), "switch");
        state.set_root(&next).unwrap();
    }
}
