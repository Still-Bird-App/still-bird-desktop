import packs from "../../../shared/region-packs.json";
import type { SpeciesList } from "./browse";

/**
 * A region in the folder picker. Each of its areas, such as a country, is a region of its own
 * that ranks the same species by the area's records. `download` is the species count of a pack
 * that still has to be downloaded.
 */
export type RegionOption = { id: string; name: string; areas: Array<{ id: string; name: string }>; download?: number };

/** Installed regions, then the packs that still need a download. */
export function regionOptions(species: SpeciesList | null): RegionOption[] {
  const listed = species?.regions ?? [];
  // A country pack from an earlier version keeps working, but the picker offers the pack that replaced it.
  const replaced = new Set(packs.flatMap((pack) => pack.areas ?? []).map((area) => area.id));
  const installed = listed.filter((region) => !region.pack && !replaced.has(region.id))
    .map((region) => ({ id: region.id, name: region.name, areas: listed.filter((area) => area.pack === region.id) }));
  const downloads = window.still?.installRegion
    ? packs.filter((pack) => !installed.some((region) => region.id === pack.id))
      .map((pack) => ({ id: pack.id, name: pack.name, areas: pack.areas ?? [], download: pack.species }))
    : [];
  return [...installed, ...downloads];
}

/** The option a saved region belongs to: the region itself, or the one that has it as an area. */
export function regionOption(options: RegionOption[], id: string | null | undefined): RegionOption | undefined {
  return options.find((option) => option.id === id || option.areas.some((area) => area.id === id));
}
