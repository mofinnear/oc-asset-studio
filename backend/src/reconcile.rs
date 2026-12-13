//! v1.14：磁盘对账。
//!
//! 问题的根：软件判断「这张图还在不在」靠的是 `asset_aliases.exists_on_disk`，
//! 而扫描器只在扫到文件时把它置 1，从不因为文件被删除而置 0；
//! 列表查询也完全不看存在性。所以业主在访达里删掉文件后，素材库里照旧显示。
//!
//! 这里的做法：不删任何库行，只给素材打一个「此刻是否真在磁盘上」的标记
//! （`assets.on_disk`），并把副本标记（`asset_aliases.exists_on_disk`）与磁盘真值对齐。
//! 文件放回并重新扫描后，素材会自动回来（扫描器按 sha256 复用原素材）。
//!
//! 两条硬规矩：
//! 1. 判不出来（盘没插、没权限）的一律**保持原值**，绝不当成「已删除」；
//! 2. 整轮对账在后台线程里跑，看门狗超时就**一列都不写**。

use anyhow::{anyhow, Result};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

use crate::db::{init_db, open_conn};
use crate::models::ReconcileReport;
use crate::scanner::sha256_file;

/// 手动点「核对磁盘」时的最长等待时间。超过就整轮放弃，不写任何数据。
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(120);
/// 扫描完成后自动对账的等待上限，比手动入口短，避免扫描按钮久等。
pub const SCAN_HOOK_TIMEOUT: Duration = Duration::from_secs(30);
/// 启动后延迟多久开始后台对账（先让 HTTP 服务起来）。
const STARTUP_DELAY: Duration = Duration::from_secs(3);

/// 同一时刻只允许一轮对账在跑。
static RECONCILE_INFLIGHT: AtomicBool = AtomicBool::new(false);

/// 工作线程结束时自动把「正在对账」的标志放回去。
/// 线程 panic 时也会走 Drop，不会把标志永远卡在 true。
struct InflightGuard;

impl Drop for InflightGuard {
    fn drop(&mut self) {
        RECONCILE_INFLIGHT.store(false, Ordering::SeqCst);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PathState {
    /// 文件确实在磁盘上
    Alive,
    /// 文件确实不在磁盘上
    Missing,
    /// 判不出来（盘没插上、没权限、stat 卡住）
    Unknown,
}

/// 路径所在的卷根（`/Volumes/<盘名>`）。不在 /Volumes 下则返回 None。
fn volume_root(path: &str) -> Option<String> {
    let rest = path.strip_prefix("/Volumes/")?;
    let name = rest.split('/').next().unwrap_or("");
    if name.is_empty() {
        None
    } else {
        Some(format!("/Volumes/{}", name))
    }
}

/// 探一个具体文件。权限类错误一律算 Unknown（判不出来），不当成已删除。
fn probe_path(path: &str) -> PathState {
    match std::fs::metadata(Path::new(path)) {
        Ok(md) => {
            if md.is_file() {
                PathState::Alive
            } else {
                // 路径还在，但已经不是文件了（变成目录之类）→ 当作内容不在
                PathState::Missing
            }
        }
        Err(e) => {
            if e.kind() == std::io::ErrorKind::NotFound {
                PathState::Missing
            } else {
                PathState::Unknown
            }
        }
    }
}

/// 探一个卷根是否真的挂着。
fn probe_volume(root: &str) -> PathState {
    match std::fs::metadata(Path::new(root)) {
        Ok(md) if md.is_dir() => PathState::Alive,
        Ok(_) => PathState::Unknown,
        Err(e) => {
            if e.kind() == std::io::ErrorKind::NotFound {
                // 卷根不在 = 这个盘没插上（或已被弹出）
                PathState::Missing
            } else {
                PathState::Unknown
            }
        }
    }
}

/// 逐条探路径，带缓存（同一个路径只 stat 一次）与卷级保护。
struct Prober {
    file_cache: HashMap<String, PathState>,
    vol_cache: HashMap<String, PathState>,
    skipped_volumes: Vec<String>,
}

impl Prober {
    fn new() -> Self {
        Self {
            file_cache: HashMap::new(),
            vol_cache: HashMap::new(),
            skipped_volumes: Vec::new(),
        }
    }

    fn probe(&mut self, path: &str) -> PathState {
        if path.is_empty() {
            return PathState::Unknown;
        }
        if let Some(s) = self.file_cache.get(path) {
            return *s;
        }
        let state = match volume_root(path) {
            Some(root) => {
                let vol_state = *self
                    .vol_cache
                    .entry(root.clone())
                    .or_insert_with(|| probe_volume(&root));
                match vol_state {
                    PathState::Alive => probe_path(path),
                    PathState::Missing => {
                        // 整块盘都没挂 → 这一卷上的路径全部判不出来，保持原值
                        if !self.skipped_volumes.contains(&root) {
                            self.skipped_volumes.push(root.clone());
                        }
                        PathState::Unknown
                    }
                    PathState::Unknown => PathState::Unknown,
                }
            }
            None => probe_path(path),
        };
        self.file_cache.insert(path.to_string(), state);
        state
    }

    fn unknown_paths(&self) -> i64 {
        self.file_cache
            .values()
            .filter(|s| **s == PathState::Unknown)
            .count() as i64
    }
}

/// 一轮对账算出来的改动计划（还没落库）。
struct Plan {
    /// (素材 id, 新的 on_disk)
    asset_updates: Vec<(i64, i64)>,
    /// (副本 id, 新的 exists_on_disk)
    alias_updates: Vec<(i64, i64)>,
    scanned_assets: i64,
    checked_paths: i64,
    hidden: i64,
    restored: i64,
    aliases_marked_missing: i64,
    aliases_marked_present: i64,
    unknown_paths: i64,
    skipped_volumes: Vec<String>,
}

/// 只读地算出一轮对账的改动计划。这期间不写库。
fn compute_plan() -> Result<Plan> {
    let conn = open_conn()?;
    compute_plan_with_conn(&conn)
}

fn compute_plan_with_conn(conn: &rusqlite::Connection) -> Result<Plan> {
    // 读素材：(id, primary_path, sha256, 当前 on_disk, is_removed)
    let mut assets: Vec<(i64, String, String, i64, i64)> = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT id, COALESCE(primary_path, ''), COALESCE(sha256, ''), COALESCE(on_disk, 1), COALESCE(is_removed, 0) FROM assets",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            assets.push((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?));
        }
    }

    // 统计同一 primary_path 下存在多少条未移除资产（用于检测原地覆写留下的多哈希幽灵行）
    let mut primary_path_counts: HashMap<String, usize> = HashMap::new();
    for (_, primary_path, _, _, is_removed) in &assets {
        if *is_removed == 0 && !primary_path.is_empty() {
            *primary_path_counts.entry(primary_path.clone()).or_insert(0) += 1;
        }
    }

    // 读副本：(id, asset_id, file_path, 当前 exists_on_disk)
    let mut aliases: Vec<(i64, i64, String, i64)> = Vec::new();
    {
        let mut stmt = conn
            .prepare("SELECT id, asset_id, file_path, exists_on_disk FROM asset_aliases")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            aliases.push((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?));
        }
    }

    let mut alias_by_asset: HashMap<i64, Vec<(i64, String, i64)>> = HashMap::new();
    let mut alias_owner_by_path: HashMap<String, i64> = HashMap::new();
    for (alias_id, asset_id, path, exists) in aliases {
        alias_owner_by_path.insert(path.clone(), asset_id);
        alias_by_asset
            .entry(asset_id)
            .or_default()
            .push((alias_id, path, exists));
    }

    let mut prober = Prober::new();
    let mut disk_sha256_cache: HashMap<String, Option<String>> = HashMap::new();
    let mut get_disk_sha256 = |path: &str| -> Option<String> {
        disk_sha256_cache
            .entry(path.to_string())
            .or_insert_with(|| sha256_file(Path::new(path)).ok())
            .clone()
    };

    let mut asset_updates: Vec<(i64, i64)> = Vec::new();
    let mut alias_updates: Vec<(i64, i64)> = Vec::new();
    let mut hidden = 0i64;
    let mut restored = 0i64;
    let mut aliases_marked_missing = 0i64;
    let mut aliases_marked_present = 0i64;
    let scanned_assets = assets.len() as i64;

    for (asset_id, primary_path, asset_sha256, cur_on_disk, _) in assets {
        let mut any_alive = false;
        let mut any_unknown = false;

        if let Some(list) = alias_by_asset.get(&asset_id) {
            for (alias_id, path, cur_exists) in list {
                match prober.probe(path) {
                    PathState::Alive => {
                        let collided = primary_path_counts.get(path).copied().unwrap_or(0) > 1;
                        let hash_stale = collided
                            && !asset_sha256.is_empty()
                            && matches!(get_disk_sha256(path).as_deref(), Some(h) if h != asset_sha256.as_str());
                        if hash_stale {
                            if *cur_exists != 0 {
                                alias_updates.push((*alias_id, 0));
                                aliases_marked_missing += 1;
                            }
                        } else {
                            any_alive = true;
                            if *cur_exists != 1 {
                                alias_updates.push((*alias_id, 1));
                                aliases_marked_present += 1;
                            }
                        }
                    }
                    PathState::Missing => {
                        if *cur_exists != 0 {
                            alias_updates.push((*alias_id, 0));
                            aliases_marked_missing += 1;
                        }
                    }
                    PathState::Unknown => {
                        any_unknown = true;
                    }
                }
            }
        }

        // 副本全不在时，再看主路径本身：
        // 若该主路径上有多条不同 sha256 的记录、或别名行已归属另一条资产，则必须校验磁盘真实 sha256，
        // 只保留与当前磁盘文件哈希一致的记录，隐藏原地覆写留下的陈旧幽灵行。
        if !any_alive && !primary_path.is_empty() {
            match prober.probe(&primary_path) {
                PathState::Alive => {
                    let multi_at_path = primary_path_counts.get(&primary_path).copied().unwrap_or(0) > 1;
                    let owned_by_other = alias_owner_by_path
                        .get(&primary_path)
                        .map(|owner| *owner != asset_id)
                        .unwrap_or(false);
                    if (multi_at_path || owned_by_other) && !asset_sha256.is_empty() {
                        match get_disk_sha256(&primary_path) {
                            Some(disk_hash) => {
                                if disk_hash == asset_sha256 {
                                    any_alive = true;
                                }
                            }
                            None => any_unknown = true,
                        }
                    } else {
                        any_alive = true;
                    }
                }
                PathState::Missing => {}
                PathState::Unknown => any_unknown = true,
            }
        }

        let new_on_disk = if any_alive {
            1
        } else if any_unknown {
            // 判不出来 → 保持原值，不做任何改动
            cur_on_disk
        } else {
            0
        };

        if new_on_disk != cur_on_disk {
            asset_updates.push((asset_id, new_on_disk));
            if new_on_disk == 0 {
                hidden += 1;
            } else {
                restored += 1;
            }
        }
    }

    let checked_paths = prober.file_cache.len() as i64;
    let unknown_paths = prober.unknown_paths();

    Ok(Plan {
        asset_updates,
        alias_updates,
        scanned_assets,
        checked_paths,
        hidden,
        restored,
        aliases_marked_missing,
        aliases_marked_present,
        unknown_paths,
        skipped_volumes: prober.skipped_volumes,
    })
}

/// 把计划一次性写回（一个事务）。没有改动就不开事务、不写库。
fn apply_plan(plan: &Plan) -> Result<()> {
    if plan.asset_updates.is_empty() && plan.alias_updates.is_empty() {
        return Ok(());
    }
    let mut conn = open_conn()?;
    let tx = conn.transaction()?;
    {
        let mut st = tx.prepare("UPDATE assets SET on_disk = ?2 WHERE id = ?1")?;
        for (id, value) in &plan.asset_updates {
            st.execute(rusqlite::params![id, value])?;
        }
        let mut st = tx.prepare("UPDATE asset_aliases SET exists_on_disk = ?2 WHERE id = ?1")?;
        for (id, value) in &plan.alias_updates {
            st.execute(rusqlite::params![id, value])?;
        }
    }
    tx.commit()?;
    Ok(())
}

/// 跑一轮磁盘对账。
///
/// - 整轮计算放在后台线程里，调用方用 `recv_timeout` 看着门狗；
/// - 超时 / 出错 → **一列都不写**，直接返回错误；
/// - 同一时刻只允许一轮在跑。
pub fn reconcile_disk_state(timeout: Duration) -> Result<ReconcileReport> {
    let started = Instant::now();
    init_db()?;

    if RECONCILE_INFLIGHT.swap(true, Ordering::SeqCst) {
        return Err(anyhow!("上一次对账还没结束，请稍后再试"));
    }

    let (tx, rx) = mpsc::channel::<Result<Plan>>();
    let worker = std::thread::spawn(move || {
        let _guard = InflightGuard;
        let _ = tx.send(compute_plan());
    });

    let plan = match rx.recv_timeout(timeout) {
        Ok(Ok(plan)) => plan,
        Ok(Err(e)) => {
            let _ = worker.join();
            return Err(e);
        }
        Err(RecvTimeoutError::Timeout) => {
            // 看门狗：整轮放弃。工作线程可能还卡在 stat 上，
            // 它自己会把「正在对账」的标志放回去，不会一直占着。
            return Err(anyhow!(
                "对账超时（{} 秒），本轮没有改动任何数据",
                timeout.as_secs()
            ));
        }
        Err(RecvTimeoutError::Disconnected) => {
            return Err(anyhow!("对账线程意外结束"));
        }
    };
    let _ = worker.join();

    apply_plan(&plan)?;

    let visible_after = {
        let conn = open_conn()?;
        conn.query_row(
            "SELECT COUNT(*) FROM assets WHERE is_removed = 0 AND on_disk = 1",
            [],
            |r| r.get::<_, i64>(0),
        )?
    };

    let mut message = format!(
        "核对完成：隐藏 {} 条，恢复 {} 条，标记失效副本 {} 条，当前可见 {} 项",
        plan.hidden, plan.restored, plan.aliases_marked_missing, visible_after
    );
    if !plan.skipped_volumes.is_empty() {
        message.push_str(&format!(
            "；跳过了 {}（盘未挂载或不可访问，其上的条目保持原样）",
            plan.skipped_volumes.join("、")
        ));
    }
    if plan.unknown_paths > 0 {
        message.push_str(&format!("；有 {} 条路径判不出来，已保持原样", plan.unknown_paths));
    }

    Ok(ReconcileReport {
        ok: true,
        scanned_assets: plan.scanned_assets,
        checked_paths: plan.checked_paths,
        hidden: plan.hidden,
        restored: plan.restored,
        aliases_marked_missing: plan.aliases_marked_missing,
        aliases_marked_present: plan.aliases_marked_present,
        unknown_paths: plan.unknown_paths,
        skipped_volumes: plan.skipped_volumes.clone(),
        visible_after,
        duration_ms: started.elapsed().as_millis(),
        message,
    })
}

/// 启动后后台跑一次对账（不阻塞 HTTP 服务）。失败只记日志。
pub fn spawn_startup_reconcile() {
    std::thread::spawn(|| {
        std::thread::sleep(STARTUP_DELAY);
        match reconcile_disk_state(DEFAULT_TIMEOUT) {
            Ok(report) => eprintln!(
                "[reconcile] 启动对账完成：隐藏 {} 条，恢复 {} 条，可见 {} 项（{} ms）",
                report.hidden, report.restored, report.visible_after, report.duration_ms
            ),
            Err(e) => eprintln!("[reconcile] 启动对账未完成：{}", e),
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    #[test]
    fn test_reconcile_hides_stale_hashes_for_overwritten_primary_path() -> Result<()> {
        let tmp_dir = std::env::temp_dir().join(format!(
            "oc-reconcile-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)?
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp_dir)?;
        let img_path = tmp_dir.join("sheet.png");
        let backup_path = tmp_dir.join("sheet-v1-copy.png");
        std::fs::write(&img_path, b"version-3-content")?;
        std::fs::write(&backup_path, b"version-1-content")?;

        let img_str = img_path.to_string_lossy().to_string();
        let backup_str = backup_path.to_string_lossy().to_string();
        let h_v3 = sha256_file(&img_path)?;
        let h_v1 = sha256_file(&backup_path)?;
        let h_v2 = "2222222222222222222222222222222222222222222222222222222222222222".to_string();

        let conn = Connection::open_in_memory()?;
        conn.execute_batch(
            r#"
            CREATE TABLE assets (
                id INTEGER PRIMARY KEY,
                primary_path TEXT,
                sha256 TEXT,
                on_disk INTEGER DEFAULT 1,
                is_removed INTEGER DEFAULT 0
            );
            CREATE TABLE asset_aliases (
                id INTEGER PRIMARY KEY,
                asset_id INTEGER,
                file_path TEXT UNIQUE,
                exists_on_disk INTEGER DEFAULT 1
            );
            "#,
        )?;

        // 3 rows sharing the exact same primary_path:
        // id=1 (v1): has another alive alias at backup_path -> MUST stay on_disk=1
        // id=2 (v2): no other alias, stale hash -> MUST be hidden (on_disk=0)
        // id=3 (v3): matches current disk sha256, owns alias at img_path -> MUST stay on_disk=1
        conn.execute(
            "INSERT INTO assets (id, primary_path, sha256, on_disk, is_removed) VALUES (1, ?1, ?2, 1, 0)",
            rusqlite::params![img_str, h_v1],
        )?;
        conn.execute(
            "INSERT INTO assets (id, primary_path, sha256, on_disk, is_removed) VALUES (2, ?1, ?2, 1, 0)",
            rusqlite::params![img_str, h_v2],
        )?;
        conn.execute(
            "INSERT INTO assets (id, primary_path, sha256, on_disk, is_removed) VALUES (3, ?1, ?2, 1, 0)",
            rusqlite::params![img_str, h_v3],
        )?;
        conn.execute(
            "INSERT INTO asset_aliases (id, asset_id, file_path, exists_on_disk) VALUES (10, 1, ?1, 1)",
            rusqlite::params![backup_str],
        )?;
        conn.execute(
            "INSERT INTO asset_aliases (id, asset_id, file_path, exists_on_disk) VALUES (11, 3, ?1, 1)",
            rusqlite::params![img_str],
        )?;

        let plan = compute_plan_with_conn(&conn)?;
        assert_eq!(plan.hidden, 1, "only stale v2 without other aliases should be hidden");
        assert_eq!(plan.asset_updates, vec![(2, 0)]);

        let _ = std::fs::remove_dir_all(&tmp_dir);
        Ok(())
    }
}
