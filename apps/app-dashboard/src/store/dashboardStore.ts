'use client';

import { create } from 'zustand';
import { devtools, subscribeWithSelector } from 'zustand/middleware';
import {
  GlobalReserveHealth,
  TriggerEvent,
  FraudAlert,
  ZoneForecast,
  ZoneStatus,
  City,
} from '@/types';

interface DashboardState {
  // Data state
  reserveHealth: GlobalReserveHealth | null;
  activeTriggers: TriggerEvent[];
  fraudAlerts: FraudAlert[];
  forecasts: ZoneForecast[];

  // UI & SSE sync state
  pausedZones: Set<string>;
  pauseGen: number;
  selectedCity: City | 'ALL';
  socketConnected: boolean;
  refreshVersion: number;
  fraudRefreshTick: number;
  fraudMutationGen: number;
  insurerBearerToken: string;
  lastUpdated: Date | null;

  // Actions
  setReserveHealth: (data: GlobalReserveHealth) => void;
  setActiveTriggers: (triggers: TriggerEvent[]) => void;
  addTrigger: (trigger: TriggerEvent) => void;
  clearTrigger: (triggerId: string) => void;
  setFraudAlerts: (alerts: FraudAlert[]) => void;
  addFraudAlert: (alert: FraudAlert) => void;
  resolveFraudAlert: (id: string, resolution: 'approve' | 'reject' | 'investigate') => void;
  setForecasts: (forecasts: ZoneForecast[]) => void;
  setZonePaused: (zoneId: string, paused: boolean) => void;
  reconcilePausedZones: (pausedZoneIds: string[], expectedPauseGen: number) => void;
  toggleZonePause: (zoneId: string) => void;
  setSelectedCity: (city: City | 'ALL') => void;
  setSocketConnected: (connected: boolean) => void;
  bumpRefreshVersion: () => void;
  bumpFraudRefreshTick: () => void;
  bumpFraudMutationGen: () => void;
  setInsurerBearerToken: (token: string) => void;

  // Computed
  getZoneStatus: (zoneId: string) => ZoneStatus | undefined;
  getPendingFraudCount: () => number;
  getActiveTriggerCount: () => number;
}

export const useDashboardStore = create<DashboardState>()(
  devtools(
    subscribeWithSelector((set, get) => ({
      // Initial state
      reserveHealth: null,
      activeTriggers: [],
      fraudAlerts: [],
      forecasts: [],
      pausedZones: new Set<string>(),
      pauseGen: 0,
      selectedCity: 'ALL' as City | 'ALL',
      socketConnected: false,
      refreshVersion: 0,
      fraudRefreshTick: 0,
      fraudMutationGen: 0,
      insurerBearerToken: '',
      lastUpdated: null,

      // Actions
      setReserveHealth: (data) =>
        set({ reserveHealth: data, lastUpdated: new Date() }, false, 'setReserveHealth'),

      setActiveTriggers: (triggers) =>
        set({ activeTriggers: triggers, lastUpdated: new Date() }, false, 'setActiveTriggers'),

      addTrigger: (trigger) =>
        set(
          (state) => ({
            activeTriggers: [...state.activeTriggers.filter((t) => t.id !== trigger.id), trigger],
            lastUpdated: new Date(),
          }),
          false,
          'addTrigger'
        ),

      clearTrigger: (triggerId) =>
        set(
          (state) => ({
            activeTriggers: state.activeTriggers.filter((t) => t.id !== triggerId),
            lastUpdated: new Date(),
          }),
          false,
          'clearTrigger'
        ),

      setFraudAlerts: (alerts) =>
        set({ fraudAlerts: alerts, lastUpdated: new Date() }, false, 'setFraudAlerts'),

      addFraudAlert: (alert) =>
        set(
          (state) => ({
            fraudAlerts: [...state.fraudAlerts.filter((f) => f.id !== alert.id), alert],
            lastUpdated: new Date(),
          }),
          false,
          'addFraudAlert'
        ),

      resolveFraudAlert: (id, resolution) =>
        set(
          (state) => ({
            fraudAlerts:
              resolution === 'investigate'
                ? state.fraudAlerts.map((f) =>
                    f.id === id ? { ...f, status: 'INVESTIGATING' } : f
                  )
                : state.fraudAlerts.filter((f) => f.id !== id),
            lastUpdated: new Date(),
          }),
          false,
          'resolveFraudAlert'
        ),

      setForecasts: (forecasts) =>
        set({ forecasts, lastUpdated: new Date() }, false, 'setForecasts'),

      setZonePaused: (zoneId, paused) =>
        set(
          (state) => {
            const next = new Set(state.pausedZones);
            if (paused) next.add(zoneId);
            else next.delete(zoneId);
            return { pausedZones: next, pauseGen: state.pauseGen + 1, lastUpdated: new Date() };
          },
          false,
          'setZonePaused'
        ),

      reconcilePausedZones: (pausedZoneIds, expectedPauseGen) =>
        set(
          (state) => {
            if (state.pauseGen !== expectedPauseGen) {
              return state;
            }
            return { pausedZones: new Set(pausedZoneIds), lastUpdated: new Date() };
          },
          false,
          'reconcilePausedZones'
        ),

      toggleZonePause: (zoneId) =>
        set(
          (state) => {
            const newPaused = new Set(state.pausedZones);
            if (newPaused.has(zoneId)) {
              newPaused.delete(zoneId);
            } else {
              newPaused.add(zoneId);
            }
            return {
              pausedZones: newPaused,
              pauseGen: state.pauseGen + 1,
              lastUpdated: new Date(),
            };
          },
          false,
          'toggleZonePause'
        ),

      setSelectedCity: (city) => set({ selectedCity: city }, false, 'setSelectedCity'),

      setSocketConnected: (connected) =>
        set({ socketConnected: connected }, false, 'setSocketConnected'),

      bumpRefreshVersion: () =>
        set(
          (state) => ({ refreshVersion: state.refreshVersion + 1, lastUpdated: new Date() }),
          false,
          'bumpRefreshVersion'
        ),

      bumpFraudRefreshTick: () =>
        set(
          (state) => ({ fraudRefreshTick: state.fraudRefreshTick + 1 }),
          false,
          'bumpFraudRefreshTick'
        ),

      bumpFraudMutationGen: () =>
        set(
          (state) => ({ fraudMutationGen: state.fraudMutationGen + 1 }),
          false,
          'bumpFraudMutationGen'
        ),

      setInsurerBearerToken: (token) =>
        set({ insurerBearerToken: token }, false, 'setInsurerBearerToken'),

      // Computed values
      getZoneStatus: (zoneId) => {
        const state = get();
        if (!state.reserveHealth) return undefined;
        for (const city of state.reserveHealth.cities) {
          const zone = city.zones.find((z) => z.id === zoneId);
          if (zone) return zone.status;
        }
        return undefined;
      },

      getPendingFraudCount: () => {
        return get().fraudAlerts.filter((a) => a.status === 'PENDING_REVIEW').length;
      },

      getActiveTriggerCount: () => {
        return get().activeTriggers.filter((t) => t.status === 'TRIGGERED').length;
      },
    })),
    { name: 'RideSuraksha Dashboard' }
  )
);
