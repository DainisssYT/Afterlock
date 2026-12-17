use boon::{FieldValue, Parser};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::time::Instant;
use tauri::Emitter;

const FIELD_SAMPLE_INTERVAL: u64 = 256;

#[derive(Debug, Serialize)]
struct CountRow {
    name: String,
    count: usize,
}

#[derive(Debug, Serialize)]
struct ClassCountRow {
    name: String,
    peak_instances: usize,
}

#[derive(Debug, Serialize)]
struct EntityFieldRow {
    class_name: String,
    field_path: String,
    value_kind: String,
    distinct_entities: usize,
}

#[derive(Debug, Serialize)]
struct EventFieldRow {
    event_name: String,
    field_names: Vec<String>,
}

#[derive(Debug, Default)]
struct FieldStats {
    // Internal only: never returned to the frontend. Entity serials are needed so
    // slot reuse does not inflate the number of distinct observed entities.
    entity_ids: HashSet<(i32, u32)>,
}

#[derive(Debug, Serialize)]
struct ReplayPreflightReport {
    file_name: String,
    map_name: String,
    build_number: String,
    duration_seconds: String,
    snapshots_scanned: u64,
    game_event_count: usize,
    entity_classes: Vec<ClassCountRow>,
    event_kinds: Vec<CountRow>,
    entity_fields: Vec<EntityFieldRow>,
    event_fields: Vec<EventFieldRow>,
    field_sample_interval: u64,
    field_sample_count: u64,
    parse_duration_ms: u64,
    notes: String,
}

#[derive(Debug, Serialize, Clone, Copy)]
struct ReplayProgress {
    snapshots_scanned: u64,
    field_sample_count: u64,
}

#[tauri::command]
async fn inspect_replay(
    app: tauri::AppHandle,
    path: String,
) -> Result<ReplayPreflightReport, String> {
    tauri::async_runtime::spawn_blocking(move || inspect_replay_file(path, app))
        .await
        .map_err(|error| format!("Replay worker failed: {error}"))?
}

fn is_relevant_class(class_name: &str) -> bool {
    let name = class_name.to_ascii_lowercase();
    [
        "player",
        "trooper",
        "npc",
        "neutral",
        "boss",
        "crate",
        "breakable",
        "pickup",
        "item",
        "idol",
        "rejuv",
        "urn",
        "patron",
        "guardian",
        "walker",
        "statue",
        "objective",
        "soul",
        "camp",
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
) -> Result<ReplayPreflightReport, String> {
    let started = Instant::now();
    let replay_path = Path::new(&path);
    let file_name = replay_path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("replay")
        .to_string();

    // Detect compression by file signature, not by extension. Valve replays may use a
    // .bz2 suffix even when the bytes are Zstandard-compressed.
    let mut file = File::open(replay_path)
        .map_err(|error| format!("Could not open replay: {error}"))?;
    let mut magic = [0_u8; 4];
    let bytes_read = file
        .read(&mut magic)
        .map_err(|error| format!("Could not read replay header: {error}"))?;

    if bytes_read == 4 && magic == [0x28, 0xB5, 0x2F, 0xFD] {
        return Err(
            "This replay is Zstandard-compressed. Its content signature was detected correctly, \
             but decompression is not wired into this proof of concept yet. Use an uncompressed \
             .dem file for this initial test."
                .to_string(),
        );
    }

    if bytes_read >= 3 && &magic[..3] == b"BZh" {
        return Err(
            "This file has a BZip2 signature, not a raw .dem header or the expected Zstandard \
             signature. The replay's compression format needs to be checked before parsing."
                .to_string(),
        );
    }

    let parser = Parser::from_file(replay_path)
        .map_err(|error| format!("Boon could not open this replay: {error}"))?;

    parser
        .verify()
        .map_err(|error| format!("This does not look like a valid Deadlock demo: {error}"))?;

    // Copy metadata to owned strings before scanning.
    let map_name = {
        let header = parser
            .file_header()
            .map_err(|error| format!("Could not read replay metadata: {error}"))?;
        format!("{:?}", header.map_name)
    };
    let build_number = {
        let header = parser
            .file_header()
            .map_err(|error| format!("Could not read replay metadata: {error}"))?;
        format!("{:?}", header.build_num)
    };
    let duration_seconds = {
        let info = parser
            .file_info()
            .map_err(|error| format!("Could not read replay information: {error}"))?;
        format!("{:?}", info.playback_time)
    };

    // Event key names are schema metadata. Values are intentionally discarded because
    // they can contain player names, account identifiers, and other private match data.
    let mut event_counts = BTreeMap::<String, usize>::new();
    let mut event_field_names = BTreeMap::<String, BTreeSet<String>>::new();
    let events = parser
        .events(None)
        .map_err(|error| format!("Could not decode replay events: {error}"))?;
    for event in &events {
        *event_counts.entry(event.name.to_string()).or_default() += 1;
        if !event.keys.is_empty() {
            let names = event_field_names.entry(event.name.to_string()).or_default();
            for (field_name, _value) in &event.keys {
                names.insert(field_name.to_string());
            }
        }
    }
    let game_event_count = events.len();
    drop(events);

    let mut class_peaks = BTreeMap::<String, usize>::new();
    let mut entity_field_stats = BTreeMap::<(String, String, String), FieldStats>::new();
    let mut snapshots_scanned = 0_u64;
    let mut field_sample_count = 0_u64;

    parser
        .run_to_end(|context| {
            snapshots_scanned += 1;
            let mut current_counts = BTreeMap::<String, usize>::new();

            for (_, entity) in context.entities().iter() {
                // Inactive entities remain allocated while outside the PVS. They are
                // retained by the parser for later deltas, but should not be counted as
                // currently visible objects on the map.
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

            if snapshots_scanned % 900 == 0 {
                let _ = app.emit(
                    "replay-progress",
                    ReplayProgress {
                        snapshots_scanned,
                        field_sample_count,
                    },
                );
            }
        })
        .map_err(|error| format!("Could not scan replay entity snapshots: {error}"))?;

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
        .map(
            |((class_name, field_path, value_kind), stats)| EntityFieldRow {
                class_name,
                field_path,
                value_kind,
                distinct_entities: stats.entity_ids.len(),
            },
        )
        .collect();

    let event_fields = event_field_names
        .into_iter()
        .map(|(event_name, field_names)| EventFieldRow {
            event_name,
            field_names: field_names.into_iter().collect(),
        })
        .collect();

    let parse_duration_ms = started.elapsed().as_millis().min(u64::MAX as u128) as u64;

    Ok(ReplayPreflightReport {
        file_name,
        map_name,
        build_number,
        duration_seconds,
        snapshots_scanned,
        game_event_count,
        entity_classes,
        event_kinds,
        entity_fields,
        event_fields,
        field_sample_interval: FIELD_SAMPLE_INTERVAL,
        field_sample_count,
        parse_duration_ms,
        notes: "This is a privacy-safe parser inventory. It reports class names, field paths, \
                primitive types, and event key names only. It never returns entity field values, \
                player names, Steam IDs, or raw event values. A field appearing in this inventory \
                is evidence that it was decoded in this replay, not proof that its meaning is \
                understood or that it is stable across game patches."
            .to_string(),
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![inspect_replay])
        .run(tauri::generate_context!())
        .expect("error while running Afterlock");
}
