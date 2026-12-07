import { act, chooseOption, fireEvent, render, screen } from "@/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PhotoEditor } from "@/components/PhotoEditor";

let loadedImage: HTMLImageElement;
let resize: () => void;
const context = { setTransform: vi.fn(), clearRect: vi.fn(), translate: vi.fn(), scale: vi.fn(), rotate: vi.fn(), drawImage: vi.fn() };

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(624);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(424);
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal("devicePixelRatio", 2);
  vi.stubGlobal("Image", class {
    naturalWidth = 600;
    naturalHeight = 400;
    constructor() { loadedImage = this as unknown as HTMLImageElement; }
  });
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() {}
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function openEditor() {
  const onSave = vi.fn();
  render(<PhotoEditor name="bird.jpg" src="preview" original={{ width: 6000, height: 4000 }}
    birdBox={[0.6, 0.5, 0.1, 0.1]} saving={false} onSave={onSave} onClose={vi.fn()} />);
  act(() => loadedImage.onload?.(new Event("load")));
  return onSave;
}
const photo = () => screen.getByRole("img", { name: "Photo with adjustable crop frame" });
const frame = () => screen.getByRole("button", { name: "Move crop frame" });
function halfCrop() {
  const handle = screen.getByRole("button", { name: "Resize crop bottom right corner" });
  fireEvent.pointerDown(handle, { button: 0, clientX: 612, clientY: 412 });
  fireEvent.pointerMove(handle, { clientX: 312, clientY: 212 });
  expect(photo().style.width).toBe("600px");
  expect(frame().style.width).toBe("300px");
  fireEvent.pointerUp(handle);
}
function expectFitted() {
  const p = photo().style, f = frame().style;
  const width = parseFloat(f.width), height = parseFloat(f.height);
  expect(parseFloat(p.left) + parseFloat(f.left) + width / 2).toBeCloseTo(312);
  expect(parseFloat(p.top) + parseFloat(f.top) + height / 2).toBeCloseTo(212);
  expect(width).toBeLessThanOrEqual(600.00001);
  expect(height).toBeLessThanOrEqual(400.00001);
  expect(Math.max(width / 600, height / 400)).toBeCloseTo(1);
}

describe("crop preview auto-fit", () => {
  it("fits only after release, keeps successive drags accurate, and saves the selected source region", () => {
    const onSave = openEditor();
    halfCrop();
    expect(photo().style.width).toBe("1200px");
    expectFitted();
    fireEvent.pointerDown(frame(), { button: 0, clientX: 200, clientY: 200 });
    fireEvent.pointerMove(frame(), { clientX: 320, clientY: 280 });
    expect(photo().style.left).toBe("12px");
    fireEvent.pointerUp(frame());
    expect(parseFloat(photo().style.left)).toBeCloseTo(-108);
    expectFitted();
    fireEvent.click(screen.getByRole("button", { name: "Save copy…" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm filename and save" }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ crop: [0.1, 0.1, 0.5, 0.5] }), "jpeg", "bird edited");
  });

  it("refits undo, redo and clear crop and bounds the canvas allocation at maximum zoom", () => {
    openEditor();
    halfCrop();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(photo().style.width).toBe("600px");
    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    expect(photo().style.width).toBe("1200px");
    const handle = screen.getByRole("button", { name: "Resize crop bottom right corner" });
    fireEvent.pointerDown(handle, { button: 0, clientX: 612, clientY: 412 });
    fireEvent.pointerMove(handle, { clientX: -10000, clientY: -10000 });
    fireEvent.pointerCancel(handle);
    expectFitted();
    const canvas = screen.getByTestId("editor-canvas") as HTMLCanvasElement;
    expect(canvas.width).toBe(1248);
    expect(canvas.height).toBe(848);
    fireEvent.click(screen.getByRole("button", { name: "Clear crop" }));
    expect(photo().style.width).toBe("600px");
    expectFitted();
  });

  it("fits aspect presets, rotation, flips, automatic bird crops and reset", async () => {
    openEditor();
    await chooseOption("Aspect ratio", "1:1 · Square");
    expectFitted();
    expect(parseFloat(frame().style.width)).toBeCloseTo(400);
    fireEvent.click(screen.getByRole("button", { name: "Right 90°" }));
    expectFitted();
    fireEvent.click(screen.getByRole("button", { name: "Flip horizontal" }));
    expectFitted();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Auto crop around bird" })));
    expectFitted();
    expect(parseFloat(photo().style.width)).toBeGreaterThan(1000);
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(photo().style.width).toBe("600px");
    expectFitted();
  });

  it("refits when the preview viewport changes", () => {
    openEditor();
    halfCrop();
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(324);
    act(() => resize());
    expect(frame().style.width).toBe("300px");
    expect(frame().style.height).toBe("200px");
    expect(parseFloat(photo().style.left) + parseFloat(frame().style.left)).toBeCloseTo(12);
  });

  it("restores a rotated landscape selection and exports source coordinates after changing aspect", async () => {
    const onSave = openEditor();
    halfCrop();
    fireEvent.pointerDown(frame(), { button: 0, clientX: 200, clientY: 200 });
    fireEvent.pointerMove(frame(), { clientX: 350, clientY: 300 });
    fireEvent.pointerUp(frame());
    fireEvent.click(screen.getByRole("button", { name: "Right 90°" }));
    fireEvent.click(screen.getByRole("button", { name: "Flip horizontal" }));
    expectFitted();
    expect(screen.getByTestId("editor-output-size")).toHaveTextContent("2,000 × 3,000 pixels");
    await chooseOption("Aspect ratio", "9:16");
    expectFitted();
    expect(parseFloat(frame().style.width) / parseFloat(frame().style.height)).toBeCloseTo(9 / 16);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expectFitted();
    expect(screen.getByRole("combobox", { name: "Aspect ratio" })).toHaveTextContent("Freeform");
    expect(screen.getByTestId("editor-output-size")).toHaveTextContent("2,000 × 3,000 pixels");
    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    expect(screen.getByRole("combobox", { name: "Aspect ratio" })).toHaveTextContent("9:16");
    expectFitted();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    fireEvent.click(screen.getByRole("button", { name: "Save copy…" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm filename and save" }));
    expect(onSave).toHaveBeenCalledWith({ quarterTurns: 1, flipHorizontal: true,
      flipVertical: false, crop: [0.125, 0.125, 0.5, 0.5] }, "jpeg", "bird edited");
  });
});

describe("save destination and overwrite original", () => {
  it("checks Save in same folder by default and skips OS folder dialog, then calls onSaveAs when unchecked", () => {
    const onSave = vi.fn();
    const onSaveAs = vi.fn();
    const onSaveInSameFolderChange = vi.fn();
    const { rerender } = render(
      <PhotoEditor
        name="bird.jpg"
        src="preview"
        original={{ width: 6000, height: 4000 }}
        saveInSameFolder={true}
        onSaveInSameFolderChange={onSaveInSameFolderChange}
        saving={false}
        onSave={onSave}
        onSaveAs={onSaveAs}
        onClose={vi.fn()}
      />,
    );
    act(() => loadedImage.onload?.(new Event("load")));

    const checkbox = screen.getByRole("checkbox", { name: "Save in same folder" }) as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Save copy…" }));
    expect(onSaveAs).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Confirm filename and save" })).toBeInTheDocument();

    fireEvent.click(checkbox);
    expect(onSaveInSameFolderChange).toHaveBeenCalledWith(false);
    rerender(
      <PhotoEditor
        name="bird.jpg"
        src="preview"
        original={{ width: 6000, height: 4000 }}
        saveInSameFolder={false}
        onSaveInSameFolderChange={onSaveInSameFolderChange}
        saving={false}
        onSave={onSave}
        onSaveAs={onSaveAs}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Confirm filename and save" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save copy…" }));
    expect(onSaveAs).toHaveBeenCalledWith(expect.objectContaining({ quarterTurns: 0 }), "jpeg", "bird edited");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("requires confirmation before overwriting and always uses the original format", async () => {
    const onOverwrite = vi.fn();
    render(
      <PhotoEditor
        name="bird.png"
        src="preview"
        original={{ width: 6000, height: 4000 }}
        saving={false}
        onSave={vi.fn()}
        onOverwrite={onOverwrite}
        onClose={vi.fn()}
      />,
    );
    act(() => loadedImage.onload?.(new Event("load")));
    expect(screen.getByRole("combobox", { name: "Format" })).toHaveTextContent("PNG");

    // Switching export format for copies must not change the format used for overwriting the PNG original.
    await chooseOption("Format", "JPEG");
    fireEvent.click(screen.getByRole("button", { name: "Right 90°" }));
    fireEvent.click(screen.getByRole("button", { name: "Overwrite original…" }));

    expect(screen.getByText("Overwrite original photo?")).toBeInTheDocument();
    expect(onOverwrite).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onOverwrite).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Overwrite original…" }));
    fireEvent.click(screen.getByRole("button", { name: "Overwrite original" }));
    expect(onOverwrite).toHaveBeenCalledWith(expect.objectContaining({ quarterTurns: 1 }), "png");
  });

  it("disables Overwrite original for non-writable formats and hides it in Photos library mode", () => {
    const { rerender } = render(
      <PhotoEditor
        name="bird.heic"
        src="preview"
        original={{ width: 6000, height: 4000 }}
        saving={false}
        onSave={vi.fn()}
        onOverwrite={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    act(() => loadedImage.onload?.(new Event("load")));
    expect(screen.getByRole("button", { name: "Overwrite original…" })).toBeDisabled();
    expect(screen.getByText("Only JPEG, PNG, and TIFF originals can be overwritten.")).toBeInTheDocument();

    rerender(
      <PhotoEditor
        name="bird.jpg"
        src="preview"
        original={{ width: 6000, height: 4000 }}
        inPhotos={true}
        saveInSameFolder={true}
        saving={false}
        onSave={vi.fn()}
        onSaveAs={vi.fn()}
        onOverwrite={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Overwrite original…" })).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Save in Photos" })).toBeInTheDocument();
  });
});
