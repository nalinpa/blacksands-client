import type { Transport } from "./transport";

export function createLocationsApi<TLocation>(transport: Transport) {
  return {
    list: (): Promise<TLocation[]> =>
      transport.get<{ locations: TLocation[] }>("/locations").then((r) => r.locations),

    get: (id: string): Promise<TLocation> =>
      transport.get<{ location: TLocation }>(`/locations/${encodeURIComponent(id)}`).then((r) => r.location),
  };
}