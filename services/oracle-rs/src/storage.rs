use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tracing::{info, warn};
use uuid::Uuid;

use crate::fraud::FlaggedClaimItem;
use crate::state::{AuditLogEntry, SandboxPayoutRecord};

/// Atomic single-line journal record combining every durable state transition with its audit entry.
///
/// Live writes always attach `audit: Some(...)` so each transition and its audit log commit
/// atomically in one newline-terminated JSON record. Records migrated from legacy pre-journal
/// `payouts.jsonl` and `ops.jsonl` files carry `audit: None` while historical `audit.jsonl`
/// records migrate as `AuditOnly`, avoiding synthetic duplicate audit entries.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum JournalRecord {
    AuditOnly {
        audit: AuditLogEntry,
    },
    ZonePause {
        zone_id: String,
        paused: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        audit: Option<AuditLogEntry>,
    },
    FraudResolution {
        claim_id: String,
        status: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        audit: Option<AuditLogEntry>,
    },
    SandboxPayout {
        record: SandboxPayoutRecord,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        audit: Option<AuditLogEntry>,
    },
}

impl JournalRecord {
    fn audit(&self) -> Option<&AuditLogEntry> {
        match self {
            Self::AuditOnly { audit } => Some(audit),
            Self::ZonePause { audit, .. }
            | Self::FraudResolution { audit, .. }
            | Self::SandboxPayout { audit, .. } => audit.as_ref(),
        }
    }
}

/// Legacy operation record format from pre-journal `ops.jsonl`.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum LegacyPersistedOp {
    ZonePause { zone_id: String, paused: bool },
    FraudResolution { claim_id: String, status: String },
}

pub struct LoadedLedgerState {
    pub sandbox_payouts: HashMap<String, SandboxPayoutRecord>,
    pub paused_zones: HashSet<String>,
    pub fraud_resolutions: HashMap<String, String>,
}

struct JournalWriteState {
    /// Exact byte length of `journal.jsonl` after the last verified `\n`-terminated record.
    clean_len: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TailRepair {
    None,
    AppendNewline,
    TruncateTo(u64),
}

struct JournalScanResult {
    records: Vec<JournalRecord>,
    /// Verified byte length after the last valid line (before applying `AppendNewline`).
    clean_len: u64,
    repair: TailRepair,
}

/// Pure-Rust crash-safe append-only JSONL journal with `sync_all()` before acknowledgment.
///
/// Each live state transition (payout, corridor pause, fraud decision) and its `AuditLogEntry`
/// are written atomically in a single newline-terminated record. On startup the full journal is
/// validated, legacy three-file ledgers (`payouts.jsonl`, `ops.jsonl`, `audit.jsonl`) are
/// migrated atomically to `journal.jsonl`, write+fsync permissions on `STATE_DIR` are probed,
/// and any missing trailing newline or incomplete terminal write is repaired. Subsequent appends
/// verify the clean byte boundary in O(1) without replaying historical records.
pub struct DurableLedger {
    journal_path: Option<PathBuf>,
    write_guard: Mutex<JournalWriteState>,
    /// Populated ONLY in non-persistent memory mode (`journal_path == None`) so persistent
    /// deployments never grow RAM with historical audit logs.
    memory_audit: Option<Mutex<Vec<AuditLogEntry>>>,
}

impl DurableLedger {
    pub fn open(dir: Option<PathBuf>) -> Result<(Self, LoadedLedgerState), String> {
        let journal_path = match dir {
            Some(path) => {
                fs::create_dir_all(&path).map_err(|e| {
                    format!("failed to create state directory {}: {e}", path.display())
                })?;
                verify_dir_writable(&path)?;
                let journal = path.join("journal.jsonl");
                migrate_legacy_ledger_files(&path, &journal)?;
                Some(journal)
            }
            None => None,
        };

        let (loaded, clean_len) = match journal_path.as_deref() {
            Some(path) => load_and_repair_journal(path)?,
            None => (
                LoadedLedgerState {
                    sandbox_payouts: HashMap::new(),
                    paused_zones: HashSet::new(),
                    fraud_resolutions: HashMap::new(),
                },
                0,
            ),
        };

        let memory_audit = if journal_path.is_none() {
            Some(Mutex::new(Vec::new()))
        } else {
            None
        };

        Ok((
            Self {
                journal_path,
                write_guard: Mutex::new(JournalWriteState { clean_len }),
                memory_audit,
            },
            loaded,
        ))
    }

    pub fn is_persistent(&self) -> bool {
        self.journal_path.is_some()
    }

    pub fn commit_audit(&self, audit: AuditLogEntry) -> Result<(), String> {
        self.append_record(&JournalRecord::AuditOnly { audit })
    }

    pub fn commit_zone_pause(
        &self,
        zone_id: String,
        paused: bool,
        audit: AuditLogEntry,
    ) -> Result<(), String> {
        self.append_record(&JournalRecord::ZonePause {
            zone_id,
            paused,
            audit: Some(audit),
        })
    }

    pub fn commit_fraud_resolution(
        &self,
        claim_id: String,
        status: String,
        audit: AuditLogEntry,
    ) -> Result<(), String> {
        self.append_record(&JournalRecord::FraudResolution {
            claim_id,
            status,
            audit: Some(audit),
        })
    }

    pub fn commit_payout(
        &self,
        record: SandboxPayoutRecord,
        audit: AuditLogEntry,
    ) -> Result<(), String> {
        self.append_record(&JournalRecord::SandboxPayout {
            record,
            audit: Some(audit),
        })
    }

    fn append_record(&self, record: &JournalRecord) -> Result<(), String> {
        if let Some(ref path) = self.journal_path {
            let mut state = self
                .write_guard
                .lock()
                .map_err(|_| "ledger write lock poisoned".to_string())?;
            ensure_clean_append_boundary(path, &mut state.clean_len)?;
            let written = append_json_line(path, record)?;
            state.clean_len = state
                .clean_len
                .checked_add(written)
                .ok_or_else(|| "journal byte offset overflow".to_string())?;
        } else if let Some(ref mem) = self.memory_audit
            && let Some(audit) = record.audit()
        {
            let mut guard = mem
                .lock()
                .map_err(|_| "ledger audit memory lock poisoned".to_string())?;
            guard.push(audit.clone());
        }
        Ok(())
    }

    /// Returns audit entries newest-first without ever evicting older records.
    pub fn read_audit_entries(
        &self,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<AuditLogEntry>, String> {
        let entries = if let Some(ref path) = self.journal_path {
            let _guard = self
                .write_guard
                .lock()
                .map_err(|_| "ledger write lock poisoned".to_string())?;
            let scan = read_journal_records(path)?;
            scan.records
                .into_iter()
                .filter_map(|r| r.audit().cloned())
                .collect()
        } else if let Some(ref mem) = self.memory_audit {
            mem.lock()
                .map_err(|_| "ledger audit memory lock poisoned".to_string())?
                .clone()
        } else {
            Vec::new()
        };

        Ok(entries.into_iter().rev().skip(offset).take(limit).collect())
    }
}

pub fn apply_fraud_resolutions(
    queue: &mut [FlaggedClaimItem],
    resolutions: &HashMap<String, String>,
) {
    for item in queue.iter_mut() {
        if let Some(status) = resolutions.get(&item.id) {
            item.status = status.clone();
        }
    }
}

/// Verifies at startup that `dir` is writable and fsyncable by the current runtime user,
/// failing closed on misconfigured mounted disk permissions instead of failing later requests.
fn verify_dir_writable(dir: &Path) -> Result<(), String> {
    let probe = dir.join(format!(".ledger-write-probe-{}", Uuid::new_v4()));
    let write_res = (|| -> Result<(), String> {
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&probe)
            .map_err(|e| format!("failed to create write probe {}: {e}", probe.display()))?;
        file.write_all(b"ok")
            .map_err(|e| format!("failed to write probe {}: {e}", probe.display()))?;
        file.sync_all()
            .map_err(|e| format!("failed to fsync probe {}: {e}", probe.display()))?;
        Ok(())
    })();

    let remove_res = if probe.exists() {
        fs::remove_file(&probe)
            .map_err(|e| format!("failed to remove write probe {}: {e}", probe.display()))
    } else {
        Ok(())
    };

    write_res.and(remove_res).map_err(|e| {
        format!(
            "state directory {} is not writable by the runtime user (check mounted disk ownership/permissions): {e}",
            dir.display()
        )
    })
}

/// Atomically migrates legacy three-file ledgers (`payouts.jsonl`, `ops.jsonl`, `audit.jsonl`)
/// into `journal.jsonl`, renaming migrated legacy files to `*.jsonl.migrated`.
///
/// Fails closed if `journal.jsonl` already exists alongside unmigrated legacy files so an
/// operator must inspect and reconcile mixed state instead of silently losing records.
fn migrate_legacy_ledger_files(dir: &Path, journal_path: &Path) -> Result<(), String> {
    let payouts_path = dir.join("payouts.jsonl");
    let ops_path = dir.join("ops.jsonl");
    let audit_path = dir.join("audit.jsonl");

    let legacy_paths: Vec<&Path> = [
        payouts_path.as_path(),
        ops_path.as_path(),
        audit_path.as_path(),
    ]
    .into_iter()
    .filter(|p| p.exists())
    .collect();

    if legacy_paths.is_empty() {
        return Ok(());
    }

    if journal_path.exists() {
        let names = legacy_paths
            .iter()
            .filter_map(|p| p.file_name().and_then(|n| n.to_str()))
            .collect::<Vec<_>>()
            .join(", ");
        return Err(format!(
            "state directory {} contains both journal.jsonl and unmigrated legacy ledger files ({names}); verify journal.jsonl completeness and move legacy files aside before restarting",
            dir.display()
        ));
    }

    let payouts = read_legacy_jsonl::<SandboxPayoutRecord>(&payouts_path)?;
    let ops = read_legacy_jsonl::<LegacyPersistedOp>(&ops_path)?;
    let audits = read_legacy_jsonl::<AuditLogEntry>(&audit_path)?;

    let mut migrated = Vec::with_capacity(payouts.len() + ops.len() + audits.len());
    for record in payouts {
        migrated.push(JournalRecord::SandboxPayout {
            record,
            audit: None,
        });
    }
    for op in ops {
        match op {
            LegacyPersistedOp::ZonePause { zone_id, paused } => {
                migrated.push(JournalRecord::ZonePause {
                    zone_id,
                    paused,
                    audit: None,
                });
            }
            LegacyPersistedOp::FraudResolution { claim_id, status } => {
                migrated.push(JournalRecord::FraudResolution {
                    claim_id,
                    status,
                    audit: None,
                });
            }
        }
    }
    for audit in audits {
        migrated.push(JournalRecord::AuditOnly { audit });
    }

    let tmp_path = dir.join("journal.jsonl.migrating.tmp");
    {
        let mut tmp_file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&tmp_path)
            .map_err(|e| format!("failed to open migration temp {}: {e}", tmp_path.display()))?;
        for rec in &migrated {
            let mut line = serde_json::to_string(rec)
                .map_err(|e| format!("failed to serialize migrated record: {e}"))?;
            line.push('\n');
            tmp_file.write_all(line.as_bytes()).map_err(|e| {
                format!("failed to write migration temp {}: {e}", tmp_path.display())
            })?;
        }
        tmp_file
            .sync_all()
            .map_err(|e| format!("failed to fsync migration temp {}: {e}", tmp_path.display()))?;
    }

    fs::rename(&tmp_path, journal_path).map_err(|e| {
        format!(
            "failed to atomically move {} to {}: {e}",
            tmp_path.display(),
            journal_path.display()
        )
    })?;

    for old_path in legacy_paths {
        let file_name = old_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("legacy.jsonl");
        let mut archived = dir.join(format!("{file_name}.migrated"));
        if archived.exists() {
            archived = dir.join(format!("{file_name}.migrated-{}", Uuid::new_v4()));
        }
        fs::rename(old_path, &archived).map_err(|e| {
            format!(
                "journal.jsonl created, but failed to archive legacy file {} to {}: {e}",
                old_path.display(),
                archived.display()
            )
        })?;
    }

    info!(
        dir = %dir.display(),
        migrated_records = migrated.len(),
        "Migrated legacy three-file ledger into atomic journal.jsonl"
    );
    Ok(())
}

fn read_legacy_jsonl<T: for<'de> Deserialize<'de>>(path: &Path) -> Result<Vec<T>, String> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let file = File::open(path).map_err(|e| format!("failed to open {}: {e}", path.display()))?;
    let mut raw = Vec::new();
    BufReader::new(file)
        .read_to_end(&mut raw)
        .map_err(|e| format!("failed to read {}: {e}", path.display()))?;

    let mut records = Vec::new();
    let mut offset = 0_usize;
    let mut line_no = 0_usize;

    while offset < raw.len() {
        line_no += 1;
        let start = offset;
        let (line_bytes, next_offset) = match raw[start..].iter().position(|&b| b == b'\n') {
            Some(rel) => (&raw[start..start + rel], start + rel + 1),
            None => (&raw[start..], raw.len()),
        };

        let line_str = std::str::from_utf8(line_bytes)
            .map_err(|e| {
                format!(
                    "corrupted UTF-8 in legacy ledger {}:{line_no}: {e}",
                    path.display()
                )
            })?
            .trim();

        if !line_str.is_empty() {
            let rec = serde_json::from_str::<T>(line_str).map_err(|e| {
                format!(
                    "corrupted record in legacy ledger {}:{line_no}: {e}",
                    path.display()
                )
            })?;
            records.push(rec);
        }

        offset = next_offset;
    }

    Ok(records)
}

fn load_and_repair_journal(path: &Path) -> Result<(LoadedLedgerState, u64), String> {
    let scan = read_journal_records(path)?;
    let final_clean_len = apply_tail_repair(path, scan.clean_len, scan.repair)?;

    let mut sandbox_payouts = HashMap::new();
    let mut paused_zones = HashSet::new();
    let mut fraud_resolutions = HashMap::new();

    for record in scan.records {
        match record {
            JournalRecord::AuditOnly { .. } => {}
            JournalRecord::ZonePause {
                zone_id, paused, ..
            } => {
                if paused {
                    paused_zones.insert(zone_id);
                } else {
                    paused_zones.remove(&zone_id);
                }
            }
            JournalRecord::FraudResolution {
                claim_id, status, ..
            } => {
                fraud_resolutions.insert(claim_id, status);
            }
            JournalRecord::SandboxPayout { record, .. } => {
                sandbox_payouts.insert(record.idempotency_key.clone(), record);
            }
        }
    }

    Ok((
        LoadedLedgerState {
            sandbox_payouts,
            paused_zones,
            fraud_resolutions,
        },
        final_clean_len,
    ))
}

/// Checks the journal append boundary in O(1) via tracked `clean_len`.
///
/// - Fast path (`actual_len == clean_len`): returns immediately with zero file reads.
/// - Partial same-process tail (`actual_len > clean_len`): reads ONLY `clean_len..actual_len`,
///   repairs any missing trailing newline or truncates an incomplete fragment, and fsyncs.
/// - Unexpected external truncation (`actual_len < clean_len`): fails closed.
fn ensure_clean_append_boundary(path: &Path, clean_len: &mut u64) -> Result<(), String> {
    if !path.exists() {
        if *clean_len == 0 {
            return Ok(());
        }
        return Err(format!(
            "journal {} disappeared unexpectedly (expected {} bytes)",
            path.display(),
            *clean_len
        ));
    }

    let actual_len = fs::metadata(path)
        .map_err(|e| format!("failed to stat {}: {e}", path.display()))?
        .len();

    if actual_len == *clean_len {
        return Ok(());
    }

    if actual_len < *clean_len {
        return Err(format!(
            "journal {} truncated externally from {} to {} bytes",
            path.display(),
            *clean_len,
            actual_len
        ));
    }

    let mut file =
        File::open(path).map_err(|e| format!("failed to open {}: {e}", path.display()))?;
    file.seek(SeekFrom::Start(*clean_len))
        .map_err(|e| format!("failed to seek {} to {}: {e}", path.display(), *clean_len))?;
    let mut tail = Vec::with_capacity((actual_len - *clean_len) as usize);
    file.read_to_end(&mut tail)
        .map_err(|e| format!("failed to read tail of {}: {e}", path.display()))?;
    drop(file);

    let scan = scan_journal_bytes(path, &tail, *clean_len)?;
    let repaired_len = apply_tail_repair(path, scan.clean_len, scan.repair)?;
    if matches!(scan.repair, TailRepair::None) {
        // Complete newline-terminated bytes existed past clean_len; ensure synced on disk.
        let sync_file = OpenOptions::new()
            .write(true)
            .open(path)
            .map_err(|e| format!("failed to open {} for fsync: {e}", path.display()))?;
        sync_file
            .sync_all()
            .map_err(|e| format!("failed to fsync {}: {e}", path.display()))?;
    }
    *clean_len = repaired_len;
    Ok(())
}

fn apply_tail_repair(path: &Path, clean_len: u64, repair: TailRepair) -> Result<u64, String> {
    match repair {
        TailRepair::None => Ok(clean_len),
        TailRepair::TruncateTo(target_len) => {
            truncate_and_sync(path, target_len)?;
            Ok(target_len)
        }
        TailRepair::AppendNewline => {
            append_newline_and_sync(path)?;
            clean_len
                .checked_add(1)
                .ok_or_else(|| "journal byte offset overflow".to_string())
        }
    }
}

fn append_newline_and_sync(path: &Path) -> Result<(), String> {
    let mut file = OpenOptions::new().append(true).open(path).map_err(|e| {
        format!(
            "failed to open {} for newline boundary repair: {e}",
            path.display()
        )
    })?;
    file.write_all(b"\n").map_err(|e| {
        format!(
            "failed to write newline delimiter in {}: {e}",
            path.display()
        )
    })?;
    file.sync_all().map_err(|e| {
        format!(
            "failed to fsync newline delimiter in {}: {e}",
            path.display()
        )
    })?;
    warn!(
        path = %path.display(),
        "Appended missing trailing newline to complete terminal journal record"
    );
    Ok(())
}

fn truncate_and_sync(path: &Path, clean_len: u64) -> Result<(), String> {
    let file = OpenOptions::new()
        .write(true)
        .open(path)
        .map_err(|e| format!("failed to open {} for tail repair: {e}", path.display()))?;
    file.set_len(clean_len).map_err(|e| {
        format!(
            "failed to truncate incomplete tail in {}: {e}",
            path.display()
        )
    })?;
    file.sync_all()
        .map_err(|e| format!("failed to fsync repaired journal {}: {e}", path.display()))?;
    warn!(
        path = %path.display(),
        truncated_to = clean_len,
        "Truncated incomplete terminal journal record to restore clean append boundary"
    );
    Ok(())
}

/// Parses all complete records from `path`.
///
/// - Rejects any malformed interior line or newline-terminated line with an error containing
///   file path and 1-based line number.
/// - Tolerates an incomplete terminal record lacking a trailing newline (`TailRepair::TruncateTo`)
///   and normalizes a complete terminal JSON record missing its trailing newline
///   (`TailRepair::AppendNewline`) so the next append can never concatenate two JSON objects.
fn read_journal_records(path: &Path) -> Result<JournalScanResult, String> {
    if !path.exists() {
        return Ok(JournalScanResult {
            records: Vec::new(),
            clean_len: 0,
            repair: TailRepair::None,
        });
    }

    let file = File::open(path).map_err(|e| format!("failed to open {}: {e}", path.display()))?;
    let mut raw = Vec::new();
    BufReader::new(file)
        .read_to_end(&mut raw)
        .map_err(|e| format!("failed to read {}: {e}", path.display()))?;

    scan_journal_bytes(path, &raw, 0)
}

fn scan_journal_bytes(
    path: &Path,
    raw: &[u8],
    base_offset: u64,
) -> Result<JournalScanResult, String> {
    let mut records = Vec::new();
    let mut offset = 0_usize;
    let mut line_no = 0_usize;
    let mut clean_len = base_offset;
    let mut repair = TailRepair::None;

    while offset < raw.len() {
        line_no += 1;
        let start = offset;
        let abs_start = base_offset + start as u64;
        let newline_pos = raw[start..].iter().position(|&b| b == b'\n');
        let (line_bytes, next_offset, has_newline) = match newline_pos {
            Some(rel) => (&raw[start..start + rel], start + rel + 1, true),
            None => (&raw[start..], raw.len(), false),
        };

        let line_str = match std::str::from_utf8(line_bytes) {
            Ok(s) => s.trim(),
            Err(err) => {
                if !has_newline {
                    repair = TailRepair::TruncateTo(abs_start);
                    clean_len = abs_start;
                    break;
                }
                return Err(format!(
                    "corrupted UTF-8 journal record at {}:{line_no}: {err}",
                    path.display()
                ));
            }
        };

        if line_str.is_empty() {
            if !has_newline {
                repair = TailRepair::TruncateTo(abs_start);
                clean_len = abs_start;
                break;
            }
            offset = next_offset;
            clean_len = base_offset + offset as u64;
            continue;
        }

        match serde_json::from_str::<JournalRecord>(line_str) {
            Ok(rec) => {
                records.push(rec);
                offset = next_offset;
                clean_len = base_offset + offset as u64;
                if !has_newline {
                    // Valid complete JSON lacking a trailing '\n': repair by persisting '\n'
                    // before allowing any subsequent append so records never concatenate.
                    repair = TailRepair::AppendNewline;
                }
            }
            Err(err) => {
                if !has_newline {
                    // Incomplete terminal write (no trailing newline): safe to truncate back to `abs_start`.
                    repair = TailRepair::TruncateTo(abs_start);
                    clean_len = abs_start;
                    break;
                }
                return Err(format!(
                    "corrupted journal record at {}:{line_no}: {err}",
                    path.display()
                ));
            }
        }
    }

    Ok(JournalScanResult {
        records,
        clean_len,
        repair,
    })
}

fn append_json_line<T: Serialize>(path: &Path, value: &T) -> Result<u64, String> {
    let mut line =
        serde_json::to_string(value).map_err(|e| format!("failed to serialize record: {e}"))?;
    line.push('\n');
    let bytes = line.as_bytes();

    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|e| format!("failed to open {}: {e}", path.display()))?;

    file.write_all(bytes)
        .map_err(|e| format!("failed to write {}: {e}", path.display()))?;
    file.sync_all()
        .map_err(|e| format!("failed to fsync {}: {e}", path.display()))?;
    Ok(bytes.len() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn truncates_incomplete_terminal_record_and_rejects_interior_corruption() {
        let dir = std::env::temp_dir().join(format!("rs-journal-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("mkdir");
        let journal = dir.join("journal.jsonl");

        let (ledger, _) = DurableLedger::open(Some(dir.clone())).expect("open");
        ledger
            .commit_zone_pause(
                "CH-RED-01".to_string(),
                true,
                AuditLogEntry::new(
                    "ZONE_PAUSED",
                    "user_1",
                    Some("CH-RED-01".to_string()),
                    "pause",
                ),
            )
            .expect("commit first");

        // Simulate crash mid-write leaving incomplete trailing fragment without '\n'
        {
            let mut f = OpenOptions::new()
                .append(true)
                .open(&journal)
                .expect("open");
            f.write_all(br#"{"kind":"zone_pause","zone_id":"CH-RED-02""#)
                .expect("write partial");
            f.sync_all().expect("sync");
        }

        // Next append in same process repairs tail in O(1) first so new record remains valid
        ledger
            .commit_zone_pause(
                "CH-ORG-01".to_string(),
                true,
                AuditLogEntry::new(
                    "ZONE_PAUSED",
                    "user_1",
                    Some("CH-ORG-01".to_string()),
                    "pause 2",
                ),
            )
            .expect("commit after partial tail repair");

        let (_, loaded) = DurableLedger::open(Some(dir.clone())).expect("reopen clean");
        assert!(loaded.paused_zones.contains("CH-RED-01"));
        assert!(loaded.paused_zones.contains("CH-ORG-01"));
        assert!(!loaded.paused_zones.contains("CH-RED-02"));

        // Corrupt completed newline-terminated interior record must fail closed with path + line
        {
            let mut f = OpenOptions::new()
                .append(true)
                .open(&journal)
                .expect("open");
            f.write_all(b"{\"corrupted_completed_line\": true}\n")
                .expect("write corrupt line");
            f.sync_all().expect("sync");
        }
        let err = DurableLedger::open(Some(dir.clone()))
            .err()
            .expect("corrupted completed record must fail");
        assert!(err.contains("journal.jsonl:3"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn repairs_missing_trailing_newline_on_startup_and_before_append() {
        let dir = std::env::temp_dir().join(format!("rs-journal-nl-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("mkdir");
        let journal = dir.join("journal.jsonl");

        // Write a valid JSON record WITHOUT trailing '\n'
        let rec1 = JournalRecord::ZonePause {
            zone_id: "CH-RED-01".to_string(),
            paused: true,
            audit: Some(AuditLogEntry::new(
                "ZONE_PAUSED",
                "user_1",
                Some("CH-RED-01".to_string()),
                "torn right before newline",
            )),
        };
        fs::write(&journal, serde_json::to_string(&rec1).expect("serialize")).expect("write");

        // Startup must repair the missing newline while preserving rec1
        let (ledger, loaded1) = DurableLedger::open(Some(dir.clone())).expect("open repairs nl");
        assert!(loaded1.paused_zones.contains("CH-RED-01"));
        assert!(
            fs::read(&journal).expect("read").ends_with(b"\n"),
            "startup must persist trailing newline on disk"
        );

        // Next append must not concatenate with rec1
        ledger
            .commit_zone_pause(
                "CH-ORG-01".to_string(),
                true,
                AuditLogEntry::new(
                    "ZONE_PAUSED",
                    "user_1",
                    Some("CH-ORG-01".to_string()),
                    "second record",
                ),
            )
            .expect("commit second");

        // Simulate same-process complete JSON write lacking trailing '\n'
        let rec3 = JournalRecord::ZonePause {
            zone_id: "CH-GRN-01".to_string(),
            paused: true,
            audit: Some(AuditLogEntry::new(
                "ZONE_PAUSED",
                "user_1",
                Some("CH-GRN-01".to_string()),
                "third without newline",
            )),
        };
        {
            let mut f = OpenOptions::new()
                .append(true)
                .open(&journal)
                .expect("open");
            f.write_all(serde_json::to_string(&rec3).expect("ser").as_bytes())
                .expect("write");
            f.sync_all().expect("sync");
        }

        // Next append repairs rec3's missing newline in O(1) and writes rec4 cleanly
        ledger
            .commit_zone_pause(
                "CH-RED-02".to_string(),
                true,
                AuditLogEntry::new(
                    "ZONE_PAUSED",
                    "user_1",
                    Some("CH-RED-02".to_string()),
                    "fourth record",
                ),
            )
            .expect("commit fourth after nl repair");

        let (reopened, loaded_final) = DurableLedger::open(Some(dir.clone())).expect("reopen all");
        assert!(loaded_final.paused_zones.contains("CH-RED-01"));
        assert!(loaded_final.paused_zones.contains("CH-ORG-01"));
        assert!(loaded_final.paused_zones.contains("CH-GRN-01"));
        assert!(loaded_final.paused_zones.contains("CH-RED-02"));
        assert_eq!(reopened.read_audit_entries(10, 0).expect("audit").len(), 4);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn migrates_legacy_three_file_ledger_and_rejects_mixed_state() {
        use crate::triggers::TriggerType;
        use chrono::Utc;

        let dir = std::env::temp_dir().join(format!("rs-journal-mig-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("mkdir");

        let payout = SandboxPayoutRecord {
            id: "SBX-PAY-LEGACY1".to_string(),
            idempotency_key: "pay-legacy-1".to_string(),
            zone_id: "CH-RED-01".to_string(),
            worker_token: "wkr_swi_deadbeef".to_string(),
            amount_inr: 800,
            trigger_type: TriggerType::Rainfall,
            status: "SANDBOX_DISBURSED".to_string(),
            sandbox_only: true,
            created_at: Utc::now(),
        };
        fs::write(
            dir.join("payouts.jsonl"),
            format!("{}\n", serde_json::to_string(&payout).expect("ser")),
        )
        .expect("write payouts");

        fs::write(
            dir.join("ops.jsonl"),
            concat!(
                "{\"op\":\"zone_pause\",\"zone_id\":\"CH-RED-01\",\"paused\":true}\n",
                "{\"op\":\"zone_pause\",\"zone_id\":\"CH-ORG-01\",\"paused\":true}\n",
                "{\"op\":\"zone_pause\",\"zone_id\":\"CH-ORG-01\",\"paused\":false}\n",
                "{\"op\":\"fraud_resolution\",\"claim_id\":\"CLM-101\",\"status\":\"APPROVED\"}\n"
            ),
        )
        .expect("write ops");

        let audit1 = AuditLogEntry::new(
            "ZONE_PAUSED",
            "admin_1",
            Some("CH-RED-01".to_string()),
            "legacy pause",
        );
        let audit2 = AuditLogEntry::new(
            "SANDBOX_PAYOUT",
            "admin_1",
            Some("CH-RED-01".to_string()),
            "legacy payout",
        );
        fs::write(
            dir.join("audit.jsonl"),
            format!(
                "{}\n{}\n",
                serde_json::to_string(&audit1).expect("ser1"),
                serde_json::to_string(&audit2).expect("ser2"),
            ),
        )
        .expect("write audit");

        let (ledger, loaded) = DurableLedger::open(Some(dir.clone())).expect("migrate open");
        assert!(dir.join("journal.jsonl").exists());
        assert!(!dir.join("payouts.jsonl").exists());
        assert!(!dir.join("ops.jsonl").exists());
        assert!(!dir.join("audit.jsonl").exists());
        assert!(dir.join("payouts.jsonl.migrated").exists());
        assert!(dir.join("ops.jsonl.migrated").exists());
        assert!(dir.join("audit.jsonl.migrated").exists());

        assert_eq!(loaded.sandbox_payouts.len(), 1);
        assert_eq!(
            loaded
                .sandbox_payouts
                .get("pay-legacy-1")
                .map(|r| r.id.as_str()),
            Some("SBX-PAY-LEGACY1")
        );
        assert!(loaded.paused_zones.contains("CH-RED-01"));
        assert!(!loaded.paused_zones.contains("CH-ORG-01"));
        assert_eq!(
            loaded.fraud_resolutions.get("CLM-101").map(String::as_str),
            Some("APPROVED")
        );
        // Must preserve ONLY the 2 real historical audit entries with zero synthetic duplicates
        let audits = ledger.read_audit_entries(10, 0).expect("audit");
        assert_eq!(audits.len(), 2);
        assert_eq!(audits[0].action, "SANDBOX_PAYOUT");
        assert_eq!(audits[1].action, "ZONE_PAUSED");

        // Subsequent restart works cleanly
        let (_, reloaded) = DurableLedger::open(Some(dir.clone())).expect("reopen migrated");
        assert!(reloaded.paused_zones.contains("CH-RED-01"));
        assert_eq!(reloaded.sandbox_payouts.len(), 1);

        // Mixed state (journal.jsonl + stray unmigrated ops.jsonl) must fail closed
        fs::write(
            dir.join("ops.jsonl"),
            "{\"op\":\"zone_pause\",\"zone_id\":\"CH-RED-02\",\"paused\":true}\n",
        )
        .expect("write stray ops");
        let err = DurableLedger::open(Some(dir.clone()))
            .err()
            .expect("mixed legacy + journal state must fail closed");
        assert!(err.contains("unmigrated legacy ledger files"));

        let _ = fs::remove_dir_all(&dir);
    }
}
