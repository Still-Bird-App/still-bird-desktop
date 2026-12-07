import { fireEvent, render, screen, within } from "@/test-utils";
import { describe, expect, it, vi } from "vitest";
import { PhotoPreview } from "@/components/PhotoPreview";
import { Inspector } from "@/components/Inspector";

const base = { name: "DSC01072.JPG", path: "/a/DSC01072.JPG", src: "preview", rating: 0, mark: "none" as const, onClose: vi.fn(), onReviewKey: vi.fn() };

function handlers() {
  return { onPrevious: vi.fn(), onNext: vi.fn(), onEdit: vi.fn(), onExternalEditor: vi.fn(), onShare: vi.fn() };
}

describe("large preview top bar", () => {
  it("holds browsing, the view controls, the photo's actions, and Done together", () => {
    const actions = handlers();
    const onClose = vi.fn();
    render(<PhotoPreview {...base} {...actions} onClose={onClose} loadRegion={vi.fn()} atStart externalEditorName="Photoshop" />);
    const dialog = screen.getByRole("dialog", { name: "Photo preview" });
    const title = within(dialog).getByRole("heading", { name: "DSC01072.JPG", level: 2 });
    // One bar: the arrows, the name, and every button share the header row above the photo.
    const bar = title.closest(".\\@container")!;
    for (const name of ["Previous photo", "Next photo", "Fit whole photo", "Original size / 1:1", "Edit", "Open in Photoshop", "Share", "Done"]) {
      expect(within(bar as HTMLElement).getByRole("button", { name })).toBeInTheDocument();
    }
    expect(within(dialog).getByRole("group", { name: "Photo actions" })).toBeInTheDocument();

    expect(within(dialog).getByRole("button", { name: "Previous photo" })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Next photo" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Edit" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Open in Photoshop" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Share" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    expect(actions.onPrevious).not.toHaveBeenCalled();
    expect(actions.onNext).toHaveBeenCalledTimes(1);
    expect(actions.onEdit).toHaveBeenCalledTimes(1);
    expect(actions.onExternalEditor).toHaveBeenCalledTimes(1);
    expect(actions.onShare).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("marks the current view like a segmented control", () => {
    render(<PhotoPreview {...base} loadRegion={vi.fn()} />);
    const size = screen.getByRole("group", { name: "Image size" });
    expect(within(size).getByRole("button", { name: "Fit whole photo" })).toHaveAttribute("aria-pressed", "true");
    expect(within(size).getByRole("button", { name: "Fit whole photo" })).toHaveClass("bg-secondary");
    expect(within(size).getByRole("button", { name: "Original size / 1:1" })).toHaveAttribute("aria-pressed", "false");
    expect(within(size).getByRole("button", { name: "Original size / 1:1" })).not.toHaveClass("bg-secondary");
  });

  it("keeps labels for wide bars and names icon-only buttons for narrow ones", () => {
    const { unmount } = render(<PhotoPreview {...base} {...handlers()} />);
    const share = screen.getByRole("button", { name: "Share" });
    expect(share).toHaveAttribute("aria-label", "Share");
    // The label shows from the container breakpoint up; below it the icon and tooltip remain.
    expect(within(share).getByText("Share")).toHaveClass("hidden", "@4xl:block");
    expect(within(screen.getByRole("button", { name: "Open in external editor" })).getByText("Open in external editor")).toHaveClass("hidden", "@5xl:block");
    unmount();
    // Outline birds takes room in the bar, so the action labels fold sooner.
    const bird = { path: "/a/DSC01072.JPG", label: "Bird", level: "bird" as const, confidence: 0.9, detectorScore: 0.9, qualityScore: null,
      focusScore: null, exposureScore: null, subjectSizeScore: null, recommended: false, birdBox: [0.1, 0.2, 0.2, 0.3] as [number, number, number, number] };
    render(<PhotoPreview {...base} {...handlers()} insight={bird} />);
    expect(within(screen.getByRole("button", { name: "Outline birds" })).getByText("Outline birds")).toHaveClass("hidden", "@4xl:block");
    expect(within(screen.getByRole("button", { name: "Share" })).getByText("Share")).toHaveClass("hidden", "@5xl:block");
    expect(within(screen.getByRole("button", { name: "Open in external editor" })).getByText("Open in external editor")).toHaveClass("hidden", "@6xl:block");
  });

  it("browses videos but offers no photo actions for them", () => {
    render(<PhotoPreview {...base} {...handlers()} video />);
    expect(screen.getByRole("button", { name: "Next photo" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Photo actions" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Image size" })).toBeNull();
  });

  it("leaves the arrows out when there is nothing to browse", () => {
    render(<PhotoPreview {...base} />);
    expect(screen.queryByRole("button", { name: "Next photo" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Photo actions" })).toBeNull();
    expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();
  });
});

describe("details panel", () => {
  const panel = { name: "a.jpg", rating: 0, mark: "none" as const, atStart: false, atEnd: false, canReview: true,
    onClose: vi.fn(), onExpand: vi.fn(), onRate: vi.fn(), onToggleKeep: vi.fn(), onToggleTrash: vi.fn() };

  it("keeps browsing and actions beside the grid", () => {
    render(<Inspector {...panel} {...handlers()} />);
    const aside = screen.getByRole("complementary", { name: "Bird details" });
    for (const name of ["Previous photo", "Next photo", "Edit", "Open in external editor", "Share"]) {
      expect(within(aside).getByRole("button", { name })).toBeInTheDocument();
    }
  });

  it("leaves them to the top bar inside the large preview", () => {
    render(<Inspector {...panel} {...handlers()} embedded />);
    const aside = screen.getByRole("complementary", { name: "Bird details" });
    for (const name of ["Previous photo", "Next photo", "Edit", "Open in external editor", "Share"]) {
      expect(within(aside).queryByRole("button", { name })).toBeNull();
    }
    expect(within(aside).queryByRole("heading", { name: "a.jpg" })).toBeNull();
  });
});

describe("show in File Explorer", () => {
  const panel = { name: "a.jpg", rating: 0, mark: "none" as const, atStart: false, atEnd: false, canReview: true,
    onClose: vi.fn(), onExpand: vi.fn(), onRate: vi.fn(), onToggleKeep: vi.fn(), onToggleTrash: vi.fn(), onPrevious: vi.fn(), onNext: vi.fn() };

  it("sits with the photo's actions in the large preview, icon only", () => {
    const onReveal = vi.fn();
    render(<PhotoPreview {...base} {...handlers()} onReveal={onReveal} />);
    const group = screen.getByRole("group", { name: "Photo actions" });
    const reveal = within(group).getByRole("button", { name: "Show in File Explorer" });
    // Its label lives in the tooltip, so the labelled buttons keep their breakpoints.
    expect(within(reveal).queryByText("Show in File Explorer")).toBeNull();
    fireEvent.click(reveal);
    expect(onReveal).toHaveBeenCalledTimes(1);
  });

  it("is offered for videos, which have no photo actions", () => {
    const onReveal = vi.fn();
    render(<PhotoPreview {...base} {...handlers()} video onReveal={onReveal} />);
    expect(screen.queryByRole("group", { name: "Photo actions" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show in File Explorer" }));
    expect(onReveal).toHaveBeenCalledTimes(1);
  });

  it("shows why it failed inside the preview until dismissed", () => {
    const onDismissAlert = vi.fn();
    const { rerender } = render(<PhotoPreview {...base} alert="This photo’s folder couldn’t be opened." onDismissAlert={onDismissAlert} />);
    expect(screen.getByRole("alert")).toHaveTextContent("This photo’s folder couldn’t be opened.");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss notification" }));
    expect(onDismissAlert).toHaveBeenCalledTimes(1);
    rerender(<PhotoPreview {...base} />);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("sits in the details panel's file info beside the grid, for photos and videos", () => {
    const onReveal = vi.fn();
    const { rerender } = render(<Inspector {...panel} onReveal={onReveal} />);
    fireEvent.click(screen.getByRole("button", { name: "Show in File Explorer" }));
    rerender(<Inspector {...panel} onReveal={onReveal} video />);
    fireEvent.click(screen.getByRole("button", { name: "Show in File Explorer" }));
    expect(onReveal).toHaveBeenCalledTimes(2);
  });

  it("leaves it to the top bar inside the large preview", () => {
    render(<Inspector {...panel} onReveal={vi.fn()} embedded />);
    expect(screen.queryByRole("button", { name: "Show in File Explorer" })).toBeNull();
  });
});
