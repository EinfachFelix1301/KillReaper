//! Clip schneiden: Stücke behalten, Tempo je Stück, Bildausschnitt, Lautstärke. Das Original bleibt.
use crate::ff;
use anyhow::{bail, Result};
use serde::Deserialize;
use std::path::Path;

#[derive(Clone, Debug, Deserialize)]
pub struct Part {
    pub from: f64,
    pub to: f64,
    pub speed: f64,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Edit {
    pub parts: Vec<Part>,
    /// x, y, Breite, Höhe als Anteil vom Bild
    pub crop: Option<[f64; 4]>,
    /// 1 = unverändert, 0 = stumm
    pub volume: f64,
}

impl Edit {
    /// Werte aus der Oberfläche prüfen und auf den Clip begrenzen.
    pub fn check(mut self, duration: f64) -> Result<Self> {
        let sane = |v: f64| v.is_finite();
        if self.parts.is_empty() || self.parts.len() > 80 || !sane(self.volume) || self.crop.is_some_and(|c| !c.iter().all(|v| sane(*v))) {
            bail!("Dieser Schnitt geht nicht");
        }
        let mut last = 0.0;
        for p in &mut self.parts {
            if !(sane(p.from) && sane(p.to) && sane(p.speed)) {
                bail!("Dieser Schnitt geht nicht");
            }
            p.from = p.from.max(last);
            p.to = p.to.min(duration);
            p.speed = p.speed.clamp(0.25, 4.0);
            if p.to - p.from < 0.1 {
                bail!("Ein Stück ist zu kurz");
            }
            last = p.to;
        }
        if self.length() < 0.5 {
            bail!("Der Clip wäre zu kurz");
        }
        self.volume = self.volume.clamp(0.0, 3.0);
        Ok(self)
    }

    pub fn length(&self) -> f64 {
        self.parts.iter().map(|p| (p.to - p.from) / p.speed).sum()
    }

    /// Zeitpunkte aus dem Original auf den fertigen Clip umrechnen; Weggeschnittenes entfällt.
    pub fn moved(&self, times: &[f64]) -> Vec<f64> {
        let mut out = vec![];
        let mut at = 0.0;
        for p in &self.parts {
            out.extend(times.iter().filter(|t| **t >= p.from && **t < p.to).map(|t| at + (t - p.from) / p.speed));
            at += (p.to - p.from) / p.speed;
        }
        out
    }
}

fn even(v: f64) -> u32 {
    (v / 2.0).round() as u32 * 2
}

pub fn render(src: &Path, dst: &Path, edit: &Edit, progress: &dyn Fn(f64), stop: &dyn Fn() -> bool) -> Result<()> {
    let info = ff::probe(src)?;
    let sound = info.audio && edit.volume > 0.0;
    let crop = edit.crop.map(|[x, y, w, h]| {
        let (iw, ih) = (info.width as f64, info.height as f64);
        let (w, h) = (even(w * iw).clamp(64.min(info.width), info.width / 2 * 2), even(h * ih).clamp(64.min(info.height), info.height / 2 * 2));
        let (x, y) = (even(x * iw).min(info.width - w), even(y * ih).min(info.height - h));
        format!("crop={w}:{h}:{x}:{y},")
    });
    let mut before: Vec<String> = vec![];
    let (mut graph, mut joints) = (String::new(), String::new());
    for (i, p) in edit.parts.iter().enumerate() {
        before.extend(["-ss".into(), format!("{:.3}", p.from), "-t".into(), format!("{:.3}", p.to - p.from), "-i".into(), src.to_string_lossy().into()]);
        graph += &format!("[{i}:v:0]{}setpts=(PTS-STARTPTS)/{},fps={},setsar=1,format=yuv420p[v{i}];", crop.as_deref().unwrap_or(""), p.speed, info.fps);
        joints += &format!("[v{i}]");
        if sound {
            // atempo kann nicht langsamer als halb
            let tempo = if p.speed < 0.5 { format!("atempo=0.5,atempo={}", p.speed * 2.0) } else { format!("atempo={}", p.speed) };
            graph += &format!("[{i}:a:0]asetpts=PTS-STARTPTS,{tempo},aresample=48000,aformat=channel_layouts=stereo,apad,atrim=0:{:.4}[a{i}];", (p.to - p.from) / p.speed);
            joints += &format!("[a{i}]");
        }
    }
    graph += &format!("{joints}concat=n={}:v=1:a={}", edit.parts.len(), sound as u8);
    graph += &if sound { format!("[v][x];[x]volume={}[a]", edit.volume) } else { "[v]".into() };
    before.extend(["-filter_complex".into(), graph, "-map".into(), "[v]".into()]);
    if sound {
        before.extend(["-map", "[a]", "-c:a", "aac", "-b:a", "192k"].map(String::from));
    }
    let after = ["-movflags".into(), "+faststart".into(), dst.to_string_lossy().into()];
    let r = ff::encode_live(&before, 18, &after, edit.length(), progress, stop);
    if r.is_err() {
        let _ = std::fs::remove_file(dst);
    }
    r
}

#[cfg(test)]
mod tests {
    use super::*;

    fn part(from: f64, to: f64, speed: f64) -> Part {
        Part { from, to, speed }
    }

    #[test]
    fn schnitt_grenzen_und_kills() {
        let e = Edit { parts: vec![part(-1.0, 4.0, 1.0), part(6.0, 99.0, 0.5)], crop: None, volume: 1.0 }.check(10.0).unwrap();
        assert_eq!((e.parts[0].from, e.parts[1].to, e.length()), (0.0, 10.0, 12.0));
        assert_eq!(e.moved(&[1.0, 5.0, 7.0]), vec![1.0, 6.0]);
        assert!(Edit { parts: vec![], crop: None, volume: 1.0 }.check(10.0).is_err());
        assert!(Edit { parts: vec![part(0.0, f64::NAN, 1.0)], crop: None, volume: 1.0 }.check(10.0).is_err());
    }

    #[test]
    fn schnitt_rendert() {
        let dir = std::env::temp_dir().join(format!("killreaper-schnitt-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("a.mp4");
        let mut a: Vec<String> = ["-f", "lavfi", "-i", "testsrc2=s=1280x720:r=60:d=8", "-f", "lavfi", "-i", "sine=d=8", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac"].map(String::from).to_vec();
        a.push(src.to_string_lossy().into());
        ff::run(&a).unwrap();
        let go = |name: &str, e: Edit| {
            let dst = dir.join(name);
            render(&src, &dst, &e.check(8.0).unwrap(), &|_| {}, &|| false).unwrap();
            ff::probe(&dst).unwrap()
        };
        let i = go("b.mp4", Edit { parts: vec![part(1.0, 3.0, 1.0), part(4.0, 5.0, 0.25), part(6.0, 8.0, 2.0)], crop: Some([0.34, 0.0, 0.3164, 1.0]), volume: 1.5 });
        assert!((i.duration - 7.0).abs() < 0.1, "{}", i.duration);
        assert_eq!((i.width, i.height, i.audio, i.fps), (404, 720, true, 60));
        let i = go("c.mp4", Edit { parts: vec![part(0.0, 2.0, 1.0)], crop: None, volume: 0.0 });
        assert_eq!((i.width, i.audio), (1280, false));
        let dst = dir.join("d.mp4");
        assert!(render(&src, &dst, &Edit { parts: vec![part(0.0, 8.0, 0.25)], crop: None, volume: 1.0 }, &|_| {}, &|| true).is_err());
        assert!(!dst.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
