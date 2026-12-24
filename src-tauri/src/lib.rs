use boon::{FieldValue, Parser};
use boon_proto::proto::{
    CCitadelUserMessageImportantAbilityUsed, CCitadelUserMsgAbilitiesChanged,
    CCitadelUserMsgAbilityNotify,
    CMsgBulletImpact, CMsgFireBullets, CMsgVector,
};
use prost::Message;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
#[cfg(target_os = "windows")]
use std::io::Cursor;
use tempfile::NamedTempFile;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Instant;
#[cfg(target_os = "windows")]
use std::time::Duration;
use std::sync::{Mutex, OnceLock};
#[cfg(target_os = "windows")]
use sha2::{Digest, Sha256};
use tauri::Emitter;
use tauri::Manager;

#[cfg(target_os = "windows")]
const VRF_CLI_RELEASE_URL: &str = "https://github.com/ValveResourceFormat/ValveResourceFormat/releases/download/21.2/cli-windows-x64.zip";
#[cfg(target_os = "windows")]
const VRF_CLI_SHA256: &str = "baf2c34a5d6a7b8424a9f67444823871bdf585f3a3be8d1bd1c2e92974da41ba";
const HERO_MODEL_PATHS: &str = include_str!("../hero-model-paths.json");
const HERO_ANIMATION_FILTER: &str = concat!(
    "primary_stand_idle,primary_run_center,out_of_combat_stand_idle,out_of_combat_run_center,",
    "primary_idle_no_target,no_target_run_center,item_stand_idle,item_run_center,",
    "primary_run_s,primary_run_e,primary_run_w,out_of_combat_run_s,out_of_combat_run_e,out_of_combat_run_w,",
    "no_target_run_s,no_target_run_e,no_target_run_w,item_run_s,item_run_e,item_run_w"
);
static LOCAL_MODEL_EXPORT_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

// The converter is a background worker; a console-subsystem executable must
// not create a visible terminal for each export on Windows.
fn converter_command(program: &Path) -> Command {
    let mut command = Command::new(program);
    command.arg("--quiet");
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    command
}

const FIELD_SAMPLE_INTERVAL: u64 = 256;
const PLAYER_PAWN_CLASS: &str = "CCitadelPlayerPawn";
const PLAYER_CONTROLLER_CLASS: &str = "CCitadelPlayerController";
const MAX_DECOMPRESSED_REPLAY_BYTES: u64 = 2 * 1024 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ReplayCompression {
    Uncompressed,
    Zstandard,
    Bzip2,
}

fn detect_replay_compression(magic: &[u8]) -> ReplayCompression {
    if magic.starts_with(&[0x28, 0xB5, 0x2F, 0xFD]) {
        ReplayCompression::Zstandard
    } else if magic.starts_with(b"BZh") {
        ReplayCompression::Bzip2
    } else {
        ReplayCompression::Uncompressed
    }
}

fn copy_decompressed_with_limit<R: Read, W: Write>(
    mut reader: R,
    writer: &mut W,
    max_bytes: u64,
    limit_description: &str,
) -> Result<(), String> {
    let mut buffer = [0_u8; 64 * 1024];
    let mut total_bytes = 0_u64;

    loop {
        let bytes_read = reader
            .read(&mut buffer)
            .map_err(|error| format!("Could not decompress replay: {error}"))?;
        if bytes_read == 0 {
            break;
        }

        total_bytes = total_bytes.saturating_add(bytes_read as u64);
        if total_bytes > max_bytes {
            return Err(format!(
                "The decompressed replay exceeds Afterlock's {limit_description} safety limit."
            ));
        }

        writer
            .write_all(&buffer[..bytes_read])
            .map_err(|error| format!("Could not write decompressed replay: {error}"))?;
    }

    writer
        .flush()
        .map_err(|error| format!("Could not finish writing decompressed replay: {error}"))?;
    Ok(())
}

fn copy_decompressed_limited<R: Read, W: Write>(
    reader: R,
    writer: &mut W,
) -> Result<(), String> {
    copy_decompressed_with_limit(reader, writer, MAX_DECOMPRESSED_REPLAY_BYTES, "2 GiB")
}

fn decompress_replay<R: Read, W: Write>(
    reader: R,
    compression: ReplayCompression,
    writer: &mut W,
) -> Result<(), String> {
    match compression {
        ReplayCompression::Uncompressed => {
            Err("The replay is not compressed.".to_string())
        }
        ReplayCompression::Zstandard => {
            let decoder = zstd::stream::read::Decoder::new(reader)
                .map_err(|error| format!("Could not open Zstandard replay stream: {error}"))?;
            copy_decompressed_limited(decoder, writer)
        }
        ReplayCompression::Bzip2 => {
            let decoder = bzip2::read::BzDecoder::new(reader);
            copy_decompressed_limited(decoder, writer)
        }
    }
}

#[derive(Debug, Serialize)]
struct CountRow { name: String, count: usize }

#[derive(Debug, Serialize)]
struct ClassCountRow { name: String, peak_instances: usize }

#[derive(Debug, Serialize)]
struct EntityFieldRow {
    class_name: String,
    field_path: String,
    value_kind: String,
    distinct_entities: usize,
}

#[derive(Debug, Serialize)]
struct EventFieldRow { event_name: String, field_names: Vec<String> }

#[derive(Debug, Serialize, Clone)]
struct PlayerSample {
    // Anonymous 0-based controller slot. Names and Steam IDs are never read.
    slot: u8,
    entity_index: Option<i32>,
    controller_entity_index: Option<i32>,
    team_num: Option<i64>,
    hero_id: Option<i64>,
    x: Option<f32>,
    y: Option<f32>,
    z: Option<f32>,
    camera_pitch: Option<f32>,
    camera_yaw: Option<f32>,
    camera_roll: Option<f32>,
    camera_height: Option<f32>,
    health: Option<i64>,
    max_health: Option<i64>,
    life_state: Option<i64>,
    is_stale: bool,
    current_souls: Option<i64>,
    spent_souls: Option<i64>,
    carrying_urn: bool,
}

#[derive(Debug, Serialize, Clone)]
struct PlayerSnapshot {
    tick: i32,
    time_seconds: f64,
    players: Vec<PlayerSample>,
}

#[derive(Debug, Serialize, Clone)]
struct PlayerSnapshotBatch {
    inspection_id: u64,
    chunk_index: u64,
    snapshots: Vec<PlayerSnapshot>,
}

#[derive(Debug, Serialize, Clone)]
struct MapObjectSample {
    entity_index: i32,
    entity_serial: u32,
    kind: &'static str,
    team_num: Option<i64>,
    is_stale: bool,
    x: f32,
    y: f32,
    z: f32,
    health: Option<i64>,
    max_health: Option<i64>,
}

#[derive(Debug, Serialize, Clone)]
struct NeutralCampTimerSample {
    x: f32,
    y: f32,
    z: f32,
    is_mid_boss: bool,
    next_spawn_game_time: Option<f32>,
}

#[derive(Debug, Serialize, Clone)]
struct MapObjectSnapshot {
    tick: i32,
    time_seconds: f64,
    game_time_seconds: Option<f32>,
    mid_boss_next_spawn_game_time: Option<f32>,
    objects: Vec<MapObjectSample>,
    camp_timers: Vec<NeutralCampTimerSample>,
}

#[derive(Debug, Serialize, Clone)]
struct MapObjectSnapshotBatch {
    inspection_id: u64,
    chunk_index: u64,
    snapshots: Vec<MapObjectSnapshot>,
}

const MAP_OBJECT_BATCH_SNAPSHOTS: usize = 100;
const DESTROYABLE_MAP_PROP_CLASSES: [&str; 5] = [
    "CItemCrate",
    "CCitadel_BreakableProp",
    "CBreakableProp",
    "CBreakable",
    "CCitadel_Nano_Predatory_Statue",
];

fn is_destroyable_map_prop_class(class_name: &str) -> bool {
    DESTROYABLE_MAP_PROP_CLASSES.contains(&class_name)
}

#[derive(Debug, Clone)]
struct BreakableState {
    class_name: String,
    subclass_id: u32,
    x: f32,
    y: f32,
    z: f32,
}

#[derive(Debug, Serialize, Clone)]
struct DestroyedMapProp {
    tick: i32,
    time_seconds: f64,
    entity_index: i32,
    entity_serial: u32,
    class_name: String,
    subclass_id: u32,
    x: f32,
    y: f32,
    z: f32,
}

#[derive(Debug, Serialize, Clone)]
struct PlayerDeathMapEvent {
    tick: i32,
    time_seconds: f64,
    x: f32,
    y: f32,
    z: Option<f32>,
}

#[derive(Debug, Serialize, Clone)]
struct ProjectileMapEvent {
    tick: i32,
    time_seconds: f64,
    // "fire" is a sampled shot path; "impact" is an observed hit/trace.
    kind: &'static str,
    start_x: f32,
    start_y: f32,
    start_z: f32,
    end_x: f32,
    end_y: f32,
    end_z: f32,
    shooter_entity_index: Option<i32>,
    shot_id: Option<u32>,
    bullet_count: Option<u32>,
    damage: Option<u32>,
    travel_time_seconds: f32,
    fired_from_gun: bool,
    ability_as_bullet: bool,
    is_estimated_path: bool,
}

#[derive(Debug, Serialize, Clone)]
struct AbilityMapEvent {
    tick: i32,
    time_seconds: f64,
    // "used" records a game-authored ability-use notification;
    // "notify" records an ability impact/contact notification.
    event_kind: &'static str,
    actor_entity_index: Option<i32>,
    player_entity_index: Option<i32>,
    victim_entity_index: Option<i32>,
    ability_id: Option<u32>,
    ability_name: Option<String>,
    status_impact: Option<u32>,
}

#[derive(Debug, Serialize, Clone)]
struct ItemPurchaseEvent {
    tick: i32,
    time_seconds: f64,
    player_slot: u8,
    ability_id: u32,
    item_name: String,
    change: String,
}

fn finite_vector(vector: Option<&CMsgVector>) -> Option<[f32; 3]> {
    let vector = vector?;
    let position = [vector.x?, vector.y?, vector.z?];
    position.iter().all(|value| value.is_finite()).then_some(position)
}

fn fire_bullet_endpoint(
    message: &CMsgFireBullets,
    origin: [f32; 3],
) -> Option<([f32; 3], bool)> {
    if let Some(target) = finite_vector(message.target_pos.as_ref()) {
        let distance = ((target[0] - origin[0]).powi(2)
            + (target[1] - origin[1]).powi(2)
            + (target[2] - origin[2]).powi(2))
            .sqrt();
        if distance.is_finite() && distance > 1.0 {
            return Some((target, false));
        }
    }

    let angles = message.angles.as_ref().or(message.angles_original.as_ref())?;
    let pitch = angles.x?.to_radians();
    let yaw = angles.y?.to_radians();
    let range = message.max_range
        .filter(|value| value.is_finite() && *value > 1.0 && *value <= 30_000.0)?;
    let direction = [
        pitch.cos() * yaw.cos(),
        pitch.cos() * yaw.sin(),
        -pitch.sin(),
    ];
    let endpoint = [
        origin[0] + direction[0] * range,
        origin[1] + direction[1] * range,
        origin[2] + direction[2] * range,
    ];
    endpoint.iter().all(|value| value.is_finite())
        .then_some((endpoint, true))
}

#[derive(Debug, Default)]
struct FieldStats {
    // Internal only; slot + serial prevents reuse from inflating distinct entity counts.
    entity_ids: HashSet<(i32, u32)>,
}

#[derive(Debug, Serialize)]
struct ReplayPreflightReport {
    file_name: String,
    map_name: String,
    build_number: String,
    duration_seconds: String,
    tick_interval_seconds: f64,
    snapshots_scanned: u64,
    game_event_count: usize,
    entity_classes: Vec<ClassCountRow>,
    event_kinds: Vec<CountRow>,
    entity_fields: Vec<EntityFieldRow>,
    event_fields: Vec<EventFieldRow>,
    field_sample_interval: u64,
    field_sample_count: u64,
    inspection_id: u64,
    player_snapshot_count: u64,
    player_batch_count: u64,
    map_object_snapshot_count: u64,
    map_object_batch_count: u64,
    destroyed_map_props: Vec<DestroyedMapProp>,
    urn_tracking_available: bool,
    camp_timer_data_available: bool,
    player_deaths: Vec<PlayerDeathMapEvent>,
    projectile_events: Vec<ProjectileMapEvent>,
    ability_events: Vec<AbilityMapEvent>,
    item_purchase_events: Vec<ItemPurchaseEvent>,
    map_object_sample_interval_ticks: i32,
    parse_duration_ms: u64,
    notes: String,
}

#[derive(Debug, Serialize, Clone, Copy)]
struct ReplayProgress {
    snapshots_scanned: u64,
    field_sample_count: u64,
    player_snapshot_count: u64,
}

fn format_optional_metadata<T: ToString>(value: Option<T>) -> String {
    value
        .map(|item| item.to_string())
        .filter(|text| !text.trim().is_empty())
        .unwrap_or_else(|| "UNKNOWN".to_string())
}

const PLAYER_SAMPLE_RATE_HZ: f64 = 30.0;

fn sample_interval_ticks(tick_interval_seconds: f64) -> i32 {
    if tick_interval_seconds.is_finite() && tick_interval_seconds > 0.0 {
        (1.0 / (tick_interval_seconds * PLAYER_SAMPLE_RATE_HZ))
            .round()
            .max(1.0) as i32
    } else {
        (64.0 / PLAYER_SAMPLE_RATE_HZ).round().max(1.0) as i32
    }
}

fn optional_i64(entity: &boon::Entity, key: Option<u64>) -> Option<i64> {
    key.filter(|resolved| entity.fields.contains_key(resolved))
        .map(|resolved| entity.get_i64(Some(resolved)))
}

fn optional_f32(entity: &boon::Entity, key: Option<u64>) -> Option<f32> {
    key.filter(|resolved| entity.fields.contains_key(resolved))
        .map(|resolved| entity.get_f32(Some(resolved)))
}

fn optional_qangle(entity: &boon::Entity, key: Option<u64>) -> Option<[f32; 3]> {
    key.filter(|resolved| entity.fields.contains_key(resolved))
        .and_then(|resolved| match entity.field_value(Some(resolved))? {
            FieldValue::QAngle(values) => Some(*values),
            _ => None,
        })
        .filter(|angles| angles.iter().all(|value| value.is_finite()))
}

fn has_confirmed_zero_health(health: Option<i64>, max_health: Option<i64>) -> bool {
    matches!((health, max_health), (Some(current), Some(maximum)) if maximum > 0 && current <= 0)
}

fn has_fields(entity: &boon::Entity, keys: &[Option<u64>; 3]) -> bool {
    keys.iter().all(|key| {
        key.is_some_and(|resolved| entity.fields.contains_key(&resolved))
    })
}

const MAP_OBJECT_SAMPLE_RATE_HZ: f64 = 10.0;

fn map_object_sample_interval_ticks(tick_interval_seconds: f64) -> i32 {
    if tick_interval_seconds.is_finite() && tick_interval_seconds > 0.0 {
        (1.0 / (tick_interval_seconds * MAP_OBJECT_SAMPLE_RATE_HZ))
            .round()
            .max(1.0) as i32
    } else {
        (64.0 / MAP_OBJECT_SAMPLE_RATE_HZ).round().max(1.0) as i32
    }
}

#[derive(Clone, Copy, Default)]
struct MapObjectKeys {
    cell: [Option<u64>; 3],
    offset: [Option<u64>; 3],
    team: Option<u64>,
    health: Option<u64>,
    max_health: Option<u64>,
    life_state: Option<u64>,
}

impl MapObjectKeys {
    fn resolve(serializer: &boon::Serializer) -> Self {
        let origin = "CBodyComponent.m_skeletonInstance.m_vecOrigin";
        Self {
            cell: std::array::from_fn(|axis| {
                serializer.resolve_field_key(&format!("{}.m_cell{}", origin, ['X', 'Y', 'Z'][axis]))
            }),
            offset: std::array::from_fn(|axis| {
                serializer.resolve_field_key(&format!("{}.m_vec{}", origin, ['X', 'Y', 'Z'][axis]))
            }),
            team: serializer.resolve_field_key("m_iTeamNum"),
            health: serializer.resolve_field_key("m_iHealth"),
            max_health: serializer.resolve_field_key("m_iMaxHealth"),
            life_state: serializer.resolve_field_key("m_lifeState"),
        }
    }
}

fn map_object_kind(class_name: &str) -> Option<&'static str> {
    match class_name {
        "CNPC_Trooper" => Some("trooper"),
        "CNPC_TrooperNeutral" | "CNPC_TrooperNeutralNodeMover" => Some("neutral"),
        "CNPC_TrooperBoss" => Some("guardian"),
        "CNPC_Boss_Tier2" => Some("walker"),
        "CNPC_BarrackBoss" => Some("base_guardian"),
        "CCitadel_Destroyable_Building" => Some("shrine"),
        "CNPC_Boss_Tier3" | "CCitadel_Destroyable_Building" => Some("shrine"),
        "CNPC_Boss_Tier3Core" => Some("patron"),
        "CNPC_MidBoss" => Some("mid_boss"),
        "CCitadelItemPickupIdol" => Some("urn"),
        "CNPC_Neutral_SinnersSacrifice" | "CNPC_Neutral_SinnersSacrifice_Hideout" => Some("sinners_sacrifice"),
        "CItemCrate" => Some("crate"),
        "CCitadel_BreakableProp" | "CBreakableProp" | "CBreakable" => Some("breakable"),
        "CCitadel_Nano_Predatory_Statue" => Some("golden_statue"),
        "CCitadelItemPickupRejuv" => Some("rejuvenator"),
        "CCitadel_Pickup_Health" => Some("healing_snack"),
        "CCitadel_Pickup_SoulBag" => Some("soul_bag"),
        _ => None,
    }
}

fn is_dynamic_map_object_kind(kind: &str) -> bool {
    matches!(
        kind,
        "trooper"
            | "neutral"
            | "guardian"
            | "walker"
            | "base_guardian"
            | "shrine"
            | "patron"
            | "mid_boss"
            | "urn"
            | "crate"
            | "breakable"
            | "golden_statue"
            | "rejuvenator"
            | "soul_bag"
            | "healing_snack"
            | "sinners_sacrifice"
    )
}

fn read_indexed_or_flat_field_values(
    entity: &boon::Entity,
    serializer: &boon::Serializer,
    path: &str,
) -> Vec<FieldValue> {
    let mut indexed = Vec::new();
    for index in 0..64 {
        let dotted = format!("{path}.{index}");
        let bracketed = format!("{path}[{index}]");
        let key = serializer
            .resolve_field_key(&dotted)
            .or_else(|| serializer.resolve_field_key(&bracketed));
        let Some(value) = key.and_then(|resolved| entity.field_value(Some(resolved))) else {
            break;
        };
        indexed.push(value.clone());
    }
    if !indexed.is_empty() {
        return indexed;
    }
    serializer.resolve_field_key(path)
        .and_then(|key| entity.field_value(Some(key)).cloned())
        .into_iter()
        .collect()
}

fn numeric_field_values(value: &FieldValue) -> Vec<f32> {
    match value {
        FieldValue::Bool(value) => vec![if *value { 1.0 } else { 0.0 }],
        FieldValue::I32(value) => vec![*value as f32],
        FieldValue::I64(value) => vec![*value as f32],
        FieldValue::U32(value) => vec![*value as f32],
        FieldValue::U64(value) => vec![*value as f32],
        FieldValue::F32(value) => vec![*value],
        FieldValue::Vector2(values) => values.to_vec(),
        FieldValue::Vector3(values) | FieldValue::QAngle(values) => values.to_vec(),
        FieldValue::Vector4(values) => values.to_vec(),
        FieldValue::FloatVector(values) => values.clone(),
        _ => Vec::new(),
    }
}

fn position_field_values(value: &FieldValue) -> Vec<[f32; 3]> {
    match value {
        FieldValue::Vector3(values) => vec![*values],
        FieldValue::Vector2(values) => vec![[values[0], values[1], 0.0]],
        FieldValue::Vector4(values) => vec![[values[0], values[1], values[2]]],
        FieldValue::FloatVector(values) => values
            .chunks_exact(3)
            .map(|values| [values[0], values[1], values[2]])
            .collect(),
        _ => Vec::new(),
    }
}

fn collect_neutral_camp_timers(
    entity: &boon::Entity,
    serializer: &boon::Serializer,
) -> Vec<NeutralCampTimerSample> {
    let prefix = if serializer.name == "CCitadelGameRulesProxy" {
        "m_pGameRules."
    } else {
        ""
    };
    let origins_path = format!("{prefix}m_vecNeutralCampTimerOrigins");
    let times_path = format!("{prefix}m_vecNeutralCampNextSpawnTimes");
    let mid_boss_path = format!("{prefix}m_vecNeutralCampTimerIsMidBoss");

    let origins = read_indexed_or_flat_field_values(entity, serializer, &origins_path)
        .iter()
        .flat_map(position_field_values)
        .filter(|position| position.iter().all(|value| value.is_finite()))
        .collect::<Vec<_>>();
    let next_times = read_indexed_or_flat_field_values(entity, serializer, &times_path)
        .iter()
        .flat_map(numeric_field_values)
        .filter(|value| value.is_finite())
        .collect::<Vec<_>>();
    let mid_boss = read_indexed_or_flat_field_values(entity, serializer, &mid_boss_path)
        .iter()
        .flat_map(numeric_field_values)
        .map(|value| value >= 0.5)
        .collect::<Vec<_>>();

    if origins.is_empty() || next_times.is_empty() {
        return Vec::new();
    }

    origins.iter().enumerate().filter_map(|(index, position)| {
        let next_spawn = *next_times.get(index)?;
        Some(NeutralCampTimerSample {
            x: position[0],
            y: position[1],
            z: position[2],
            is_mid_boss: mid_boss.get(index).copied().unwrap_or(false),
            next_spawn_game_time: (next_spawn > 0.0).then_some(next_spawn),
        })
    }).collect()
}

fn map_object_is_alive(kind: &str, life_state: Option<i64>, health: Option<i64>, max_health: Option<i64>) -> bool {
    if life_state.is_some_and(|state| state != 0) {
        return false;
    }
    let has_life_and_health = matches!(kind,
        "trooper" | "neutral" | "guardian" | "walker" | "base_guardian" |
        "shrine" | "patron" | "mid_boss" | "sinners_sacrifice" |
        "crate" | "breakable" | "golden_statue");
    if has_life_and_health
        && max_health.is_some_and(|maximum| maximum > 0)
        && health.is_some_and(|current| current <= 0)
    {
        return false;
    }
    true
}

#[tauri::command]
async fn inspect_replay(
    app: tauri::AppHandle,
    path: String,
    inspection_id: u64,
) -> Result<ReplayPreflightReport, String> {
    tauri::async_runtime::spawn_blocking(move || inspect_replay_file(path, app, inspection_id))
        .await
        .map_err(|error| format!("Replay worker failed: {error}"))?
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let release_page = "https://github.com/DainisssYT/Afterlock/releases/latest";
    let is_installer_download = url
        .strip_prefix("https://github.com/DainisssYT/Afterlock/releases/download/")
        .is_some_and(|path| {
            path.contains('/')
                && path.to_ascii_lowercase().ends_with(".exe")
                && path.bytes().all(|byte| {
                    byte.is_ascii_alphanumeric() || matches!(byte, b'/' | b'.' | b'_' | b'-')
                })
        });
    if url != release_page && !is_installer_download {
        return Err("The update link is not an Afterlock release URL.".to_string());
    }

    #[cfg(target_os = "windows")]
    let mut command = {
        let mut command = Command::new("cmd.exe");
        command.args(["/C", "start", "", url.as_str()]);
        command
    };
    #[cfg(target_os = "linux")]
    let mut command = {
        let mut command = Command::new("xdg-open");
        command.arg(&url);
        command
    };
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut command = Command::new("open");
        command.arg(&url);
        command
    };
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    let mut command = {
        let _ = url;
        return Err("Opening update links is not supported on this platform.".to_string());
    };

    command
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("Could not open the Afterlock release: {error}"))
}

fn steam_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for variable in ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"] {
        if let Ok(value) = std::env::var(variable) {
            let base = PathBuf::from(value);
            roots.push(if variable == "LOCALAPPDATA" {
                base.join("Steam")
            } else {
                base.join("Steam")
            });
        }
    }
    if let Ok(user_profile) = std::env::var("USERPROFILE") {
        roots.push(PathBuf::from(user_profile).join(".steam/steam"));
    }

    let mut libraries = Vec::new();
    for root in &roots {
        let library_file = root.join("steamapps/libraryfolders.vdf");
        let Ok(contents) = std::fs::read_to_string(library_file) else { continue };
        for line in contents.lines().filter(|line| line.contains("\"path\"")) {
            let Some(after_key) = line.split("\"path\"").nth(1) else { continue };
            let mut quoted = after_key.split('"').filter(|part| !part.trim().is_empty());
            let Some(path) = quoted.next() else { continue };
            libraries.push(PathBuf::from(path.replace("\\\\", "\\")));
        }
    }
    roots.extend(libraries);
    roots.sort();
    roots.dedup();
    roots
}

fn has_deadlock_vpk(path: &Path) -> bool {
    path.join("pak01_dir.vpk").is_file()
}

fn find_deadlock_citadel(replay_path: &str) -> Result<PathBuf, String> {
    let replay = Path::new(replay_path);
    let replay_start = if replay.is_file() { replay.parent() } else { Some(replay) };
    if let Some(start) = replay_start {
        for ancestor in start.ancestors() {
            if has_deadlock_vpk(ancestor) {
                return Ok(ancestor.to_path_buf());
            }
            let candidate = ancestor.join("game/citadel");
            if has_deadlock_vpk(&candidate) {
                return Ok(candidate);
            }
        }
    }

    for steam_root in steam_roots() {
        let candidate = steam_root.join("steamapps/common/Deadlock/game/citadel");
        if has_deadlock_vpk(&candidate) {
            return Ok(candidate);
        }
    }
    Err("Afterlock could not find Deadlock's local VPK files. Keep the Steam install in its library folder and reload the replay.".to_string())
}

#[cfg(target_os = "windows")]
fn source2viewer_cli(cache_root: &Path) -> Result<PathBuf, String> {
    let install_dir = cache_root.join("third-party/source2viewer/21.2");
    let cli_path = install_dir.join("Source2Viewer-CLI.exe");
    if cli_path.is_file() {
        return Ok(cli_path);
    }

    std::fs::create_dir_all(&install_dir)
        .map_err(|error| format!("Could not prepare Source 2 Viewer: {error}"))?;
    let response = ureq::get(VRF_CLI_RELEASE_URL)
        .set("User-Agent", "Afterlock-local-model-export")
        .timeout(Duration::from_secs(120))
        .call()
        .map_err(|error| format!("Could not download the official Source 2 Viewer CLI: {error}"))?;
    let mut archive_bytes = Vec::new();
    response
        .into_reader()
        .take(80 * 1024 * 1024)
        .read_to_end(&mut archive_bytes)
        .map_err(|error| format!("Could not read the Source 2 Viewer download: {error}"))?;
    let digest = format!("{:x}", Sha256::digest(&archive_bytes));
    if digest != VRF_CLI_SHA256 {
        return Err("The Source 2 Viewer download did not match its published SHA-256. No files were extracted.".to_string());
    }

    let mut archive = zip::ZipArchive::new(Cursor::new(archive_bytes))
        .map_err(|error| format!("The Source 2 Viewer release was not a valid ZIP file: {error}"))?;
    archive
        .extract(&install_dir)
        .map_err(|error| format!("Could not extract Source 2 Viewer: {error}"))?;
    if !cli_path.is_file() {
        return Err("The Source 2 Viewer archive did not contain its Windows CLI executable.".to_string());
    }
    Ok(cli_path)
}

#[cfg(not(target_os = "windows"))]
fn source2viewer_cli(_cache_root: &Path) -> Result<PathBuf, String> {
    Err("Local Deadlock model conversion is currently supported on Windows x64 only.".to_string())
}

fn export_local_model(
    cli: &Path,
    game_root: &Path,
    output_root: &Path,
    resource_path: &str,
    animations: Option<&str>,
) -> Result<PathBuf, String> {
    let output_path = output_root.join(resource_path).with_extension("glb");
    if output_path.is_file() && std::fs::metadata(&output_path).map(|meta| meta.len() > 4096).unwrap_or(false) {
        return Ok(output_path);
    }
    std::fs::create_dir_all(output_root)
        .map_err(|error| format!("Could not prepare the local model cache: {error}"))?;

    let pak = game_root.join("pak01_dir.vpk");
    let run_export = |animation_filter: Option<&str>| {
        let mut command = converter_command(cli);
        command
            .arg("-i").arg(&pak)
            .arg("-o").arg(output_root)
            .arg("--vpk_filepath").arg(resource_path)
            .arg("--gltf_export_format").arg("glb")
            .arg("--gltf_export_materials")
            .arg("--gltf_textures_adapt");
        if let Some(filter) = animation_filter {
            command.arg("--gltf_animation_list").arg(filter);
        }
        command.output()
    };
    let first_attempt = run_export(animations)
        .map_err(|error| format!("Could not start Source 2 Viewer: {error}"))?;
    if !first_attempt.status.success() {
        let retry = run_export(None)
            .map_err(|error| format!("Could not start Source 2 Viewer: {error}"))?;
        if !retry.status.success() {
            let output = String::from_utf8_lossy(&retry.stderr);
            let message = output.lines().rev().take(6).collect::<Vec<_>>().join(" ");
            return Err(if message.is_empty() {
                "Source 2 Viewer could not export this model from the installed Deadlock files.".to_string()
            } else {
                format!("Source 2 Viewer could not export this model: {message}")
            });
        }
    }
    if !output_path.is_file() {
        return Err("Source 2 Viewer finished without writing the model GLB file.".to_string());
    }
    Ok(output_path)
}

#[tauri::command]
async fn prepare_deadlock_hero_model(
    app: tauri::AppHandle,
    hero_id: i64,
    replay_path: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _asset_lock = LOCAL_MODEL_EXPORT_LOCK
            .get_or_init(|| Mutex::new(()))
            .lock()
            .map_err(|error| format!("Could not lock the local Deadlock model cache: {error}"))?;
        let model_paths: BTreeMap<String, String> = serde_json::from_str(HERO_MODEL_PATHS)
            .map_err(|error| format!("Afterlock's Deadlock hero catalogue is invalid: {error}"))?;
        let resource_path = model_paths
            .get(&hero_id.to_string())
            .ok_or_else(|| format!("No Deadlock model path is known for hero ID {hero_id}."))?;
        if resource_path.contains("/gen_man/") {
            return Err("Deadlock does not provide a playable hero model for this hero ID yet.".to_string());
        }
        let game_root = find_deadlock_citadel(&replay_path)?;
        let cache_root = app.path().app_cache_dir()
            .map_err(|error| format!("Could not locate Afterlock's local model cache: {error}"))?
            .join("Afterlock");
        let cli = source2viewer_cli(&cache_root)?;
        // Earlier exports could succeed without matching any animation clips.
        let output_root = cache_root.join("DeadlockModels/hero-animations-v3");
        let model = export_local_model(&cli, &game_root, &output_root, resource_path,
            Some(HERO_ANIMATION_FILTER))?;
        model.to_str()
            .map(str::to_string)
            .ok_or_else(|| "The exported model path is not valid UTF-8.".to_string())
    })
    .await
    .map_err(|error| format!("Deadlock model export worker failed: {error}"))?
}

fn world_cache(app: &tauri::AppHandle, replay_path: &str) -> Result<(PathBuf, PathBuf), String> {
    use std::hash::{Hash, Hasher};
    let game_root = find_deadlock_citadel(replay_path)?;
    let map = game_root.join("maps/dl_midtown.vpk");
    let pak = game_root.join("pak01_dir.vpk");
    let mut revision = std::collections::hash_map::DefaultHasher::new();
    for file in [&map, &pak] {
        let metadata = std::fs::metadata(file)
            .map_err(|error| format!("Could not read the local Midtown archives: {error}"))?;
        metadata.len().hash(&mut revision);
        metadata.modified().ok().and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|time| time.as_nanos()).hash(&mut revision);
    }
    let cache = app.path().app_cache_dir()
        .map_err(|error| format!("Could not locate Afterlock's world cache: {error}"))?
        .join("Afterlock");
    let world = cache.join(format!("DeadlockWorld/midtown-{:016x}", revision.finish()));
    Ok((game_root, world))
}

#[derive(Serialize, serde::Deserialize)]
struct WorldBoundsRecord {
    resource: String,
    bounds: [f64; 6],
}

#[derive(Serialize)]
struct WorldIndexData {
    source: String,
    bounds: HashMap<String, [f64; 6]>,
}

fn world_bounds_path(world: &Path, resource: &str) -> PathBuf {
    use std::hash::{Hash, Hasher};
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    resource.hash(&mut hash);
    world.join("bounds-v1").join(format!("{:016x}.json", hash.finish()))
}

fn valid_world_bounds(bounds: &[f64; 6]) -> bool {
    bounds.iter().all(|value| value.is_finite()) &&
        (0..3).all(|axis| bounds[axis] <= bounds[axis + 3])
}

#[tauri::command]
async fn remember_deadlock_world_bounds(app: tauri::AppHandle, replay_path: String, resource: String, bounds: [f64; 6]) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !valid_world_bounds(&bounds) { return Err("Invalid world bounds.".into()); }
        let (_, world) = world_cache(&app, &replay_path)?;
        let path = world_bounds_path(&world, &resource);
        let directory = path.parent().ok_or("Missing world bounds directory.")?;
        std::fs::create_dir_all(directory).map_err(|error| error.to_string())?;
        let mut file = NamedTempFile::new_in(directory).map_err(|error| error.to_string())?;
        serde_json::to_writer(&mut file, &WorldBoundsRecord { resource, bounds }).map_err(|error| error.to_string())?;
        file.persist(path).map_err(|error| error.to_string())?;
        Ok(())
    }).await.map_err(|error| format!("World bounds worker failed: {error}"))?
}

#[tauri::command]
async fn prepare_deadlock_world_index(app: tauri::AppHandle, replay_path: String) -> Result<WorldIndexData, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = LOCAL_MODEL_EXPORT_LOCK.get_or_init(|| Mutex::new(())).lock()
            .map_err(|error| format!("Could not lock the local world cache: {error}"))?;
        let (game, world) = world_cache(&app, &replay_path)?;
        let index = world.join("index/maps/dl_midtown/worldnodes/n0.vwnod");
        if !index.is_file() {
            let cache = app.path().app_cache_dir().map_err(|error| error.to_string())?.join("Afterlock");
            let cli = source2viewer_cli(&cache)?;
            let output = world.join("index");
            std::fs::create_dir_all(&output).map_err(|error| error.to_string())?;
            let result = converter_command(&cli).arg("-i").arg(game.join("maps/dl_midtown.vpk"))
                .arg("-o").arg(&output).args(["--vpk_filepath", "maps/dl_midtown/worldnodes/n0.vwnod_c", "--decompile"])
                .output().map_err(|error| format!("Could not start the world exporter: {error}"))?;
            if !result.status.success() || !index.is_file() {
                return Err("Source 2 Viewer could not read the local Midtown world index.".into());
            }
        }
        let source = std::fs::read_to_string(index).map_err(|error| format!("Could not read the Midtown world index: {error}"))?;
        let mut bounds = HashMap::new();
        if let Ok(files) = std::fs::read_dir(world.join("bounds-v1")) {
            for file in files.flatten() {
                if let Ok(bytes) = std::fs::read(file.path()) {
                    if let Ok(record) = serde_json::from_slice::<WorldBoundsRecord>(&bytes) {
                        if valid_world_bounds(&record.bounds) {
                            bounds.insert(record.resource, record.bounds);
                        }
                    }
                }
            }
        }
        Ok(WorldIndexData { source, bounds })
    }).await.map_err(|error| format!("World index worker failed: {error}"))?
}

#[tauri::command]
async fn prepare_deadlock_world_model(app: tauri::AppHandle, replay_path: String, resource: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let valid_prefix = resource.starts_with("models/") || resource.starts_with("maps/dl_midtown/worldnodes/");
        if !valid_prefix || !resource.ends_with(".vmdl") || resource.contains("..") ||
            !resource.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'/' | b'_' | b'-' | b'.')) {
            return Err("Invalid Midtown model resource.".into());
        }
        let _lock = LOCAL_MODEL_EXPORT_LOCK.get_or_init(|| Mutex::new(())).lock()
            .map_err(|error| format!("Could not lock the local world cache: {error}"))?;
        let (game, world) = world_cache(&app, &replay_path)?;
        let output = world.join("models");
        let model = output.join(&resource).with_extension("glb");
        if !model.is_file() {
            let cache = app.path().app_cache_dir().map_err(|error| error.to_string())?.join("Afterlock");
            let cli = source2viewer_cli(&cache)?;
            std::fs::create_dir_all(&output).map_err(|error| error.to_string())?;
            let archive = if resource.starts_with("maps/") { game.join("maps/dl_midtown.vpk") } else { game.join("pak01_dir.vpk") };
            let compiled = format!("{resource}_c");
            let result = converter_command(&cli).arg("-i").arg(archive).arg("-o").arg(output)
                .arg("--vpk_filepath").arg(compiled)
                .args(["--gltf_export_format", "glb", "--gltf_export_materials", "--gltf_textures_adapt"])
                .output().map_err(|error| format!("Could not start the world exporter: {error}"))?;
            if !result.status.success() || !model.is_file() {
                return Err(format!("Could not export Midtown resource {resource}."));
            }
        }
        model.to_str().map(str::to_string).ok_or_else(|| "Invalid world cache path.".into())
    }).await.map_err(|error| format!("World model worker failed: {error}"))?
}

// Export a small group in one converter process. Keep batches bounded because
// aggregate meshes and their textures can be large. Missing outputs are retried
// individually by the viewer.
#[tauri::command]
async fn prepare_deadlock_world_models(app: tauri::AppHandle, replay_path: String, resources: Vec<String>) -> Result<Vec<Option<String>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if resources.is_empty() || resources.len() > 16 || resources.iter().any(|resource| {
            !(resource.starts_with("models/") || resource.starts_with("maps/dl_midtown/worldnodes/")) ||
            !resource.ends_with(".vmdl") || resource.contains("..") ||
            !resource.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'/' | b'_' | b'-' | b'.'))
        }) {
            return Err("Invalid Midtown model batch.".into());
        }
        let _lock = LOCAL_MODEL_EXPORT_LOCK.get_or_init(|| Mutex::new(())).lock()
            .map_err(|error| format!("Could not lock the local world cache: {error}"))?;
        let (game, world) = world_cache(&app, &replay_path)?;
        let output = world.join("models");
        let paths: Vec<_> = resources.iter().map(|resource| output.join(resource).with_extension("glb")).collect();
        for map_archive in [true, false] {
            let missing: Vec<_> = resources.iter().zip(&paths)
                .filter(|(resource, path)| resource.starts_with("maps/") == map_archive && !path.is_file())
                .map(|(resource, _)| format!("{resource}_c")).collect();
            if missing.is_empty() { continue; }
            let cache = app.path().app_cache_dir().map_err(|error| error.to_string())?.join("Afterlock");
            let cli = source2viewer_cli(&cache)?;
            std::fs::create_dir_all(&output).map_err(|error| error.to_string())?;
            let archive = if map_archive { game.join("maps/dl_midtown.vpk") } else { game.join("pak01_dir.vpk") };
            // Some resources may fail independently. Inspect the output files
            // even if the converter reports a nonzero exit status.
            let _ = converter_command(&cli).arg("-i").arg(archive).arg("-o").arg(&output)
                .arg("--vpk_filepath").arg(missing.join(","))
                .args(["--gltf_export_format", "glb", "--gltf_export_materials", "--gltf_textures_adapt", "--threads", "1"])
                .output().map_err(|error| format!("Could not start the world exporter: {error}"))?;
        }
        Ok(paths.iter().map(|path| if path.is_file() { path.to_str().map(str::to_string) } else { None }).collect())
    }).await.map_err(|error| format!("World model batch worker failed: {error}"))?
}

// Model names follow the installed game's item and NPC definitions. Only known
// kinds are mapped; unrecognized replay entities retain their marker.
fn spectator_actor_resource(kind: &str, team: Option<i64>) -> Option<(&'static str, bool)> {
    let resource = match (kind, team) {
        ("wooden_crate" | "crate", _) => ("models/items/item_crate.vmdl_c", false),
        ("metal_crate", _) => ("models/items/item_crate_tough_2.vmdl_c", false),
        ("trooper", Some(2)) => ("models/npc_units/troopers/amber_trooper_01/amber_trooper_01.vmdl_c", true),
        ("trooper", Some(3)) => ("models/npc_units/troopers/sapphire_trooper_01/sapphire_trooper_01.vmdl_c", true),
        ("guardian" | "base_guardian", _) => ("models/npc/boss_tier_01_brazier_guardian/boss_tier_01_brazier_guardian.vmdl_c", true),
        ("walker", _) => ("models/npc/boss_tier_02_sun_walker_v2/boss_tier_02_sun_walker.vmdl_c", true),
        ("patron", Some(2)) => ("models/npc/patron_amber/patron_amber.vmdl_c", true),
        ("patron", Some(3)) => ("models/npc/patron_sapphire/patron_sapphire.vmdl_c", true),
        ("mid_boss", _) => ("models/npc/midboss/midboss.vmdl_c", true),
        ("urn", _) => ("models/props_gameplay/idol_urn/idol_urn.vmdl_c", false),
        ("sinners_sacrifice", _) => ("models/props_gameplay/sinners_sacrifice_vault/sinners_sacrifice.vmdl_c", false),
        _ => return None,
    };
    Some(resource)
}

#[tauri::command]
async fn prepare_deadlock_spectator_actor(
    app: tauri::AppHandle, replay_path: String, kind: String, team: Option<i64>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (resource, animated) = spectator_actor_resource(&kind, team)
            .ok_or_else(|| "No local model is mapped for this replay object.".to_string())?;
        let _lock = LOCAL_MODEL_EXPORT_LOCK.get_or_init(|| Mutex::new(())).lock()
            .map_err(|error| format!("Could not lock the local actor cache: {error}"))?;
        let (game, world) = world_cache(&app, &replay_path)?;
        let cache = app.path().app_cache_dir().map_err(|error| error.to_string())?.join("Afterlock");
        let cli = source2viewer_cli(&cache)?;
        let filter = "primary_idle_no_target,no_target_run_center,primary_stand_idle,primary_run_center,boss_tier1_stand_idle,shielded_idle,unshielded_idle,walk_center,idle,run";
        let model = export_local_model(&cli, &game, &world.join("actors"), resource,
            if animated { Some(filter) } else { None })?;
        model.to_str().map(str::to_string).ok_or_else(|| "Invalid actor cache path.".into())
    }).await.map_err(|error| format!("Spectator actor worker failed: {error}"))?
}

fn is_relevant_class(class_name: &str) -> bool {
    let name = class_name.to_ascii_lowercase();
    [
        "player", "trooper", "npc", "neutral", "boss", "crate", "breakable",
        "pickup", "item", "idol", "rejuv", "urn", "patron", "guardian",
        "walker", "statue", "objective", "soul", "camp", "gamerules", "game_rules",
    ]
    .iter()
    .any(|needle| name.contains(needle))
}

fn field_value_kind(value: &FieldValue) -> &'static str {
    match value {
        FieldValue::Bool(_) => "bool",
        FieldValue::I32(_) => "i32",
        FieldValue::I64(_) => "i64",
        FieldValue::U32(_) => "u32",
        FieldValue::U64(_) => "u64",
        FieldValue::F32(_) => "f32",
        FieldValue::String(_) => "string-bytes",
        FieldValue::Vector2(_) => "vec2",
        FieldValue::Vector3(_) => "vec3",
        FieldValue::Vector4(_) => "vec4",
        FieldValue::FloatVector(_) => "float-vector",
        FieldValue::QAngle(_) => "qangle",
        _ => "other",
    }
}

fn inspect_replay_file(
    path: String,
    app: tauri::AppHandle,
    inspection_id: u64,
) -> Result<ReplayPreflightReport, String> {
    let started = Instant::now();
    let replay_path = Path::new(&path);
    let file_name = replay_path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("replay")
        .to_string();

    // Detect compression from the file signature, not its extension. Valve replay URLs
    // may end in .dem.bz2 even when the payload is Zstandard-compressed.
    let mut file = File::open(replay_path)
        .map_err(|error| format!("Could not open replay: {error}"))?;
    let mut magic = [0_u8; 4];
    let bytes_read = file
        .read(&mut magic)
        .map_err(|error| format!("Could not read replay header: {error}"))?;
    let compression = detect_replay_compression(&magic[..bytes_read]);

    // Parser::from_file memory-maps its input. Keep the temporary decompressed file
    // alive until after parser is dropped (this declaration intentionally comes first).
    let mut _decompressed_temp_guard: Option<NamedTempFile> = None;
    let parser = if compression == ReplayCompression::Uncompressed {
        Parser::from_file(replay_path)
            .map_err(|error| format!("Boon could not open this replay: {error}"))?
    } else {
        file.seek(SeekFrom::Start(0))
            .map_err(|error| format!("Could not rewind compressed replay: {error}"))?;
        let mut temp = NamedTempFile::new()
            .map_err(|error| format!("Could not create a temporary replay file: {error}"))?;
        decompress_replay(file, compression, temp.as_file_mut())?;
        let parser = Parser::from_file(temp.path())
            .map_err(|error| format!("Boon could not open the decompressed replay: {error}"))?;
        _decompressed_temp_guard = Some(temp);
        parser
    };
    parser
        .verify()
        .map_err(|error| format!("This does not look like a valid Deadlock demo: {error}"))?;

    let replay_header = parser.file_header()
        .map_err(|error| format!("Could not read replay metadata: {error}"))?;
    let map_name = format_optional_metadata(replay_header.map_name);
    let build_number = format_optional_metadata(replay_header.build_num);
    let info = parser.file_info()
        .map_err(|error| format!("Could not read replay information: {error}"))?;
    let duration_seconds = format!("{:?}", info.playback_time);
    let playback_time = info.playback_time.unwrap_or_default() as f64;
    let playback_ticks = info.playback_ticks.unwrap_or_default();
    let tick_interval_seconds = if playback_ticks > 0 && playback_time.is_finite() {
        playback_time / f64::from(playback_ticks)
    } else {
        1.0 / 64.0
    };
    let player_sample_interval = sample_interval_ticks(tick_interval_seconds);

    // Keep only map-safe, numeric event data. No player names, Steam IDs, or account
    // identifiers are copied into the replay map report.
    let mut event_counts = BTreeMap::<String, usize>::new();
    let mut event_field_names = BTreeMap::<String, BTreeSet<String>>::new();
    let events = parser.events(None)
        .map_err(|error| format!("Could not decode replay events: {error}"))?;
    let mut player_deaths = Vec::<PlayerDeathMapEvent>::new();
    let mut projectile_events = Vec::<ProjectileMapEvent>::new();
    let mut ability_events = Vec::<AbilityMapEvent>::new();
    let mut raw_item_purchase_events = Vec::<(i32, f64, u8, u32, String)>::new();
    for event in &events {
        *event_counts.entry(event.name.to_string()).or_default() += 1;
        if !event.keys.is_empty() {
            let names = event_field_names.entry(event.name.to_string()).or_default();
            for (field_name, _value) in &event.keys {
                names.insert(field_name.to_string());
            }
        }
        if event.name == "player_death" {
            let event_number = |name: &str| {
                event.keys.iter()
                    .find(|(field, _)| field == name)
                    .and_then(|(_, value)| value.parse::<f32>().ok())
                    .filter(|value| value.is_finite())
            };
            if let (Some(x), Some(y)) = (event_number("victim_x"), event_number("victim_y")) {
                player_deaths.push(PlayerDeathMapEvent {
                    tick: event.tick,
                    time_seconds: f64::from(event.tick) * tick_interval_seconds,
                    x,
                    y,
                    z: event_number("victim_z"),
                });
            }
        }

        let event_time = f64::from(event.tick) * tick_interval_seconds;
        match event.msg_type {
            309 => {
                if let Ok(message) = CCitadelUserMsgAbilitiesChanged::decode(event.payload.as_slice()) {
                    if let (Some(player_slot), Some(ability_id)) = (
                        message.purchaser_player_slot.filter(|slot| (0..12).contains(slot)),
                        message.ability_id.filter(|id| *id != 0),
                    ) {
                        raw_item_purchase_events.push((
                            event.tick,
                            event_time,
                            player_slot as u8,
                            ability_id,
                            boon::demo::ability_change_name(
                                message.change,
                                replay_header.game_directory.as_deref(),
                            ).to_string(),
                        ));
                    }
                }
            }
            // Game-event protobufs: recorded firing ray and actual bullet impact trace.
            450 => {
                if let Ok(message) = CMsgFireBullets::decode(event.payload.as_slice()) {
                    if message.fired_from_gun.unwrap_or(true) || message.ability_as_bullet.unwrap_or(false) {
                        if let Some(origin) = finite_vector(message.origin.as_ref()) {
                            if let Some((endpoint, is_estimated_path)) = fire_bullet_endpoint(&message, origin) {
                                let distance = ((endpoint[0] - origin[0]).powi(2)
                                    + (endpoint[1] - origin[1]).powi(2)
                                    + (endpoint[2] - origin[2]).powi(2))
                                    .sqrt();
                                let speed = message.bullet_speed_override
                                    .filter(|value| value.is_finite() && *value > 1.0 && *value <= 50_000.0);
                                let travel_time_seconds = speed
                                    .map(|value| distance / value)
                                    .filter(|value| value.is_finite())
                                    .unwrap_or(0.16)
                                    .clamp(0.04, 0.75);
                                projectile_events.push(ProjectileMapEvent {
                                    tick: event.tick,
                                    time_seconds: event_time,
                                    kind: "fire",
                                    start_x: origin[0],
                                    start_y: origin[1],
                                    start_z: origin[2],
                                    end_x: endpoint[0],
                                    end_y: endpoint[1],
                                    end_z: endpoint[2],
                                    shooter_entity_index: message.shooter_entity.filter(|index| *index >= 0),
                                    shot_id: message.shot_id,
                                    bullet_count: Some(message.bullets_override.unwrap_or(1)),
                                    damage: None,
                                    travel_time_seconds,
                                    fired_from_gun: message.fired_from_gun.unwrap_or(true),
                                    ability_as_bullet: message.ability_as_bullet.unwrap_or(false),
                                    is_estimated_path,
                                });
                            }
                        }
                    }
                }
            }
            461 => {
                if let Ok(message) = CMsgBulletImpact::decode(event.payload.as_slice()) {
                    if let (Some(start), Some(end)) = (
                        finite_vector(message.trace_start.as_ref()),
                        finite_vector(message.impact_origin.as_ref()),
                    ) {
                        projectile_events.push(ProjectileMapEvent {
                            tick: event.tick,
                            time_seconds: event_time,
                            kind: "impact",
                            start_x: start[0],
                            start_y: start[1],
                            start_z: start[2],
                            end_x: end[0],
                            end_y: end[1],
                            end_z: end[2],
                            shooter_entity_index: boon::protobuf_handle_index(message.shooter_ehandle),
                            shot_id: None,
                            bullet_count: None,
                            damage: message.damage,
                            travel_time_seconds: 0.12,
                            fired_from_gun: true,
                            ability_as_bullet: false,
                            is_estimated_path: false,
                        });
                    }
                }
            }
            // Citadel user messages: an ability-use signal and an ability contact signal.
            365 => {
                if let Ok(message) = CCitadelUserMessageImportantAbilityUsed::decode(event.payload.as_slice()) {
                    ability_events.push(AbilityMapEvent {
                        tick: event.tick,
                        time_seconds: event_time,
                        event_kind: "used",
                        actor_entity_index: boon::protobuf_handle_index(message.caster),
                        player_entity_index: boon::protobuf_handle_index(message.player),
                        victim_entity_index: None,
                        ability_id: None,
                        ability_name: message.ability_name.filter(|name| !name.trim().is_empty()),
                        status_impact: None,
                    });
                }
            }
            338 => {
                if let Ok(message) = CCitadelUserMsgAbilityNotify::decode(event.payload.as_slice()) {
                    ability_events.push(AbilityMapEvent {
                        tick: event.tick,
                        time_seconds: event_time,
                        event_kind: "notify",
                        actor_entity_index: boon::protobuf_handle_index(message.attacker),
                        player_entity_index: None,
                        victim_entity_index: boon::protobuf_handle_index(message.victim),
                        ability_id: message.ability_id,
                        ability_name: None,
                        status_impact: message.status_impact,
                    });
                }
            }
            _ => {}
        }
    }
    projectile_events.sort_by(|a, b| a.time_seconds.total_cmp(&b.time_seconds));
    ability_events.sort_by(|a, b| a.time_seconds.total_cmp(&b.time_seconds));
    let game_event_count = events.len();
    drop(events);

    let mut player_keys_resolved = false;
    let mut controller_hero_id_key = None;
    let mut controller_team_key = None;
    let mut controller_hero_pawn_key = None;
    let mut controller_pawn_key = None;
    let mut pawn_health_key = None;
    let mut pawn_max_health_key = None;
    let mut pawn_team_key = None;
    let mut pawn_life_state_key = None;
    let mut pawn_camera_angles_key = None;
    let mut pawn_eye_angles_key = None;
    let mut pawn_camera_height_key = None;
    let mut pawn_current_souls_key = None;
    let mut pawn_spent_souls_key = None;
    let mut pawn_cell_keys = [None, None, None];
    let mut pawn_offset_keys = [None, None, None];

    let mut class_peaks = BTreeMap::<String, usize>::new();
    let mut entity_field_stats = BTreeMap::<(String, String, String), FieldStats>::new();
    let mut snapshots_scanned = 0_u64;
    let mut field_sample_count = 0_u64;
    let mut next_player_sample_tick = 0_i32;
    let mut player_snapshot_count = 0_u64;
    let mut player_batch_count = 0_u64;
    let mut player_batch = Vec::<PlayerSnapshot>::with_capacity(MAP_OBJECT_BATCH_SNAPSHOTS);
    let mut player_stream_error: Option<String> = None;
    let map_object_sample_interval = map_object_sample_interval_ticks(tick_interval_seconds);
    let mut next_map_object_sample_tick = 0_i32;
    let mut map_object_keys = BTreeMap::<String, MapObjectKeys>::new();
    let mut map_object_snapshot_count = 0_u64;
    let mut map_object_batch_count = 0_u64;
    let mut map_object_batch = Vec::<MapObjectSnapshot>::with_capacity(MAP_OBJECT_BATCH_SNAPSHOTS);
    let mut map_object_stream_error: Option<String> = None;

    // Keep last known positions by full entity lifetime. A prop is only removed
    // from the map after an explicit Deleted transition, never on a PVS departure.
    let mut breakable_keys = BTreeMap::<String, (MapObjectKeys, Option<u64>)>::new();
    let mut breakable_live = HashMap::<boon::EntityId, BreakableState>::new();
    let mut destroyed_breakable_ids = HashSet::<boon::EntityId>::new();
    let mut destroyed_map_props = Vec::<DestroyedMapProp>::new();
    let mut camp_timer_data_available = false;

    // Identify Urn carriers from the golden-idol modifier, not by guessing from
    // pickup proximity or disappearance. Boon caches and verifies its current
    // data catalog. If it is unavailable, normal replay parsing still proceeds.
    let initial_context = parser.parse_init()
        .map_err(|error| format!("Could not initialise replay state: {error}"))?;
    let stat_catalog_dir = boon::data::catalog_dir(None).ok();
    let catalog_names = stat_catalog_dir.as_deref()
        .and_then(|directory| boon::CatalogNames::from_directory(directory).ok());
    let stat_catalog = stat_catalog_dir.as_deref()
        .and_then(|directory| boon::hero_stats::StatCatalog::from_directory(directory).ok());
    let mut modifier_state = stat_catalog.as_ref()
        .map(|catalog| boon::EffectiveModifierState::with_catalog(catalog));
    let mut urn_state = stat_catalog.as_ref()
        .and_then(|catalog| boon::urn::UrnState::with_catalog(catalog).ok());
    let urn_tracking_available = urn_state.is_some();
    let modifier_clock = boon::ModifierClock::resolve(&initial_context);
    if let Some(state) = modifier_state.as_mut() {
        state.rebuild(&initial_context, modifier_clock.game_time(&initial_context));
    }
    let mut carrier_pawns = HashSet::<u32>::new();

    parser.run_to_end(|context| {
        snapshots_scanned += 1;
        let mut current_counts = BTreeMap::<String, usize>::new();

        let game_time = modifier_clock.game_time(context);
        let modifier_changes = modifier_state.as_mut()
            .map(|state| state.update(context, game_time))
            .unwrap_or_default();
        if let Some(state) = urn_state.as_mut() {
            for change in state.update(&modifier_changes, game_time, false) {
                if change.kind == boon::urn::UrnEventKind::PickedUp {
                    carrier_pawns.insert(change.parent);
                } else {
                    carrier_pawns.remove(&change.parent);
                }
            }
        }

        if !player_keys_resolved {
            if let Some(serializer) = context.serializers().get(PLAYER_CONTROLLER_CLASS) {
                controller_hero_id_key =
                    serializer.resolve_field_key("m_PlayerDataGlobal.m_nHeroID");
                controller_team_key = serializer.resolve_field_key("m_iTeamNum");
                controller_hero_pawn_key = serializer.resolve_field_key("m_hHeroPawn");
                controller_pawn_key = serializer.resolve_field_key("m_hPawn");
            }

            if let Some(serializer) = context.serializers().get(PLAYER_PAWN_CLASS) {
                pawn_health_key = serializer.resolve_field_key("m_iHealth");
                pawn_max_health_key = serializer.resolve_field_key("m_iMaxHealth");
                pawn_team_key = serializer.resolve_field_key("m_iTeamNum");
                pawn_life_state_key = serializer.resolve_field_key("m_lifeState");
                pawn_camera_angles_key = serializer.resolve_field_key("m_angClientCamera");
                pawn_eye_angles_key = serializer.resolve_field_key("m_angEyeAngles");
                pawn_camera_height_key = serializer.resolve_field_key(
                    "m_pCameraServices.m_flOldPlayerViewOffsetZ",
                );
                pawn_current_souls_key =
                    serializer.resolve_field_key("m_nCurrencies.m_nCurrencies");
                pawn_spent_souls_key =
                    serializer.resolve_field_key("m_nSpentCurrencies.m_nSpentCurrencies");
                pawn_cell_keys = [
                    serializer.resolve_field_key(
                        "CBodyComponent.m_skeletonInstance.m_vecOrigin.m_cellX",
                    ),
                    serializer.resolve_field_key(
                        "CBodyComponent.m_skeletonInstance.m_vecOrigin.m_cellY",
                    ),
                    serializer.resolve_field_key(
                        "CBodyComponent.m_skeletonInstance.m_vecOrigin.m_cellZ",
                    ),
                ];
                pawn_offset_keys = [
                    serializer.resolve_field_key(
                        "CBodyComponent.m_skeletonInstance.m_vecOrigin.m_vecX",
                    ),
                    serializer.resolve_field_key(
                        "CBodyComponent.m_skeletonInstance.m_vecOrigin.m_vecY",
                    ),
                    serializer.resolve_field_key(
                        "CBodyComponent.m_skeletonInstance.m_vecOrigin.m_vecZ",
                    ),
                ];
            }
            player_keys_resolved = true;
        }

        for (_, entity) in context.entities().iter() {
            if !entity.active {
                continue;
            }

            let class_name = entity.class_name.as_ref();
            *current_counts.entry(class_name.to_string()).or_default() += 1;

            if snapshots_scanned % FIELD_SAMPLE_INTERVAL == 0
                && is_relevant_class(class_name)
            {
                if let Some(serializer) = context.serializers().get(class_name) {
                    for (key, value) in &entity.fields {
                        if let Some(field_path) = serializer.field_name_for_key(*key) {
                            let key = (
                                class_name.to_string(),
                                field_path,
                                field_value_kind(value).to_string(),
                            );
                            entity_field_stats
                                .entry(key)
                                .or_default()
                                .entity_ids
                                .insert((entity.index, entity.serial));
                        }
                    }
                }
            }
        }

        for (class_name, current_count) in current_counts {
            let peak = class_peaks.entry(class_name).or_default();
            *peak = (*peak).max(current_count);
        }

        if snapshots_scanned % FIELD_SAMPLE_INTERVAL == 0 {
            field_sample_count += 1;
        }

        let tick = context.tick();

        for class_name in DESTROYABLE_MAP_PROP_CLASSES {
            if !breakable_keys.contains_key(class_name) {
                if let Some(serializer) = context.serializers().get(class_name) {
                    breakable_keys.insert(
                        class_name.to_string(),
                        (
                            MapObjectKeys::resolve(serializer),
                            serializer.resolve_field_key("m_nSubclassID")
                                .or_else(|| serializer.resolve_field_key("m_eLootType")),
                        ),
                    );
                }
            }
        }

        let changes = context.entities().entity_changes();

        // Leaving the PVS is not destruction. Preserve the last known position
        // until Boon reports a Deleted transition for this exact entity serial.

        // Seed/update the last known state, including the sign-on baseline.
        for &index in context.entities().updated_indices() {
            let Some(entity) = context.entities().get(index) else {
                continue;
            };
            let class_name = entity.class_name.as_ref();
            if !entity.active || !is_destroyable_map_prop_class(class_name) {
                continue;
            }
            let Some((keys, subclass_key)) = breakable_keys.get(class_name).copied() else {
                continue;
            };
            let id = boon::EntityId::new(index, entity.serial);
            if !has_fields(entity, &keys.cell)
                || !has_fields(entity, &keys.offset)
            {
                continue;
            }
            let [x, y, z] = boon::world_position(entity, keys.cell, keys.offset);
            if !x.is_finite() || !y.is_finite() || !z.is_finite() {
                continue;
            }
            let subclass_id = subclass_key
                .filter(|key| entity.fields.contains_key(key))
                .map(|key| entity.get_u32(Some(key)))
                .or_else(|| {
                    if class_name == "CItemCrate" {
                        context.serializers().get(class_name)
                            .and_then(|serializer| serializer.resolve_field_key("m_eLootType"))
                            .filter(|key| entity.fields.contains_key(key))
                            .map(|key| entity.get_u32(Some(key)))
                    } else {
                        None
                    }
                })
                .unwrap_or_default();
            let state = BreakableState {
                class_name: class_name.to_string(),
                subclass_id,
                x,
                y,
                z,
            };
            let health = optional_i64(entity, keys.health);
            let max_health = optional_i64(entity, keys.max_health);
            if has_confirmed_zero_health(health, max_health) {
                if destroyed_breakable_ids.insert(id) {
                    destroyed_map_props.push(DestroyedMapProp {
                        tick,
                        time_seconds: f64::from(tick) * tick_interval_seconds,
                        entity_index: index,
                        entity_serial: entity.serial,
                        class_name: state.class_name,
                        subclass_id: state.subclass_id,
                        x: state.x,
                        y: state.y,
                        z: state.z,
                    });
                }
                breakable_live.remove(&id);
                continue;
            }
            breakable_live.insert(id, state);
        }

        // Deleted is the only lifecycle transition that proves an entity has
        // permanently ended. LeftPvs and Reactivated never remove a map marker.
        for change in changes {
            if !is_destroyable_map_prop_class(change.class_name.as_ref())
                || change.kind != boon::EntityChangeKind::Deleted
            {
                continue;
            }
            // Boon also reports Deleted when an entity slot is replaced. A
            // different serial currently occupying the slot means the previous
            // entity lifetime was replaced/rebuilt, not necessarily destroyed.
            if let Some(current) = context.entities().get(change.index) {
                let current_id = boon::EntityId::new(current.index, current.serial);
                if current_id != change.id() {
                    breakable_live.remove(&change.id());
                    continue;
                }
            }
            if let Some(state) = breakable_live.remove(&change.id()) {
                if destroyed_breakable_ids.insert(change.id()) {
                    destroyed_map_props.push(DestroyedMapProp {
                        tick,
                        time_seconds: f64::from(tick) * tick_interval_seconds,
                        entity_index: change.index,
                        entity_serial: change.serial,
                        class_name: state.class_name,
                        subclass_id: state.subclass_id,
                        x: state.x,
                        y: state.y,
                        z: state.z,
                    });
                }
            }
        }

        if player_stream_error.is_none() && tick >= next_player_sample_tick {
            let mut players = Vec::<PlayerSample>::new();

            for (_, controller) in context.entities().iter() {
                // Inactive controllers remain in Boon's container. Their cached pawn
                // position is shown as a faded last-seen marker until the slot is deleted.
                if controller.class_name.as_ref() != PLAYER_CONTROLLER_CLASS {
                    continue;
                }

                // Boon maps controller entity indices 1..12 to anonymous 0-based slots.
                let Some(slot_value) = controller.index.checked_sub(1) else {
                    continue;
                };
                let Ok(slot) = u8::try_from(slot_value) else {
                    continue;
                };
                if slot >= 12 {
                    continue;
                }

                let pawn_handle = controller.get_handle(controller_hero_pawn_key)
                    .or_else(|| controller.get_handle(controller_pawn_key));
                let carrying_urn = pawn_handle.is_some_and(|handle| carrier_pawns.contains(&handle));
                let pawn = controller
                    .get_handle(controller_hero_pawn_key)
                    .and_then(|handle| context.entities().get_by_handle(handle))
                    .filter(|candidate| {
                        candidate.class_name.as_ref() == PLAYER_PAWN_CLASS
                    })
                    .or_else(|| {
                        controller
                            .get_handle(controller_pawn_key)
                            .and_then(|handle| context.entities().get_by_handle(handle))
                            .filter(|candidate| {
                                candidate.class_name.as_ref() == PLAYER_PAWN_CLASS
                            })
                    });

                let position = pawn.and_then(|player_pawn| {
                    if has_fields(player_pawn, &pawn_cell_keys)
                        && has_fields(player_pawn, &pawn_offset_keys)
                    {
                        let [x, y, z] = boon::world_position(
                            player_pawn,
                            pawn_cell_keys,
                            pawn_offset_keys,
                        );
                        Some((x, y, z))
                    } else {
                        None
                    }
                });

                let team_num = pawn
                    .and_then(|player_pawn| optional_i64(player_pawn, pawn_team_key))
                    .or_else(|| optional_i64(controller, controller_team_key));
                let camera_angles = pawn
                    .and_then(|player_pawn| optional_qangle(player_pawn, pawn_camera_angles_key))
                    .or_else(|| {
                        pawn.and_then(|player_pawn| optional_qangle(player_pawn, pawn_eye_angles_key))
                    });
                // This old view-offset field is only used when it looks like a plausible
                // eye-height value. Otherwise the viewer uses its labelled fallback.
                let camera_height = pawn
                    .and_then(|player_pawn| optional_f32(player_pawn, pawn_camera_height_key))
                    .filter(|height| (24.0..=160.0).contains(height));

                players.push(PlayerSample {
                    slot,
                    entity_index: pawn.map(|player_pawn| player_pawn.index),
                    controller_entity_index: Some(controller.index),
                    team_num,
                    hero_id: optional_i64(controller, controller_hero_id_key),
                    x: position.map(|xyz| xyz.0),
                    y: position.map(|xyz| xyz.1),
                    z: position.map(|xyz| xyz.2),
                    camera_pitch: camera_angles.map(|angles| angles[0]),
                    camera_yaw: camera_angles.map(|angles| angles[1]),
                    camera_roll: camera_angles.map(|angles| angles[2]),
                    camera_height,
                    health: pawn.and_then(|p| optional_i64(p, pawn_health_key)),
                    max_health: pawn.and_then(|p| optional_i64(p, pawn_max_health_key)),
                    life_state: pawn.and_then(|p| optional_i64(p, pawn_life_state_key)),
                    is_stale: !controller.active || pawn.is_some_and(|p| !p.active),
                    current_souls: pawn.and_then(|p| optional_i64(p, pawn_current_souls_key)),
                    spent_souls: pawn.and_then(|p| optional_i64(p, pawn_spent_souls_key)),
                    carrying_urn,
                });
            }

            players.sort_by_key(|player| player.slot);
            if !players.is_empty() {
                player_batch.push(PlayerSnapshot {
                    tick,
                    time_seconds: f64::from(tick) * tick_interval_seconds,
                    players,
                });
                player_snapshot_count += 1;

                if player_batch.len() >= MAP_OBJECT_BATCH_SNAPSHOTS {
                    let batch = PlayerSnapshotBatch {
                        inspection_id,
                        chunk_index: player_batch_count,
                        snapshots: std::mem::replace(
                            &mut player_batch,
                            Vec::with_capacity(MAP_OBJECT_BATCH_SNAPSHOTS),
                        ),
                    };
                    match app.emit("replay-player-samples", batch) {
                        Ok(()) => player_batch_count += 1,
                        Err(error) => {
                            player_stream_error = Some(format!(
                                "Could not stream replay player samples to the desktop window: {error}"
                            ));
                            player_batch.clear();
                        }
                    }
                }
            }

            while next_player_sample_tick <= tick {
                next_player_sample_tick =
                    next_player_sample_tick.saturating_add(player_sample_interval.max(1));
            }
        }

        if map_object_stream_error.is_none() && tick >= next_map_object_sample_tick {
            let mut objects = Vec::<MapObjectSample>::new();
            let mut camp_timers = Vec::<NeutralCampTimerSample>::new();
            for (_, entity) in context.entities().iter() {
                // Inactive entities remain in Boon's container with their last decoded
                // fields. Render them as faded last-seen markers, not as live or deleted.
                let class_name = entity.class_name.as_ref();
                let Some(kind) = map_object_kind(class_name) else {
                    continue;
                };
                // Fixed interactables are drawn from versioned map placements. Breakable
                // crates/statues use live entity lifetimes so they only appear after spawn.
                if !is_dynamic_map_object_kind(kind) || map_object_stream_error.is_some() {
                    continue;
                }
                let keys = map_object_keys.entry(class_name.to_string()).or_insert_with(|| {
                    context.serializers().get(class_name)
                        .map(MapObjectKeys::resolve)
                        .unwrap_or_default()
                });
                if !has_fields(entity, &keys.cell) || !has_fields(entity, &keys.offset) {
                    continue;
                }
                let [x, y, z] = boon::world_position(entity, keys.cell, keys.offset);
                if !x.is_finite() || !y.is_finite() || !z.is_finite() {
                    continue;
                }
                let health = optional_i64(entity, keys.health);
                let max_health = optional_i64(entity, keys.max_health);
                if !map_object_is_alive(kind, optional_i64(entity, keys.life_state), health, max_health) {
                    continue;
                }
                objects.push(MapObjectSample {
                    entity_index: entity.index,
                    entity_serial: entity.serial,
                    kind,
                    team_num: optional_i64(entity, keys.team),
                    is_stale: !entity.active,
                    x,
                    y,
                    z,
                    health,
                    max_health,
                });
            }
            let mut mid_boss_next_spawn_game_time = None;
            for class_name in ["CCitadelGameRulesProxy", "CCitadelGameRules"] {
                let Some(entity) = context.entities().iter()
                    .map(|(_, entity)| entity)
                    .find(|entity| entity.active && entity.class_name.as_ref() == class_name)
                else {
                    continue;
                };
                if let Some(serializer) = context.serializers().get(class_name) {
                    camp_timers = collect_neutral_camp_timers(entity, serializer);
                    let prefix = if class_name == "CCitadelGameRulesProxy" { "m_pGameRules." } else { "" };
                    let mid_boss_key = serializer.resolve_field_key(
                        &format!("{prefix}m_tNextMidBossSpawnTime")
                    );
                    mid_boss_next_spawn_game_time = optional_f32(entity, mid_boss_key)
                        .filter(|value| value.is_finite() && *value > 0.0);
                    if !camp_timers.is_empty() || mid_boss_next_spawn_game_time.is_some() {
                        camp_timer_data_available = true;
                        break;
                    }
                }
            }

            objects.sort_by_key(|object| (object.kind, object.entity_index, object.entity_serial));
            map_object_batch.push(MapObjectSnapshot {
                tick,
                time_seconds: f64::from(tick) * tick_interval_seconds,
                game_time_seconds: game_time.filter(|value| value.is_finite()),
                mid_boss_next_spawn_game_time,
                objects,
                camp_timers,
            });
            map_object_snapshot_count += 1;

            if map_object_batch.len() >= MAP_OBJECT_BATCH_SNAPSHOTS {
                let batch = MapObjectSnapshotBatch {
                    inspection_id,
                    chunk_index: map_object_batch_count,
                    snapshots: std::mem::replace(
                        &mut map_object_batch,
                        Vec::with_capacity(MAP_OBJECT_BATCH_SNAPSHOTS),
                    ),
                };
                match app.emit("replay-map-object-samples", batch) {
                    Ok(()) => map_object_batch_count += 1,
                    Err(error) => {
                        map_object_stream_error = Some(format!(
                            "Could not stream replay map samples to the desktop window: {error}"
                        ));
                        map_object_batch.clear();
                    }
                }
            }

            while next_map_object_sample_tick <= tick {
                next_map_object_sample_tick = next_map_object_sample_tick
                    .saturating_add(map_object_sample_interval.max(1));
            }
        }

        if snapshots_scanned % 900 == 0 {
            let _ = app.emit(
                "replay-progress",
                ReplayProgress {
                    snapshots_scanned,
                    field_sample_count,
                    player_snapshot_count,
                },
            );
        }
    }).map_err(|error| format!("Could not scan replay entity snapshots: {error}"))?;

    if let Some(error) = player_stream_error {
        return Err(error);
    }

    if !player_batch.is_empty() {
        let batch = PlayerSnapshotBatch {
            inspection_id,
            chunk_index: player_batch_count,
            snapshots: std::mem::take(&mut player_batch),
        };
        app.emit("replay-player-samples", batch)
            .map_err(|error| format!("Could not stream final replay player samples: {error}"))?;
        player_batch_count += 1;
    }

    if let Some(error) = map_object_stream_error {
        return Err(error);
    }

    if !map_object_batch.is_empty() {
        let batch = MapObjectSnapshotBatch {
            inspection_id,
            chunk_index: map_object_batch_count,
            snapshots: std::mem::take(&mut map_object_batch),
        };
        app.emit("replay-map-object-samples", batch)
            .map_err(|error| format!("Could not stream final replay map samples: {error}"))?;
        map_object_batch_count += 1;
    }

    // Only confirmed Deleted transitions are emitted as destruction events.
    destroyed_map_props.sort_by_key(|event| (event.tick, event.entity_index, event.entity_serial));

    let entity_classes = class_peaks
        .into_iter()
        .map(|(name, peak_instances)| ClassCountRow {
            name,
            peak_instances,
        })
        .collect();

    let event_kinds = event_counts
        .into_iter()
        .map(|(name, count)| CountRow { name, count })
        .collect();

    let entity_fields = entity_field_stats
        .into_iter()
        .map(|((class_name, field_path, value_kind), stats)| EntityFieldRow {
            class_name,
            field_path,
            value_kind,
            distinct_entities: stats.entity_ids.len(),
        })
        .collect();

    let event_fields = event_field_names
        .into_iter()
        .map(|(event_name, field_names)| EventFieldRow {
            event_name,
            field_names: field_names.into_iter().collect(),
        })
        .collect();

    let parse_duration_ms = started.elapsed().as_millis().min(u64::MAX as u128) as u64;
    let projectile_event_count = projectile_events.len();
    let ability_event_count = ability_events.len();
    let item_purchase_events = raw_item_purchase_events
        .into_iter()
        .map(|(tick, time_seconds, player_slot, ability_id, change)| {
            let internal_name = catalog_names.as_ref()
                .map(|names| names.ability_name(ability_id))
                .filter(|name| *name != "ABILITY_NOT_FOUND");
            let item_name = internal_name
                .and_then(|name| catalog_names.as_ref()
                    .and_then(|names| names.ability_display_name(name))
                    .or(Some(name)))
                .map(str::to_string)
                .unwrap_or_else(|| format!("Item #{ability_id}"));
            ItemPurchaseEvent { tick, time_seconds, player_slot, ability_id, item_name, change }
        })
        .collect();

    Ok(ReplayPreflightReport {
        file_name,
        map_name,
        build_number,
        duration_seconds,
        tick_interval_seconds,
        snapshots_scanned,
        game_event_count,
        entity_classes,
        event_kinds,
        entity_fields,
        event_fields,
        field_sample_interval: FIELD_SAMPLE_INTERVAL,
        field_sample_count,
        inspection_id,
        player_snapshot_count,
        player_batch_count,
        map_object_snapshot_count,
        map_object_batch_count,
        destroyed_map_props,
        urn_tracking_available,
        camp_timer_data_available,
        player_deaths,
        projectile_events,
        ability_events,
        item_purchase_events,
        map_object_sample_interval_ticks: map_object_sample_interval,
        parse_duration_ms,
        notes: format!(
            "This is a local parser inspection report. Player samples use anonymous slots and never include names or Steam IDs. Player and moving-object timelines are streamed in bounded batches; moving map samples are approximately 10 Hz. Entities outside the PVS remain as faded last-seen markers while their cached state exists. Fixed boxes, statues, camps and interactables are loaded from versioned map assets. Static breakable markers are removed on a confirmed zero-health observation or Boon Deleted transition; LeftPvs alone is not destruction. Neutral-camp/Mid-Boss timer data is available in this replay: {}. Urn carrier state is tracked from the golden-idol modifier catalog (available: {}). Recorded projectile events: {}; ability-use/contact events: {}.",
            camp_timer_data_available,
            urn_tracking_available,
            projectile_event_count,
            ability_event_count
        ),
    })
}

#[cfg(test)]
mod tests {
    use super::*;


    #[test]
    fn fire_bullet_path_prefers_recorded_target_and_marks_direction_paths_estimated() {
        let mut message = CMsgFireBullets::default();
        message.origin = Some(CMsgVector {
            x: Some(10.0), y: Some(20.0), z: Some(30.0), w: None,
        });
        message.target_pos = Some(CMsgVector {
            x: Some(110.0), y: Some(120.0), z: Some(130.0), w: None,
        });
        let (target, estimated) = fire_bullet_endpoint(&message, [10.0, 20.0, 30.0]).unwrap();
        assert_eq!(target, [110.0, 120.0, 130.0]);
        assert!(!estimated);

        message.target_pos = None;
        message.angles = Some(boon_proto::proto::CMsgQAngle {
            x: Some(0.0), y: Some(0.0), z: Some(0.0),
        });
        message.max_range = Some(100.0);
        let (target, estimated) = fire_bullet_endpoint(&message, [10.0, 20.0, 30.0]).unwrap();
        assert!(estimated);
        assert!((target[0] - 110.0).abs() < 0.001);
        assert!((target[1] - 20.0).abs() < 0.001);
        assert!((target[2] - 30.0).abs() < 0.001);
    }

    #[test]
    fn optional_replay_metadata_is_serialized_without_option_debug_text() {
        assert_eq!(format_optional_metadata(Some("start")), "start");
        assert_eq!(format_optional_metadata(Some(10932)), "10932");
        assert_eq!(format_optional_metadata::<String>(None), "UNKNOWN");
        assert_eq!(format_optional_metadata(Some("   ")), "UNKNOWN");
    }

    #[test]
    fn map_object_sample_interval_targets_ten_samples_per_second() {
        assert_eq!(map_object_sample_interval_ticks(1.0 / 64.0), 6);
        assert_eq!(map_object_sample_interval_ticks(1.0 / 30.0), 3);
        assert_eq!(map_object_sample_interval_ticks(1.0 / 60.0), 6);
        assert_eq!(map_object_sample_interval_ticks(1.0 / 128.0), 13);
    }

    #[test]
    fn map_object_classes_cover_requested_live_entities() {
        for (class_name, expected) in [
            ("CNPC_Trooper", "trooper"),
            ("CNPC_TrooperBoss", "guardian"),
            ("CNPC_Boss_Tier2", "walker"),
            ("CCitadel_Destroyable_Building", "shrine"),
            ("CNPC_Boss_Tier3", "shrine"),
            ("CNPC_Boss_Tier3Core", "patron"),
            ("CItemCrate", "crate"),
            ("CCitadel_BreakableProp", "breakable"),
            ("CBreakableProp", "breakable"),
            ("CBreakable", "breakable"),
            ("CCitadel_Nano_Predatory_Statue", "golden_statue"),
            ("CCitadelItemPickupIdol", "urn"),
            ("CNPC_Neutral_SinnersSacrifice", "sinners_sacrifice"),
        ] {
            assert_eq!(map_object_kind(class_name), Some(expected));
        }
    }

    #[test]
    fn breakable_and_golden_statue_lifecycles_are_tracked_as_destroyable_props() {
        assert!(is_destroyable_map_prop_class("CItemCrate"));
        assert!(is_destroyable_map_prop_class("CCitadel_BreakableProp"));
        assert!(is_destroyable_map_prop_class("CBreakableProp"));
        assert!(is_destroyable_map_prop_class("CBreakable"));
        assert!(is_destroyable_map_prop_class("CCitadel_Nano_Predatory_Statue"));
        assert!(!is_destroyable_map_prop_class("CNPC_Trooper"));
    }

    #[test]
    fn only_moving_map_entities_are_included_in_high_frequency_samples() {
        for kind in [
            "trooper", "neutral", "guardian", "walker", "base_guardian",
            "shrine", "patron", "mid_boss", "urn",
        ] {
            assert!(is_dynamic_map_object_kind(kind), "expected {kind} to be sampled");
        }

        for kind in ["breakable", "rejuvenator", "soul_bag"] {
            assert!(is_dynamic_map_object_kind(kind), "expected {kind} to be sampled while active");
        }

        for kind in ["crate", "breakable", "golden_statue"] {
            assert!(is_dynamic_map_object_kind(kind), "expected {kind} to follow its replay lifetime");
        }
        for kind in ["healing_snack", "sinners_sacrifice"] {
            assert!(is_dynamic_map_object_kind(kind), "expected {kind} to use live replay samples");
        }
    }

    #[test]
    fn game_rules_timer_field_shapes_are_decoded_without_inventing_missing_values() {
        assert_eq!(numeric_field_values(&FieldValue::FloatVector(vec![1.0, 2.0])), vec![1.0, 2.0]);
        assert_eq!(position_field_values(&FieldValue::Vector3([1.0, 2.0, 3.0])), vec![[1.0, 2.0, 3.0]]);
        assert_eq!(
            position_field_values(&FieldValue::FloatVector(vec![1.0, 2.0, 3.0, 4.0, 5.0, 6.0])),
            vec![[1.0, 2.0, 3.0], [4.0, 5.0, 6.0]]
        );
        assert_eq!(numeric_field_values(&FieldValue::Bool(true)), vec![1.0]);
    }

    #[test]
    fn breakable_destruction_requires_a_real_zero_health_or_entity_deletion_signal() {
        assert!(has_confirmed_zero_health(Some(0), Some(100)));
        assert!(has_confirmed_zero_health(Some(-1), Some(100)));
        assert!(!has_confirmed_zero_health(Some(1), Some(100)));
        assert!(!has_confirmed_zero_health(Some(0), Some(0)));
        assert!(!has_confirmed_zero_health(None, Some(100)));
        assert!(!has_confirmed_zero_health(Some(0), None));
    }

    #[test]
    fn dead_or_life_state_entities_are_not_plotted_as_live_units() {
        assert!(!map_object_is_alive("trooper", Some(1), Some(100), Some(100)));
        assert!(!map_object_is_alive("guardian", Some(0), Some(0), Some(100)));
        assert!(map_object_is_alive("guardian", Some(0), Some(20), Some(100)));
        assert!(map_object_is_alive("breakable", None, None, None));
    }

    #[test]
    fn game_rules_entities_are_included_in_schema_inventory() {
        assert!(is_relevant_class("CCitadelGameRules"));
    }

    #[test]
    fn replay_compression_is_detected_from_magic_bytes() {
        assert_eq!(
            detect_replay_compression(&[0x28, 0xB5, 0x2F, 0xFD]),
            ReplayCompression::Zstandard
        );
        assert_eq!(detect_replay_compression(b"BZh9"), ReplayCompression::Bzip2);
        assert_eq!(
            detect_replay_compression(b"PBDEMS2\0"),
            ReplayCompression::Uncompressed
        );
        assert_eq!(
            detect_replay_compression(&[0x28, 0xB5, 0x2F]),
            ReplayCompression::Uncompressed
        );
        assert_eq!(detect_replay_compression(b"BZ"), ReplayCompression::Uncompressed);
        assert_eq!(detect_replay_compression(&[]), ReplayCompression::Uncompressed);
    }

    #[test]
    fn zstandard_replay_stream_decompresses() {
        let original = b"PBDEMS2 test payload";
        let compressed = zstd::stream::encode_all(&original[..], 0).unwrap();
        let mut decoded = Vec::new();

        decompress_replay(&compressed[..], ReplayCompression::Zstandard, &mut decoded).unwrap();
        assert_eq!(decoded.as_slice(), &original[..]);
    }

    #[test]
    fn bzip2_replay_stream_decompresses() {
        let original = b"PBDEMS2 test payload";
        let mut encoder =
            bzip2::write::BzEncoder::new(Vec::new(), bzip2::Compression::default());
        encoder.write_all(original).unwrap();
        let compressed = encoder.finish().unwrap();
        let mut decoded = Vec::new();

        decompress_replay(&compressed[..], ReplayCompression::Bzip2, &mut decoded).unwrap();
        assert_eq!(decoded.as_slice(), &original[..]);
    }

    #[test]
    fn decompression_rejects_output_over_the_configured_limit() {
        let input = b"12345";
        let mut output = Vec::new();

        let error = copy_decompressed_with_limit(&input[..], &mut output, 4, "4 byte").unwrap_err();
        assert!(error.contains("4 byte safety limit"));
    }

    #[test]
    fn decompression_accepts_output_exactly_at_the_limit() {
        let input = b"1234";
        let mut output = Vec::new();

        copy_decompressed_with_limit(&input[..], &mut output, 4, "4 byte").unwrap();
        assert_eq!(output.as_slice(), &input[..]);
    }

    #[test]
    fn empty_decompression_stream_is_valid_and_empty() {
        let mut output = Vec::new();
        copy_decompressed_with_limit(&[][..], &mut output, 0, "0 byte").unwrap();
        assert!(output.is_empty());
    }

    #[test]
    fn decompressor_rejects_uncompressed_input() {
        let mut output = Vec::new();
        let error = decompress_replay(
            &b"PBDEMS2\0"[..],
            ReplayCompression::Uncompressed,
            &mut output,
        ).unwrap_err();
        assert!(error.contains("not compressed"));
        assert!(output.is_empty());
    }

    #[test]
    fn decompressor_rejects_malformed_compressed_streams() {
        let mut output = Vec::new();
        assert!(decompress_replay(
            &b"not a zstandard stream"[..],
            ReplayCompression::Zstandard,
            &mut output,
        ).is_err());
        assert!(decompress_replay(
            &b"not a bzip2 stream"[..],
            ReplayCompression::Bzip2,
            &mut output,
        ).is_err());
    }

    #[test]
    fn player_sample_interval_targets_thirty_samples_per_second() {
        assert_eq!(sample_interval_ticks(1.0 / 64.0), 2);
        assert_eq!(sample_interval_ticks(1.0 / 30.0), 1);
        assert_eq!(sample_interval_ticks(1.0 / 60.0), 2);
        assert_eq!(sample_interval_ticks(1.0 / 128.0), 4);
        assert_eq!(sample_interval_ticks(2.0), 1);
        assert_eq!(sample_interval_ticks(0.0), 2);
        assert_eq!(sample_interval_ticks(-0.1), 2);
        assert_eq!(sample_interval_ticks(f64::NAN), 2);
        assert_eq!(sample_interval_ticks(f64::INFINITY), 2);
    }

    #[test]
    fn relevant_class_filter_includes_core_map_entities_without_matching_everything() {
        for class_name in [
            "CCitadelPlayerPawn",
            "C_NPC_Trooper",
            "C_Citadel_Neutral_Camp",
            "CCitadelGameRules",
            "CCitadelBreakableProp",
            "CCitadelHealingPickup",
        ] {
            assert!(is_relevant_class(class_name), "expected {class_name} to be included");
        }

        for class_name in ["CWorld", "CEnvLight", "CStaticProp"] {
            assert!(!is_relevant_class(class_name), "expected {class_name} to be excluded");
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            inspect_replay,
            open_external_url,
            prepare_deadlock_hero_model,
            prepare_deadlock_world_index,
            remember_deadlock_world_bounds,
            prepare_deadlock_world_model,
            prepare_deadlock_world_models,
            prepare_deadlock_spectator_actor
        ])
        .run(tauri::generate_context!())
        .expect("error while running Afterlock");
}
