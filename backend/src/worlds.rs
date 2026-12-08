use anyhow::{bail, Result};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::db::{load_assets_by_ids, utc_now_iso};
use crate::models::AssetItem;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorldMemberItem {
    pub character_id: i64,
    pub code: String,
    pub name_zh: String,
    pub name_en: String,
    pub archetype: String,
    pub canonical_asset_id: Option<i64>,
    pub canonical_thumb: Option<String>,
    pub palette: Vec<String>,
    pub faction: String,
    pub role_in_world: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorldLocationItem {
    pub id: i64,
    pub world_id: i64,
    pub world_name: String,
    pub world_line_code: String,
    pub name: String,
    pub description: String,
    pub atmosphere: String,
    pub asset_id: Option<i64>,
    pub thumb_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CharacterRelationItem {
    pub id: i64,
    pub world_id: i64,
    pub from_character_id: i64,
    pub from_name: String,
    pub to_character_id: i64,
    pub to_name: String,
    pub relation_label: String,
    pub note: String,
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorldSummary {
    pub id: i64,
    pub name: String,
    pub era: String,
    pub environment_desc: String,
    pub art_direction: String,
    pub palette: Vec<String>,
    pub cover_asset_id: Option<i64>,
    pub cover_thumb: Option<String>,
    pub notes: String,
    pub member_count: i64,
    pub location_count: i64,
    pub relation_count: i64,
    pub member_previews: Vec<WorldMemberItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorldDetail {
    pub world: WorldSummary,
    pub members: Vec<WorldMemberItem>,
    pub locations: Vec<WorldLocationItem>,
    pub relations: Vec<CharacterRelationItem>,
    pub assets: Vec<AssetItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CharacterWorldContext {
    pub worlds: Vec<WorldSummary>,
    pub relations: Vec<CharacterRelationItem>,
    pub locations: Vec<WorldLocationItem>,
}

#[derive(Debug, Deserialize)]
pub struct SaveWorldReq {
    pub id: Option<i64>,
    pub name: String,
    pub era: Option<String>,
    pub environment_desc: Option<String>,
    pub art_direction: Option<String>,
    pub palette: Option<Vec<String>>,
    pub cover_asset_id: Option<i64>,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct WorldMemberReq {
    pub character_id: i64,
    pub action: Option<String>, // "upsert" | "remove"
    pub faction: Option<String>,
    pub role_in_world: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SaveLocationReq {
    pub name: String,
    pub world_line_code: Option<String>,
    pub description: Option<String>,
    pub atmosphere: Option<String>,
    pub asset_id: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct SaveRelationReq {
    pub from_character_id: i64,
    pub to_character_id: i64,
    pub relation_label: String,
    pub note: Option<String>,
    pub color: Option<String>,
}

fn load_world_members(conn: &Connection, world_id: i64) -> Result<Vec<WorldMemberItem>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT c.id, c.code, c.name_zh, c.name_en, c.archetype, c.canonical_asset_id,
               a.thumb_rel, c.palette_json, wm.faction, wm.role_in_world
        FROM world_members wm
        JOIN characters c ON c.id = wm.character_id
        LEFT JOIN assets a ON a.id = c.canonical_asset_id
        WHERE wm.world_id = ?1
        ORDER BY wm.faction ASC, c.code ASC, c.id ASC
        "#,
    )?;
    let rows = stmt
        .query_map([world_id], |r| {
            let thumb: Option<String> = r.get(6)?;
            let pal_str: String = r.get(7)?;
            Ok(WorldMemberItem {
                character_id: r.get(0)?,
                code: r.get(1)?,
                name_zh: r.get(2)?,
                name_en: r.get(3)?,
                archetype: r.get(4)?,
                canonical_asset_id: r.get(5)?,
                canonical_thumb: thumb.filter(|t| !t.is_empty()).map(|t| format!("/media/thumb/{}", t)),
                palette: serde_json::from_str(&pal_str).unwrap_or_default(),
                faction: r.get(8)?,
                role_in_world: r.get(9)?,
            })
        })?
        .filter_map(|x| x.ok())
        .collect();
    Ok(rows)
}

fn load_world_locations(conn: &Connection, world_id: i64) -> Result<Vec<WorldLocationItem>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT l.id, l.world_id, w.name, COALESCE(l.world_line_code, ''), l.name, l.description, l.atmosphere, l.asset_id, a.thumb_rel
        FROM world_locations l
        JOIN worlds w ON w.id = l.world_id
        LEFT JOIN assets a ON a.id = l.asset_id
        WHERE l.world_id = ?1
        ORDER BY l.id DESC
        "#,
    )?;
    let rows = stmt
        .query_map([world_id], |r| {
            let thumb: Option<String> = r.get(8)?;
            Ok(WorldLocationItem {
                id: r.get(0)?,
                world_id: r.get(1)?,
                world_name: r.get(2)?,
                world_line_code: r.get(3)?,
                name: r.get(4)?,
                description: r.get(5)?,
                atmosphere: r.get(6)?,
                asset_id: r.get(7)?,
                thumb_url: thumb.filter(|t| !t.is_empty()).map(|t| format!("/media/thumb/{}", t)),
            })
        })?
        .filter_map(|x| x.ok())
        .collect();
    Ok(rows)
}

/// List all scene landmarks across all worlds (single source of truth for the pluggable Scene Library module).
pub fn list_all_world_locations(conn: &Connection) -> Result<Vec<WorldLocationItem>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT l.id, l.world_id, w.name, COALESCE(l.world_line_code, ''), l.name, l.description, l.atmosphere, l.asset_id, a.thumb_rel
        FROM world_locations l
        JOIN worlds w ON w.id = l.world_id
        LEFT JOIN assets a ON a.id = l.asset_id
        ORDER BY COALESCE(l.world_line_code, '') ASC, l.world_id ASC, l.id ASC
        "#,
    )?;
    let rows = stmt
        .query_map([], |r| {
            let thumb: Option<String> = r.get(8)?;
            Ok(WorldLocationItem {
                id: r.get(0)?,
                world_id: r.get(1)?,
                world_name: r.get(2)?,
                world_line_code: r.get(3)?,
                name: r.get(4)?,
                description: r.get(5)?,
                atmosphere: r.get(6)?,
                asset_id: r.get(7)?,
                thumb_url: thumb.filter(|t| !t.is_empty()).map(|t| format!("/media/thumb/{}", t)),
            })
        })?
        .filter_map(|x| x.ok())
        .collect();
    Ok(rows)
}

fn load_world_relations(conn: &Connection, world_id: i64) -> Result<Vec<CharacterRelationItem>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT r.id, r.world_id, r.from_character_id, c1.name_zh, r.to_character_id, c2.name_zh,
               r.relation_label, r.note, r.color
        FROM character_relations r
        JOIN characters c1 ON c1.id = r.from_character_id
        JOIN characters c2 ON c2.id = r.to_character_id
        WHERE r.world_id = ?1
        ORDER BY r.id ASC
        "#,
    )?;
    let rows = stmt
        .query_map([world_id], |r| {
            Ok(CharacterRelationItem {
                id: r.get(0)?,
                world_id: r.get(1)?,
                from_character_id: r.get(2)?,
                from_name: r.get(3)?,
                to_character_id: r.get(4)?,
                to_name: r.get(5)?,
                relation_label: r.get(6)?,
                note: r.get(7)?,
                color: r.get(8)?,
            })
        })?
        .filter_map(|x| x.ok())
        .collect();
    Ok(rows)
}

pub fn list_worlds(conn: &Connection) -> Result<Vec<WorldSummary>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT w.id, w.name, w.era, w.environment_desc, w.art_direction, w.palette_json,
               w.cover_asset_id, a.thumb_rel, w.notes,
               (SELECT COUNT(*) FROM world_members wm WHERE wm.world_id = w.id) AS m_cnt,
               (SELECT COUNT(*) FROM world_locations wl WHERE wl.world_id = w.id) AS l_cnt,
               (SELECT COUNT(*) FROM character_relations cr WHERE cr.world_id = w.id) AS r_cnt
        FROM worlds w
        LEFT JOIN assets a ON a.id = w.cover_asset_id
        ORDER BY w.updated_at DESC, w.id DESC
        "#,
    )?;
    let mut list: Vec<WorldSummary> = stmt
        .query_map([], |r| {
            let pal_str: String = r.get(5)?;
            let thumb: Option<String> = r.get(7)?;
            Ok(WorldSummary {
                id: r.get(0)?,
                name: r.get(1)?,
                era: r.get(2)?,
                environment_desc: r.get(3)?,
                art_direction: r.get(4)?,
                palette: serde_json::from_str(&pal_str).unwrap_or_default(),
                cover_asset_id: r.get(6)?,
                cover_thumb: thumb.filter(|t| !t.is_empty()).map(|t| format!("/media/thumb/{}", t)),
                notes: r.get(8)?,
                member_count: r.get(9)?,
                location_count: r.get(10)?,
                relation_count: r.get(11)?,
                member_previews: vec![],
            })
        })?
        .filter_map(|x| x.ok())
        .collect();

    for w in list.iter_mut() {
        let mut members = load_world_members(conn, w.id)?;
        members.truncate(6);
        w.member_previews = members;
    }
    Ok(list)
}

pub fn save_world(conn: &Connection, req: SaveWorldReq) -> Result<i64> {
    let name = req.name.trim();
    if name.is_empty() {
        bail!("作品 / 世界观名称不能为空");
    }
    let now = utc_now_iso();
    let pal_json = serde_json::to_string(&req.palette.unwrap_or_default())?;
    if let Some(id) = req.id {
        conn.execute(
            "UPDATE worlds SET name=?1, era=?2, environment_desc=?3, art_direction=?4, palette_json=?5, cover_asset_id=?6, notes=?7, updated_at=?8 WHERE id=?9",
            params![
                name,
                req.era.unwrap_or_default().trim(),
                req.environment_desc.unwrap_or_default().trim(),
                req.art_direction.unwrap_or_default().trim(),
                pal_json,
                req.cover_asset_id,
                req.notes.unwrap_or_default().trim(),
                now,
                id
            ],
        )?;
        Ok(id)
    } else {
        conn.execute(
            "INSERT INTO worlds (name, era, environment_desc, art_direction, palette_json, cover_asset_id, notes, created_at, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?8)",
            params![
                name,
                req.era.unwrap_or_default().trim(),
                req.environment_desc.unwrap_or_default().trim(),
                req.art_direction.unwrap_or_default().trim(),
                pal_json,
                req.cover_asset_id,
                req.notes.unwrap_or_default().trim(),
                now
            ],
        )?;
        Ok(conn.last_insert_rowid())
    }
}

pub fn delete_world(conn: &Connection, world_id: i64) -> Result<()> {
    conn.execute("DELETE FROM worlds WHERE id = ?1", [world_id])?;
    Ok(())
}

pub fn get_world_detail(conn: &Connection, world_id: i64) -> Result<Option<WorldDetail>> {
    let all = list_worlds(conn)?;
    let Some(world) = all.into_iter().find(|w| w.id == world_id) else {
        return Ok(None);
    };
    let members = load_world_members(conn, world_id)?;
    let locations = load_world_locations(conn, world_id)?;
    let relations = load_world_relations(conn, world_id)?;

    let mut asset_ids: Vec<i64> = {
        let mut st = conn.prepare(
            r#"
            SELECT DISTINCT ac.asset_id
            FROM asset_characters ac
            JOIN world_members wm ON wm.character_id = ac.character_id
            JOIN assets a ON a.id = ac.asset_id
            WHERE wm.world_id = ?1 AND a.is_removed = 0 AND a.on_disk = 1
            LIMIT 200
            "#,
        )?;
        let ids: Vec<i64> = st.query_map([world_id], |r| r.get(0))?.filter_map(|x| x.ok()).collect();
        ids
    };
    for loc in &locations {
        if let Some(aid) = loc.asset_id {
            if !asset_ids.contains(&aid) {
                asset_ids.push(aid);
            }
        }
    }
    let assets = load_assets_by_ids(conn, &asset_ids)?;

    Ok(Some(WorldDetail {
        world,
        members,
        locations,
        relations,
        assets,
    }))
}

pub fn update_world_member(conn: &Connection, world_id: i64, req: WorldMemberReq) -> Result<()> {
    let action = req.action.as_deref().unwrap_or("upsert");
    if action == "remove" {
        conn.execute(
            "DELETE FROM world_members WHERE world_id = ?1 AND character_id = ?2",
            params![world_id, req.character_id],
        )?;
    } else {
        conn.execute(
            "INSERT INTO world_members (world_id, character_id, faction, role_in_world)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(world_id, character_id) DO UPDATE SET faction=excluded.faction, role_in_world=excluded.role_in_world",
            params![
                world_id,
                req.character_id,
                req.faction.unwrap_or_default().trim(),
                req.role_in_world.unwrap_or_default().trim()
            ],
        )?;
    }
    conn.execute("UPDATE worlds SET updated_at = ?1 WHERE id = ?2", params![utc_now_iso(), world_id])?;
    Ok(())
}

pub fn add_world_location(conn: &Connection, world_id: i64, req: SaveLocationReq) -> Result<i64> {
    let name = req.name.trim();
    if name.is_empty() {
        bail!("环境/地标名称不能为空");
    }
    conn.execute(
        "INSERT INTO world_locations (world_id, world_line_code, name, description, atmosphere, asset_id, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            world_id,
            req.world_line_code.unwrap_or_default().trim(),
            name,
            req.description.unwrap_or_default().trim(),
            req.atmosphere.unwrap_or_default().trim(),
            req.asset_id,
            utc_now_iso()
        ],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn delete_world_location(conn: &Connection, loc_id: i64) -> Result<()> {
    conn.execute("DELETE FROM world_locations WHERE id = ?1", [loc_id])?;
    Ok(())
}

pub fn add_character_relation(conn: &Connection, world_id: i64, req: SaveRelationReq) -> Result<i64> {
    if req.from_character_id == req.to_character_id {
        bail!("不能给同一个角色建立自环关系");
    }
    let label = req.relation_label.trim();
    if label.is_empty() {
        bail!("关系名称不能为空");
    }
    conn.execute(
        "INSERT INTO character_relations (world_id, from_character_id, to_character_id, relation_label, note, color, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            world_id,
            req.from_character_id,
            req.to_character_id,
            label,
            req.note.unwrap_or_default().trim(),
            req.color.unwrap_or_else(|| "#67E8F9".to_string()),
            utc_now_iso()
        ],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn delete_character_relation(conn: &Connection, rel_id: i64) -> Result<()> {
    conn.execute("DELETE FROM character_relations WHERE id = ?1", [rel_id])?;
    Ok(())
}

pub fn get_character_world_context(conn: &Connection, character_id: i64) -> Result<CharacterWorldContext> {
    let world_ids: Vec<i64> = {
        let mut st = conn.prepare("SELECT world_id FROM world_members WHERE character_id = ?1")?;
        let ids: Vec<i64> = st.query_map([character_id], |r| r.get(0))?.filter_map(|x| x.ok()).collect();
        ids
    };
    let all_worlds = list_worlds(conn)?;
    let worlds: Vec<WorldSummary> = all_worlds.into_iter().filter(|w| world_ids.contains(&w.id)).collect();

    let mut relations = Vec::new();
    let mut locations = Vec::new();
    for &wid in &world_ids {
        for rel in load_world_relations(conn, wid)? {
            if rel.from_character_id == character_id || rel.to_character_id == character_id {
                relations.push(rel);
            }
        }
        locations.extend(load_world_locations(conn, wid)?);
    }

    Ok(CharacterWorldContext {
        worlds,
        relations,
        locations,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::init_db_on_conn;

    #[test]
    fn test_world_cast_locations_and_relations_lifecycle() {
        let conn = Connection::open_in_memory().expect("mem db");
        init_db_on_conn(&conn).expect("init db");

        let now = utc_now_iso();
        conn.execute(
            "INSERT INTO characters (code, slug, name_zh, name_en, created_at, updated_at) VALUES ('01', 'nagi', '苍井 凪', 'Nagi', ?1, ?1)",
            [&now],
        )
        .unwrap();
        let c1 = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO characters (code, slug, name_zh, name_en, created_at, updated_at) VALUES ('02', 'sora', '白川 穹', 'Sora', ?1, ?1)",
            [&now],
        )
        .unwrap();
        let c2 = conn.last_insert_rowid();

        let wid = save_world(
            &conn,
            SaveWorldReq {
                id: None,
                name: "海滨胶片物语".into(),
                era: Some("1998年 · 镰仓夏末".into()),
                environment_desc: Some("电车沿线老街、海滨防波堤与旧书店".into()),
                art_direction: Some("清新低饱和青蓝 + 胶片暖高光".into()),
                palette: Some(vec!["#67E8F9".into(), "#FDE68A".into()]),
                cover_asset_id: None,
                notes: Some("群像校园日常".into()),
            },
        )
        .expect("create world");

        update_world_member(
            &conn,
            wid,
            WorldMemberReq {
                character_id: c1,
                action: None,
                faction: Some("摄影部".into()),
                role_in_world: Some("主角".into()),
            },
        )
        .unwrap();
        update_world_member(
            &conn,
            wid,
            WorldMemberReq {
                character_id: c2,
                action: None,
                faction: Some("摄影部".into()),
                role_in_world: Some("挚友".into()),
            },
        )
        .unwrap();

        let lid = add_world_location(
            &conn,
            wid,
            SaveLocationReq {
                name: "海滨旧车站天台".into(),
                world_line_code: Some("WL-I".into()),
                description: Some("放学后常去的看海据点".into()),
                atmosphere: Some("黄昏逆光 · 海风".into()),
                asset_id: None,
            },
        )
        .unwrap();
        assert!(lid > 0);
        let all_locs = list_all_world_locations(&conn).unwrap();
        assert_eq!(all_locs.len(), 1);
        assert_eq!(all_locs[0].world_line_code, "WL-I");

        let rid = add_character_relation(
            &conn,
            wid,
            SaveRelationReq {
                from_character_id: c1,
                to_character_id: c2,
                relation_label: "青梅竹马".into(),
                note: Some("同属摄影部".into()),
                color: Some("#F472B6".into()),
            },
        )
        .unwrap();
        assert!(rid > 0);

        let detail = get_world_detail(&conn, wid).unwrap().expect("world detail");
        assert_eq!(detail.members.len(), 2);
        assert_eq!(detail.locations.len(), 1);
        assert_eq!(detail.relations.len(), 1);
        assert_eq!(detail.relations[0].relation_label, "青梅竹马");

        let ctx = get_character_world_context(&conn, c1).unwrap();
        assert_eq!(ctx.worlds.len(), 1);
        assert_eq!(ctx.relations.len(), 1);
        assert_eq!(ctx.locations.len(), 1);

        delete_world(&conn, wid).unwrap();
        assert!(list_worlds(&conn).unwrap().is_empty());
    }
}
