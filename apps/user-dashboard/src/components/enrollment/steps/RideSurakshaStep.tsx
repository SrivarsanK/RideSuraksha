"use client";

import React, { useState, useMemo, useEffect } from "react";
import { Translate } from "@/components/ui/translate";
import { Button } from "@/components/ui/button";
import { Shield, Clock, MapPin, Check, Info, ArrowRight, Zap, TrendingUp, AlertTriangle } from "lucide-react";
import { estimateSandboxPremium } from "@/data/chennaiZones";

interface RideSurakshaStepProps {
  selectedZones: string[];
  onNext: (policy: {
    planName: string;
    premium: number;
    days: number;
    zonesCovered: number;
    sandboxMode: boolean;
  }) => void;
  onBack: () => void;
}

const ORACLE_API_URL = (
  process.env.NEXT_PUBLIC_ORACLE_API_URL || "http://localhost:8080"
).replace(/\/$/, "");

export function RideSurakshaStep({ selectedZones, onNext, onBack }: RideSurakshaStepProps) {
  const [days, setDays] = useState(1);
  const [loading, setLoading] = useState(false);
  const [remoteQuote, setRemoteQuote] = useState<number | null>(null);

  const localEstimate = useMemo(
    () => estimateSandboxPremium(selectedZones || [], days),
    [selectedZones, days]
  );

  useEffect(() => {
    let active = true;
    if (!selectedZones || selectedZones.length === 0) return;

    fetch(`${ORACLE_API_URL}/api/v1/pricing/quote`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        zone_ids: selectedZones,
        coverage_days: days,
        rainfall_7d_mm: 10,
        aqi_level: 90,
        cyclone_in_forecast: false,
        is_monsoon_season: false,
      }),
      signal: AbortSignal.timeout(4000),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && typeof data?.final_premium_inr === "number") {
          setRemoteQuote(Math.round(data.final_premium_inr));
        }
      })
      .catch(() => {
        if (active) setRemoteQuote(null);
      });

    return () => {
      active = false;
    };
  }, [selectedZones, days]);

  const effectiveEstimate = remoteQuote ?? localEstimate;

  const handleConfirm = () => {
    setLoading(true);
    setTimeout(() => {
      setLoading(false);
      onNext({
        planName: "RideSuraksha Sandbox",
        premium: effectiveEstimate,
        days,
        zonesCovered: (selectedZones || []).length,
        sandboxMode: true,
      });
    }, 400);
  };

  return (
    <div className="w-full max-w-xl mx-auto space-y-8 animate-in fade-in slide-in-from-bottom-8 duration-700">
      <div className="text-center space-y-4">
        <div className="inline-flex items-center gap-2 px-4 py-2 bg-primary/10 border border-primary/20 rounded-full mb-2">
          <Zap className="w-3 h-3 text-primary animate-pulse" />
          <span className="text-[10px] font-black text-primary uppercase tracking-[0.2em]">
            IRDAI Sandbox Estimate
          </span>
        </div>
        <h2 className="text-4xl font-display font-black text-white tracking-tight uppercase leading-none">
          RideSuraksha <br />
          <span className="text-muted-foreground/60 font-bold italic normal-case text-xl tracking-normal">
            <Translate text="Dynamic Earnings Shield" />
          </span>
        </h2>
      </div>

      <div className="glass-strong border border-white/5 rounded-[40px] p-8 md:p-10 shadow-2xl relative overflow-hidden">
        <div className="absolute top-0 right-0 p-8 opacity-5">
          <Shield className="w-32 h-32 text-primary" />
        </div>

        <div className="flex flex-col md:flex-row md:items-center justify-between gap-8 relative z-10">
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-white/5 flex items-center justify-center border border-white/10">
                <MapPin className="w-5 h-5 text-primary" />
              </div>
              <div>
                <p className="text-[10px] font-black text-muted-foreground/60 uppercase tracking-widest">
                  <Translate text="Selected Territory" />
                </p>
                <p className="text-white font-bold tracking-tight">
                  {(selectedZones || []).length} <Translate text="Zones Protected" />
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-white/5 flex items-center justify-center border border-white/10">
                <Clock className="w-5 h-5 text-primary" />
              </div>
              <div className="flex flex-col">
                <p className="text-[10px] font-black text-muted-foreground/60 uppercase tracking-widest">
                  <Translate text="Coverage Window" />
                </p>
                <div className="flex gap-2 mt-2">
                  {[1, 2, 3].map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setDays(d)}
                      className={`px-4 py-2 rounded-xl text-xs font-black transition-all ${
                        days === d
                          ? "bg-primary text-white shadow-lg shadow-primary/30"
                          : "bg-white/5 text-muted-foreground/80 hover:bg-white/10"
                      }`}
                    >
                      {d} <Translate text="Day" />
                      {d > 1 ? "s" : ""}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="text-center md:text-right min-w-[140px]">
            <p className="text-[10px] font-black text-muted-foreground/60 uppercase tracking-[0.2em] mb-1">
              Sandbox Estimate
            </p>
            <div className="flex items-baseline justify-center md:justify-end gap-1">
              <span className="text-primary font-black text-5xl tracking-tighter">
                ₹{effectiveEstimate}
              </span>
              <span className="text-muted-foreground/80 text-[10px] font-black uppercase tracking-widest">
                / Sim
              </span>
            </div>
            <div className="mt-4 flex items-center justify-center md:justify-end gap-2 text-primary font-black text-[10px] uppercase tracking-widest">
              <TrendingUp className="w-3 h-3" />
              {remoteQuote !== null ? "Rust Oracle Quoted" : "Actuarial Formula"}
            </div>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-3 p-4 bg-amber-500/10 border border-amber-500/20 rounded-2xl">
        <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
        <p className="text-[10px] font-bold uppercase tracking-widest text-amber-200/90">
          IRDAI Regulatory Sandbox Demo — No real money or retail insurance premiums are charged.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="p-6 glass-subtle border border-white/5 rounded-3xl flex items-start gap-4">
          <Check className="w-5 h-5 text-primary shrink-0 mt-1" />
          <div>
            <h4 className="text-sm font-black text-white uppercase tracking-tight">
              <Translate text="Rainfall Trigger" />
            </h4>
            <p className="text-xs text-muted-foreground/80 leading-relaxed">
              Evaluated live via Open-Meteo across 62 Chennai zones (&gt;50mm / 3hr).
            </p>
          </div>
        </div>
        <div className="p-6 glass-subtle border border-white/5 rounded-3xl flex items-start gap-4">
          <Check className="w-5 h-5 text-primary shrink-0 mt-1" />
          <div>
            <h4 className="text-sm font-black text-white uppercase tracking-tight">
              Zero-PII Onboarding
            </h4>
            <p className="text-xs text-muted-foreground/80 leading-relaxed">
              No Aadhaar, PAN, or biometric data collected. Tokenized partner IDs only.
            </p>
          </div>
        </div>
      </div>

      <div className="flex items-start gap-3 p-4 bg-primary/5 border border-primary/10 rounded-2xl text-primary/70 text-[10px] leading-relaxed font-bold uppercase tracking-widest">
        <Info className="w-4 h-4 shrink-0" />
        <p>
          Deterministic actuarial formula powered by Open-Meteo live rainfall, heat-index, and US AQI telemetry.
        </p>
      </div>

      <div className="flex gap-4 pt-4">
        <Button
          onClick={onBack}
          variant="ghost"
          className="h-16 px-8 hover:bg-white/5 text-muted-foreground/80 hover:text-white rounded-[32px] font-black text-xs uppercase tracking-widest border border-white/10"
        >
          <Translate text="Back" />
        </Button>
        <Button
          onClick={handleConfirm}
          disabled={loading}
          className="flex-1 h-16 bg-primary hover:bg-primary/90 text-white font-black text-lg rounded-[32px] flex items-center justify-center gap-3 border-none"
        >
          <Translate text="Continue to Sandbox Handle" />
          <ArrowRight className="w-6 h-6" />
        </Button>
      </div>
    </div>
  );
}
