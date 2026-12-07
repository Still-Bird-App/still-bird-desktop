import { fireEvent, render, screen, waitFor, within } from "@/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appleMapsUrl, googleMapsUrl, Inspector, mapUrl, type SystemMapLoader } from "@/components/Inspector";
import type { PhotoDetails } from "@/model/browse";
import { setLanguage } from "@/lib/i18n";

const panel = { name: "a.jpg", rating: 0, mark: "none" as const, atStart: false, atEnd: false, canReview: true,
  onClose: vi.fn(), onExpand: vi.fn(), onPrevious: vi.fn(), onNext: vi.fn(), onRate: vi.fn(), onToggleKeep: vi.fn(), onToggleTrash: vi.fn() };

function at(latitude: number, longitude: number): PhotoDetails {
  return {
    metadataStatus: "read", width: 6000, height: 4000, camera: null, lens: null, iso: null, shutter: null,
    aperture: null, focalLength: null, exposureBias: null, mode: null, latitude, longitude,
  };
}

function card() {
  return screen.getByRole("region", { name: /^(Capture location|拍摄地点)$/ });
}

function map() {
  return card().querySelector<HTMLElement>("[data-map]")!;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("capture location map", () => {
  it("shows Apple Maps on a Mac, in the window's language, and opens the Maps app", async () => {
    const load = vi.fn<SystemMapLoader>().mockResolvedValue("data:image/jpeg;base64,QUJD");
    const open = vi.fn();
    setLanguage("zh-Hans");
    render(<Inspector {...panel} detailsState={{ status: "ready", info: at(1.3520834, 103.8198367) }} systemMap={load} onOpenLink={open} />);
    expect(map()).toHaveAttribute("data-map", "loading");
    await waitFor(() => expect(map()).toHaveAttribute("data-map", "system"));
    // About 10 m of rounding lets the photos of one outing share a map.
    expect(load).toHaveBeenCalledWith({ latitude: 1.3521, longitude: 103.8198, width: 320, height: 120, dark: false, language: "zh-Hans" });
    expect(map().querySelector("img")).toHaveAttribute("src", "data:image/jpeg;base64,QUJD");
    expect(map()).toHaveTextContent("Apple 地图");
    fireEvent.click(within(card()).getByRole("link", { name: "在地图中打开" }));
    expect(open).toHaveBeenCalledWith("maps://?ll=1.352083,103.819837&q=1.352083,103.819837");
    fireEvent.click(within(card()).getByRole("link", { name: "在 Google 地图中打开" }));
    expect(open).toHaveBeenLastCalledWith("https://www.google.com/maps/search/?api=1&query=1.352083%2C103.819837");
  });

  it("draws the dark map when the system is dark", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      matches: query.includes("dark"), media: query, onchange: null, addListener: vi.fn(), removeListener: vi.fn(),
      addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: () => false,
    }));
    const load = vi.fn<SystemMapLoader>().mockResolvedValue("data:image/jpeg;base64,REFSSw==");
    render(<Inspector {...panel} detailsState={{ status: "ready", info: at(51.5, -0.12) }} systemMap={load} />);
    await waitFor(() => expect(map()).toHaveAttribute("data-map", "system"));
    expect(load).toHaveBeenCalledWith(expect.objectContaining({ dark: true, language: "en" }));
  });

  it("falls back to OpenStreetMap when the Mac can't draw the map", async () => {
    const load = vi.fn<SystemMapLoader>().mockResolvedValue(null);
    render(<Inspector {...panel} detailsState={{ status: "ready", info: at(-33.8568, 151.2153) }} systemMap={load} />);
    await waitFor(() => expect(map()).toHaveAttribute("data-map", "openstreetmap"));
    expect(map().querySelector("img")?.getAttribute("src")).toMatch(/^https:\/\/tile\.openstreetmap\.org\/13\//);
    expect(map()).toHaveTextContent("© OpenStreetMap");
    // The Maps app still opens on a Mac.
    expect(within(card()).getByRole("link", { name: "Open in Maps" })).toHaveAttribute("href", appleMapsUrl(-33.8568, 151.2153));
  });

  it("shows OpenStreetMap and the two web maps where the system has no map", () => {
    render(<Inspector {...panel} detailsState={{ status: "ready", info: at(48.8584, 2.2945) }} />);
    expect(map()).toHaveAttribute("data-map", "openstreetmap");
    expect(within(card()).queryByRole("link", { name: "Open in Maps" })).toBeNull();
    expect(within(card()).getByRole("link", { name: "Open in Google Maps" })).toHaveAttribute("href", googleMapsUrl(48.8584, 2.2945));
    expect(within(card()).getByRole("link", { name: "Open in OpenStreetMap" })).toHaveAttribute("href", mapUrl(48.8584, 2.2945));
  });

  it("keeps GPS local until a map link is opened in the Windows candidate", () => {
    vi.stubEnv("VITE_STILL_DISABLE_AUTOMATIC_MAPS", "1");
    const open = vi.fn();
    render(<Inspector {...panel} detailsState={{ status: "ready", info: at(48.8584, 2.2945) }} onOpenLink={open} />);
    expect(map()).toBeNull();
    expect(card()).toHaveTextContent("48.858400, 2.294500");
    expect(card()).not.toHaveTextContent("Looking up address");
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(within(card()).getByRole("link", { name: "Open in OpenStreetMap" }));
    expect(open).toHaveBeenCalledWith(mapUrl(48.8584, 2.2945));
  });

  it("reuses a map already drawn for the same place", async () => {
    const load = vi.fn<SystemMapLoader>().mockResolvedValue("data:image/jpeg;base64,U0FNRQ==");
    const { unmount } = render(<Inspector {...panel} detailsState={{ status: "ready", info: at(35.6586, 139.7454) }} systemMap={load} />);
    await waitFor(() => expect(map()).toHaveAttribute("data-map", "system"));
    unmount();
    // A few meters away: the next frame of the burst.
    render(<Inspector {...panel} detailsState={{ status: "ready", info: at(35.65862, 139.74538) }} systemMap={load} />);
    expect(map()).toHaveAttribute("data-map", "system");
    expect(load).toHaveBeenCalledTimes(1);
  });
});
