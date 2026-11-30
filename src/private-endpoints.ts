// GET endpoints which are used by the Agama web UI but which are not part of the OpenAPI
// specification (the "private" API), so they cannot be discovered from it. Keep the list short and
// in this single place.
export interface PrivateEndpoint {
  path: string;
  // true if the response depends on the UI language (it is then recorded for each language)
  localized: boolean;
}

export const PRIVATE_ENDPOINTS: PrivateEndpoint[] = [
  // used by every page of the web UI (App.tsx), the response can be null if there is no storage
  // configuration
  { path: "/api/private/storage_model", localized: false },
];

// Not recorded on purpose:
// - /api/private/solve_storage_model: depends on a query parameter, handled by the demo
// - /api/private/download_logs, /api/private/list_logs: not useful in the demo
