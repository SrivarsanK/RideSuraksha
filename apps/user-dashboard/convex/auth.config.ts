import type { AuthConfig } from "convex/server";

const rawIssuerDomain = process.env.CLERK_JWT_ISSUER_DOMAIN?.trim();

if (!rawIssuerDomain) {
  throw new Error(
    "CLERK_JWT_ISSUER_DOMAIN must be set in Convex environment variables (e.g. https://<your-instance>.clerk.accounts.dev)",
  );
}

let issuerUrl: URL;
try {
  issuerUrl = new URL(rawIssuerDomain);
} catch {
  throw new Error(
    "CLERK_JWT_ISSUER_DOMAIN must be a valid HTTPS URL (e.g. https://<your-instance>.clerk.accounts.dev)",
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
    "CLERK_JWT_ISSUER_DOMAIN must be a clean https:// issuer URL without credentials, query params, or fragments",
  );
}

const normalizedPath = issuerUrl.pathname.replace(/\/+$/, "");

export default {
  providers: [
    {
      domain: `${issuerUrl.origin}${normalizedPath}`,
      applicationID: "convex",
    },
  ],
} satisfies AuthConfig;
