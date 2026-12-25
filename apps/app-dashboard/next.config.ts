import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  async rewrites() {
    const apiBase =
      process.env.NEXT_PUBLIC_ORACLE_API_URL ||
      (process.env.NODE_ENV === "production" ? "" : "http://localhost:8080");

    if (!apiBase) {
      return [];
    }

    return [
      {
        source: "/api/v1/:path*",
        destination: `${apiBase.replace(/\/$/, "")}/api/v1/:path*`,
      },
    ];
  },
  experimental: {
    optimizePackageImports: [
      "lucide-react",
      "recharts",
      "d3",
      "@react-three/fiber",
      "@react-three/drei",
      "three",
      "animejs",
      "leaflet",
      "react-leaflet",
    ],
  },
  compiler: {
    removeConsole: process.env.NODE_ENV === "production",
  },
};

export default nextConfig;
