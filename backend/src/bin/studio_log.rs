use anyhow::{bail, Result};
use clap::Parser;
use oc_asset_studio::scanner::run_scan;
use serde_json::json;
use std::fs;
use std::path::PathBuf;

#[derive(Parser, Debug)]
#[command(name = "studio-log", about = "登记 AI 出图 Prompt 与参考图谱系到 OC Asset Studio")]
struct Args {
    /// 新生成的图片路径
    #[arg(long)]
    output: PathBuf,

    /// 本次生图使用的完整 Prompt
    #[arg(long)]
    prompt: String,

    /// 负向 Prompt（可选）
    #[arg(long, default_value = "")]
    negative_prompt: String,

    /// 参考图路径（可多次传入）
    #[arg(long = "ref")]
    refs: Vec<PathBuf>,

    /// 上一轮迭代父图路径（用于 V1->V5 演进树）
    #[arg(long, default_value = "")]
    parent: String,

    /// 生图模型/引擎标识
    #[arg(long, default_value = "codex-image-gen")]
    model: String,

    /// 随机种子（可选）
    #[arg(long, default_value = "")]
    seed: String,

    /// 本轮迭代改动备注
    #[arg(long, default_value = "")]
    note: String,

    /// 只写 .asset.json 旁车，不立即刷新 SQLite
    #[arg(long, default_value_t = false)]
    no_scan: bool,
}

fn main() -> Result<()> {
    let args = Args::parse();
    let out_path = fs::canonicalize(&args.output)?;
    if !out_path.is_file() {
        bail!("输出图片不存在: {}", out_path.display());
    }

    let ref_paths: Vec<String> = args
        .refs
        .iter()
        .map(|p| fs::canonicalize(p).unwrap_or_else(|_| p.clone()).to_string_lossy().to_string())
        .collect();

    let parent_path = if args.parent.trim().is_empty() {
        String::new()
    } else {
        let p = PathBuf::from(args.parent.trim());
        fs::canonicalize(&p).unwrap_or(p).to_string_lossy().to_string()
    };

    let sidecar = out_path.with_extension("asset.json");
    let payload = json!({
        "output_path": out_path.to_string_lossy(),
        "prompt": args.prompt,
        "negative_prompt": args.negative_prompt,
        "ref_paths": ref_paths,
        "parent_path": parent_path,
        "model": args.model,
        "seed": args.seed,
        "note": args.note,
    });
    fs::write(&sidecar, serde_json::to_string_pretty(&payload)?)?;
    println!("已写入旁车元数据: {}", sidecar.display());

    if !args.no_scan {
        let stats = run_scan(None)?;
        println!("数据库同步完成: {}", serde_json::to_string(&stats)?);
    }
    Ok(())
}
