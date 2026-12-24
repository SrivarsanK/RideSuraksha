"use client";

import React from "react";

export default function HeroShield() {
  return (
    <div className="w-full h-full flex items-center justify-center pointer-events-none select-none">
      <svg
        viewBox="0 0 320 320"
        className="w-full h-full max-w-[320px] max-h-[320px] drop-shadow-[0_0_40px_rgba(0,216,255,0.25)]"
        aria-hidden="true"
      >
        <defs>
          <radialGradient id="oracleCore" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#ff4625" stopOpacity="0.85" />
            <stop offset="60%" stopColor="#ff4625" stopOpacity="0.2" />
            <stop offset="100%" stopColor="#00d8ff" stopOpacity="0" />
          </radialGradient>
        </defs>
        <circle cx="160" cy="160" r="130" fill="url(#oracleCore)" />
        <circle
          cx="160"
          cy="160"
          r="118"
          fill="none"
          stroke="#00d8ff"
          strokeOpacity="0.25"
          strokeWidth="1.5"
          strokeDasharray="6 6"
        />
        <circle
          cx="160"
          cy="160"
          r="84"
          fill="none"
          stroke="#ff4625"
          strokeOpacity="0.4"
          strokeWidth="1.5"
        />
        <polygon
          points="160,64 232,102 224,186 160,248 96,186 88,102"
          fill="#0d0d15"
          fillOpacity="0.72"
          stroke="#00d8ff"
          strokeOpacity="0.65"
          strokeWidth="2"
        />
        <polygon
          points="160,92 206,118 200,174 160,216 120,174 114,118"
          fill="#ff4625"
          fillOpacity="0.18"
          stroke="#ff4625"
          strokeOpacity="0.85"
          strokeWidth="2"
        />
        <circle cx="160" cy="154" r="14" fill="#ff4625" />
        <circle cx="244" cy="128" r="4" fill="#00d8ff" />
        <circle cx="76" cy="192" r="4" fill="#ff4625" />
      </svg>
    </div>
  );
}
