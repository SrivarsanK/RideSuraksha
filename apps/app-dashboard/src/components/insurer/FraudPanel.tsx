'use client';

import { useState } from 'react';
import { useDashboardStore } from '@/store/dashboardStore';
import { useFraudAlerts } from '@/hooks/useFraudAlerts';
import { resolveFlaggedClaim } from '@/services/api';
import { CheckCircle2, Fingerprint, Lock, ShieldEllipsis, AlertTriangle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from 'sonner';

const USE_MOCK = process.env.NEXT_PUBLIC_USE_MOCK === 'true';

export function FraudPanel() {
  const { loading, error, authRequired } = useFraudAlerts();
  const fraudAlerts = useDashboardStore((s) => s.fraudAlerts);
  const insurerBearerToken = useDashboardStore((s) => s.insurerBearerToken);
  const setInsurerBearerToken = useDashboardStore((s) => s.setInsurerBearerToken);
  const bumpFraudRefreshTick = useDashboardStore((s) => s.bumpFraudRefreshTick);
  const bumpFraudMutationGen = useDashboardStore((s) => s.bumpFraudMutationGen);
  const resolveFraudAlert = useDashboardStore((s) => s.resolveFraudAlert);
  const [tokenInput, setTokenInput] = useState(insurerBearerToken);
  const [pendingIds, setPendingIds] = useState<Set<string>>(() => new Set());

  const handleResolve = async (
    claimId: string,
    action: 'approve' | 'investigate' | 'reject'
  ) => {
    const decisionMap = {
      approve: 'APPROVED',
      investigate: 'INVESTIGATING',
      reject: 'REJECTED',
    } as const;

    if (pendingIds.has(claimId)) return;

    if (USE_MOCK) {
      resolveFraudAlert(claimId, action);
      return;
    }

    const token = insurerBearerToken.trim();
    if (!token) {
      toast.error('Provide an INSURER or ADMIN Clerk Bearer JWT before resolving fraud cases.');
      return;
    }

    setPendingIds((prev) => {
      const next = new Set(prev);
      next.add(claimId);
      return next;
    });

    try {
      await resolveFlaggedClaim(claimId, decisionMap[action], token);
      // Invalidate any in-flight pre-mutation queue GETs, apply resolution, and trigger authoritative re-sync.
      bumpFraudMutationGen();
      resolveFraudAlert(claimId, action);
      toast.success(`Fraud decision persisted to Rust Oracle: ${claimId} -> ${decisionMap[action]}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to commit fraud decision';
      toast.error(msg);
    } finally {
      setPendingIds((prev) => {
        const next = new Set(prev);
        next.delete(claimId);
        return next;
      });
    }
  };

  const handleConnectToken = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = tokenInput.trim();
    if (!trimmed) return;
    setInsurerBearerToken(trimmed);
    // Explicitly retry even if the submitted JWT matches the previously stored token.
    bumpFraudRefreshTick();
  };

  if (loading) {
    return (
      <div className="glass card-glow rounded-3xl border border-white/5 p-6 h-full animate-pulse flex flex-col gap-4">
        <div className="h-8 bg-white/5 rounded-xl w-1/2" />
        <div className="flex-1 bg-white/5 rounded-2xl" />
      </div>
    );
  }

  if (authRequired || error) {
    return (
      <div className="glass card-glow rounded-3xl border border-white/10 p-6 h-full flex flex-col justify-center space-y-5">
        <div className="flex items-center gap-3">
          <div className="size-10 rounded-xl bg-amber-500/15 flex items-center justify-center border border-amber-500/30">
            {error ? (
              <AlertTriangle className="size-5 text-amber-400" />
            ) : (
              <Lock className="size-5 text-amber-400" />
            )}
          </div>
          <div>
            <h4 className="text-base font-display font-black text-white uppercase tracking-tight">
              Insurer Authentication Required
            </h4>
            <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest mt-0.5">
              Protected Rust Oracle Fraud Queue (/api/v1/fraud/queue)
            </p>
          </div>
        </div>

        <p className="text-xs text-white/70 leading-relaxed">
          {error
            ? `Oracle rejected request: ${error}. Enter a valid Clerk RS256 Bearer JWT with INSURER or ADMIN role.`
            : 'Provide an INSURER or ADMIN Clerk RS256 Bearer JWT to read the protected fraud queue and commit resolutions to the durable Rust Oracle ledger.'}
        </p>

        <form onSubmit={handleConnectToken} className="space-y-3">
          <label htmlFor="insurer-fraud-jwt" className="sr-only">
            Insurer Clerk Bearer JWT
          </label>
          <Input
            id="insurer-fraud-jwt"
            type="password"
            placeholder="Paste Clerk RS256 Bearer JWT..."
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            className="bg-[#0e0e16] border-white/15 text-white text-xs h-10"
          />
          <Button
            type="submit"
            disabled={!tokenInput.trim()}
            className="w-full h-10 rounded-xl bg-primary hover:bg-primary/90 text-white text-[10px] font-black uppercase tracking-widest"
          >
            {error ? 'Retry Fraud Queue Connection' : 'Authenticate Fraud Queue'}
          </Button>
        </form>
      </div>
    );
  }

  if (fraudAlerts.length === 0) {
    return (
      <div className="glass card-glow rounded-3xl border border-success/20 p-8 h-full flex flex-col items-center justify-center text-center space-y-4">
        <div className="size-16 rounded-2xl bg-success/10 flex items-center justify-center shadow-lg neon-success mb-2">
          <CheckCircle2 className="size-8 text-success" />
        </div>
        <div>
          <h4 className="text-xl font-display font-black text-white uppercase tracking-tight">
            Queue Synchronized
          </h4>
          <p className="text-xs text-muted-foreground font-medium uppercase tracking-widest mt-2 opacity-60">
            All nodes reporting valid claim patterns.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full glass card-glow rounded-3xl border border-white/5 p-6 relative overflow-hidden group">
      <div className="absolute inset-0 bg-gradient-to-br from-danger/5 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-all duration-1000" />

      <header className="flex items-center justify-between mb-8 relative z-10">
        <div className="flex items-center gap-4">
          <div className="size-10 rounded-xl bg-danger/10 flex items-center justify-center shadow-lg neon-danger">
            <Fingerprint className="size-6 text-danger" />
          </div>
          <div>
            <h3 className="text-xl font-display font-black text-white uppercase tracking-tight leading-none">
              Security Queue
            </h3>
            <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-widest mt-1.5 opacity-50">
              Anomalous Activity Detection
            </p>
          </div>
        </div>
        <div className="px-3 py-1 rounded-full bg-danger/15 text-danger border border-danger/30 text-[9px] font-black uppercase tracking-widest neon-danger">
          {fraudAlerts.length} High Risk
        </div>
      </header>

      <div className="flex-1 overflow-y-auto pr-2 space-y-4 custom-scrollbar relative z-10">
        {fraudAlerts.map((alert) => {
          const isSevere = alert.fraudScore > 0.8;
          const config = isSevere
            ? { text: 'text-danger', border: 'border-danger/30', bg: 'bg-danger/10', glow: 'neon-danger' }
            : { text: 'text-warning', border: 'border-warning/30', bg: 'bg-warning/10', glow: 'neon-warning' };
          const busy = pendingIds.has(alert.id);

          return (
            <div
              key={alert.id}
              className="p-5 rounded-2xl glass-subtle border border-white/5 hover:border-white/10 transition-all group/item hover:translate-y-[-2px] duration-300"
            >
              <div className="flex justify-between items-start mb-4">
                <div className="flex flex-col">
                  <span className="text-white text-xs font-black uppercase tracking-widest leading-none">
                    {alert.id}
                  </span>
                  <span className="text-[9px] font-bold text-muted-foreground mt-1 opacity-50 uppercase tracking-widest">
                    {alert.type} · {alert.status}
                  </span>
                </div>
                <div
                  className={cn(
                    'px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-widest border flex items-center gap-1.5',
                    config.bg,
                    config.text,
                    config.border,
                    config.glow
                  )}
                >
                  <ShieldEllipsis className="size-3" />
                  Score {alert.fraudScore.toFixed(2)}
                </div>
              </div>

              <div className="flex justify-between items-center text-[10px] font-bold uppercase tracking-widest text-muted-foreground/60 mb-4 bg-white/5 px-3 py-2 rounded-lg">
                <div className="flex items-center gap-2">
                  <span className="text-secondary opacity-80">{alert.city}</span>
                  <span className="opacity-20">/</span>
                  <span>{alert.zone}</span>
                </div>
                <span className="text-white">₹{alert.claimAmountInr.toLocaleString('en-IN')}</span>
              </div>

              <p className="text-[11px] text-muted-foreground leading-relaxed font-medium mb-5 line-clamp-3">
                {alert.description}
              </p>

              <div className="flex items-center gap-2 mt-2 pt-4 border-t border-white/5">
                <Button
                  disabled={busy}
                  onClick={() => handleResolve(alert.id, 'approve')}
                  variant="ghost"
                  className="flex-1 h-9 rounded-xl glass-subtle text-success hover:bg-success/20 hover:text-success text-[9px] font-black uppercase tracking-widest border-white/5"
                >
                  Confirm
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => handleResolve(alert.id, 'investigate')}
                  variant="ghost"
                  className="flex-1 h-9 rounded-xl glass-subtle text-warning hover:bg-warning/20 hover:text-warning text-[9px] font-black uppercase tracking-widest border-white/5"
                >
                  Hold
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => handleResolve(alert.id, 'reject')}
                  variant="ghost"
                  className="flex-1 h-9 rounded-xl glass-subtle text-danger hover:bg-danger/20 hover:text-danger text-[9px] font-black uppercase tracking-widest border-white/5"
                >
                  Drop
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
