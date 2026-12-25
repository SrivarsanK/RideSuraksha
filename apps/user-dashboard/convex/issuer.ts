export type IssuerReconciliationPlan =
  | { action: "ignore" }
  | { action: "skip_mismatched_clerk_id"; oldSubject?: string }
  | { action: "skip_unmapped_subject"; oldSubject: string }
  | {
      action: "reconcile";
      oldSubject: string;
      newSubject: string;
      nextTokenIdentifier: string;
    };

/**
 * Throws if `CONVEX_WRITE_FREEZE` is set to `"true"` in Convex deployment env vars.
 * Used during maintenance / Clerk issuer cutovers to block client writes (including
 * reload-triggered `storeUser` calls) and privileged payout writes from snapshot
 * through verification and issuer deployment.
 */
export function assertConvexWritesEnabled(): void {
  if (process.env.CONVEX_WRITE_FREEZE?.trim().toLowerCase() === "true") {
    throw new Error(
      "Convex writes are temporarily frozen for maintenance (CONVEX_WRITE_FREEZE=true)",
    );
  }
}

/**
 * Validates and normalizes a Clerk Frontend API / JWT issuer URL.
 * Fail-closed: rejects missing values, non-HTTPS protocols, embedded credentials,
 * query strings, fragments, and bare `?` or `#` delimiters.
 */
export function normalizeClerkIssuerDomain(
  rawIssuerDomain: string | undefined,
  envLabel = "CLERK_JWT_ISSUER_DOMAIN",
): string {
  const trimmed = rawIssuerDomain?.trim();
  if (!trimmed) {
    throw new Error(
      `${envLabel} must be set in Convex environment variables (e.g. https://<your-instance>.clerk.accounts.dev)`,
    );
  }

  if (trimmed.includes("?") || trimmed.includes("#")) {
    throw new Error(
      `${envLabel} must be a clean https:// issuer URL without credentials, query params, or fragments`,
    );
  }

  let issuerUrl: URL;
  try {
    issuerUrl = new URL(trimmed);
  } catch {
    throw new Error(
      `${envLabel} must be a valid HTTPS URL (e.g. https://<your-instance>.clerk.accounts.dev)`,
    );
  }

  if (
    issuerUrl.protocol !== "https:" ||
    issuerUrl.username ||
    issuerUrl.password ||
    issuerUrl.search ||
    issuerUrl.hash
  ) {
    throw new Error(
      `${envLabel} must be a clean https:// issuer URL without credentials, query params, or fragments`,
    );
  }

  const normalizedPath = issuerUrl.pathname.replace(/\/+$/, "");
  return `${issuerUrl.origin}${normalizedPath}`;
}

export function buildClerkTokenIdentifier(
  normalizedIssuerDomain: string,
  subject: string,
): string {
  const trimmedSubject = subject.trim();
  if (!trimmedSubject || trimmedSubject.includes("|")) {
    throw new Error("Clerk subject must be a non-empty string without '|'");
  }
  return `${normalizedIssuerDomain}|${trimmedSubject}`;
}

/**
 * Validates an explicit operator-provided Clerk subject mapping table.
 * Rejects blank/pipe subjects, duplicate sources, duplicate targets, and
 * overlapping changed targets (`a -> b` when `b` is also a `fromSubject`) so
 * paginated dry-run planning, live execution, and verification stay order-independent.
 * Valid self-mappings (`a -> a`) and disjoint mappings (`a -> x`, `b -> y`) are allowed.
 */
export function validateSubjectMappings(
  mappings: ReadonlyArray<{ fromSubject: string; toSubject: string }>,
): Map<string, string> {
  const forward = new Map<string, string>();
  const seenTargets = new Set<string>();

  for (const entry of mappings) {
    const from = entry.fromSubject.trim();
    const to = entry.toSubject.trim();
    if (!from || !to || from.includes("|") || to.includes("|")) {
      throw new Error(
        "Subject mappings must contain non-empty Clerk subjects without '|'",
      );
    }
    if (forward.has(from)) {
      throw new Error(`Duplicate fromSubject in subjectMappings: ${from}`);
    }
    if (seenTargets.has(to)) {
      throw new Error(`Duplicate toSubject in subjectMappings: ${to}`);
    }
    forward.set(from, to);
    seenTargets.add(to);
  }

  for (const [from, to] of forward.entries()) {
    if (from !== to && forward.has(to)) {
      throw new Error(
        `Overlapping subjectMappings target '${to}' cannot also appear as a fromSubject`,
      );
    }
  }

  return forward;
}

/**
 * Pure planner for reconciling a user's Convex `tokenIdentifier` across a Clerk issuer cutover.
 * Never auto-merges mismatched `clerkId` rows or guesses unmapped subjects when an explicit map is given.
 */
export function planUserIssuerReconciliation(params: {
  tokenIdentifier: string;
  clerkId?: string;
  normalizedFromIssuer: string;
  normalizedToIssuer: string;
  subjectMap?: ReadonlyMap<string, string>;
}): IssuerReconciliationPlan {
  const prefix = `${params.normalizedFromIssuer}|`;
  if (!params.tokenIdentifier.startsWith(prefix)) {
    return { action: "ignore" };
  }

  const oldSubject = params.tokenIdentifier.slice(prefix.length);
  if (!oldSubject || oldSubject.includes("|")) {
    return { action: "skip_mismatched_clerk_id" };
  }

  if (params.clerkId !== undefined && params.clerkId !== oldSubject) {
    return { action: "skip_mismatched_clerk_id", oldSubject };
  }

  let newSubject = oldSubject;
  if (params.subjectMap !== undefined) {
    const mapped = params.subjectMap.get(oldSubject);
    if (!mapped) {
      return { action: "skip_unmapped_subject", oldSubject };
    }
    newSubject = mapped;
  }

  return {
    action: "reconcile",
    oldSubject,
    newSubject,
    nextTokenIdentifier: buildClerkTokenIdentifier(
      params.normalizedToIssuer,
      newSubject,
    ),
  };
}

export type SandboxPayoutReconciliationAction =
  | { action: "rebind"; toSubject: string }
  | { action: "already_target" }
  | { action: "unmapped"; userId: string };

/**
 * Classifies a `sandboxPayouts.userId` during a subject-changing cutover so
 * unmapped / profile-less payout owners are surfaced explicitly instead of
 * being silently skipped.
 */
export function classifySandboxPayoutSubject(
  userId: string,
  subjectMap: ReadonlyMap<string, string>,
  targetSubjects: ReadonlySet<string>,
): SandboxPayoutReconciliationAction {
  const mapped = subjectMap.get(userId);
  if (mapped !== undefined) {
    return mapped === userId
      ? { action: "already_target" }
      : { action: "rebind", toSubject: mapped };
  }
  if (targetSubjects.has(userId)) {
    return { action: "already_target" };
  }
  return { action: "unmapped", userId };
}

/**
 * Normalizes and validates an operator-supplied list of changed source Clerk subjects
 * for paginated `sandboxPayouts` verification. Fails closed if empty or containing
 * blank or `|`-delimited entries.
 */
export function normalizeOldSubjects(
  oldSubjects: ReadonlyArray<string>,
): Set<string> {
  const normalized = new Set<string>();
  for (const raw of oldSubjects) {
    const subject = raw.trim();
    if (!subject || subject.includes("|")) {
      throw new Error(
        "oldSubjects must contain only non-empty Clerk subjects without '|'",
      );
    }
    normalized.add(subject);
  }
  if (normalized.size === 0) {
    throw new Error(
      "oldSubjects must contain at least one changed source Clerk subject",
    );
  }
  return normalized;
}
