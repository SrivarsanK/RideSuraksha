"use client";

import React from "react";

export default function HeroShield() {
  return (
    <div className="w-full h-full flex items-center justify-center pointer-events-none select-none">
      <svg
        viewBox="0 0 320 320"
        className="w-full h-full max-w-[320px] max-h-[320px] drop-shadow-[0_0_40px_rgba(255,70,37,0.28)]"
        aria-hidden="true"
      >
        <defs>
          <radialGradient id="workerOracleCore" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#ff4625" stopOpacity="0.85" />
            <stop offset="60%" stopColor="#ff4625" stopOpacity="0.2" />
            <stop offset="100%" stopColor="#00d8ff" stopOpacity="0" />
          </radialGradient>
        </defs>
        <circle cx="160" cy="160" r="130" fill="url(#workerOracleCore)" />
        <circle
          cx="160"
          cy="160"
          r="116"
          fill="none"
          stroke="#00d8ff"
          strokeOpacity="0.25"
          strokeWidth="1.5"
          strokeDasharray="6 6"
        />
        <polygon
          points="160,64 232,102 224,186 160,248 96,186 88,102"
          fill="#0d0d15"
          fillOpacity="0.72"
          stroke="#ff4625"
          strokeOpacity="0.7"
          strokeWidth="2"
        />
        <circle cx="160" cy="154" r="14" fill="#ff4625" />
      </svg>
    </div>
  );
}
