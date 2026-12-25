"use client";

import { useUser } from "@clerk/nextjs";
import { useMutation, useConvexAuth } from "convex/react";
import { useEffect, useRef } from "react";
import { api } from "convex/_generated/api";

const INITIAL_RETRY_DELAY_MS = 2_000;
const MAX_RETRY_DELAY_MS = 30_000;

/**
 * Component to sync Clerk user with Convex database.
 * Automatically retries with capped exponential backoff and on focus/online/visibility
 * transitions if sync is rejected transiently (for example during a maintenance
 * CONVEX_WRITE_FREEZE=true window), stopping immediately once sync succeeds.
 * Place inside ConvexClientProvider.
 */
export function ConvexUserSync() {
  const { user } = useUser();
  const { isAuthenticated } = useConvexAuth();
  const storeUser = useMutation(api.users.storeUser);
  const userId = user?.id ?? null;
  const syncedUserIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isAuthenticated || !userId) {
      syncedUserIdRef.current = null;
      return;
    }
    if (syncedUserIdRef.current === userId) {
      return;
    }

    let cancelled = false;
    let inFlight = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryDelayMs = INITIAL_RETRY_DELAY_MS;

    const clearPendingTimer = () => {
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const detachListeners = () => {
      window.removeEventListener("focus", handleResume);
      window.removeEventListener("online", handleResume);
      document.removeEventListener("visibilitychange", handleResume);
    };

    function attemptSync() {
      if (cancelled || inFlight || syncedUserIdRef.current === userId) {
        return;
      }
      clearPendingTimer();
      inFlight = true;

      void storeUser()
        .then(() => {
          if (cancelled) return;
          syncedUserIdRef.current = userId;
          detachListeners();
        })
        .catch((err) => {
          if (cancelled) return;
          console.error("Error syncing user to Convex; scheduling retry:", err);
          const delay = retryDelayMs;
          retryDelayMs = Math.min(retryDelayMs * 2, MAX_RETRY_DELAY_MS);
          retryTimer = setTimeout(() => {
            retryTimer = null;
            attemptSync();
          }, delay);
        })
        .finally(() => {
          inFlight = false;
        });
    }

    function handleResume() {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      retryDelayMs = INITIAL_RETRY_DELAY_MS;
      attemptSync();
    }

    attemptSync();
    window.addEventListener("focus", handleResume);
    window.addEventListener("online", handleResume);
    document.addEventListener("visibilitychange", handleResume);

    return () => {
      cancelled = true;
      clearPendingTimer();
      detachListeners();
    };
  }, [isAuthenticated, userId, storeUser]);

  return null;
}
