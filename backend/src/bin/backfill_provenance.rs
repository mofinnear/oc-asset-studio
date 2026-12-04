//! 重建「创作过程档案」：把与原创角色关联的过程稿，按批次目录归并为创作批次，
//! 并为每一张过程稿写入阶段（探索/候选/入选/淘汰）与证据等级（完整/部分/仅文件指纹）。
//!
//! 口径说明：
//! - 批次目录 = 资产路径中最靠近文件、且形如 `YYYY-MM-DD-xxx` 的目录段。
//! - 阶段由库内字段推导：canonical 资产 / status=final / 已收入合集 → 入选；
//!   status=candidate 或 version_num≥2 → 候选；其余 → 探索。
//! - 证据等级：有提示词记录且有谱系边且有 sha256 → 完整；命中其中之一 → 部分；
//!   否则 → 仅文件指纹（只有时间戳与 sha256 可查证）。
//! - 随机种子与过程备注绝不代写：上游没给就如实留空。
//!
//! 用法：
//!   cargo run --bin backfill-provenance -- [--db <library.db>] [--dry-run]

use anyhow::{Context, Result};
use clap::Parser;
use oc_asset_studio::provenance::backfill;
use rusqlite::Connection;

#[derive(Parser, Debug)]
#[command(
    name = "backfill-provenance",
    about = "重建 OC Asset Studio 的创作过程档案（创作批次 + 过程稿阶段与证据等级）"
)]
struct Args {
    /// 目标 SQLite 库路径（默认取 config::db_path()）
    #[arg(long)]
    db: Option<String>,

    /// 只演练不写库
    #[arg(long, default_value_t = false)]
    dry_run: bool,
}

fn main() -> Result<()> {
    let args = Args::parse();
    let db_path = args
        .db
        .unwrap_or_else(|| oc_asset_studio::config::db_path().to_string_lossy().to_string());
    println!("数据库: {}", db_path);

    let conn = Connection::open(&db_path).with_context(|| format!("打开数据库失败: {}", db_path))?;
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;")?;
    oc_asset_studio::provenance::ensure_schema(&conn)?;

    if args.dry_run {
        println!("--dry-run：只演算口径，不写入任何档案数据（仍会确保新表存在）。");
        let report = backfill(&conn, true)?;
        print_report(&report);
        return Ok(());
    }

    let report = backfill(&conn, false)?;
    print_report(&report);
    Ok(())
}

fn print_report(r: &oc_asset_studio::provenance::BackfillReport) {
    println!("--- 回填结果 ---");
    println!("创作批次: {}", r.sessions_upserted);
    println!("过程稿条目: {}", r.processes_upserted);
    println!("覆盖角色: {}", r.characters_covered);
    println!(
        "阶段分布: 探索 {} / 候选 {} / 入选 {} / 淘汰 {}",
        r.stages.explore, r.stages.candidate, r.stages.selected, r.stages.discarded
    );
    println!(
        "证据等级: 完整 {} / 部分 {} / 仅文件指纹 {}（加权覆盖率 {:.1}%）",
        r.evidence.full,
        r.evidence.partial,
        r.evidence.none,
        r.evidence.coverage_percent()
    );
    if r.skipped_no_batch > 0 {
        println!("未能识别批次目录而跳过: {}", r.skipped_no_batch);
    }
    println!("生成时间: {}", r.generated_at);
}
