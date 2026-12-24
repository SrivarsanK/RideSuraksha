"use client";

import React, { useState, useMemo, useEffect } from "react";
import { Translate } from "@/components/ui/translate";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Search, MapPin, AlertTriangle, ArrowRight, PauseCircle } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { CHENNAI_ZONES, type ChennaiZone } from "@/data/chennaiZones";

interface ZoneSelectionStepProps {
  onNext: (selected: string[]) => void;
  onBack: () => void;
  initialSelected?: string[];
}

const SORTED_ZONES = [...CHENNAI_ZONES].sort((a, b) => a.name.localeCompare(b.name));
const ORACLE_API_URL = (
  process.env.NEXT_PUBLIC_ORACLE_API_URL || "http://localhost:8080"
).replace(/\/$/, "");

export function ZoneSelectionStep({
  onNext,
  onBack,
  initialSelected = [],
}: ZoneSelectionStepProps) {
  const [selectedZones, setSelectedZones] = useState<string[]>(initialSelected);
  const [pausedZoneIds, setPausedZoneIds] = useState<Set<string>>(() => new Set());
  const [searchQuery, setSearchQuery] = useState("");

  useEffect(() => {
    let active = true;
    fetch(`${ORACLE_API_URL}/api/v1/zones`, { signal: AbortSignal.timeout(4000) })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !Array.isArray(data?.zones)) return;
        const paused = new Set<string>(
          data.zones
            .filter((z: { id?: string; issuances_paused?: boolean }) => z?.issuances_paused && z?.id)
            .map((z: { id: string }) => z.id)
        );
        setPausedZoneIds(paused);
        if (paused.size > 0) {
          setSelectedZones((prev) => prev.filter((id) => !paused.has(id)));
        }
      })
      .catch(() => {
        // Standalone offline fallback
      });
    return () => {
      active = false;
    };
  }, []);

  const toggleZone = (id: string) => {
    if (pausedZoneIds.has(id)) return;
    setSelectedZones((prev) => {
      if (prev.includes(id)) {
        return prev.filter((zId) => zId !== id);
      }
      if (prev.length < 3) {
        return [...prev, id];
      }
      return prev;
    });
  };

  const groupedZones = useMemo(() => {
    const query = searchQuery.toLowerCase();
    const filtered = SORTED_ZONES.filter(
      (z) =>
        z.name.toLowerCase().includes(query) ||
        z.region.toLowerCase().includes(query) ||
        z.tier.toLowerCase().includes(query)
    );

    const groups: Record<string, ChennaiZone[]> = {};
    filtered.forEach((z) => {
      if (!groups[z.region]) groups[z.region] = [];
      groups[z.region].push(z);
    });

    return Object.keys(groups)
      .sort((a, b) => a.localeCompare(b))
      .map((region) => ({
        region,
        zones: groups[region],
      }));
  }, [searchQuery]);

  const getPriorityLabel = (index: number) => {
    switch (index) {
      case 0:
        return "Primary";
      case 1:
        return "Secondary";
      case 2:
        return "Tertiary";
      default:
        return "";
    }
  };

  return (
    <div className="w-full max-w-3xl mx-auto space-y-8 animate-in fade-in slide-in-from-bottom-8 duration-700">
      <div className="text-center space-y-4">
        <div className="w-20 h-20 rounded-3xl bg-primary/10 flex items-center justify-center mx-auto relative group">
          <MapPin className="w-10 h-10 text-primary drop-shadow-[0_0_15px_rgba(255,70,37,0.6)]" />
        </div>
        <h2 className="text-3xl font-display font-black text-white tracking-tight uppercase">
          <Translate text="Coverage Zones" /> <br />
          <span className="text-muted-foreground/80 font-bold italic normal-case text-lg tracking-normal">
            <Translate text="onboarding.primaryWorkZones" />
          </span>
        </h2>
      </div>

      {pausedZoneIds.size > 0 && (
        <div className="flex items-center gap-3 p-4 rounded-2xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-200">
          <PauseCircle className="w-4 h-4 text-amber-400 shrink-0" />
          <span>
            <Translate text="onboarding.pausedCorridorNote" />
          </span>
        </div>
      )}

      <div className="flex items-center gap-3 overflow-x-auto pb-4 pt-4 px-2 scrollbar-none min-h-[60px]">
        <AnimatePresence mode="popLayout">
          {selectedZones.length === 0 && (
            <motion.p
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="text-[10px] font-black text-muted-foreground/60 uppercase tracking-[0.3em] pl-4 italic"
            >
              <Translate text="onboarding.primaryWorkZones" />
            </motion.p>
          )}
          {selectedZones.map((zId, idx) => {
            const z = CHENNAI_ZONES.find((zone) => zone.id === zId);
            return (
              <motion.div
                key={zId}
                initial={{ opacity: 0, x: -10, scale: 0.9 }}
                animate={{ opacity: 1, x: 0, scale: 1 }}
                exit={{ opacity: 0, scale: 0.8 }}
                className="flex items-center gap-3 bg-white/5 border border-white/10 rounded-2xl px-5 py-2.5 shrink-0"
              >
                <div className="w-6 h-6 rounded-lg bg-primary flex items-center justify-center text-[11px] font-black text-white leading-none">
                  {idx + 1}
                </div>
                <span className="text-xs font-black text-white max-w-[140px] truncate uppercase tracking-tight">
                  {z?.name || zId}
                </span>
                <button
                  type="button"
                  onClick={() => toggleZone(zId)}
                  className="text-muted-foreground/60 hover:text-red-500 transition-colors"
                >
                  <AlertTriangle className="w-4 h-4 rotate-45" />
                </button>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>

      <div className="space-y-6">
        <div className="relative group">
          <Search className="absolute left-6 top-1/2 -translate-y-1/2 w-5 h-5 text-muted-foreground/60" />
          <Input
            placeholder="Search by Chennai zone, region, or tier (red/orange/green)..."
            className="bg-white/5 border-white/10 rounded-[32px] pl-16 h-16 text-base tracking-tight font-bold text-white placeholder:text-white/20"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        <div className="space-y-8 max-h-[460px] overflow-y-auto pr-4">
          {groupedZones.map((group) => (
            <div key={group.region} className="space-y-3">
              <h3 className="text-[10px] font-black uppercase tracking-[0.4em] text-white/30 px-4 flex items-center gap-4">
                <span>{group.region}</span>
                <div className="h-px bg-white/5 flex-1" />
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {group.zones.map((zone) => {
                  const isPaused = pausedZoneIds.has(zone.id);
                  const isSelected = selectedZones.includes(zone.id);
                  const priorityIndex = selectedZones.indexOf(zone.id);
                  const tierColor =
                    zone.tier === "RED"
                      ? "text-rose-400"
                      : zone.tier === "ORANGE"
                        ? "text-amber-400"
                        : "text-emerald-400";

                  return (
                    <motion.button
                      key={zone.id}
                      type="button"
                      disabled={isPaused}
                      whileHover={isPaused ? undefined : { scale: 1.01 }}
                      whileTap={isPaused ? undefined : { scale: 0.99 }}
                      onClick={() => toggleZone(zone.id)}
                      className={`p-5 bg-white/[0.03] border rounded-[28px] transition-all flex items-center justify-between text-left ${
                        isPaused
                          ? "border-amber-500/20 opacity-45 cursor-not-allowed"
                          : isSelected
                            ? "border-primary bg-primary/[0.08]"
                            : "border-white/5 hover:border-white/15"
                      }`}
                    >
                      <div>
                        <span
                          className={`text-sm font-black tracking-tight uppercase block ${
                            isSelected ? "text-primary" : "text-white"
                          }`}
                        >
                          {zone.name}
                        </span>
                        <span className={`text-[9px] font-black uppercase tracking-widest ${tierColor}`}>
                          {zone.id} · {zone.tier}
                        </span>
                      </div>
                      {isPaused ? (
                        <span className="px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-500/30 text-[9px] font-black uppercase text-amber-300">
                          <Translate text="onboarding.pausedCorridorBadge" />
                        </span>
                      ) : (
                        isSelected && (
                          <div className="w-8 h-8 rounded-xl bg-primary flex flex-col items-center justify-center text-white">
                            <span className="text-sm font-black leading-none">{priorityIndex + 1}</span>
                            <span className="text-[5px] font-black uppercase">
                              {getPriorityLabel(priorityIndex)}
                            </span>
                          </div>
                        )
                      )}
                    </motion.button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        <div className="flex gap-4 pt-4">
          <Button
            onClick={onBack}
            variant="ghost"
            className="h-16 px-8 hover:bg-white/5 text-muted-foreground/80 hover:text-white rounded-[32px] font-black text-xs uppercase tracking-widest border border-white/5"
          >
            <Translate text="common.back" />
          </Button>
          <Button
            onClick={() => onNext(selectedZones)}
            disabled={selectedZones.length === 0}
            className="flex-1 h-16 bg-primary hover:bg-primary/90 text-white font-black text-xl rounded-[32px] flex items-center justify-center gap-3 border-none disabled:opacity-30"
          >
            <Translate text="common.confirm" />
            <ArrowRight className="w-5 h-5" />
          </Button>
        </div>
      </div>
    </div>
  );
}
