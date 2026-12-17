use boon::Parser;
use serde::Serialize;
use std::collections::BTreeMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::time::Instant;
use tauri::Emitter;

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
struct ReplayPreflightReport {
    file_name: String,
    map_name: String,
    build_number: String,
    duration_seconds: String,
    snapshots_scanned: u64,
    game_event_count: usize,
    entity_classes: Vec<ClassCountRow>,
    event_kinds: Vec<CountRow>,
    parse_duration_ms: u64,
    notes: String,
}

#[derive(Debug, Serialize, Clone, Copy)]
struct ReplayProgress {
    snapshots_scanned: u64,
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
            "This replay is Zstandard-compressed. Its content signature was detected correctly,              but decompression is not wired into this first parser proof of concept yet.              Use an uncompressed .dem file for this initial test."
                .to_string(),
        );
    }

    if bytes_read >= 3 && &magic[..3] == b"BZh" {
        return Err(
            "This file has a BZip2 signature, not a raw .dem header or the expected Zstandard              signature. The replay's compression format needs to be checked before parsing."
                .to_string(),
        );
    }

    let mut parser = Parser::from_file(replay_path)
        .map_err(|error| format!("Boon could not open this replay: {error}"))?;

    parser
        .verify()
        .map_err(|error| format!("This does not look like a valid Deadlock demo: {error}"))?;

    // Copy metadata to owned strings before scanning. This keeps the report independent
    // of the parser's internal borrows if a Boon scan method needs mutable access.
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

    // Keep the output deliberately aggregate-only. No Steam IDs, player names, or raw
    // position/health values are returned to the frontend by this Stage 0 inventory pass.
    let mut event_counts = BTreeMap::<String, usize>::new();
    let events = parser
        .events(None)
        .map_err(|error| format!("Could not decode replay events: {error}"))?;
    for event in &events {
        *event_counts.entry(event.name.to_string()).or_default() += 1;
    }

    let mut class_peaks = BTreeMap::<String, usize>::new();
    let mut snapshots_scanned = 0_u64;

    parser
        .run_to_end(|context| {
            snapshots_scanned += 1;
            let mut current_counts = BTreeMap::<String, usize>::new();

            for (_, entity) in context.entities().iter() {
                *current_counts
                    .entry(entity.class_name.to_string())
                    .or_default() += 1;
            }

            for (class_name, current_count) in current_counts {
                let peak = class_peaks.entry(class_name).or_default();
                *peak = (*peak).max(current_count);
            }

            if snapshots_scanned % 900 == 0 {
                let _ = app.emit(
                    "replay-progress",
                    ReplayProgress {
                        snapshots_scanned,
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

    let parse_duration_ms = started.elapsed().as_millis().min(u64::MAX as u128) as u64;

    Ok(ReplayPreflightReport {
        file_name,
        map_name,
        build_number,
        duration_seconds,
        snapshots_scanned,
        game_event_count: events.len(),
        entity_classes,
        event_kinds,
        parse_duration_ms,
        notes: "This is a raw parser inventory, not gameplay-field validation. Entity classes and                 event names must be mapped and checked against a real in-game replay before any                 map layer is marked supported. No canonical gameplay data records have been added."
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
