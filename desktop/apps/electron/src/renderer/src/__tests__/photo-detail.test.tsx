import { act, fireEvent, render, screen, waitFor, within } from "@/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PhotoPreview } from "@/components/PhotoPreview";
import { PhotoDetailImage } from "@/components/PhotoDetailImage";
import { ComparisonView, type ComparedPhoto } from "@/components/ComparisonView";
import { ZoomableImage } from "@/components/ZoomableImage";
import type { BirdInsight, RegionLoader, RegionPreview } from "@/model/browse";

const box: [number, number, number, number] = [0.1, 0.2, 0.2, 0.3];
const insight = (birdBox = box): BirdInsight => ({
  path: "/a.jpg", label: "Bird", level: "bird", confidence: 0.9, detectorScore: 0.9,
  qualityScore: null, focusScore: null, exposureScore: null, subjectSizeScore: null, recommended: false, birdBox,
});
const result = (extra: Partial<RegionPreview> = {}): RegionPreview => ({
  jpegBase64: "QUJD", width: 1200, height: 800, sourceWidth: 6000, sourceHeight: 4000,
  source: "original", pixelRect: [600, 1000, 1200, 800], ...extra,
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 600, bottom: 400, width: 600, height: 400, toJSON() {} });
  vi.stubGlobal("devicePixelRatio", 2);
  vi.stubGlobal("PointerEvent", MouseEvent);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const previewProps = { name: "a.jpg", path: "/a.jpg", src: "preview", rating: 0, mark: "none" as const, onClose: vi.fn(), onReviewKey: vi.fn() };

describe("source-pixel photo preview", () => {
  it("toggles bird detail with D, displays provenance, and keeps rating keys available", async () => {
    const load = vi.fn<RegionLoader>().mockResolvedValue(result());
    const review = vi.fn();
    render(<PhotoPreview {...previewProps} insight={insight()} loadRegion={load} onReviewKey={review} />);
    const dialog = screen.getByRole("dialog");
    fireEvent.keyDown(dialog, { key: "d" });
    await screen.findByText(/1:1 original \(6000×4000\)/);
    expect(load).toHaveBeenCalledWith("/a.jpg", box, [1200, 800]);
    const image = screen.getByTestId("photo-detail").querySelector("img")!;
    expect(image.style.width).toBe("600px"); // 1200 source pixels / Retina scale 2.
    expect(image.style.left).toBe("0px");
    expect(image.style.top).toBe("0px");
    fireEvent.keyDown(dialog, { key: "1" });
    expect(review).toHaveBeenCalledWith(expect.objectContaining({ key: "1" }));
    fireEvent.keyDown(dialog, { key: "D" });
    expect(screen.queryByTestId("photo-detail")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Original size / 1:1" }));
    await screen.findByText(/1:1 original/);
    fireEvent.doubleClick(screen.getByTestId("photo-detail"));
    expect(screen.queryByTestId("photo-detail")).not.toBeInTheDocument();
  });

  it("fits after zooming and leaves slider and button keyboard events alone", () => {
    const review = vi.fn();
    render(<PhotoPreview {...previewProps} onReviewKey={review} />);
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(screen.getByRole("slider")).toHaveValue("1.25");
    fireEvent.keyDown(screen.getByRole("slider"), { key: "ArrowRight" });
    fireEvent.keyDown(screen.getByRole("button", { name: "Fit whole photo" }), { key: "Enter" });
    expect(review).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Fit whole photo" }));
    expect(screen.getByRole("slider")).toHaveValue("1");
  });

  it("opens the center without a box and labels RAW preview dimensions honestly", async () => {
    const load = vi.fn<RegionLoader>().mockResolvedValue(result({ source: "embedded_preview", sourceWidth: 1616, sourceHeight: 1080, width: 900, height: 800 }));
    render(<PhotoPreview {...previewProps} loadRegion={load} />);
    expect(screen.getByText(/No bird box detected/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Original size / 1:1" }));
    await screen.findByText(/1:1 RAW embedded preview \(1616×1080\)/);
    const region = load.mock.calls[0][1];
    expect(region[0] + region[2] / 2).toBeCloseTo(0.5);
    expect(region[1] + region[3] / 2).toBeCloseTo(0.5);
    expect(screen.queryByText(/1:1 original/)).not.toBeInTheDocument();
  });

  it("maps a double-click through the fitted image to a manual detail point", async () => {
    const point = vi.fn();
    render(<ZoomableImage src="preview" alt="bird" onDetailPoint={point} />);
    const frame = screen.getByRole("img");
    const image = frame.querySelector("img")!;
    Object.defineProperty(image, "naturalWidth", { value: 1200 });
    Object.defineProperty(image, "naturalHeight", { value: 800 });
    fireEvent.load(image);
    fireEvent.doubleClick(frame, { clientX: 450, clientY: 100 });
    expect(point).toHaveBeenCalledWith(0.75, 0.25);
  });

  it("discards an old response after switching photos or returning to fit", async () => {
    const old = deferred<RegionPreview>();
    const load = vi.fn<RegionLoader>().mockReturnValueOnce(old.promise).mockResolvedValue(result({ sourceWidth: 8000 }));
    const { rerender } = render(<PhotoPreview {...previewProps} insight={insight()} loadRegion={load} />);
    fireEvent.click(screen.getByRole("button", { name: "Original size / 1:1" }));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    rerender(<PhotoPreview {...previewProps} path="/b.jpg" name="b.jpg" insight={insight()} loadRegion={load} />);
    expect(screen.queryByTestId("photo-detail")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Original size / 1:1" }));
    await screen.findByText(/1:1 original \(8000×4000\)/);
    await act(async () => old.resolve(result({ sourceWidth: 1111 })));
    expect(screen.queryByText(/1111/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Fit whole photo" }));
    expect(screen.queryByText(/1:1 original/)).not.toBeInTheDocument();
  });

  it("shows a failed decode and lets the user return to the fitted preview", async () => {
    const load = vi.fn<RegionLoader>().mockRejectedValue(new Error("RAW has no usable embedded JPEG preview"));
    render(<PhotoPreview {...previewProps} loadRegion={load} />);
    fireEvent.click(screen.getByRole("button", { name: "Original size / 1:1" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("RAW has no usable embedded JPEG preview");
    fireEvent.click(screen.getByRole("button", { name: "Fit whole photo" }));
    expect(screen.getByRole("img", { name: /Preview of a.jpg/ })).toBeInTheDocument();
  });

  it("requests nearby source pixels on drag release and never enlarges a small crop", async () => {
    const load = vi.fn<RegionLoader>().mockResolvedValue(result({ width: 300, height: 200 }));
    render(<PhotoDetailImage path="/a.jpg" alt="bird" region={box} loadRegion={load} />);
    await screen.findByText(/1:1 original/);
    const frame = screen.getByTestId("photo-detail");
    expect(frame.querySelector("img")!.style.width).toBe("150px");
    fireEvent.pointerDown(frame, { button: 0, clientX: 300, clientY: 200 });
    fireEvent.pointerMove(frame, { clientX: 240, clientY: 160 });
    expect(load).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(frame, { clientX: 240, clientY: 160 });
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    const region = load.mock.calls[1][1];
    expect(region[0] + region[2] / 2).toBeCloseTo(0.22);
    expect(region[1] + region[3] / 2).toBeCloseTo(0.37);
    expect(load.mock.calls[1][2]).toEqual([1200, 800]);
  });
});

describe("comparison bird alignment", () => {
  const secondBox: [number, number, number, number] = [0.7, 0.6, 0.1, 0.2];
  const photos: ComparedPhoto[] = [
    { path: "/a.jpg", name: "a.jpg", rating: 0, mark: "none", video: false, insight: insight() },
    { path: "/b.jpg", name: "b.jpg", rating: 0, mark: "none", video: false, insight: insight(secondBox) },
    { path: "/c.jpg", name: "c.jpg", rating: 0, mark: "none", video: false },
  ];
  function props(loadRegion: RegionLoader) {
    return { comparison: { paths: photos.map((p) => p.path), hidden: [] }, photos, loadRegion,
      loadPreview: vi.fn().mockResolvedValue("preview"), canReview: true, onHide: vi.fn(), onShowAll: vi.fn(), onRate: vi.fn(), onToggleKeep: vi.fn(), onToggleTrash: vi.fn(), onClose: vi.fn() };
  }

  it("aligns each own box while preserving a missing-box view and review actions", async () => {
    const load = vi.fn<RegionLoader>().mockResolvedValue(result());
    const options = props(load);
    render(<ComparisonView {...options} />);
    await screen.findByRole("img", { name: /c.jpg, zoom/ });
    fireEvent.change(screen.getByRole("slider"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Align birds / 1:1" }));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(load).toHaveBeenCalledWith("/a.jpg", box, [1200, 800]);
    expect(load).toHaveBeenCalledWith("/b.jpg", secondBox, [1200, 800]);
    expect(screen.getByText(/No bird box detected; keeping/)).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /c.jpg, zoom/ })).toHaveAttribute("data-zoom", "2.00");
    const pane = screen.getByRole("article", { name: "a.jpg" });
    fireEvent.click(within(pane).getByRole("button", { name: "Rate a.jpg 3 stars" }));
    fireEvent.click(within(pane).getByRole("button", { name: "Add to Favorites" }));
    fireEvent.click(within(pane).getByRole("button", { name: "Mark for Trash" }));
    expect(options.onRate).toHaveBeenCalledWith("/a.jpg", 3);
    expect(options.onToggleKeep).toHaveBeenCalledWith("/a.jpg");
    expect(options.onToggleTrash).toHaveBeenCalledWith("/a.jpg");
    fireEvent.click(screen.getByRole("button", { name: "Fit whole photo" }));
    expect(screen.queryByTestId("photo-detail")).not.toBeInTheDocument();
  });

  it("ignores hidden/closed pane responses and reloads when a photo returns", async () => {
    const old = deferred<RegionPreview>();
    const load = vi.fn<RegionLoader>().mockImplementation((path) => path === "/a.jpg" ? old.promise : Promise.resolve(result()));
    const options = props(load);
    const { rerender, unmount } = render(<ComparisonView {...options} />);
    fireEvent.click(screen.getByRole("button", { name: "Align birds / 1:1" }));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "Hide a.jpg from comparison" }));
    expect(options.onHide).toHaveBeenCalledWith("/a.jpg");
    rerender(<ComparisonView {...options} photos={photos.slice(1)} comparison={{ ...options.comparison, hidden: ["/a.jpg"] }} />);
    await act(async () => old.resolve(result({ sourceWidth: 1111 })));
    expect(screen.queryByText(/1111/)).not.toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "Detail of a.jpg" })).not.toBeInTheDocument();
    const closing = deferred<RegionPreview>();
    load.mockReturnValue(closing.promise);
    rerender(<ComparisonView {...options} />);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(3));
    unmount();
    await act(async () => closing.resolve(result({ sourceWidth: 2222 })));
    expect(screen.queryByTestId("photo-detail")).not.toBeInTheDocument();
  });
});
