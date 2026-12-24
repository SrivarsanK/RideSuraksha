import type { Metadata } from "next";
import { Inter, JetBrains_Mono, Nunito } from "next/font/google";
import "./globals.css";
import { cn } from "@/lib/utils";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AppShell } from "@/components/AppShell";
import { Toaster } from "sonner";
import { SocketProvider } from "@/components/providers/socket-provider";

const inter = Inter({ variable: "--font-sans", subsets: ["latin"] });
const jetbrainsMono = JetBrains_Mono({ variable: "--font-mono", subsets: ["latin"] });
const nunito = Nunito({ weight: ["400", "700", "900"], variable: "--font-display", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "RideSuraksha | B2B Parametric Risk-Map & IRDAI Sandbox Console",
  description:
    "Live Open-Meteo weather and AQI risk oracle across 62 Chennai corridors with deterministic IRDAI Regulatory Sandbox parametric simulation.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={cn(inter.variable, jetbrainsMono.variable, nunito.variable, "dark", "scroll-smooth")}
    >
      <body className="antialiased min-h-screen bg-background text-foreground font-sans selection:bg-primary/30 overflow-x-hidden">
        <TooltipProvider>
          <SocketProvider>
            <AppShell>{children}</AppShell>
          </SocketProvider>
          <Toaster position="top-right" richColors theme="dark" closeButton />
        </TooltipProvider>
      </body>
    </html>
  );
}
