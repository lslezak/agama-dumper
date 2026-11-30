// The paths with parameters (e.g. "/api/licenses/{id}") can be recorded only if the values of the
// parameter are known. This is the table of the value providers, shared by the dumper and the
// validation of the recorded data.

// Returns the list of the parameter values for the path. The values are read from the (already
// downloaded) data of the language.
export const pathParameters: Record<string, (data: any) => string[]> = {
  // only the licenses referenced by a product
  "/api/licenses/{id}": (data) => {
    const system = data["/api/system"];
    const used = new Set<string>((system?.products || []).flatMap((p: any) => p.licenses || []));
    return (system?.licenses || []).map((l: any) => l.id).filter((id: string) => used.has(id));
  },
};

// true if the dumper knows how to record the path with the parameter
export function hasParameterValues(template: string): boolean {
  return template in pathParameters;
}
