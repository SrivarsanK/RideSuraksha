"use client";

import React, { useState, useEffect, Suspense } from "react";
import Link from "next/link";
import { useRouter, usePathname } from "next/navigation";
import { useUser } from "@clerk/nextjs";
import { ArrowRight, ShieldCheck, BadgeCheck } from "lucide-react";
import { Translate } from "@/components/ui/translate";
import { useLanguage } from "@/contexts/LanguageContext";
import { Button } from "@/components/ui/button";
import { StepIndicator } from "@/components/enrollment/StepIndicator";
import { motion, AnimatePresence } from "framer-motion";
import { PartnerSelectionStep } from "@/components/enrollment/steps/PartnerSelectionStep";
import { PartnerIdStep } from "@/components/enrollment/steps/PartnerIdStep";
import { IdentityStep } from "@/components/enrollment/steps/IdentityStep";
import { ZoneSelectionStep } from "@/components/enrollment/steps/ZoneSelectionStep";
import { RideSurakshaStep } from "@/components/enrollment/steps/RideSurakshaStep";
import { UpiAutopayStep } from "@/components/enrollment/steps/UpiAutopayStep";
import { createAnonymizedWorkerToken } from "@/data/chennaiZones";
import {
  getWorkerPendingUpiStorageKey,
  getWorkerUpiStorageKey,
} from "@/lib/api";
import { completeOnboarding } from "./actions";

const PARTNER_LOGOS: Record<string, string> = {
  swiggy: "/logos/swiggy.png",
  zomato: "/logos/zomato.png",
  uber: "/logos/uber.svg",
  rapido: "/logos/rapido.png",
  zepto: "/logos/zepto.png",
  porter: "/logos/porter.png",
};

interface SandboxPolicySelection {
  planName: string;
  premium: number;
  days: number;
  zonesCovered: number;
  sandboxMode: boolean;
}

export default function EnrollmentWizardPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-background flex items-center justify-center">
          <div className="animate-spin size-8 border-4 border-primary border-t-transparent rounded-full" />
        </div>
      }
    >
      <EnrollmentWizard />
    </Suspense>
  );
}

function EnrollmentWizard() {
  const { user, isLoaded } = useUser();
  const [step, setStep] = useState(1);
  const [scrolled, setScrolled] = useState(false);
  const { language, t } = useLanguage();
  const pathname = usePathname();
  const router = useRouter();

  const [formData, setFormData] = useState({
    partner: "",
    workerToken: "",
    mobile: "",
    permissions: { location: true, notification: true },
    zones: [] as string[],
    policy: null as SandboxPolicySelection | null,
    sandboxPayoutHandle: "",
  });
  const [completionError, setCompletionError] = useState<string | null>(null);
  const [completing, setCompleting] = useState(false);

  useEffect(() => {
    const handleScroll = () => setScrolled(window.scrollY > 20);
    window.addEventListener("scroll", handleScroll);
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  const nextStep = () => {
    setStep((prev) => prev + 1);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const prevStep = () => {
    setStep((prev) => Math.max(1, prev - 1));
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <div className="min-h-screen bg-background text-foreground font-sans relative overflow-x-hidden selection:bg-primary/30">
      <div className="fixed inset-0 pointer-events-none z-0">
        <div className="absolute top-1/4 left-1/4 w-[600px] h-[600px] bg-secondary/10 rounded-full blur-[120px] animate-glow-pulse" />
        <div className="absolute bottom-1/4 right-1/4 w-[500px] h-[500px] bg-primary/10 rounded-full blur-[100px] animate-glow-pulse" />
      </div>

      <nav
        className={`fixed top-0 w-full z-50 transition-all duration-300 ${
          scrolled ? "glass-subtle border-b border-white/5 py-4" : "bg-transparent py-7"
        }`}
      >
        <div className="container mx-auto px-6 max-w-7xl flex items-center justify-between">
          <Link href="/" className="flex items-center gap-3 group">
            <div className="size-10 rounded-xl bg-primary flex items-center justify-center shadow-[0_0_15px_rgba(255,70,37,0.3)] rotate-6 group-hover:rotate-0 transition-transform duration-500">
              <ShieldCheck className="size-6 text-white" strokeWidth={2.5} />
            </div>
            <div className="flex flex-col gap-0 leading-tight">
              <span className="text-2xl font-display font-black tracking-tight text-foreground whitespace-nowrap uppercase">
                Ride<span className="text-primary italic">Suraksha</span>
              </span>
              <span className="text-[8px] font-bold tracking-[0.2em] text-muted-foreground uppercase opacity-60 hidden sm:block">
                IRDAI Sandbox Companion
              </span>
            </div>
          </Link>

          <div className="flex items-center gap-6">
            <div className="flex bg-white/5 rounded-full p-0.5 border border-white/10">
              <button
                type="button"
                onClick={() => router.push(pathname.replace(`/${language}`, "/en"))}
                className={`text-[10px] uppercase tracking-widest px-3 py-1.5 rounded-full transition-all duration-300 ${
                  language === "en" ? "bg-primary text-white font-black" : "text-white/40 hover:text-white"
                }`}
              >
                EN
              </button>
              <button
                type="button"
                onClick={() => router.push(pathname.replace(`/${language}`, "/ta"))}
                className={`text-[10px] uppercase tracking-widest px-3 py-1.5 rounded-full transition-all duration-300 ${
                  language === "ta" ? "bg-primary text-white font-black" : "text-white/40 hover:text-white"
                }`}
              >
                தமிழ்
              </button>
            </div>

            <Link href="/">
              <Button
                variant="ghost"
                size="sm"
                className="hidden sm:flex text-white/50 hover:text-white text-xs font-bold tracking-widest uppercase border-none hover:bg-white/5"
              >
                <Translate text="common.exitFlow" />
              </Button>
            </Link>
          </div>
        </div>
      </nav>

      <main className="container mx-auto px-6 pt-32 pb-24 relative max-w-7xl min-h-[calc(100vh-100px)] flex flex-col items-center">
        {step < 7 && (
          <motion.div initial={{ opacity: 0, y: -20 }} animate={{ opacity: 1, y: 0 }} className="w-full text-center mb-12">
            <h4 className="text-secondary font-black text-[10px] tracking-[0.3em] uppercase mb-4 opacity-80">
              <Translate text="onboarding.noGovtIdHeader" />
            </h4>
            <h1 className="text-4xl md:text-5xl font-display font-black text-white tracking-tighter mb-8 leading-tight uppercase">
              <Translate text="onboarding.getProtected" /> <span className="text-white/20 px-2">/</span>
              <span className="text-primary italic">
                <Translate text="common.step" /> {step}
              </span>
            </h1>
            <StepIndicator currentStep={step} />
          </motion.div>
        )}

        <div className="w-full relative">
          <AnimatePresence mode="wait">
            {step === 1 && (
              <motion.div key="step1" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
                <PartnerSelectionStep
                  selectedPartner={formData.partner}
                  onNext={(p) => {
                    setFormData({ ...formData, partner: p });
                    nextStep();
                  }}
                />
              </motion.div>
            )}

            {step === 2 && (
              <motion.div key="step2" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
                <PartnerIdStep
                  partnerName={formData.partner}
                  onNext={(rawId) => {
                    const workerToken = createAnonymizedWorkerToken(formData.partner, rawId);
                    setFormData({ ...formData, workerToken });
                    nextStep();
                  }}
                  onBack={prevStep}
                />
              </motion.div>
            )}

            {step === 3 && (
              <motion.div key="step3" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
                <IdentityStep
                  initialMobile={formData.mobile}
                  onNext={(data) => {
                    setFormData({
                      ...formData,
                      mobile: data.mobile,
                      permissions: { location: data.location, notification: data.notification },
                    });
                    nextStep();
                  }}
                  onBack={prevStep}
                />
              </motion.div>
            )}

            {step === 4 && (
              <motion.div key="step4" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
                <ZoneSelectionStep
                  initialSelected={formData.zones}
                  onNext={(z) => {
                    setFormData({ ...formData, zones: z });
                    nextStep();
                  }}
                  onBack={prevStep}
                />
              </motion.div>
            )}

            {step === 5 && (
              <motion.div key="step5" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
                <RideSurakshaStep
                  selectedZones={formData.zones}
                  onNext={(policy) => {
                    setFormData({ ...formData, policy });
                    nextStep();
                  }}
                  onBack={prevStep}
                />
              </motion.div>
            )}

            {step === 6 && (
              <motion.div key="step6" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
                <UpiAutopayStep
                  initialUpi={formData.sandboxPayoutHandle}
                  amount={formData.policy?.premium || 25}
                  mobile={formData.mobile}
                  onNext={(handle) => {
                    setFormData({ ...formData, sandboxPayoutHandle: handle });
                    nextStep();
                  }}
                  onBack={prevStep}
                />
              </motion.div>
            )}

            {step === 7 && (
              <motion.div
                key="step7"
                initial={{ opacity: 0, scale: 0.94 }}
                animate={{ opacity: 1, scale: 1 }}
                className="w-full max-w-2xl mx-auto flex flex-col items-center text-center py-16 glass-strong card-glow rounded-[40px] relative overflow-hidden px-8"
              >
                <div className="w-28 h-28 rounded-full bg-primary/10 border-4 border-primary/20 flex items-center justify-center mb-8">
                  <BadgeCheck className="w-16 h-16 text-primary" />
                </div>

                <h2 className="text-4xl font-display uppercase font-black text-white mb-4 tracking-tight">
                  <Translate text="onboarding.profileReadyTitle" />
                </h2>
                <p className="text-sm text-muted-foreground max-w-md mx-auto mb-8 leading-relaxed">
                  <Translate text="onboarding.profileReadyDesc" />
                </p>

                <div className="glass-subtle border border-white/5 rounded-[24px] p-6 w-full max-w-md mb-10 text-left space-y-3 text-xs">
                  <div className="flex items-center justify-between border-b border-white/5 pb-3">
                    <span className="uppercase text-white/40 font-black">
                      <Translate text="onboarding.summaryWorkerToken" />
                    </span>
                    <span className="font-mono text-secondary font-bold">{formData.workerToken}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="uppercase text-white/40 font-black">
                      <Translate text="onboarding.summaryPartner" />
                    </span>
                    <div className="flex items-center gap-2">
                      {PARTNER_LOGOS[formData.partner] && (
                        <img src={PARTNER_LOGOS[formData.partner]} alt={formData.partner} className="w-5 h-5 object-contain" />
                      )}
                      <span className="text-white font-bold capitalize">{formData.partner}</span>
                    </div>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="uppercase text-white/40 font-black">
                      <Translate text="onboarding.summaryZones" />
                    </span>
                    <span className="text-white font-bold">{formData.zones.join(", ")}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="uppercase text-white/40 font-black">
                      <Translate text="onboarding.summaryEstimate" />
                    </span>
                    <span className="text-primary font-black">
                      ₹{formData.policy?.premium || 25} <Translate text="onboarding.summarySimulatedSuffix" />
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="uppercase text-white/40 font-black">
                      <Translate text="onboarding.summaryUpi" />
                    </span>
                    <span className="text-white font-bold">{formData.sandboxPayoutHandle}</span>
                  </div>
                </div>

                {completionError && (
                  <div role="alert" className="w-full max-w-md mb-4 space-y-3">
                    <p className="rounded-2xl bg-rose-500/15 border border-rose-500/30 p-3 text-xs font-bold text-rose-300">
                      {completionError}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        setCompletionError(null);
                        setStep(4);
                        window.scrollTo({ top: 0, behavior: "smooth" });
                      }}
                      className="w-full h-11 rounded-full border-white/15 bg-white/5 text-white hover:bg-white/10 font-black uppercase tracking-widest text-xs"
                    >
                      <Translate text="onboarding.editZonesButton" />
                    </Button>
                  </div>
                )}

                <Button
                  disabled={completing || !isLoaded}
                  onClick={async () => {
                    setCompleting(true);
                    setCompletionError(null);
                    try {
                      const res = await completeOnboarding({
                        zones: formData.zones,
                        partner: formData.partner,
                        workerToken: formData.workerToken,
                      });
                      if (!res?.success) {
                        setCompletionError(res?.error || t("onboarding.completionFailedError"));
                        return;
                      }
                      try {
                        localStorage.setItem(
                          getWorkerUpiStorageKey(user?.id),
                          formData.sandboxPayoutHandle
                        );
                        localStorage.removeItem(getWorkerPendingUpiStorageKey(user?.id));
                      } catch {
                        // non-fatal if storage unavailable
                      }
                      window.location.href = `/${language}/dashboard`;
                    } catch {
                      setCompletionError(t("onboarding.completionFailedError"));
                    } finally {
                      setCompleting(false);
                    }
                  }}
                  className="w-full max-w-md h-14 bg-primary hover:bg-primary/90 text-white font-black uppercase tracking-widest text-sm rounded-full flex items-center justify-center gap-3 border-none"
                >
                  <Translate text="onboarding.goToDashboard" /> <ArrowRight className="w-5 h-5" />
                </Button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </main>

      <footer className="py-10 bg-transparent text-center border-t border-white/5">
        <p className="text-white/30 text-[10px] font-black tracking-[0.2em] uppercase">
          <Translate text="onboarding.footerNotice" />
        </p>
      </footer>
    </div>
  );
}
