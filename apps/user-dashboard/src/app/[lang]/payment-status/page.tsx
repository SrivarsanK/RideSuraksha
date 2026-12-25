"use client";

import Link from "next/link";
import { AlertTriangle, ArrowLeft } from "lucide-react";
import { useLanguage } from "@/contexts/LanguageContext";
import { Translate } from "@/components/ui/translate";
import { Button } from "@/components/ui/button";

/**
 * Legacy PhonePe return endpoint retired under IRDAI Regulatory Sandbox scope.
 * Live retail payment checkout is disabled; never marks onboarding complete from
 * unverified query parameters.
 */
export default function PaymentStatusPage() {
  const { language } = useLanguage();

  return (
    <div className="min-h-screen bg-background flex flex-col items-center justify-center px-6 text-center text-white">
      <div className="max-w-md w-full glass-strong border border-amber-500/30 rounded-[36px] p-10 space-y-6">
        <div className="w-16 h-16 rounded-3xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center mx-auto">
          <AlertTriangle className="w-8 h-8 text-amber-400" />
        </div>
        <h1 className="text-2xl font-display font-black uppercase tracking-tight">
          <Translate text="onboarding.upiSandboxNoticeTitle" />
        </h1>
        <p className="text-xs text-white/75 leading-relaxed">
          <Translate text="policy.sandboxNoBillingBanner" />
        </p>
        <Link href={`/${language}/onboarding`} className="block">
          <Button className="w-full h-12 rounded-2xl bg-primary hover:bg-primary/90 text-white font-black uppercase tracking-widest text-xs gap-2">
            <ArrowLeft className="w-4 h-4" />
            <Translate text="onboarding.enrollmentTitle" />
          </Button>
        </Link>
      </div>
    </div>
  );
}
