import {
  allowsType,
  findProperty,
  hasOperation,
  requestSchema,
  responseSchema,
} from "../../src/openapi-schema.js";
import type { Assumption } from "../../src/openapi-schema.js";

// What the Service Worker (routing.ts) and the demo assume about the Agama API, in addition to the
// shape of the recorded responses. "agama-demo validate" checks it against the OpenAPI document of
// the Agama version, so a change of the API which breaks the demo is noticed. When the routing
// starts to depend on something new, add the assumption here, in the same change.
export const contract: Assumption[] = [
  {
    description: "/api/auth supports GET (the session), POST (login) and DELETE (logout)",
    check(openapi) {
      const missing = ["get", "post", "delete"].filter(
        (m) => !hasOperation(openapi, "/api/auth", m)
      );
      return missing.length ? `no ${missing.map((m) => m.toUpperCase()).join(", ")}` : undefined;
    },
  },
  {
    description:
      "POST /api/action accepts configureL10n with a string locale (changing the language)",
    check(openapi) {
      const action = requestSchema(openapi, "/api/action", "post");
      if (!action) return "POST /api/action has no JSON request body";

      const config = findProperty(openapi, action, "configureL10n");
      if (!config) return "configureL10n is not an action any more";

      const locale = findProperty(openapi, config, "locale");
      if (!locale) return "configureL10n has no locale";
      return allowsType(openapi, locale, "string") ? undefined : "the locale is not a string";
    },
  },
  {
    description:
      "GET /api/system reports the language as l10n.locale (the web UI takes it from there)",
    check(openapi) {
      const system = responseSchema(openapi, "/api/system", "get");
      if (!system) return "GET /api/system has no JSON response";

      const l10n = findProperty(openapi, system, "l10n");
      if (!l10n) return "the system information has no l10n";
      return findProperty(openapi, l10n, "locale") ? undefined : "l10n has no locale";
    },
  },
  {
    description:
      "GET /api/config and GET /api/extended_config exist (replayed with the current locale)",
    check(openapi) {
      const missing = ["/api/config", "/api/extended_config"].filter(
        (p) => !hasOperation(openapi, p, "get")
      );
      return missing.length ? `no GET ${missing.join(", ")}` : undefined;
    },
  },
];
