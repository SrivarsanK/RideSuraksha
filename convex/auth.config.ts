import type { AuthConfig } from "convex/server";
import { normalizeClerkIssuerDomain } from "./issuer";

const domain = normalizeClerkIssuerDomain(process.env.CLERK_JWT_ISSUER_DOMAIN);

export default {
  providers: [
    {
      domain,
      applicationID: "convex",
    },
  ],
} satisfies AuthConfig;
