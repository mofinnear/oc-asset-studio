//! 创作过程档案的 HTML 导出：生成**自包含**、可离线打开、可直接对外出示的证明档案。
//!
//! 设计取向：宁可少放东西，也不放无法追溯的内容。所有字段都能在库里复核；
//! 上游没给的信息（随机种子、未登记的过程备注）一律显式标注「上游未提供」。

use anyhow::Result;
use base64::Engine as _;
use rusqlite::Connection;

use crate::provenance::{
    character_detail, character_summaries, list_sessions, CharacterProvenanceDetail,
    CharacterProvenanceSummary, ProcessEntry, ProvenanceSession,
};

const CSS: &str = r#"
:root{--bg:#0d1117;--panel:#151b23;--line:#232c38;--fg:#e6edf3;--muted:#8b98a9;--accent:#67e8f9;--warn:#fbbf24;--ok:#34d399;--bad:#f87171;}
*{box-sizing:border-box}
body{margin:0;padding:32px 24px;background:var(--bg);color:var(--fg);font:14px/1.6 -apple-system,"PingFang SC","Helvetica Neue",Arial,sans-serif;}
.wrap{max-width:1080px;margin:0 auto}
h1{font-size:26px;margin:0 0 6px;letter-spacing:.5px}
h2{font-size:18px;margin:32px 0 12px;padding-left:10px;border-left:4px solid var(--accent)}
.sub{color:var(--muted);font-size:13px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:16px 18px;margin-top:14px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px}
.kv{background:#111721;border:1px solid var(--line);border-radius:8px;padding:10px 12px}
.kv .k{color:var(--muted);font-size:12px;margin-bottom:4px}
.kv .v{font-size:15px;font-weight:600;word-break:break-all}
table{width:100%;border-collapse:collapse;margin-top:8px;font-size:13px}
th,td{border:1px solid var(--line);padding:8px 10px;text-align:left;vertical-align:top}
th{background:#1b2430;color:var(--muted);font-weight:600;font-size:12px}
tr:nth-child(even) td{background:#121821}
.badge{display:inline-block;padding:1px 8px;border-radius:999px;font-size:12px;border:1px solid var(--line);margin:1px 2px 1px 0}
.s-selected{color:var(--ok);border-color:#1c6b52}
.s-candidate{color:var(--warn);border-color:#7a5a13}
.s-explore{color:var(--muted)}
.s-discarded{color:var(--bad);border-color:#7a2c2c}
.e-full{color:var(--ok);border-color:#1c6b52}
.e-partial{color:var(--warn);border-color:#7a5a13}
.e-none{color:var(--muted)}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;word-break:break-all}
.note{background:#1b1408;border:1px solid #5b4413;border-radius:8px;padding:12px 14px;color:#f3d9a4;font-size:13px}
.note ul{margin:8px 0 0;padding-left:20px}
.bar{height:10px;border-radius:6px;background:#1b2430;overflow:hidden;display:flex;margin-top:8px}
.bar i{display:block;height:100%}
.thumbs{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;margin-top:10px}
.thumbs figure{margin:0;background:#111721;border:1px solid var(--line);border-radius:8px;overflow:hidden}
.thumbs img{width:100%;display:block}
.thumbs figcaption{padding:6px 8px;font-size:11px;color:var(--muted);word-break:break-all}
details{margin-top:6px}
summary{cursor:pointer;color:var(--accent);font-size:12px}
pre{white-space:pre-wrap;word-break:break-word;background:#0b0f15;border:1px solid var(--line);border-radius:6px;padding:10px;font-size:12px;max-height:320px;overflow:auto}
footer{margin-top:36px;color:var(--muted);font-size:12px;border-top:1px solid var(--line);padding-top:12px}
@media print{body{background:#fff;color:#111}.card,.kv{background:#fff;border-color:#ccc}.note{background:#fff8e6;border-color:#ccc;color:#553}.mono,.sub,footer{color:#555}h2{border-left-color:#0aa}}
"#;

fn esc(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 16);
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

/// 生成缩略图 data URI（缩到 320px 的 JPEG），让导出档案离线打开也能看到画面。
fn thumb_data_uri(entry: &ProcessEntry) -> Option<String> {
    let dir = crate::config::thumb_dir();
    let name = if !entry.thumb_rel.trim().is_empty() {
        entry.thumb_rel.trim().to_string()
    } else if entry.sha256.len() >= 16 && entry.sha256.is_ascii() {
        format!("{}.webp", &entry.sha256[..16])
    } else {
        return None;
    };
    let sharded = match (name.get(0..2), name.get(2..4)) {
        (Some(a), Some(b)) => dir.join(a).join(b).join(&name),
        _ => dir.join(&name),
    };
    let path = if sharded.exists() { sharded } else { dir.join(&name) };
    let img = image::open(&path).ok()?;
    let small = img.thumbnail(320, 320);
    let mut buf: Vec<u8> = Vec::new();
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 72);
    enc.encode_image(&small).ok()?;
    Some(format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&buf)
    ))
}

fn stage_badge(stage: &str, label: &str) -> String {
    format!("<span class=\"badge s-{}\">{}</span>", esc(stage), esc(label))
}

fn evidence_badge(ev: &str, label: &str) -> String {
    format!("<span class=\"badge e-{}\">{}</span>", esc(ev), esc(label))
}

fn bar_html(stages: &crate::provenance::StageCounts, evidence: &crate::provenance::EvidenceCounts) -> String {
    let total = stages.total().max(1);
    let pct = |n: i64| (n as f64 / total as f64 * 100.0).round();
    let etotal = evidence.total().max(1);
    let epct = |n: i64| (n as f64 / etotal as f64 * 100.0).round();
    format!(
        "<div class='k'>阶段分布（探索 {} · 候选 {} · 入选 {} · 淘汰 {}）</div><div class='bar'>\
         <i style='width:{}%;background:#4b5563'></i><i style='width:{}%;background:#fbbf24'></i>\
         <i style='width:{}%;background:#34d399'></i><i style='width:{}%;background:#f87171'></i></div>\
         <div class='k' style='margin-top:10px'>证据等级（完整 {} · 部分 {} · 仅文件指纹 {}，加权覆盖率 {:.1}%）</div>\
         <div class='bar'><i style='width:{}%;background:#34d399'></i><i style='width:{}%;background:#fbbf24'></i>\
         <i style='width:{}%;background:#4b5563'></i></div>",
        stages.explore,
        stages.candidate,
        stages.selected,
        stages.discarded,
        pct(stages.explore),
        pct(stages.candidate),
        pct(stages.selected),
        pct(stages.discarded),
        evidence.full,
        evidence.partial,
        evidence.none,
        evidence.coverage_percent(),
        epct(evidence.full),
        epct(evidence.partial),
        epct(evidence.none),
    )
}

fn disclosure_html(items: &[String]) -> String {
    let mut s = String::from(
        "<div class='note'><b>证据口径与诚实声明</b><ul>",
    );
    for it in items {
        s.push_str(&format!("<li>{}</li>", esc(it)));
    }
    s.push_str("</ul></div>");
    s
}

fn summary_block(summary: &CharacterProvenanceSummary) -> String {
    format!(
        "<div class='card'><div class='grid'>\
         <div class='kv'><div class='k'>角色编号</div><div class='v'>{}</div></div>\
         <div class='kv'><div class='k'>中文名 / 英文名</div><div class='v'>{} / {}</div></div>\
         <div class='kv'><div class='k'>原型 archetype</div><div class='v'>{}</div></div>\
         <div class='kv'><div class='k'>所属世界线</div><div class='v'>{}</div></div>\
         <div class='kv'><div class='k'>过程稿总数</div><div class='v'>{}</div></div>\
         <div class='kv'><div class='k'>覆盖创作批次</div><div class='v'>{}</div></div>\
         <div class='kv'><div class='k'>提示词可查证</div><div class='v'>{}/{}</div></div>\
         <div class='kv'><div class='k'>谱系可查证</div><div class='v'>{}/{}</div></div>\
         <div class='kv'><div class='k'>首末产出时间</div><div class='v' style='font-size:13px'>{} → {}</div></div>\
         </div><div style='margin-top:14px'>{}</div></div>",
        esc(&summary.code),
        esc(&summary.name_zh),
        esc(&summary.name_en),
        esc(&summary.archetype),
        esc(&summary.world_line_code),
        summary.asset_total,
        summary.session_count,
        summary.prompt_covered,
        summary.asset_total,
        summary.lineage_covered,
        summary.asset_total,
        esc(&summary.first_asset_at),
        esc(&summary.last_asset_at),
        bar_html(&summary.stages, &summary.evidence),
    )
}

fn sessions_table(sessions: &[ProvenanceSession]) -> String {
    let mut s = String::from(
        "<table><thead><tr><th>批次</th><th>时间范围</th><th>世界线</th><th>工具链</th><th>过程稿</th><th>角色</th><th>批次目录</th></tr></thead><tbody>",
    );
    for x in sessions {
        s.push_str(&format!(
            "<tr><td><b>{}</b><br><span class='mono'>{}</span></td><td class='mono'>{} → {}</td><td>{}</td><td>{}</td><td>{}</td><td>{}</td><td class='mono'>{}</td></tr>",
            esc(&x.title),
            esc(&x.slug),
            esc(&x.started_at),
            esc(&x.ended_at),
            esc(&x.world_line_code),
            esc(&x.tool_chain),
            x.asset_count,
            x.character_count,
            esc(&x.batch_dir),
        ));
    }
    s.push_str("</tbody></table>");
    s
}

fn entries_table(entries: &[ProcessEntry], embed_thumbs: bool) -> String {
    let mut s = String::from(
        "<table><thead><tr><th>缩略图</th><th>阶段</th><th>文件</th><th>批次</th><th>版本</th><th>类型</th><th>状态</th><th>证据</th><th>可查证事实</th></tr></thead><tbody>",
    );
    for e in entries {
        let thumb = if embed_thumbs {
            match thumb_data_uri(e) {
                Some(uri) => format!("<img src='{}' alt='{}' style='width:96px;border-radius:6px;border:1px solid var(--line)'>", uri, esc(&e.filename)),
                None => "<span class='sub'>无缩略图</span>".to_string(),
            }
        } else {
            "<span class='sub'>—</span>".to_string()
        };

        let mut facts = format!(
            "sha256：<span class='mono'>{}</span><br>提示词记录 {} 条 · 谱系入 {} / 出 {} 条",
            esc(&e.sha256),
            e.prompt_count,
            e.lineage_in,
            e.lineage_out
        );
        if !e.selected_reason.is_empty() {
            facts.push_str(&format!("<br>入选/归档依据：{}", esc(&e.selected_reason)));
        }
        if !e.iteration_note.trim().is_empty() {
            facts.push_str(&format!("<br>过程备注：{}", esc(&e.iteration_note)));
        } else {
            facts.push_str("<br><span class='sub'>过程备注：上游未提供</span>");
        }
        facts.push_str(&format!("<br><span class='sub'>文件时间戳：{}</span>", esc(&e.created_at)));
        facts.push_str(&format!("<br><span class='mono sub'>{}</span>", esc(&e.primary_path)));

        let seed_note = if e.prompts.iter().any(|p| !p.seed.trim().is_empty()) {
            ""
        } else {
            "<br><span class='sub'>随机种子：上游未提供</span>"
        };

        let mut prompt_blocks = String::new();
        for p in &e.prompts {
            prompt_blocks.push_str(&format!(
                "<details><summary>提示词原文（{}）</summary><pre>{}</pre>{}<div class='mono sub'>来源：{}</div></details>",
                esc(if p.model_name.is_empty() { "模型未标注" } else { &p.model_name }),
                esc(&p.prompt_text),
                if p.negative_prompt.trim().is_empty() {
                    String::new()
                } else {
                    format!("<b>负向提示词</b><pre>{}</pre>", esc(&p.negative_prompt))
                },
                esc(&p.source_doc),
            ));
        }

        s.push_str(&format!(
            "<tr><td>{}</td><td>{}</td><td><b>{}</b><br><span class='sub'>{}</span></td><td class='sub'>{}</td><td class='mono'>V{}</td><td>{}</td><td>{}</td><td>{}</td><td>{}{}{}</td></tr>",
            thumb,
            stage_badge(&e.stage, &e.stage_label),
            esc(&e.filename),
            esc(&e.folder_name),
            esc(&e.session_title),
            e.version_num,
            esc(&e.asset_type),
            esc(&e.status),
            evidence_badge(&e.evidence, &e.evidence_label),
            facts,
            seed_note,
            prompt_blocks,
        ));
    }
    s.push_str("</tbody></table>");
    s
}

fn lineage_table(links: &[crate::provenance::LineageNeighbor]) -> String {
    if links.is_empty() {
        return "<div class='sub'>该角色目前没有可查证的谱系边（参考图 / 父稿关系为空）。</div>".to_string();
    }
    let mut s = String::from(
        "<table><thead><tr><th>关系</th><th>方向</th><th>端点文件</th><th>sha256</th><th>归属层级</th></tr></thead><tbody>",
    );
    for l in links {
        let dir = match l.direction.as_str() {
            "parent" => "上游（父稿 / 参考图）",
            _ => "下游（由其演进而来）",
        };
        let scope_text = match l.scope.as_str() {
            "character" => "本角色自身资产".to_string(),
            "roster" => "原创角色全集内 · 属其他角色".to_string(),
            _ => "<b>原创角色范围外</b>（同一创作链路的外来素材，仍可复核）".to_string(),
        };
        s.push_str(&format!(
            "<tr><td>{}<br><span class='sub'>{}</span></td><td class='sub'>{}</td><td><b>{}</b><br><span class='mono sub'>{}</span></td><td class='mono'>{}</td><td>{}</td></tr>",
            esc(&l.relation_type),
            esc(&l.note),
            esc(dir),
            esc(&l.filename),
            esc(&l.primary_path),
            esc(&l.sha256),
            scope_text,
        ));
    }
    s.push_str("</tbody></table>");
    s
}

/// 单个角色的自包含 HTML 证明档案。
pub fn character_html(conn: &Connection, character_id: i64) -> Result<Option<String>> {
    let Some(detail) = character_detail(conn, character_id)? else {
        return Ok(None);
    };
    Ok(Some(render_character(conn, &detail, true)))
}

fn render_character(
    conn: &Connection,
    detail: &CharacterProvenanceDetail,
    embed_thumbs: bool,
) -> String {
    let summary = &detail.summary;
    let sessions = list_sessions_for_character(conn, summary.character_id).unwrap_or_default();
    let mut html = String::new();
    html.push_str(&format!(
        "<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'>\
         <meta name='viewport' content='width=device-width,initial-scale=1'>\
         <title>创作过程证明档案 · {} · OC Asset Studio</title><style>{}</style></head><body><div class='wrap'>",
        esc(&summary.name_zh),
        CSS
    ));
    html.push_str(&format!(
        "<h1>创作过程证明档案 · {}</h1><div class='sub'>角色编号 {} · slug <span class='mono'>{}</span> · 生成时间 {} · 本档案由 OC Asset Studio「创作过程档案」模块自动导出，字段均可回库复核</div>",
        esc(&summary.name_zh),
        esc(&summary.code),
        esc(&summary.slug),
        esc(&chrono::Utc::now().format("%Y-%m-%d %H:%M:%S UTC").to_string()),
    ));
    html.push_str(&summary_block(summary));

    html.push_str("<h2>一、创作批次时间线</h2>");
    html.push_str("<div class='sub'>批次由资产所在的输出批次目录自动归并；每个批次记录了时间范围、工具链与纳入的角色范围。</div>");
    html.push_str("<div class='card'>");
    html.push_str(&sessions_table(&sessions));
    html.push_str("</div>");

    html.push_str("<h2>二、过程稿明细</h2>");
    html.push_str(&format!(
        "<div class='sub'>共 {} 张过程稿；点击「提示词原文」可展开该张的完整提示词。缩略图为文件指纹对应的缓存图，已压缩内嵌，可离线查看。</div>",
        detail.entries.len()
    ));
    html.push_str("<div class='card'>");
    html.push_str(&entries_table(&detail.entries, embed_thumbs));
    html.push_str("</div>");

    html.push_str("<h2>三、谱系链路（参考图 / 父稿关系）</h2>");
    html.push_str(&format!(
        "<div class='sub'>逐条列出参考图与父稿关系；标注「范围外」的端点表示它属于同一创作链路，但不在「{} 位原创角色」范围内，此处照实列出以便复核。</div>",
        detail.roster_character_count
    ));
    html.push_str("<div class='card'>");
    html.push_str(&lineage_table(&detail.lineage_links));
    html.push_str("</div>");

    html.push_str("<h2>四、证据口径与诚实声明</h2>");
    html.push_str(&disclosure_html(&detail.disclosure));
    html.push_str(&format!(
        "<footer>OC Asset Studio · 创作过程档案模块 · 生成于 {} · 本文件为自包含 HTML，可离线打开与存档</footer>",
        chrono::Utc::now().format("%Y-%m-%d %H:%M:%S UTC")
    ));
    html.push_str("</div></body></html>");
    html
}

/// 全库（47 位角色）总览 HTML：不内嵌缩略图，保持文件体积可控。
pub fn library_html(conn: &Connection) -> Result<String> {
    let summaries = character_summaries(conn)?;
    let sessions = list_sessions(conn)?;
    let mut html = String::new();
    html.push_str(&format!(
        "<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'>\
         <meta name='viewport' content='width=device-width,initial-scale=1'>\
         <title>创作过程证明档案 · 全库 · OC Asset Studio</title><style>{}</style></head><body><div class='wrap'>",
        CSS
    ));
    html.push_str(&format!(
        "<h1>创作过程证明档案 · 全库总览</h1><div class='sub'>{} 位原创角色 · {} 个创作批次 · 生成时间 {} · 本档案由 OC Asset Studio「创作过程档案」模块自动导出</div>",
        summaries.len(),
        sessions.len(),
        chrono::Utc::now().format("%Y-%m-%d %H:%M:%S UTC")
    ));

    // 汇总
    let mut stages = crate::provenance::StageCounts::default();
    let mut evidence = crate::provenance::EvidenceCounts::default();
    let mut assets = 0i64;
    let mut prompt_covered = 0i64;
    let mut lineage_covered = 0i64;
    for s in &summaries {
        stages.explore += s.stages.explore;
        stages.candidate += s.stages.candidate;
        stages.selected += s.stages.selected;
        stages.discarded += s.stages.discarded;
        evidence.full += s.evidence.full;
        evidence.partial += s.evidence.partial;
        evidence.none += s.evidence.none;
        assets += s.asset_total;
        prompt_covered += s.prompt_covered;
        lineage_covered += s.lineage_covered;
    }
    let library_asset_total: i64 = conn
        .query_row("SELECT COUNT(*) FROM assets WHERE is_removed = 0 AND on_disk = 1", [], |r| r.get(0))
        .unwrap_or(0);
    let library_coverage_percent = if library_asset_total > 0 {
        (assets as f64 / library_asset_total as f64) * 100.0
    } else {
        0.0
    };
    html.push_str(&format!(
        "<div class='card'><div class='grid'>\
         <div class='kv'><div class='k'>原创角色</div><div class='v'>{}</div></div>\
         <div class='kv'><div class='k'>已归档过程稿 / 全库资产</div><div class='v'>{} / {} ({:.1}%)</div></div>\
         <div class='kv'><div class='k'>创作批次</div><div class='v'>{}</div></div>\
         <div class='kv'><div class='k'>提示词可查证（已归档子集）</div><div class='v'>{} / {}</div></div>\
         <div class='kv'><div class='k'>谱系可查证（已归档子集）</div><div class='v'>{} / {}</div></div>\
         <div class='kv'><div class='k'>子集证据加权覆盖率</div><div class='v'>{:.1}%</div></div>\
         </div><div style='margin-top:14px'>{}</div></div>",
        summaries.len(),
        assets,
        library_asset_total,
        library_coverage_percent,
        sessions.len(),
        prompt_covered,
        assets,
        lineage_covered,
        assets,
        evidence.coverage_percent(),
        bar_html(&stages, &evidence),
    ));

    html.push_str("<h2>一、创作批次时间线</h2><div class='card'>");
    html.push_str(&sessions_table(&sessions));
    html.push_str("</div>");

    html.push_str("<h2>二、角色档案索引</h2><div class='card'><table><thead><tr><th>编号</th><th>角色</th><th>世界线</th><th>过程稿</th><th>阶段分布</th><th>证据等级</th><th>覆盖率</th><th>批次</th></tr></thead><tbody>");
    for s in &summaries {
        html.push_str(&format!(
            "<tr><td class='mono'>{}</td><td><b>{}</b><br><span class='sub'>{}</span></td><td>{}</td><td>{}</td><td>{} {} {} {}</td><td>{} {} {}</td><td>{:.0}%</td><td class='sub'>{}</td></tr>",
            esc(&s.code),
            esc(&s.name_zh),
            esc(&s.name_en),
            esc(&s.world_line_code),
            s.asset_total,
            stage_badge("selected", &format!("入选 {}", s.stages.selected)),
            stage_badge("candidate", &format!("候选 {}", s.stages.candidate)),
            stage_badge("explore", &format!("探索 {}", s.stages.explore)),
            stage_badge("discarded", &format!("淘汰 {}", s.stages.discarded)),
            evidence_badge("full", &format!("完整 {}", s.evidence.full)),
            evidence_badge("partial", &format!("部分 {}", s.evidence.partial)),
            evidence_badge("none", &format!("仅指纹 {}", s.evidence.none)),
            s.evidence.coverage_percent(),
            esc(&s.sessions.join(" · ")),
        ));
    }
    html.push_str("</tbody></table></div>");

    // 声明按实际统计生成，避免以后有人登记备注后本段变成假陈述
    let seed_rows: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM prompt_records WHERE TRIM(COALESCE(seed,'')) <> ''",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let note_rows: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM assets WHERE TRIM(COALESCE(iteration_note,'')) <> ''",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let seed_line = if seed_rows > 0 {
        format!("随机种子（seed）：库内现有 {} 条提示词记录含 seed，已如实展示。", seed_rows)
    } else {
        "随机种子（seed）：本批资产全部为空 —— 上游 image_gen 不返回种子，历史资产无法追溯补全，此处如实标注「上游未提供」，不做推测。".to_string()
    };
    let note_line = if note_rows > 0 {
        format!("过程备注（iteration_note）：库内现有 {} 条资产含过程备注，已原样引用。", note_rows)
    } else {
        "过程备注（iteration_note）：本批资产全部为空 —— 本项目此前未启用 studio_log 旁车登记，因此没有逐张的创作意图记录，档案不以任何方式代写。".to_string()
    };
    html.push_str("<h2>三、证据口径与诚实声明</h2>");
    html.push_str(&disclosure_html(&[
        "本档案的证据仅来自 OC Asset Studio 库内可查证的字段：提示词记录（prompt_records）、参考图与父稿谱系（lineage_edges）、版本号（version_num）、文件时间戳与 sha256 指纹。未做任何主观补写。".to_string(),
        seed_line,
        note_line,
        "「仅文件指纹」证据等级表示该资产目前只有文件时间戳与 sha256 校验值两项可查证事实，不等同于完整的创作过程记录。".to_string(),
        "每个角色的完整明细（含提示词原文、谱系链路端点）可单独导出为单角色档案 HTML。".to_string(),
    ]));
    html.push_str(&format!(
        "<footer>OC Asset Studio · 创作过程档案模块 · 生成于 {} · 本文件为自包含 HTML，可离线打开与存档</footer></div></body></html>",
        chrono::Utc::now().format("%Y-%m-%d %H:%M:%S UTC")
    ));
    Ok(html)
}

/// 取出与某角色相关的创作批次。
fn list_sessions_for_character(conn: &Connection, character_id: i64) -> Result<Vec<ProvenanceSession>> {
    let mut stmt = conn.prepare(
        "SELECT DISTINCT s.id, s.slug, s.title, s.batch_dir, s.world_line_code, s.scope, s.tool_chain,
                s.started_at, s.ended_at, s.notes, s.created_at,
                (SELECT COUNT(*) FROM asset_process p2 WHERE p2.session_id = s.id),
                (SELECT COUNT(DISTINCT ac2.character_id) FROM asset_process p2
                   JOIN asset_characters ac2 ON ac2.asset_id = p2.asset_id WHERE p2.session_id = s.id)
         FROM creation_sessions s
         JOIN asset_process p ON p.session_id = s.id
         JOIN asset_characters ac ON ac.asset_id = p.asset_id
         WHERE ac.character_id = ?1
         ORDER BY s.started_at, s.id",
    )?;
    let rows = stmt.query_map(params![character_id], |r| {
        Ok(ProvenanceSession {
            id: r.get(0)?,
            slug: r.get(1)?,
            title: r.get(2)?,
            batch_dir: r.get(3)?,
            world_line_code: r.get(4)?,
            scope: r.get(5)?,
            tool_chain: r.get(6)?,
            started_at: r.get(7)?,
            ended_at: r.get(8)?,
            notes: r.get(9)?,
            created_at: r.get(10)?,
            asset_count: r.get(11)?,
            character_count: r.get(12)?,
        })
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

use rusqlite::params;
