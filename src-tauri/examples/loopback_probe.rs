use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use std::sync::{Arc, Mutex};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let secs: f64 = args.get(1).and_then(|s| s.parse().ok()).unwrap_or(10.0);
    let out = args.get(2).cloned().unwrap_or_else(|| "loopback.wav".into());

    let host = cpal::default_host();
    let dev = host.default_output_device().expect("没有输出设备");
    let cfg = dev.default_output_config().expect("取不到输出配置");
    let ch = cfg.channels() as usize;
    let rate = cfg.sample_rate().0 as f64;
    println!("输出设备：{}（{rate}Hz {ch}声道 {:?}）", dev.name().unwrap_or_default(), cfg.sample_format());

    let mono: Arc<Mutex<Vec<f32>>> = Arc::new(Mutex::new(Vec::new()));
    let m2 = mono.clone();
    let sc: cpal::StreamConfig = cfg.clone().into();
    let stream = match cfg.sample_format() {
        cpal::SampleFormat::F32 => dev.build_input_stream(
            &sc,
            move |d: &[f32], _: &_| {
                let mut m = m2.lock().unwrap();
                for fr in d.chunks(ch) { m.push(fr.iter().sum::<f32>() / ch as f32); }
            },
            |e| eprintln!("流错误：{e}"),
            None,
        ),
        cpal::SampleFormat::I16 => dev.build_input_stream(
            &sc,
            move |d: &[i16], _: &_| {
                let mut m = m2.lock().unwrap();
                for fr in d.chunks(ch) { m.push(fr.iter().map(|&x| x as f32 / 32768.0).sum::<f32>() / ch as f32); }
            },
            |e| eprintln!("流错误：{e}"),
            None,
        ),
        f => panic!("不支持的格式 {f:?}"),
    }
    .expect("建回环流失败");
    stream.play().expect("开流失败");
    let t0 = std::time::Instant::now();
    std::thread::sleep(std::time::Duration::from_secs_f64(secs));
    drop(stream);
    let wall = t0.elapsed().as_secs_f64();

    let src = mono.lock().unwrap().clone();
    let ratio = rate / 16000.0;
    let mut o: Vec<i16> = Vec::new();
    let n = ratio.round() as usize;
    if n >= 1 && (ratio - n as f64).abs() < 1e-6 {
        for c in src.chunks_exact(n) { o.push((c.iter().sum::<f32>() / n as f32).clamp(-1.0, 1.0).mul_add(32767.0, 0.0) as i16); }
    } else {
        let mut p = 0.0f64;
        while (p as usize) + 1 < src.len() {
            let i = p as usize; let f = (p - i as f64) as f32;
            o.push(((src[i] * (1.0 - f) + src[i + 1] * f).clamp(-1.0, 1.0) * 32767.0) as i16);
            p += ratio;
        }
    }
    let peak = o.iter().map(|&x| (x as i32).abs()).max().unwrap_or(0) as f32 / 32768.0;
    let rms = (o.iter().map(|&x| (x as f64 / 32768.0).powi(2)).sum::<f64>() / o.len().max(1) as f64).sqrt();
    println!("抓了 {wall:.1}s 墙钟 / 得到 {:.1}s 音频（静音时 WASAPI 回环不给数据，所以可能更短）", o.len() as f64 / 16000.0);
    println!("峰值 {peak:.3}  均方根 {rms:.4}");

    let mut w: Vec<u8> = Vec::new();
    let data_len = (o.len() * 2) as u32;
    w.extend(b"RIFF"); w.extend((36 + data_len).to_le_bytes()); w.extend(b"WAVEfmt ");
    w.extend(16u32.to_le_bytes()); w.extend(1u16.to_le_bytes()); w.extend(1u16.to_le_bytes());
    w.extend(16000u32.to_le_bytes()); w.extend(32000u32.to_le_bytes()); w.extend(2u16.to_le_bytes()); w.extend(16u16.to_le_bytes());
    w.extend(b"data"); w.extend(data_len.to_le_bytes());
    for s in &o { w.extend(s.to_le_bytes()); }
    std::fs::write(&out, w).expect("写文件失败");
    println!("已存：{out}");
}
