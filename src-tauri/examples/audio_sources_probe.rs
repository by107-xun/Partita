fn main() {
    let secs: u64 = std::env::args().nth(1).and_then(|s| s.parse().ok()).unwrap_or(8);
    for _ in 0..secs {
        #[cfg(windows)]
        for (app, title, peak) in partita_lib::audio_sources(std::process::id()) {
            println!("{peak:.2}  {app}  「{title}」");
        }
        println!("--");
        std::thread::sleep(std::time::Duration::from_secs(1));
    }
}
