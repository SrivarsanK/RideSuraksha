"use client";

import React, { useState } from "react";
import { Smartphone, Loader2, ArrowRight, ShieldCheck, AlertTriangle } from "lucide-react";
import { Translate } from "@/components/ui/translate";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";

interface UpiAutopayStepProps {
  initialUpi?: string;
  amount: number;
  mobile: string;
  onNext: (upi: string) => void;
  onBack: () => void;
}

export function UpiAutopayStep({ initialUpi = "", amount, onNext, onBack }: UpiAutopayStepProps) {
  const [upi, setUpi] = useState(initialUpi || "rider.sandbox@upi");
  const [status, setStatus] = useState<"idle" | "verifying" | "success">("idle");
  const [error, setError] = useState("");

  const handleSaveSandboxHandle = () => {
    const trimmed = upi.trim();
    if (!trimmed.includes("@") || trimmed.length < 5) {
      setError("Enter a valid sandbox UPI handle (e.g. rider.sandbox@upi).");
      return;
    }
    setError("");
    setStatus("verifying");

    setTimeout(() => {
      if (typeof window !== "undefined") {
        localStorage.setItem("RideSuraksha_pending_upi", trimmed);
        localStorage.setItem("RideSuraksha_premiumAmount", amount.toString());
      }
      setStatus("success");
      setTimeout(() => onNext(trimmed), 350);
    }, 350);
  };

  return (
    <div className="w-full max-w-2xl mx-auto space-y-8 animate-in fade-in slide-in-from-bottom-5 duration-700">
      <div className="text-center space-y-4">
        <div className="w-16 h-16 rounded-3xl bg-primary/10 flex items-center justify-center mx-auto border border-primary/20">
          <Smartphone className="w-8 h-8 text-primary" />
        </div>
        <h2 className="text-4xl font-display font-black text-white tracking-tighter leading-tight uppercase italic">
          Sandbox Payout Handle
        </h2>
        <p className="text-xs text-muted-foreground/80 font-black uppercase tracking-[0.2em] max-w-md mx-auto leading-relaxed">
          Configure a simulated UPI handle for IRDAI Regulatory Sandbox payout previews.
        </p>
      </div>

      <Card className="glass-strong border-white/5 rounded-[40px] p-8 md:p-10 shadow-2xl space-y-6">
        <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/25 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
          <p className="text-xs text-amber-100/90 leading-relaxed">
            <strong>Sandbox Simulation Only:</strong> Live retail billing and real-money PhonePe autopay are disabled. Estimated sandbox plan value: ₹{amount}.
          </p>
        </div>

        <div className="space-y-3">
          <label className="text-[10px] font-black text-muted-foreground/80 uppercase tracking-[0.3em] block">
            Sandbox UPI Handle
          </label>
          <Input
            value={upi}
            onChange={(e) => setUpi(e.target.value)}
            placeholder="rider.sandbox@upi"
            className="h-14 rounded-2xl bg-white/5 border-white/10 text-white font-bold px-5"
          />
          {error && (
            <p className="text-xs font-bold text-rose-400">{error}</p>
          )}
        </div>

        <div className="flex flex-col sm:flex-row gap-4 pt-2">
          <Button
            onClick={onBack}
            variant="ghost"
            className="h-14 flex-1 rounded-2xl font-black text-xs uppercase text-muted-foreground/70 border border-white/10"
            disabled={status !== "idle"}
          >
            <Translate text="Back" />
          </Button>
          <Button
            onClick={handleSaveSandboxHandle}
            disabled={status !== "idle"}
            className="h-14 flex-[2] bg-primary hover:bg-primary/90 font-black text-sm uppercase tracking-widest rounded-2xl flex items-center justify-center gap-2 border-none"
          >
            {status === "verifying" ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin" />
                Linking Sandbox Handle...
              </>
            ) : status === "success" ? (
              <>
                <ShieldCheck className="w-5 h-5" />
                Sandbox Linked
              </>
            ) : (
              <>
                Complete Sandbox Enrollment
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </Button>
        </div>
      </Card>
    </div>
  );
}
