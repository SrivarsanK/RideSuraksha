'use client';

import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { LiveZoneTelemetry } from '@/lib/open-meteo-fallback';
import type { ZoneTier } from '@/data/chennaiZones';
import { useDashboardStore } from '@/store/dashboardStore';

const TIER_COLORS: Record<ZoneTier, string> = {
  RED: '#ff2d55',
  ORANGE: '#ffc800',
  GREEN: '#00c896',
};

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function buildPopupHtml(zone: LiveZoneTelemetry, isPaused: boolean): string {
  const color = TIER_COLORS[zone.tier] || '#6b7280';
  const tierLabel =
    zone.tier === 'RED'
      ? 'PRIORITY 1 · RED'
      : zone.tier === 'ORANGE'
        ? 'PRIORITY 2 · ORANGE'
        : 'PRIORITY 3 · GREEN';
  const cbStatus = isPaused ? 'PAUSED' : 'ACTIVE';
  const w = zone.weather;

  return `
    <div style="font-family: var(--font-display), system-ui, sans-serif; min-width: 260px; color: #f0f0f5; background: #0d0d12; border-radius: 1rem; border: 1px solid rgba(255,255,255,0.12); overflow: hidden;">
      <div style="background: ${color}18; border-bottom: 1px solid rgba(255,255,255,0.08); padding: 0.9rem 1rem; display: flex; justify-content: space-between; align-items: center; gap: 0.5rem;">
        <div>
          <strong style="font-size: 13px; text-transform: uppercase; color: #fff; display: block;">${escapeHtml(zone.name)}</strong>
          <span style="font-size: 10px; color: rgba(255,255,255,0.55);">${escapeHtml(zone.id)} · ${escapeHtml(zone.region)}</span>
        </div>
        <span style="font-size: 9px; color: ${color}; font-weight: 800; background: ${color}18; padding: 3px 8px; border-radius: 999px; border: 1px solid ${color}44;">${tierLabel}</span>
      </div>
      <div style="padding: 0.9rem 1rem; font-size: 11px; color: rgba(240,240,245,0.75); display: flex; flex-direction: column; gap: 0.5rem;">
        <div style="display: flex; justify-content: space-between;">
          <span>Rain (3h / 24h)</span>
          <strong style="color:#fff;">${w.rainfall_3h_mm} mm / ${w.rainfall_24h_forecast_mm} mm</strong>
        </div>
        <div style="display: flex; justify-content: space-between;">
          <span>Feels-Like / Temp</span>
          <strong style="color:#fff;">${w.apparent_temp_c}°C / ${w.temperature_c}°C</strong>
        </div>
        <div style="display: flex; justify-content: space-between;">
          <span>US AQI / PM2.5</span>
          <strong style="color:#fff;">${w.us_aqi !== null ? `${w.us_aqi} / ${w.pm2_5 ?? '—'} µg/m³` : 'Unavailable'}</strong>
        </div>
        <div style="display: flex; justify-content: space-between; border-top: 1px solid rgba(255,255,255,0.06); padding-top: 0.5rem;">
          <span>Sandbox Reserve / Liab</span>
          <strong style="color:#fff;">₹${zone.sandbox_reserve_lakhs}L / ₹${zone.sandbox_liability_lakhs}L</strong>
        </div>
        <div style="display: flex; justify-content: space-between; align-items: center; background: rgba(255,255,255,0.04); padding: 6px 10px; border-radius: 0.5rem;">
          <span style="font-size: 9px; text-transform: uppercase;">Source: ${escapeHtml(w.data_source)}</span>
          <strong style="color:${isPaused ? '#ff2d55' : '#00c896'}; font-size: 10px;">${cbStatus}</strong>
        </div>
      </div>
    </div>
  `;
}

interface LeafletMapInnerProps {
  zones: LiveZoneTelemetry[];
  tierFilter: 'ALL' | ZoneTier;
}

export default function LeafletMapInner({ zones, tierFilter }: LeafletMapInnerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const pausedZones = useDashboardStore((s) => s.pausedZones);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [13.04, 80.22],
      zoom: 11,
      zoomControl: true,
      attributionControl: true,
    });

    L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
      maxZoom: 18,
      attribution: '&copy; OpenStreetMap &copy; CARTO',
    }).addTo(map);

    const bounds = L.latLngBounds([
      [12.86, 80.07],
      [13.23, 80.34],
    ]);
    map.fitBounds(bounds, { padding: [24, 24] });

    const layerGroup = L.layerGroup().addTo(map);
    mapRef.current = map;
    layerRef.current = layerGroup;

    const timer = setTimeout(() => map.invalidateSize(), 120);

    return () => {
      clearTimeout(timer);
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const layerGroup = layerRef.current;
    if (!layerGroup) return;

    layerGroup.clearLayers();

    const filtered = tierFilter === 'ALL' ? zones : zones.filter((z) => z.tier === tierFilter);

    filtered.forEach((zone) => {
      const color = TIER_COLORS[zone.tier] || '#6b7280';
      const isPaused = pausedZones.has(zone.id) || zone.issuances_paused;
      const breached =
        zone.weather.rainfall_3h_mm > 50 ||
        zone.weather.apparent_temp_c > 45 ||
        (zone.weather.us_aqi !== null && zone.weather.us_aqi > 300);

      const marker = L.circleMarker([zone.lat, zone.lng], {
        radius: breached ? 12 : zone.tier === 'RED' ? 9 : 8,
        color: isPaused ? '#94a3b8' : color,
        fillColor: color,
        fillOpacity: breached ? 0.85 : 0.55,
        weight: breached ? 3 : 2,
      })
        .addTo(layerGroup)
        .bindPopup(buildPopupHtml(zone, isPaused), {
          maxWidth: 320,
          className: 'shield-popup',
        });

      if (breached) {
        marker.bringToFront();
      }
    });
  }, [zones, tierFilter, pausedZones]);

  return (
    <div
      ref={containerRef}
      className="w-full h-full min-h-[620px] rounded-[1.5rem] bg-[#0d0d12]"
    />
  );
}
