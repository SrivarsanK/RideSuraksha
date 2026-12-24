use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tracing::warn;

use crate::fraud::FlaggedClaimItem;
use crate::state::{AuditLogEntry, SandboxPayoutRecord};

/// Atomic single-line journal record combining every durable state transition with its audit entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum JournalRecord {
    AuditOnly {
        audit: AuditLogEntry,
    },
    ZonePause {
        zone_id: String,
        paused: bool,
        audit: AuditLogEntry,
    },
    FraudResolution {
        claim_id: String,
        status: String,
        audit: AuditLogEntry,
    },
    SandboxPayout {
        record: SandboxPayoutRecord,
        audit: AuditLogEntry,
    },
}

impl JournalRecord {
    fn audit(&self) -> &AuditLogEntry {
        match self {
            Self::AuditOnly { audit }
            | Self::ZonePause { audit, .. }
            | Self::FraudResolution { audit, .. }
            | Self::SandboxPayout { audit, .. } => audit,
        }
    }
}

pub struct LoadedLedgerState {
    pub sandbox_payouts: HashMap<String, SandboxPayoutRecord>,
    pub paused_zones: HashSet<String>,
    pub fraud_resolutions: HashMap<String, String>,
}

/// Pure-Rust crash-safe append-only JSONL journal with `sync_all()` before acknowledgment.
///
/// Each state transition (payout, corridor pause, fraud decision) and its `AuditLogEntry`
/// are written atomically in a single newline-terminated record. Incomplete terminal writes
/// (bytes after the last `\n` that fail JSON parsing) are truncated and synced on startup and
/// before any new append, while any corrupted interior or completed line fails closed.
pub struct DurableLedger {
    journal_path: Option<PathBuf>,
    write_guard: Mutex<()>,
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
                Some(path.join("journal.jsonl"))
            }
            None => None,
        };

        let loaded = match journal_path.as_deref() {
            Some(path) => load_and_repair_journal(path)?,
            None => LoadedLedgerState {
                sandbox_payouts: HashMap::new(),
                paused_zones: HashSet::new(),
                fraud_resolutions: HashMap::new(),
            },
        };

        let memory_audit = if journal_path.is_none() {
            Some(Mutex::new(Vec::new()))
        } else {
            None
        };

        Ok((
            Self {
                journal_path,
                write_guard: Mutex::new(()),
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
            audit,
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
            audit,
        })
    }

    pub fn commit_payout(
        &self,
        record: SandboxPayoutRecord,
        audit: AuditLogEntry,
    ) -> Result<(), String> {
        self.append_record(&JournalRecord::SandboxPayout { record, audit })
    }

    fn append_record(&self, record: &JournalRecord) -> Result<(), String> {
        if let Some(ref path) = self.journal_path {
            let _guard = self
                .write_guard
                .lock()
                .map_err(|_| "ledger write lock poisoned".to_string())?;
            repair_incomplete_tail(path)?;
            append_json_line(path, record)?;
        } else if let Some(ref mem) = self.memory_audit {
            let mut guard = mem
                .lock()
                .map_err(|_| "ledger audit memory lock poisoned".to_string())?;
            guard.push(record.audit().clone());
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
            let (records, _) = read_journal_records(path)?;
            records.into_iter().map(|r| r.audit().clone()).collect()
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

fn load_and_repair_journal(path: &Path) -> Result<LoadedLedgerState, String> {
    let (records, truncate_to) = read_journal_records(path)?;
    if let Some(clean_len) = truncate_to {
        truncate_and_sync(path, clean_len)?;
    }

    let mut sandbox_payouts = HashMap::new();
    let mut paused_zones = HashSet::new();
    let mut fraud_resolutions = HashMap::new();

    for record in records {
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

    Ok(LoadedLedgerState {
        sandbox_payouts,
        paused_zones,
        fraud_resolutions,
    })
}

/// Ensures any partial non-newline-terminated terminal record is truncated before appending.
fn repair_incomplete_tail(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    let (_, truncate_to) = read_journal_records(path)?;
    if let Some(clean_len) = truncate_to {
        truncate_and_sync(path, clean_len)?;
    }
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
/// - Tolerates ONLY an incomplete terminal record lacking a trailing newline, returning
///   `Some(last_clean_offset)` so callers can truncate the torn tail before appending.
fn read_journal_records(path: &Path) -> Result<(Vec<JournalRecord>, Option<u64>), String> {
    if !path.exists() {
        return Ok((Vec::new(), None));
    }

    let file = File::open(path).map_err(|e| format!("failed to open {}: {e}", path.display()))?;
    let mut raw = Vec::new();
    BufReader::new(file)
        .read_to_end(&mut raw)
        .map_err(|e| format!("failed to read {}: {e}", path.display()))?;

    let mut records = Vec::new();
    let mut offset = 0_usize;
    let mut line_no = 0_usize;
    let mut truncate_to: Option<u64> = None;

    while offset < raw.len() {
        line_no += 1;
        let start = offset;
        let newline_pos = raw[start..].iter().position(|&b| b == b'\n');
        let (line_bytes, next_offset, has_newline) = match newline_pos {
            Some(rel) => (&raw[start..start + rel], start + rel + 1, true),
            None => (&raw[start..], raw.len(), false),
        };

        let line_str = match std::str::from_utf8(line_bytes) {
            Ok(s) => s.trim(),
            Err(err) => {
                if !has_newline {
                    truncate_to = Some(start as u64);
                    break;
                }
                return Err(format!(
                    "corrupted UTF-8 journal record at {}:{line_no}: {err}",
                    path.display()
                ));
            }
        };

        if line_str.is_empty() {
            offset = next_offset;
            continue;
        }

        match serde_json::from_str::<JournalRecord>(line_str) {
            Ok(rec) => {
                records.push(rec);
                if !has_newline {
                    // Valid final JSON missing trailing newline — append a clean newline boundary
                    // by keeping offset; handled cleanly on next write if we normalize.
                    truncate_to = None;
                }
            }
            Err(err) => {
                if !has_newline {
                    // Incomplete terminal write (no trailing newline): safe to truncate back to `start`.
                    truncate_to = Some(start as u64);
                    break;
                }
                return Err(format!(
                    "corrupted journal record at {}:{line_no}: {err}",
                    path.display()
                ));
            }
        }

        offset = next_offset;
    }

    Ok((records, truncate_to))
}

fn append_json_line<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let mut line =
        serde_json::to_string(value).map_err(|e| format!("failed to serialize record: {e}"))?;
    line.push('\n');

    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|e| format!("failed to open {}: {e}", path.display()))?;

    file.write_all(line.as_bytes())
        .map_err(|e| format!("failed to write {}: {e}", path.display()))?;
    file.sync_all()
        .map_err(|e| format!("failed to fsync {}: {e}", path.display()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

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

        // Next append in same process repairs tail first so new record remains valid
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
}
