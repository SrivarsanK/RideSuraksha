'use client';

import { useState } from 'react';
import {
  AlertTriangle,
  CloudRain,
  Flame,
  Wind,
  Waves,
  ShieldAlert,
  Play,
  Lock,
  Calculator,
  CheckCircle2,
  XCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CHENNAI_ZONES } from '@/data/chennaiZones';
import {
  evaluateFraudRules,
  getPricingQuote,
  triggerSandboxSimulation,
  type FraudEvaluationResult,
  type PricingQuoteResult,
} from '@/services/api';
import { toast } from 'sonner';

const TRIGGER_PRESETS = [
  { id: 'RAINFALL', label: 'Heavy Rainfall', threshold: 50, unit: 'mm/3h', defaultMagnitude: 64, payoutInr: 800, icon: CloudRain },
  { id: 'HEAT_INDEX', label: 'Extreme Heat', threshold: 45, unit: '°C', defaultMagnitude: 46.8, payoutInr: 500, icon: Flame },
  { id: 'AQI', label: 'Hazardous AQI', threshold: 300, unit: 'US AQI', defaultMagnitude: 345, payoutInr: 600, icon: Wind },
  { id: 'FLOOD', label: 'Urban Flood', threshold: 65, unit: 'mm/24h', defaultMagnitude: 82, payoutInr: 800, icon: Waves },
  { id: 'CIVIL_DISRUPTION', label: 'Civil Disruption', threshold: 1, unit: 'index', defaultMagnitude: 1.5, payoutInr: 700, icon: ShieldAlert },
] as const;

interface SimLogEntry {
  id: string;
  zoneName: string;
  triggerType: string;
  magnitude: number;
  unit: string;
  status: string;
  payoutLakhs: number;
  mode: 'RUST_ORACLE_AUTHENTICATED' | 'LOCAL_ACTUARIAL_PREVIEW';
  timestamp: string;
}

export function SandboxSimulator() {
  const [selectedZoneId, setSelectedZoneId] = useState(CHENNAI_ZONES[0].id);
  const [selectedTrigger, setSelectedTrigger] = useState<(typeof TRIGGER_PRESETS)[number]['id']>('RAINFALL');
  const [magnitude, setMagnitude] = useState<number>(64);
  const [clerkToken, setClerkToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [simLog, setSimLog] = useState<SimLogEntry[]>([]);

  // Fraud evaluator state
  const [gyroVariance, setGyroVariance] = useState(0.45);
  const [ipGpsKm, setIpGpsKm] = useState(14.5);
  const [accuracyM, setAccuracyM] = useState(35);
  const [claimCount24h, setClaimCount24h] = useState(1);
  const [fraudResult, setFraudResult] = useState<FraudEvaluationResult | null>(null);
  const [fraudSource, setFraudSource] = useState<'oracle' | 'local-fallback' | null>(null);

  // Actuarial pricing quote state
  const [coverageDays, setCoverageDays] = useState(7);
  const [quoteResult, setQuoteResult] = useState<PricingQuoteResult | null>(null);

  const preset = TRIGGER_PRESETS.find((t) => t.id === selectedTrigger) ?? TRIGGER_PRESETS[0];
  const zone = CHENNAI_ZONES.find((z) => z.id === selectedZoneId) ?? CHENNAI_ZONES[0];

  const handleSelectTrigger = (id: (typeof TRIGGER_PRESETS)[number]['id']) => {
    setSelectedTrigger(id);
    const next = TRIGGER_PRESETS.find((t) => t.id === id);
    if (next) setMagnitude(next.defaultMagnitude);
  };

  const handleRunSimulation = async () => {
    setSubmitting(true);
    try {
      if (clerkToken.trim().length > 0) {
        const res = await triggerSandboxSimulation(
          {
            zone_id: selectedZoneId,
            trigger_type: selectedTrigger,
            magnitude,
          },
          clerkToken
        );
        setSimLog((prev) => [
          {
            id: res.event.id,
            zoneName: res.event.zone_name,
            triggerType: res.event.name,
            magnitude: res.event.actual_value,
            unit: res.event.unit,
            status: res.event.status,
            payoutLakhs: res.event.estimated_payout_lakhs,
            mode: 'RUST_ORACLE_AUTHENTICATED',
            timestamp: res.event.timestamp,
          },
          ...prev,
        ]);
        toast.success(`Authenticated sandbox trigger logged: ${res.event.id}`);
      } else {
        const breached = magnitude > preset.threshold;
        const payoutLakhs = breached
          ? Math.round(((zone.sandboxPolicies * preset.payoutInr) / 100_000) * 100) / 100
          : 0;
        setSimLog((prev) => [
          {
            id: `PREVIEW-${Date.now().toString().slice(-6)}`,
            zoneName: zone.name,
            triggerType: preset.label,
            magnitude,
            unit: preset.unit,
            status: breached ? 'TRIGGERED' : 'NORMAL',
            payoutLakhs,
            mode: 'LOCAL_ACTUARIAL_PREVIEW',
            timestamp: new Date().toISOString(),
          },
          ...prev,
        ]);
        toast.info('Local actuarial preview calculated (supply an INSURER Clerk JWT to commit to the Rust Oracle ledger).');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Simulation failed';
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleEvaluateFraud = async () => {
    try {
      const result = await evaluateFraudRules({
        gyroscope_variance: gyroVariance,
        ip_to_gps_distance_km: ipGpsKm,
        html5_accuracy_meters: accuracyM,
        device_claim_count_24h: claimCount24h,
      });
      setFraudResult(result);
      setFraudSource('oracle');
    } catch {
      setFraudSource('local-fallback');
      // Exact deterministic parity fallback mirroring services/oracle-rs/src/fraud.rs
      const distKm = Number.isFinite(ipGpsKm) && ipGpsKm >= 0 ? ipGpsKm : 0;
      const roundedDist = Math.round(distKm * 100) / 100;
      if (gyroVariance === 0) {
        setFraudResult({ http_status: 403, outcome: 'REJECTED', rule_code: 'ERR_01', reason: 'Emulator detected', fraud_score: 0.95, computed_ip_gps_distance_km: roundedDist });
      } else if (distKm > 100) {
        setFraudResult({ http_status: 403, outcome: 'REJECTED', rule_code: 'ERR_02', reason: 'VPN or proxy detected', fraud_score: 0.9, computed_ip_gps_distance_km: roundedDist });
      } else if (claimCount24h > 2) {
        setFraudResult({ http_status: 403, outcome: 'REJECTED', rule_code: 'ERR_03', reason: 'Device farm detected', fraud_score: 0.92, computed_ip_gps_distance_km: roundedDist });
      } else if (accuracyM > 1500) {
        setFraudResult({ http_status: 202, outcome: 'MANUAL_AUDIT', rule_code: 'ERR_04', reason: 'Location unverified. Submit photo proof.', fraud_score: 0.62, computed_ip_gps_distance_km: roundedDist });
      } else {
        const clampedAcc = Math.min(Math.max(accuracyM, 0), 1500);
        const rawScore = (distKm / 100) * 0.15 + (clampedAcc / 1500) * 0.12;
        const lowRiskScore = Math.round(Math.min(Math.max(rawScore, 0.04), 0.28) * 100) / 100;
        setFraudResult({ http_status: 200, outcome: 'APPROVED', reason: 'Payout initiated.', fraud_score: lowRiskScore, computed_ip_gps_distance_km: roundedDist });
      }
    }
  };

  const handleComputeQuote = async () => {
    try {
      const res = await getPricingQuote({
        zone_ids: [selectedZoneId],
        coverage_days: coverageDays,
        rainfall_7d_mm: selectedTrigger === 'RAINFALL' ? magnitude : 12,
        aqi_level: selectedTrigger === 'AQI' ? magnitude : 95,
        cyclone_in_forecast: selectedTrigger === 'FLOOD',
        is_monsoon_season: true,
      });
      setQuoteResult(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach Rust Oracle for quote';
      toast.error(msg);
    }
  };

  return (
    <div className="space-y-10 pb-16">
      <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-5 flex items-start gap-4">
        <AlertTriangle className="size-5 text-amber-400 shrink-0 mt-0.5" />
        <div className="space-y-1">
          <p className="text-xs font-black uppercase tracking-widest text-amber-300">
            IRDAI Regulatory Sandbox Mode — Zero Retail Insurance Billing
          </p>
          <p className="text-xs text-white/75 leading-relaxed">
            State-changing simulation mutations against the Rust Oracle require a valid Clerk RS256 Bearer JWT with
            <code className="mx-1 px-1.5 py-0.5 rounded bg-black/40 text-amber-200">INSURER</code> or
            <code className="mx-1 px-1.5 py-0.5 rounded bg-black/40 text-amber-200">ADMIN</code> role.
            Without a token, this panel runs read-only client actuarial previews only.
          </p>
        </div>
      </div>

      {/* Parametric Disruption Simulator */}
      <section className="glass-strong rounded-3xl border border-white/10 p-6 md:p-8 space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-2xl font-display font-black text-white uppercase tracking-tight">
              Parametric Scenario Simulator
            </h2>
            <p className="text-xs text-muted-foreground uppercase tracking-widest mt-1">
              Test trigger thresholds & payout exposure across all 62 Chennai corridors
            </p>
          </div>
          <div className="flex items-center gap-2 text-[10px] font-black uppercase tracking-widest text-secondary">
            <Lock className="size-3.5" />
            Clerk RS256 JWKS Enforced Server-Side
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          {TRIGGER_PRESETS.map((item) => {
            const Icon = item.icon;
            const active = selectedTrigger === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectTrigger(item.id)}
                className={`p-4 rounded-2xl border text-left transition-all ${
                  active
                    ? 'bg-primary/15 border-primary text-white'
                    : 'bg-white/[0.03] border-white/10 text-white/60 hover:text-white'
                }`}
              >
                <Icon className={`size-5 mb-2 ${active ? 'text-primary' : 'text-secondary'}`} />
                <p className="text-xs font-black uppercase">{item.label}</p>
                <p className="text-[10px] opacity-70 mt-1">
                  &gt; {item.threshold} {item.unit} · ₹{item.payoutInr}
                </p>
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <label className="space-y-2 block">
            <span className="text-[10px] font-black uppercase tracking-widest text-white/60">
              Chennai Zone ({CHENNAI_ZONES.length} total)
            </span>
            <select
              value={selectedZoneId}
              onChange={(e) => setSelectedZoneId(e.target.value)}
              className="w-full h-11 rounded-xl bg-[#0e0e16] border border-white/15 px-3 text-sm text-white"
            >
              {CHENNAI_ZONES.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.id} — {z.name} ({z.tier})
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-2 block">
            <span className="text-[10px] font-black uppercase tracking-widest text-white/60">
              Simulated Magnitude ({preset.unit})
            </span>
            <Input
              type="number"
              step="0.5"
              value={magnitude}
              onChange={(e) => setMagnitude(Number(e.target.value))}
              className="h-11 bg-[#0e0e16] border-white/15 text-white"
            />
          </label>

          <label className="space-y-2 block">
            <span className="text-[10px] font-black uppercase tracking-widest text-white/60">
              Insurer Clerk Bearer JWT (optional)
            </span>
            <Input
              type="password"
              placeholder="Paste RS256 Bearer token to write to Rust Oracle"
              value={clerkToken}
              onChange={(e) => setClerkToken(e.target.value)}
              className="h-11 bg-[#0e0e16] border-white/15 text-white"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <Button
            onClick={handleRunSimulation}
            disabled={submitting}
            className="h-11 px-6 rounded-xl bg-primary hover:bg-primary/90 text-white font-black uppercase text-xs tracking-widest gap-2"
          >
            <Play className="size-4" />
            {clerkToken.trim() ? 'Fire Authenticated Sandbox Trigger' : 'Run Local Actuarial Preview'}
          </Button>
          <Button
            variant="outline"
            onClick={handleComputeQuote}
            className="h-11 px-6 rounded-xl border-white/15 text-white font-black uppercase text-xs tracking-widest gap-2"
          >
            <Calculator className="size-4" />
            Request Rust Pricing Quote ({coverageDays}d)
          </Button>
          <div className="flex items-center gap-2 ml-auto">
            {[1, 3, 7].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setCoverageDays(d)}
                className={`px-3 py-1.5 rounded-lg text-[10px] font-black uppercase border ${
                  coverageDays === d
                    ? 'bg-secondary/20 border-secondary text-secondary'
                    : 'border-white/10 text-white/50'
                }`}
              >
                {d}D
              </button>
            ))}
          </div>
        </div>

        {quoteResult && (
          <div className="rounded-2xl bg-secondary/10 border border-secondary/30 p-4 grid grid-cols-2 md:grid-cols-4 gap-4 text-xs">
            <div>
              <p className="text-[10px] uppercase text-white/50">Formula</p>
              <p className="font-black text-white">{quoteResult.formula_version}</p>
            </div>
            <div>
              <p className="text-[10px] uppercase text-white/50">Risk Tier</p>
              <p className="font-black text-secondary">{quoteResult.risk_tier}</p>
            </div>
            <div>
              <p className="text-[10px] uppercase text-white/50">Sandbox Quote</p>
              <p className="font-black text-white">₹{quoteResult.final_premium_inr}</p>
            </div>
            <div>
              <p className="text-[10px] uppercase text-white/50">Weather Load</p>
              <p className="font-black text-white">{quoteResult.weather_loading_factor}x</p>
            </div>
          </div>
        )}

        {simLog.length > 0 && (
          <div className="space-y-2 pt-2 border-t border-white/10">
            <p className="text-[10px] font-black uppercase tracking-widest text-white/50">
              Sandbox Event Ledger
            </p>
            {simLog.slice(0, 6).map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-white/[0.03] border border-white/10 text-xs"
              >
                <div className="flex items-center gap-3">
                  <span className="font-mono text-secondary">{item.id}</span>
                  <span className="font-bold text-white">{item.zoneName}</span>
                  <span className="text-white/70">
                    {item.triggerType}: {item.magnitude} {item.unit}
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-[10px] uppercase px-2 py-0.5 rounded bg-white/10 text-white/80">
                    {item.mode}
                  </span>
                  <span className="font-black text-primary">₹{item.payoutLakhs}L</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Anti-Spoofing Fraud Evaluator (ERR_01..ERR_04) */}
      <section className="glass-strong rounded-3xl border border-white/10 p-6 md:p-8 space-y-6">
        <div>
          <h2 className="text-2xl font-display font-black text-white uppercase tracking-tight">
            Deterministic Anti-Spoofing Evaluator (ERR_01 - ERR_04)
          </h2>
          <p className="text-xs text-muted-foreground uppercase tracking-widest mt-1">
            Rust-ported heuristic rules verified against legacy fraud_rules.py parity
          </p>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <label className="space-y-1.5 block">
            <span className="text-[10px] font-black uppercase text-white/60">Gyroscope Variance</span>
            <Input type="number" step="0.05" value={gyroVariance} onChange={(e) => setGyroVariance(Number(e.target.value))} className="bg-[#0e0e16] border-white/15 text-white" />
          </label>
          <label className="space-y-1.5 block">
            <span className="text-[10px] font-black uppercase text-white/60">IP-to-GPS Delta (km)</span>
            <Input type="number" step="1" value={ipGpsKm} onChange={(e) => setIpGpsKm(Number(e.target.value))} className="bg-[#0e0e16] border-white/15 text-white" />
          </label>
          <label className="space-y-1.5 block">
            <span className="text-[10px] font-black uppercase text-white/60">GPS Accuracy (m)</span>
            <Input type="number" step="50" value={accuracyM} onChange={(e) => setAccuracyM(Number(e.target.value))} className="bg-[#0e0e16] border-white/15 text-white" />
          </label>
          <label className="space-y-1.5 block">
            <span className="text-[10px] font-black uppercase text-white/60">Device Claims (24h)</span>
            <Input type="number" step="1" value={claimCount24h} onChange={(e) => setClaimCount24h(Number(e.target.value))} className="bg-[#0e0e16] border-white/15 text-white" />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <Button
            onClick={handleEvaluateFraud}
            className="h-10 px-5 rounded-xl bg-secondary text-white font-black uppercase text-xs tracking-widest"
          >
            Evaluate Telemetry
          </Button>
          {fraudResult && (
            <div className="flex items-center gap-3 px-4 py-2 rounded-xl border border-white/15 bg-white/[0.04] text-xs">
              {fraudResult.outcome === 'APPROVED' ? (
                <CheckCircle2 className="size-4 text-emerald-400" />
              ) : (
                <XCircle className="size-4 text-rose-400" />
              )}
              <span className="font-black text-white">
                {fraudSource === 'local-fallback'
                  ? `LOCAL FALLBACK · ${fraudResult.outcome}`
                  : `ORACLE HTTP ${fraudResult.http_status} · ${fraudResult.outcome}`}
                {fraudResult.rule_code ? ` (${fraudResult.rule_code})` : ''}
              </span>
              <span className="text-white/70">{fraudResult.reason}</span>
              <span className="font-mono text-secondary">score {fraudResult.fraud_score}</span>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
