import { SandboxSimulator } from '@/components/insurer/SandboxSimulator';
import { Sparkles } from 'lucide-react';

export default function SimulatorPage() {
  return (
    <div className="max-w-[1500px] mx-auto px-6 md:px-10 py-10 space-y-10">
      <header className="space-y-4">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-lg glass-subtle text-[10px] font-black uppercase tracking-[0.12em] text-primary">
          <Sparkles className="size-3.5" />
          <span>IRDAI Regulatory Sandbox</span>
        </div>
        <h1 className="text-[clamp(2rem,5vw,3.5rem)] font-display font-black tracking-tighter text-foreground uppercase leading-[0.85]">
          Parametric <br /> <span className="text-primary italic">Sandbox Simulator</span>
        </h1>
        <p className="max-w-2xl text-sm md:text-base text-muted-foreground leading-relaxed font-medium">
          Deterministic parametric trigger stress-testing, actuarial pricing quotes, and anti-spoofing rule verification powered by the unified Rust Oracle engine.
        </p>
      </header>
      <SandboxSimulator />
    </div>
  );
}
