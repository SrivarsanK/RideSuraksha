use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tracing::{error, info, warn};
use uuid::Uuid;

use crate::fraud::FlaggedClaimItem;
use crate::state::{AuditLogEntry, SandboxPayoutRecord};

const MIGRATION_MANIFEST_FILE: &str = ".journal-migration-manifest.json";
const MIGRATION_MANIFEST_TMP: &str = ".journal-migration-manifest.json.tmp";
const MIGRATION_JOURNAL_TMP: &str = "journal.jsonl.migrating.tmp";
const REVERSE_READ_CHUNK_SIZE: usize = 8192;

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

#[derive(Debug, Clone, Serialize, Deserialize)]
struct MigratedSourceDigest {
    file_name: String,
    byte_len: u64,
    fnv1a_128_hex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct MigrationManifest {
    version: u32,
    sources: Vec<MigratedSourceDigest>,
    journal_len: u64,
    journal_fnv1a_128_hex: String,
}

pub struct LoadedLedgerState {
    pub sandbox_payouts: HashMap<String, SandboxPayoutRecord>,
    pub paused_zones: HashSet<String>,
    pub fraud_resolutions: HashMap<String, String>,
}

struct JournalWriteState {
    /// Exact byte length of `journal.jsonl` after the last verified `\n`-terminated record
    /// that is reflected in live `OracleStore` memory.
    clean_len: u64,
    /// Latched when an uncertain commit could not be rolled back cleanly on disk, refusing
    /// further control mutations until process restart replays the authoritative journal.
    write_fence_reason: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TailRepair {
    None,
    AppendNewline,
    TruncateTo(u64),
}

struct JournalScanResult {
    records: Vec<JournalRecord>,
    repair: TailRepair,
}

/// Pure-Rust crash-safe append-only JSONL journal with `sync_all()` before acknowledgment.
///
/// Each live control transition (payout, corridor pause, fraud decision) and its `AuditLogEntry`
/// are written atomically in a single newline-terminated record. On startup:
/// - `STATE_DIR` write+fsync permissions AND append permissions on any pre-existing `journal.jsonl`
///   are probed before accepting traffic.
/// - Legacy three-file ledgers (`payouts.jsonl`, `ops.jsonl`, `audit.jsonl`) are migrated
///   atomically using durable provenance (`.journal-migration-manifest.json`) so interrupted
///   migrations resume safely while unrelated mixed state fails closed.
/// - Incomplete terminal fragments (including torn UTF-8) are truncated and missing trailing
///   newlines on valid terminal records are persisted and synced.
/// - Runtime appends verify the clean byte boundary in O(1), roll back failed/un-synced appends
///   to `clean_len`, and latch a write fence if rollback fails so memory and disk never diverge.
/// - Audit pagination reads backward in 8 KiB chunks from EOF (O(offset + limit) work, zero
///   eviction).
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
                if !journal.exists() {
                    // Durably initialize journal.jsonl and sync its directory entry at startup so
                    // the first acknowledged control operation on a fresh disk cannot lose its inode.
                    let file = OpenOptions::new()
                        .create_new(true)
                        .write(true)
                        .open(&journal)
                        .map_err(|e| {
                            format!("failed to initialize journal {}: {e}", journal.display())
                        })?;
                    file.sync_all().map_err(|e| {
                        format!("failed to fsync new journal {}: {e}", journal.display())
                    })?;
                    drop(file);
                    sync_dir(&path)?;
                }
                verify_journal_appendable(&journal)?;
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
                write_guard: Mutex::new(JournalWriteState {
                    clean_len,
                    write_fence_reason: None,
                }),
                memory_audit,
            },
            loaded,
        ))
    }

    pub fn is_persistent(&self) -> bool {
        self.journal_path.is_some()
    }

    /// Returns `false` if an unrecoverable uncertain commit latched the write fence.
    pub fn is_healthy(&self) -> bool {
        self.write_guard
            .lock()
            .map(|state| state.write_fence_reason.is_none())
            .unwrap_or(false)
    }

    /// Current verified journal size in bytes (`0` in memory mode).
    pub fn journal_bytes(&self) -> u64 {
        if self.journal_path.is_none() {
            return 0;
        }
        self.write_guard
            .lock()
            .map(|state| state.clean_len)
            .unwrap_or(0)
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
            if let Some(ref reason) = state.write_fence_reason {
                return Err(format!(
                    "journal writes fenced after uncertain commit (restart required): {reason}"
                ));
            }
            ensure_clean_append_boundary(path, &mut state)?;
            let prev_len = state.clean_len;
            match append_json_line_or_rollback(path, prev_len, record) {
                Ok(written) => {
                    state.clean_len = prev_len
                        .checked_add(written)
                        .ok_or_else(|| "journal byte offset overflow".to_string())?;
                }
                Err(AppendFailure::RolledBack(err)) => {
                    return Err(err);
                }
                Err(AppendFailure::UncertainFenced(err)) => {
                    error!(
                        path = %path.display(),
                        error = %err,
                        "Latching journal write fence after uncertain commit rollback failure"
                    );
                    state.write_fence_reason = Some(err.clone());
                    return Err(err);
                }
            }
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
    ///
    /// Persistent journals stream backward from `clean_len` in 8 KiB chunks and stop as soon
    /// as `offset + limit` audit entries are collected (O(offset + limit) work).
    pub fn read_audit_entries(
        &self,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<AuditLogEntry>, String> {
        if limit == 0 {
            return Ok(Vec::new());
        }

        if let Some(ref path) = self.journal_path {
            // Snapshot the verified immutable append-only prefix under the lock, then release
            // the writer lock before streaming backward so large-offset audit reads never block
            // concurrent pause, fraud, or payout commits.
            let snapshot_len = {
                let state = self
                    .write_guard
                    .lock()
                    .map_err(|_| "ledger write lock poisoned".to_string())?;
                state.clean_len
            };
            return read_audit_entries_reverse(path, snapshot_len, limit, offset);
        }

        if let Some(ref mem) = self.memory_audit {
            let entries = mem
                .lock()
                .map_err(|_| "ledger audit memory lock poisoned".to_string())?
                .clone();
            return Ok(entries.into_iter().rev().skip(offset).take(limit).collect());
        }

        Ok(Vec::new())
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

enum AppendFailure {
    /// Failed write was cleanly rolled back to `prev_len` and synced; disk matches memory.
    RolledBack(String),
    /// Rollback failed after an uncertain write/sync; caller must latch write fence.
    UncertainFenced(String),
}

fn fnv1a_128(bytes: &[u8]) -> u128 {
    const OFFSET_BASIS: u128 = 0x6c62_272e_07bb_0142_62b8_2175_6295_c58d;
    const PRIME: u128 = 0x0000_0000_0100_0000_0000_0000_0000_013b;
    let mut hash = OFFSET_BASIS;
    for &b in bytes {
        hash ^= u128::from(b);
        hash = hash.wrapping_mul(PRIME);
    }
    hash
}

fn format_u128_hex(v: u128) -> String {
    format!("{v:032x}")
}

fn hash_file_bytes(path: &Path) -> Result<(u64, String), String> {
    let bytes = fs::read(path)
        .map_err(|e| format!("failed to read {} for checksum: {e}", path.display()))?;
    Ok((bytes.len() as u64, format_u128_hex(fnv1a_128(&bytes))))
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

/// Verifies at startup that an existing `journal.jsonl` can be opened for append by the
/// runtime user, failing fast if directory permissions succeed while the journal file is read-only.
fn verify_journal_appendable(journal_path: &Path) -> Result<(), String> {
    OpenOptions::new()
        .append(true)
        .open(journal_path)
        .map_err(|e| {
            format!(
                "existing journal {} is not writable/appendable by the runtime user (check file ownership/permissions): {e}",
                journal_path.display()
            )
        })?;
    Ok(())
}

/// Atomically migrates legacy three-file ledgers (`payouts.jsonl`, `ops.jsonl`, `audit.jsonl`)
/// into `journal.jsonl` using durable provenance (`.journal-migration-manifest.json`), renaming
/// migrated legacy files to `*.jsonl.migrated`.
///
/// - If a previous migration crashed after publishing `journal.jsonl` and before archiving all
///   legacy files, valid provenance in `.journal-migration-manifest.json` verifies both the
///   published journal and remaining legacy files and resumes archival automatically.
/// - Unrelated mixed state without valid provenance fails closed so no records are silently dropped.
fn migrate_legacy_ledger_files(dir: &Path, journal_path: &Path) -> Result<(), String> {
    let payouts_path = dir.join("payouts.jsonl");
    let ops_path = dir.join("ops.jsonl");
    let audit_path = dir.join("audit.jsonl");
    let manifest_path = dir.join(MIGRATION_MANIFEST_FILE);
    let manifest_tmp = dir.join(MIGRATION_MANIFEST_TMP);
    let journal_tmp = dir.join(MIGRATION_JOURNAL_TMP);

    let legacy_paths: Vec<&Path> = [
        payouts_path.as_path(),
        ops_path.as_path(),
        audit_path.as_path(),
    ]
    .into_iter()
    .filter(|p| p.exists())
    .collect();

    if legacy_paths.is_empty() {
        // Clean up any leftover migration manifest/temp files once archival is complete.
        let _ = fs::remove_file(&manifest_path);
        let _ = fs::remove_file(&manifest_tmp);
        let _ = fs::remove_file(&journal_tmp);
        return Ok(());
    }

    if journal_path.exists() {
        // Only resume archival when durable provenance proves journal.jsonl was published from
        // these exact legacy files during an interrupted migration.
        if manifest_path.exists()
            && verify_migration_provenance(&manifest_path, journal_path, &legacy_paths).is_ok()
        {
            archive_legacy_files(dir, &legacy_paths)?;
            sync_dir(dir)?;
            let _ = fs::remove_file(&manifest_path);
            let _ = fs::remove_file(&manifest_tmp);
            let _ = fs::remove_file(&journal_tmp);
            sync_dir(dir)?;
            info!(
                dir = %dir.display(),
                archived_files = legacy_paths.len(),
                "Resumed and completed interrupted legacy ledger archival using verified provenance"
            );
            return Ok(());
        }

        let names = legacy_paths
            .iter()
            .filter_map(|p| p.file_name().and_then(|n| n.to_str()))
            .collect::<Vec<_>>()
            .join(", ");
        return Err(format!(
            "state directory {} contains both journal.jsonl and unmigrated legacy ledger files ({names}) without valid migration provenance; verify journal.jsonl completeness and move legacy files aside before restarting",
            dir.display()
        ));
    }

    // Remove any stale pre-publish temp artifacts before creating a fresh migration.
    let _ = fs::remove_file(&manifest_path);
    let _ = fs::remove_file(&manifest_tmp);
    let _ = fs::remove_file(&journal_tmp);

    let mut source_digests = Vec::with_capacity(legacy_paths.len());
    for old_path in &legacy_paths {
        let file_name = old_path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| format!("non-UTF-8 legacy filename {}", old_path.display()))?
            .to_string();
        let (byte_len, fnv1a_128_hex) = hash_file_bytes(old_path)?;
        source_digests.push(MigratedSourceDigest {
            file_name,
            byte_len,
            fnv1a_128_hex,
        });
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

    let mut journal_bytes = Vec::new();
    for rec in &migrated {
        let line = serde_json::to_string(rec)
            .map_err(|e| format!("failed to serialize migrated record: {e}"))?;
        journal_bytes.extend_from_slice(line.as_bytes());
        journal_bytes.push(b'\n');
    }

    {
        let mut tmp_file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&journal_tmp)
            .map_err(|e| {
                format!(
                    "failed to open migration temp {}: {e}",
                    journal_tmp.display()
                )
            })?;
        tmp_file.write_all(&journal_bytes).map_err(|e| {
            format!(
                "failed to write migration temp {}: {e}",
                journal_tmp.display()
            )
        })?;
        tmp_file.sync_all().map_err(|e| {
            format!(
                "failed to fsync migration temp {}: {e}",
                journal_tmp.display()
            )
        })?;
    }

    // Persist durable migration provenance BEFORE publishing journal.jsonl so an interruption
    // between journal publish and legacy archival can verify and complete archival on restart.
    let manifest = MigrationManifest {
        version: 1,
        sources: source_digests,
        journal_len: journal_bytes.len() as u64,
        journal_fnv1a_128_hex: format_u128_hex(fnv1a_128(&journal_bytes)),
    };
    let manifest_json = serde_json::to_vec(&manifest)
        .map_err(|e| format!("failed to serialize migration manifest: {e}"))?;
    {
        let mut mf = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&manifest_tmp)
            .map_err(|e| {
                format!(
                    "failed to open migration manifest temp {}: {e}",
                    manifest_tmp.display()
                )
            })?;
        mf.write_all(&manifest_json).map_err(|e| {
            format!(
                "failed to write migration manifest temp {}: {e}",
                manifest_tmp.display()
            )
        })?;
        mf.sync_all().map_err(|e| {
            format!(
                "failed to fsync migration manifest temp {}: {e}",
                manifest_tmp.display()
            )
        })?;
    }
    fs::rename(&manifest_tmp, &manifest_path).map_err(|e| {
        format!(
            "failed to publish migration manifest {}: {e}",
            manifest_path.display()
        )
    })?;
    sync_dir(dir)?;

    fs::rename(&journal_tmp, journal_path).map_err(|e| {
        format!(
            "failed to atomically move {} to {}: {e}",
            journal_tmp.display(),
            journal_path.display()
        )
    })?;
    sync_dir(dir)?;

    archive_legacy_files(dir, &legacy_paths)?;
    sync_dir(dir)?;
    let _ = fs::remove_file(&manifest_path);
    sync_dir(dir)?;

    info!(
        dir = %dir.display(),
        migrated_records = migrated.len(),
        "Migrated legacy three-file ledger into atomic journal.jsonl"
    );
    Ok(())
}

/// Flushes directory metadata after dependent rename/unlink steps on Unix filesystems.
fn sync_dir(dir: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        let dir_handle = File::open(dir)
            .map_err(|e| format!("failed to open directory {} for sync: {e}", dir.display()))?;
        dir_handle
            .sync_all()
            .map_err(|e| format!("failed to fsync directory {}: {e}", dir.display()))?;
    }
    #[cfg(not(unix))]
    {
        let _ = dir;
    }
    Ok(())
}

fn verify_migration_provenance(
    manifest_path: &Path,
    journal_path: &Path,
    remaining_legacy: &[&Path],
) -> Result<(), String> {
    let raw = fs::read_to_string(manifest_path)
        .map_err(|e| format!("failed to read migration manifest: {e}"))?;
    let manifest: MigrationManifest =
        serde_json::from_str(&raw).map_err(|e| format!("invalid migration manifest JSON: {e}"))?;
    if manifest.version != 1 {
        return Err(format!(
            "unsupported migration manifest version {}",
            manifest.version
        ));
    }

    let (actual_journal_len, actual_journal_hash) = hash_file_bytes(journal_path)?;
    if actual_journal_len != manifest.journal_len
        || actual_journal_hash != manifest.journal_fnv1a_128_hex
    {
        return Err("published journal.jsonl does not match migration provenance".to_string());
    }

    for legacy in remaining_legacy {
        let name = legacy
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| "non-UTF-8 legacy filename".to_string())?;
        let expected = manifest
            .sources
            .iter()
            .find(|s| s.file_name == name)
            .ok_or_else(|| format!("legacy file {name} not listed in migration manifest"))?;
        let (actual_len, actual_hash) = hash_file_bytes(legacy)?;
        if actual_len != expected.byte_len || actual_hash != expected.fnv1a_128_hex {
            return Err(format!(
                "legacy file {name} digest mismatch against migration manifest"
            ));
        }
    }

    Ok(())
}

fn archive_legacy_files(dir: &Path, legacy_paths: &[&Path]) -> Result<(), String> {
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
    Ok(())
}

/// Parses a legacy JSONL file for migration.
///
/// Preserves all complete records and tolerates ONLY an unterminated final fragment lacking a
/// trailing newline (including torn UTF-8 at EOF). Any malformed newline-terminated or interior
/// line fails closed with path and 1-based line number.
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
        let (line_bytes, next_offset, has_newline) =
            match raw[start..].iter().position(|&b| b == b'\n') {
                Some(rel) => (&raw[start..start + rel], start + rel + 1, true),
                None => (&raw[start..], raw.len(), false),
            };

        let line_str = match std::str::from_utf8(line_bytes) {
            Ok(s) => s.trim(),
            Err(err) => {
                if !has_newline {
                    warn!(
                        path = %path.display(),
                        line = line_no,
                        error = %err,
                        "Skipping incomplete non-newline-terminated UTF-8 tail during legacy ledger migration"
                    );
                    break;
                }
                return Err(format!(
                    "corrupted UTF-8 in legacy ledger {}:{line_no}: {err}",
                    path.display()
                ));
            }
        };

        if !line_str.is_empty() {
            match serde_json::from_str::<T>(line_str) {
                Ok(rec) => records.push(rec),
                Err(err) => {
                    if !has_newline {
                        warn!(
                            path = %path.display(),
                            line = line_no,
                            error = %err,
                            "Skipping incomplete non-newline-terminated JSON tail during legacy ledger migration"
                        );
                        break;
                    }
                    return Err(format!(
                        "corrupted record in legacy ledger {}:{line_no}: {err}",
                        path.display()
                    ));
                }
            }
        }

        offset = next_offset;
    }

    Ok(records)
}

/// Streams `journal.jsonl` line-by-line at startup with O(1) line buffer RAM, folding control
/// transitions directly into live indexes and discarding `AuditOnly`/superseded records so
/// replay memory stays bounded by active control state + unique payout keys rather than full file size.
fn load_and_repair_journal(path: &Path) -> Result<(LoadedLedgerState, u64), String> {
    let mut sandbox_payouts = HashMap::new();
    let mut paused_zones = HashSet::new();
    let mut fraud_resolutions = HashMap::new();

    if !path.exists() {
        return Ok((
            LoadedLedgerState {
                sandbox_payouts,
                paused_zones,
                fraud_resolutions,
            },
            0,
        ));
    }

    let file = File::open(path).map_err(|e| format!("failed to open {}: {e}", path.display()))?;
    let mut reader = BufReader::new(file);
    let mut line_buf = Vec::new();
    let mut offset: u64 = 0;
    let mut clean_len: u64 = 0;
    let mut line_no: usize = 0;
    let mut repair = TailRepair::None;

    loop {
        line_buf.clear();
        let bytes_read = reader
            .read_until(b'\n', &mut line_buf)
            .map_err(|e| format!("failed to read {}: {e}", path.display()))?;
        if bytes_read == 0 {
            break;
        }
        line_no += 1;
        let start = offset;
        offset = offset
            .checked_add(bytes_read as u64)
            .ok_or_else(|| "journal byte offset overflow".to_string())?;
        let has_newline = line_buf.ends_with(b"\n");
        let line_slice = if has_newline {
            &line_buf[..line_buf.len() - 1]
        } else {
            &line_buf[..]
        };

        let line_str = match std::str::from_utf8(line_slice) {
            Ok(s) => s.trim(),
            Err(err) => {
                if !has_newline {
                    repair = TailRepair::TruncateTo(start);
                    clean_len = start;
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
                repair = TailRepair::TruncateTo(start);
                clean_len = start;
                break;
            }
            clean_len = offset;
            continue;
        }

        match serde_json::from_str::<JournalRecord>(line_str) {
            Ok(record) => {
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
                clean_len = offset;
                if !has_newline {
                    repair = TailRepair::AppendNewline;
                    break;
                }
            }
            Err(err) => {
                if !has_newline {
                    repair = TailRepair::TruncateTo(start);
                    clean_len = start;
                    break;
                }
                return Err(format!(
                    "corrupted journal record at {}:{line_no}: {err}",
                    path.display()
                ));
            }
        }
    }

    drop(reader);
    let final_clean_len = apply_tail_repair(path, clean_len, repair)?;

    Ok((
        LoadedLedgerState {
            sandbox_payouts,
            paused_zones,
            fraud_resolutions,
        },
        final_clean_len,
    ))
}

/// Verifies the journal append boundary in O(1) via tracked `clean_len`.
///
/// - Fast path (`actual_len == clean_len`): returns immediately with zero file reads.
/// - Incomplete non-committed partial fragment (`actual_len > clean_len`, zero complete records):
///   reads ONLY `clean_len..actual_len`, truncates back to `clean_len`, and fsyncs.
/// - Unexpected external truncation OR any unapplied complete record past `clean_len`: latches
///   the write fence and fails closed so live in-memory state can never diverge from disk.
fn ensure_clean_append_boundary(path: &Path, state: &mut JournalWriteState) -> Result<(), String> {
    if !path.exists() {
        if state.clean_len == 0 {
            return Ok(());
        }
        let msg = format!(
            "journal {} disappeared unexpectedly (expected {} bytes)",
            path.display(),
            state.clean_len
        );
        state.write_fence_reason = Some(msg.clone());
        return Err(msg);
    }

    let actual_len = fs::metadata(path)
        .map_err(|e| format!("failed to stat {}: {e}", path.display()))?
        .len();

    if actual_len == state.clean_len {
        return Ok(());
    }

    if actual_len < state.clean_len {
        let msg = format!(
            "journal {} truncated externally from {} to {} bytes",
            path.display(),
            state.clean_len,
            actual_len
        );
        state.write_fence_reason = Some(msg.clone());
        return Err(msg);
    }

    let mut file =
        File::open(path).map_err(|e| format!("failed to open {}: {e}", path.display()))?;
    file.seek(SeekFrom::Start(state.clean_len)).map_err(|e| {
        format!(
            "failed to seek {} to {}: {e}",
            path.display(),
            state.clean_len
        )
    })?;
    let mut tail = Vec::with_capacity((actual_len - state.clean_len) as usize);
    file.read_to_end(&mut tail)
        .map_err(|e| format!("failed to read tail of {}: {e}", path.display()))?;
    drop(file);

    let scan = match scan_journal_bytes(path, &tail, state.clean_len) {
        Ok(scan) => scan,
        Err(err) => {
            state.write_fence_reason = Some(err.clone());
            return Err(err);
        }
    };

    // Only genuinely incomplete, uncommitted fragments (zero complete records past clean_len)
    // may be truncated online without restarting. Any complete record past clean_len means disk
    // holds a record live memory has not applied, so latch the write fence until restart replay.
    if scan.records.is_empty()
        && matches!(scan.repair, TailRepair::TruncateTo(t) if t == state.clean_len)
    {
        truncate_and_sync(path, state.clean_len)?;
        return Ok(());
    }

    let msg = format!(
        "journal {} contains {} unapplied record(s) past verified offset {}; fencing further writes until restart recovery",
        path.display(),
        scan.records.len(),
        state.clean_len
    );
    error!(path = %path.display(), offset = state.clean_len, records = scan.records.len(), "{msg}");
    state.write_fence_reason = Some(msg.clone());
    Err(msg)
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

fn scan_journal_bytes(
    path: &Path,
    raw: &[u8],
    base_offset: u64,
) -> Result<JournalScanResult, String> {
    let mut records = Vec::new();
    let mut offset = 0_usize;
    let mut line_no = 0_usize;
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
                break;
            }
            offset = next_offset;
            continue;
        }

        match serde_json::from_str::<JournalRecord>(line_str) {
            Ok(rec) => {
                records.push(rec);
                offset = next_offset;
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
                    break;
                }
                return Err(format!(
                    "corrupted journal record at {}:{line_no}: {err}",
                    path.display()
                ));
            }
        }
    }

    Ok(JournalScanResult { records, repair })
}

/// Streams backward from `clean_len` in 8 KiB chunks so audit pagination performs work
/// proportional to `offset + limit` rather than parsing the entire journal on every read.
fn read_audit_entries_reverse(
    path: &Path,
    clean_len: u64,
    limit: usize,
    offset: usize,
) -> Result<Vec<AuditLogEntry>, String> {
    if !path.exists() || clean_len == 0 {
        return Ok(Vec::new());
    }

    let mut file =
        File::open(path).map_err(|e| format!("failed to open {}: {e}", path.display()))?;
    let file_len = file
        .metadata()
        .map_err(|e| format!("failed to stat {}: {e}", path.display()))?
        .len();
    let mut pos = clean_len.min(file_len);
    let mut carry: Vec<u8> = Vec::new();
    let mut skipped = 0_usize;
    let mut out: Vec<AuditLogEntry> = Vec::with_capacity(limit.min(256));

    let mut push_line = |line_bytes: &[u8]| -> Result<bool, String> {
        let trimmed = std::str::from_utf8(line_bytes)
            .map_err(|e| format!("corrupted UTF-8 journal record in {}: {e}", path.display()))?
            .trim();
        if trimmed.is_empty() {
            return Ok(false);
        }
        let rec: JournalRecord = serde_json::from_str(trimmed)
            .map_err(|e| format!("corrupted journal record in {}: {e}", path.display()))?;
        if let Some(audit) = rec.audit() {
            if skipped < offset {
                skipped += 1;
            } else {
                out.push(audit.clone());
                if out.len() >= limit {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    };

    while pos > 0 {
        let chunk_len = usize::try_from(pos.min(REVERSE_READ_CHUNK_SIZE as u64)).unwrap_or(0);
        let chunk_start = pos - chunk_len as u64;
        file.seek(SeekFrom::Start(chunk_start))
            .map_err(|e| format!("failed to seek {}: {e}", path.display()))?;
        let mut buf = vec![0_u8; chunk_len];
        file.read_exact(&mut buf)
            .map_err(|e| format!("failed to read {}: {e}", path.display()))?;
        pos = chunk_start;

        // Combine current chunk with carried partial prefix from the newer chunk.
        if !carry.is_empty() {
            buf.extend_from_slice(&carry);
            carry.clear();
        }

        let mut end = buf.len();
        while let Some(nl_idx) = buf[..end].iter().rposition(|&b| b == b'\n') {
            let line = &buf[nl_idx + 1..end];
            if push_line(line)? {
                return Ok(out);
            }
            end = nl_idx;
        }

        carry.extend_from_slice(&buf[..end]);
    }

    if !carry.is_empty() {
        let _ = push_line(&carry)?;
    }

    Ok(out)
}

fn append_json_line_or_rollback<T: Serialize>(
    path: &Path,
    prev_len: u64,
    value: &T,
) -> Result<u64, AppendFailure> {
    let mut line = serde_json::to_string(value)
        .map_err(|e| AppendFailure::RolledBack(format!("failed to serialize record: {e}")))?;
    line.push('\n');
    let bytes = line.as_bytes();

    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|e| {
            AppendFailure::RolledBack(format!("failed to open {}: {e}", path.display()))
        })?;

    let commit_res = (|| -> Result<(), String> {
        file.write_all(bytes)
            .map_err(|e| format!("failed to write {}: {e}", path.display()))?;
        file.sync_all()
            .map_err(|e| format!("failed to fsync {}: {e}", path.display()))?;
        Ok(())
    })();

    match commit_res {
        Ok(()) => Ok(bytes.len() as u64),
        Err(write_err) => {
            drop(file);
            // Attempt immediate rollback to prev_len + fsync so an unacknowledged write cannot
            // survive on disk and activate on restart without updating live memory.
            match rollback_to_offset(path, prev_len) {
                Ok(()) => Err(AppendFailure::RolledBack(write_err)),
                Err(rollback_err) => Err(AppendFailure::UncertainFenced(format!(
                    "{write_err}; rollback to {prev_len} also failed: {rollback_err}"
                ))),
            }
        }
    }
}

fn rollback_to_offset(path: &Path, prev_len: u64) -> Result<(), String> {
    let file = OpenOptions::new()
        .write(true)
        .open(path)
        .map_err(|e| format!("failed to open {} for rollback: {e}", path.display()))?;
    file.set_len(prev_len)
        .map_err(|e| format!("failed to truncate {} to {prev_len}: {e}", path.display()))?;
    file.sync_all()
        .map_err(|e| format!("failed to fsync rolled-back {}: {e}", path.display()))?;
    Ok(())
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
        assert!(
            journal.exists(),
            "startup must durably initialize journal.jsonl on a fresh state directory"
        );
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

        // Next append in same process repairs uncommitted incomplete fragment in O(1)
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
    fn repairs_missing_trailing_newline_on_startup_and_fences_unapplied_online_records() {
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

        // Startup must repair the missing newline while loading rec1 into live state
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
        assert!(ledger.is_healthy());

        // Simulate an unapplied complete record left on disk (e.g. surviving uncertain commit)
        let unapplied = JournalRecord::ZonePause {
            zone_id: "CH-GRN-01".to_string(),
            paused: true,
            audit: Some(AuditLogEntry::new(
                "ZONE_PAUSED",
                "user_1",
                Some("CH-GRN-01".to_string()),
                "unapplied complete record",
            )),
        };
        {
            let mut f = OpenOptions::new()
                .append(true)
                .open(&journal)
                .expect("open");
            f.write_all(serde_json::to_string(&unapplied).expect("ser").as_bytes())
                .expect("write");
            f.sync_all().expect("sync");
        }

        // Online append MUST NOT silently accept an unapplied complete record behind live memory;
        // it must latch the write fence and mark ledger unhealthy until restart replay.
        let fence_err = ledger
            .commit_zone_pause(
                "CH-RED-02".to_string(),
                true,
                AuditLogEntry::new(
                    "ZONE_PAUSED",
                    "user_1",
                    Some("CH-RED-02".to_string()),
                    "must be fenced",
                ),
            )
            .expect_err("must fence when unapplied complete record exists past clean_len");
        assert!(fence_err.contains("fencing further writes"));
        assert!(!ledger.is_healthy());

        // Restart replays and repairs the missing newline cleanly into fresh memory
        let (reopened, loaded_final) = DurableLedger::open(Some(dir.clone())).expect("reopen all");
        assert!(reopened.is_healthy());
        assert!(loaded_final.paused_zones.contains("CH-RED-01"));
        assert!(loaded_final.paused_zones.contains("CH-ORG-01"));
        assert!(loaded_final.paused_zones.contains("CH-GRN-01"));
        assert!(!loaded_final.paused_zones.contains("CH-RED-02"));
        assert_eq!(reopened.read_audit_entries(10, 0).expect("audit").len(), 3);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn migrates_legacy_ledger_recovers_incomplete_tail_and_resumes_interrupted_archival() {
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

        // Include a torn incomplete JSON fragment WITHOUT newline at EOF of ops.jsonl
        fs::write(
            dir.join("ops.jsonl"),
            concat!(
                "{\"op\":\"zone_pause\",\"zone_id\":\"CH-RED-01\",\"paused\":true}\n",
                "{\"op\":\"zone_pause\",\"zone_id\":\"CH-ORG-01\",\"paused\":true}\n",
                "{\"op\":\"zone_pause\",\"zone_id\":\"CH-ORG-01\",\"paused\":false}\n",
                "{\"op\":\"fraud_resolution\",\"claim_id\":\"CLM-101\",\"status\":\"APPROVED\"}\n",
                "{\"op\":\"zone_pause\",\"zone_id\":\"CH-RED-02\""
            ),
        )
        .expect("write ops");

        // Include torn partial UTF-8 bytes WITHOUT newline at EOF of audit.jsonl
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
        let mut audit_bytes = format!(
            "{}\n{}\n",
            serde_json::to_string(&audit1).expect("ser1"),
            serde_json::to_string(&audit2).expect("ser2"),
        )
        .into_bytes();
        audit_bytes.extend_from_slice(&[0xff, 0xfe]);
        fs::write(dir.join("audit.jsonl"), &audit_bytes).expect("write audit");

        let (ledger, loaded) = DurableLedger::open(Some(dir.clone())).expect("migrate open");
        assert!(dir.join("journal.jsonl").exists());
        assert!(!dir.join("payouts.jsonl").exists());
        assert!(!dir.join("ops.jsonl").exists());
        assert!(!dir.join("audit.jsonl").exists());
        assert!(!dir.join(MIGRATION_MANIFEST_FILE).exists());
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
        assert!(!loaded.paused_zones.contains("CH-RED-02"));
        assert_eq!(
            loaded.fraud_resolutions.get("CLM-101").map(String::as_str),
            Some("APPROVED")
        );
        // Must preserve ONLY the 2 real historical audit entries with zero synthetic duplicates
        let audits = ledger.read_audit_entries(10, 0).expect("audit");
        assert_eq!(audits.len(), 2);
        assert_eq!(audits[0].action, "SANDBOX_PAYOUT");
        assert_eq!(audits[1].action, "ZONE_PAUSED");

        // Simulate interrupted migration: restore audit.jsonl alongside journal.jsonl WITH valid manifest
        fs::copy(dir.join("audit.jsonl.migrated"), dir.join("audit.jsonl")).expect("restore audit");
        let (j_len, j_hash) = hash_file_bytes(&dir.join("journal.jsonl")).expect("j hash");
        let (a_len, a_hash) = hash_file_bytes(&dir.join("audit.jsonl")).expect("a hash");
        let manifest = MigrationManifest {
            version: 1,
            sources: vec![MigratedSourceDigest {
                file_name: "audit.jsonl".to_string(),
                byte_len: a_len,
                fnv1a_128_hex: a_hash,
            }],
            journal_len: j_len,
            journal_fnv1a_128_hex: j_hash,
        };
        fs::write(
            dir.join(MIGRATION_MANIFEST_FILE),
            serde_json::to_vec(&manifest).expect("manifest"),
        )
        .expect("write manifest");

        let (_, resumed) = DurableLedger::open(Some(dir.clone()))
            .expect("interrupted migration with valid provenance must resume automatically");
        assert!(resumed.paused_zones.contains("CH-RED-01"));
        assert!(!dir.join("audit.jsonl").exists());
        assert!(!dir.join(MIGRATION_MANIFEST_FILE).exists());

        // Mixed state WITHOUT valid provenance (stray ops.jsonl) must still fail closed
        fs::write(
            dir.join("ops.jsonl"),
            "{\"op\":\"zone_pause\",\"zone_id\":\"CH-RED-02\",\"paused\":true}\n",
        )
        .expect("write stray ops");
        let err = DurableLedger::open(Some(dir.clone()))
            .err()
            .expect("mixed legacy + journal state without provenance must fail closed");
        assert!(err.contains("unmigrated legacy ledger files"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_readonly_existing_journal_at_startup_and_paginates_reverse_chunks() {
        let dir = std::env::temp_dir().join(format!("rs-journal-ro-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("mkdir");
        let journal = dir.join("journal.jsonl");

        let (ledger, _) = DurableLedger::open(Some(dir.clone())).expect("open");
        for i in 0..80 {
            ledger
                .commit_audit(AuditLogEntry::new(
                    format!("EVENT_{i:03}"),
                    "admin",
                    None,
                    "x".repeat(180),
                ))
                .expect("commit");
        }
        assert!(ledger.journal_bytes() > REVERSE_READ_CHUNK_SIZE as u64);

        // Verify reverse-chunk pagination across multiple 8 KiB chunk boundaries
        let page1 = ledger.read_audit_entries(5, 0).expect("page1");
        assert_eq!(page1.len(), 5);
        assert_eq!(page1[0].action, "EVENT_079");
        assert_eq!(page1[4].action, "EVENT_075");

        let page2 = ledger.read_audit_entries(5, 75).expect("page2");
        assert_eq!(page2.len(), 5);
        assert_eq!(page2[0].action, "EVENT_004");
        assert_eq!(page2[4].action, "EVENT_000");

        // Mark existing journal read-only and verify startup probe fails fast
        let orig_perms = fs::metadata(&journal).expect("meta").permissions();
        let mut ro_perms = orig_perms.clone();
        ro_perms.set_readonly(true);
        fs::set_permissions(&journal, ro_perms).expect("set ro");

        let ro_err = DurableLedger::open(Some(dir.clone()))
            .err()
            .expect("read-only existing journal must fail startup");
        assert!(ro_err.contains("not writable/appendable"));

        let _ = fs::set_permissions(&journal, orig_perms);
        let _ = fs::remove_dir_all(&dir);
    }
}
