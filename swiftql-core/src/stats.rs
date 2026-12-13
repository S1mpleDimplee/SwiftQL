//! Live resource numbers for the Stats sheet: the whole PC, SwiftQL itself (the app and its
//! WebView2 helpers) and the FFmpeg processes it runs. CPU percentages are scaled like Task
//! Manager (100% = every core busy).

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::{Duration, Instant};

use serde::Serialize;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

use crate::bins::command;

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub cpu: f32,
    pub mem: u64,
    pub count: u32,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Gpu {
    pub name: String,
    pub util: f32,
    pub mem_used: u64,
    pub mem_total: u64,
    pub temp: Option<f32>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub cpu: f32,
    pub cores: usize,
    pub mem_used: u64,
    pub mem_total: u64,
    pub app: Usage,
    pub ffmpeg: Usage,
    pub gpu: Option<Gpu>,
}

pub struct StatsSampler {
    sys: Option<System>,
    me: Option<Pid>,
    gpu: Option<Gpu>,
    gpu_at: Option<Instant>,
    gpu_off: bool,
}

impl Default for StatsSampler {
    fn default() -> Self {
        Self::new()
    }
}

impl StatsSampler {
    pub fn new() -> Self {
        StatsSampler {
            sys: System::new().ok(),
            me: sysinfo::get_current_pid().ok(),
            gpu: None,
            gpu_at: None,
            gpu_off: false,
        }
    }

    /// One reading. Call it about once a second; the first CPU numbers after start are 0.
    pub fn sample(&mut self) -> Stats {
        let mut out = Stats::default();
        if let Some(sys) = self.sys.as_mut() {
            sys.refresh_cpu_usage();
            sys.refresh_memory();
            sys.refresh_processes_specifics(
                ProcessesToUpdate::All,
                true,
                ProcessRefreshKind::nothing().with_cpu().with_memory().without_tasks(),
            );
            let cores = sys.cpus().len().max(1);
            out.cores = cores;
            out.cpu = sys.global_cpu_usage().clamp(0.0, 100.0);
            out.mem_used = sys.used_memory();
            out.mem_total = sys.total_memory();
            if let Some(me) = self.me {
                let parents: HashMap<Pid, Pid> = sys
                    .processes()
                    .iter()
                    .filter_map(|(pid, p)| p.parent().map(|pp| (*pid, pp)))
                    .collect();
                let tree = descendants(me, &parents);
                for (pid, p) in sys.processes() {
                    if *pid != me && !tree.contains(pid) {
                        continue;
                    }
                    let name = p.name().to_string_lossy().to_ascii_lowercase();
                    let slot = if is_ffmpeg(&name) { &mut out.ffmpeg } else { &mut out.app };
                    slot.cpu += p.cpu_usage() / cores as f32;
                    slot.mem += p.memory();
                    slot.count += 1;
                }
                out.app.cpu = out.app.cpu.clamp(0.0, 100.0);
                out.ffmpeg.cpu = out.ffmpeg.cpu.clamp(0.0, 100.0);
            }
        }
        out.gpu = self.gpu();
        out
    }

    /// NVIDIA cards only (nvidia-smi ships with the driver). Read at most once a second and
    /// given up for good after the first failure, so PCs without it pay nothing.
    fn gpu(&mut self) -> Option<Gpu> {
        if self.gpu_off {
            return None;
        }
        if self.gpu_at.is_some_and(|t| t.elapsed() < Duration::from_millis(900)) {
            return self.gpu.clone();
        }
        self.gpu_at = Some(Instant::now());
        let read = command(Path::new("nvidia-smi"))
            .args([
                "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu",
                "--format=csv,noheader,nounits",
            ])
            .output()
            .ok()
            .filter(|o| o.status.success())
            .and_then(|o| parse_nvidia_smi(&String::from_utf8_lossy(&o.stdout)));
        if read.is_none() {
            self.gpu_off = true;
        }
        self.gpu = read;
        self.gpu.clone()
    }
}

fn is_ffmpeg(name: &str) -> bool {
    name == "ffmpeg" || name == "ffmpeg.exe" || name == "ffprobe" || name == "ffprobe.exe"
}

fn descendants(root: Pid, parents: &HashMap<Pid, Pid>) -> HashSet<Pid> {
    let mut children: HashMap<Pid, Vec<Pid>> = HashMap::new();
    for (c, p) in parents {
        children.entry(*p).or_default().push(*c);
    }
    let mut seen = HashSet::new();
    let mut stack = vec![root];
    while let Some(p) = stack.pop() {
        for c in children.get(&p).into_iter().flatten() {
            if *c != root && seen.insert(*c) {
                stack.push(*c);
            }
        }
    }
    seen
}

/// First GPU line of `name, util, mem used MiB, mem total MiB, temp`.
pub fn parse_nvidia_smi(text: &str) -> Option<Gpu> {
    let line = text.lines().find(|l| !l.trim().is_empty())?;
    let f: Vec<&str> = line.split(',').map(str::trim).collect();
    if f.len() < 4 {
        return None;
    }
    let num = |s: &str| s.parse::<f32>().ok();
    let mib = |s: &str| s.parse::<u64>().ok().map(|v| v * 1024 * 1024);
    Some(Gpu {
        name: f[0].to_string(),
        util: num(f[1])?,
        mem_used: mib(f[2])?,
        mem_total: mib(f[3])?,
        temp: f.get(4).and_then(|s| num(s)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_nvidia_smi() {
        let g = parse_nvidia_smi("NVIDIA GeForce RTX 3070, 37, 2048, 8192, 61\n").unwrap();
        assert_eq!(g.name, "NVIDIA GeForce RTX 3070");
        assert_eq!(g.util, 37.0);
        assert_eq!(g.mem_used, 2048 * 1024 * 1024);
        assert_eq!(g.temp, Some(61.0));
        assert!(parse_nvidia_smi("No devices were found").is_none());
        assert!(parse_nvidia_smi("").is_none());
        let g = parse_nvidia_smi("GPU, 5, 100, 200, [N/A]").unwrap();
        assert_eq!(g.temp, None);
    }

    #[test]
    fn finds_descendants() {
        let p = |n| Pid::from_u32(n);
        let parents: HashMap<Pid, Pid> =
            [(p(2), p(1)), (p(3), p(2)), (p(4), p(9)), (p(1), p(3))].into_iter().collect();
        let d = descendants(p(1), &parents);
        assert!(d.contains(&p(2)) && d.contains(&p(3)));
        assert!(!d.contains(&p(4)) && !d.contains(&p(1)));
    }

    #[test]
    fn samples_this_process() {
        let mut s = StatsSampler::new();
        let a = s.sample();
        assert!(a.mem_total > 0);
        assert!(a.app.mem > 0, "own process memory should count");
    }
}
