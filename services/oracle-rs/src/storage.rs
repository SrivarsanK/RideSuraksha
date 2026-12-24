use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tracing::warn;

use crate::fraud::FlaggedClaimItem;
use crate::state::{AuditLogEntry, SandboxPayoutRecord};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum PersistedOp {
    ZonePause { zone_id: String, paused: bool },
    FraudResolution { claim_id: String, status: String },
}

pub struct LoadedLedgerState {
    pub sandbox_payouts: HashMap<String, SandboxPayoutRecord>,
    pub paused_zones: HashSet<String>,
    pub fraud_resolutions: HashMap<String, String>,
    pub audit_entries: Vec<AuditLogEntry>,
}

/// Pure-Rust crash-safe append-only JSONL ledger with `sync_all()` before acknowledgment.
///
/// When `dir` is `Some(path)`, every sandbox payout, audit entry, zone circuit-breaker toggle,
/// and fraud resolution is flushed and fsynced to disk before the API acknowledges success.
/// The audit log never evicts older entries.
pub struct DurableLedger {
    dir: Option<PathBuf>,
    write_guard: Mutex<()>,
    memory_audit: Mutex<Vec<AuditLogEntry>>,
}

impl DurableLedger {
    pub fn open(dir: Option<PathBuf>) -> Result<(Self, LoadedLedgerState), String> {
        if let Some(ref path) = dir {
            fs::create_dir_all(path)
                .map_err(|e| format!("failed to create state directory {}: {e}", path.display()))?;
        }

        let loaded = match dir.as_deref() {
            Some(path) => load_from_dir(path)?,
            None => LoadedLedgerState {
                sandbox_payouts: HashMap::new(),
                paused_zones: HashSet::new(),
                fraud_resolutions: HashMap::new(),
                audit_entries: Vec::new(),
            },
        };

        let memory_audit = loaded.audit_entries.clone();

        Ok((
            Self {
                dir,
                write_guard: Mutex::new(()),
                memory_audit: Mutex::new(memory_audit),
            },
            loaded,
        ))
    }

    pub fn is_persistent(&self) -> bool {
        self.dir.is_some()
    }

    pub fn append_payout(&self, record: &SandboxPayoutRecord) -> Result<(), String> {
        if let Some(ref dir) = self.dir {
            let _guard = self
                .write_guard
                .lock()
                .map_err(|_| "ledger write lock poisoned".to_string())?;
            append_json_line(&dir.join("payouts.jsonl"), record)?;
        }
        Ok(())
    }

    pub fn append_audit(&self, entry: &AuditLogEntry) -> Result<(), String> {
        if let Some(ref dir) = self.dir {
            let _guard = self
                .write_guard
                .lock()
                .map_err(|_| "ledger write lock poisoned".to_string())?;
            append_json_line(&dir.join("audit.jsonl"), entry)?;
        }
        let mut mem = self
            .memory_audit
            .lock()
            .map_err(|_| "ledger audit memory lock poisoned".to_string())?;
        mem.push(entry.clone());
        Ok(())
    }

    pub fn append_op(&self, op: &PersistedOp) -> Result<(), String> {
        if let Some(ref dir) = self.dir {
            let _guard = self
                .write_guard
                .lock()
                .map_err(|_| "ledger write lock poisoned".to_string())?;
            append_json_line(&dir.join("ops.jsonl"), op)?;
        }
        Ok(())
    }

    /// Returns audit entries newest-first without ever evicting older records.
    pub fn read_audit_entries(
        &self,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<AuditLogEntry>, String> {
        let entries = if let Some(ref dir) = self.dir {
            let _guard = self
                .write_guard
                .lock()
                .map_err(|_| "ledger write lock poisoned".to_string())?;
            read_jsonl::<AuditLogEntry>(&dir.join("audit.jsonl"))?
        } else {
            self.memory_audit
                .lock()
                .map_err(|_| "ledger audit memory lock poisoned".to_string())?
                .clone()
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

fn load_from_dir(dir: &Path) -> Result<LoadedLedgerState, String> {
    let payout_rows = read_jsonl::<SandboxPayoutRecord>(&dir.join("payouts.jsonl"))?;
    let mut sandbox_payouts = HashMap::with_capacity(payout_rows.len());
    for record in payout_rows {
        sandbox_payouts.insert(record.idempotency_key.clone(), record);
    }

    let op_rows = read_jsonl::<PersistedOp>(&dir.join("ops.jsonl"))?;
    let mut paused_zones = HashSet::new();
    let mut fraud_resolutions = HashMap::new();
    for op in op_rows {
        match op {
            PersistedOp::ZonePause { zone_id, paused } => {
                if paused {
                    paused_zones.insert(zone_id);
                } else {
                    paused_zones.remove(&zone_id);
                }
            }
            PersistedOp::FraudResolution { claim_id, status } => {
                fraud_resolutions.insert(claim_id, status);
            }
        }
    }

    let audit_entries = read_jsonl::<AuditLogEntry>(&dir.join("audit.jsonl"))?;

    Ok(LoadedLedgerState {
        sandbox_payouts,
        paused_zones,
        fraud_resolutions,
        audit_entries,
    })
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

fn read_jsonl<T: for<'de> Deserialize<'de>>(path: &Path) -> Result<Vec<T>, String> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let file = File::open(path).map_err(|e| format!("failed to open {}: {e}", path.display()))?;
    let reader = BufReader::new(file);
    let mut records = Vec::new();
    for (idx, line_res) in reader.lines().enumerate() {
        let line = line_res
            .map_err(|e| format!("failed reading {} line {}: {e}", path.display(), idx + 1))?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        match serde_json::from_str::<T>(trimmed) {
            Ok(item) => records.push(item),
            Err(err) => {
                warn!(
                    path = %path.display(),
                    line = idx + 1,
                    error = %err,
                    "Skipping corrupted or incomplete trailing JSONL entry during ledger replay"
                );
            }
        }
    }
    Ok(records)
}
