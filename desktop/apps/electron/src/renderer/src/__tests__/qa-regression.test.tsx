import { act, fireEvent, render, screen, waitFor } from "@/test-utils";
import { describe, expect, it, vi } from "vitest";
import { App } from "@/App";
import type { FolderBrowser } from "@/model/browse";

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: () => ({
    scrollToIndex() {},
    getTotalSize: () => 232,
    getVirtualItems: () => [{ index: 0, key: 0, start: 0 }],
  }),
}));

const browser: FolderBrowser = {
  startupFolder: async () => null,
  pickFolder: async () => "/qa",
  scanFolder: async () => ({
    photos: ["a.jpg", "b.jpg"].map((name) => ({
      name,
      path: `/qa/${name}`,
      relativePath: name,
      bytes: 10,
      modifiedUnixMs: 1,
      extension: "jpg",
    })),
    reviewWarning: null,
  }),
  thumbnail: async () => ({ jpegBase64: "QUFB", width: 4, height: 2 }),
};

describe("QA regressions", () => {
  it("fresh launch should have zero photos before a folder is opened", async () => {
    render(<App browser={browser} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Choose folder" })).toBeEnabled());
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Every bird/ })).toBeInTheDocument();
    expect(screen.queryByText(/SG-\d+\.jpg/)).not.toBeInTheDocument();
  });

  it("clicking a photo should make it the target of preview", async () => {
    render(<App browser={browser} />);
    fireEvent.click(screen.getByRole("button", { name: "Choose folder" }));
    await waitFor(() => expect(screen.getByRole("grid")).toHaveAttribute("data-photo-count", "2"));
    fireEvent.click(screen.getByText("b.jpg"));
    const inspector = await screen.findByRole("complementary", { name: "Bird details" });
    expect(inspector).toHaveTextContent("b.jpg");
    expect(inspector).toHaveTextContent("Not identified");
    fireEvent.click(screen.getByRole("button", { name: "Close preview" }));
    expect(screen.queryByRole("complementary", { name: "Bird details" })).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("grid"), { key: " " });
    expect(screen.getByTestId("focus-summary")).toHaveTextContent("b.jpg");
    expect(screen.getByRole("dialog", { name: "Photo preview" })).toHaveTextContent("b.jpg");
  });
});

it("keeps a picture that arrives in the same render as the scan's first picture", async () => {
  const pictures = new Map<string, (thumb: { jpegBase64: string; width: number; height: number }) => void>();
  let speciesReady: () => void = () => {};
  // The species list is slower than the pictures, so the scan is still finishing when they arrive.
  const speciesList = vi.fn<NonNullable<FolderBrowser["speciesList"]>>(() => new Promise((resolve) => {
    speciesReady = () => resolve({ regionId: "singapore", region: "Singapore", regions: [], species: [] });
  }));
  const racing: FolderBrowser = {
    ...browser,
    thumbnail: (path) => new Promise((resolve) => { pictures.set(path, resolve); }),
    speciesList,
  };
  render(<App browser={racing} />);
  // The first species list is read as the window opens, the second as the scan finishes.
  await waitFor(() => expect(speciesList).toHaveBeenCalledTimes(1));
  await act(async () => speciesReady());
  fireEvent.click(screen.getByRole("button", { name: "Choose folder" }));
  await waitFor(() => expect([...pictures.keys()]).toEqual(["/qa/a.jpg", "/qa/b.jpg"]));
  await waitFor(() => expect(speciesList).toHaveBeenCalledTimes(2));
  // The second card's picture and the end of the scan land in one task, as replies from the
  // main process can. Outside `act`, React renders once after both, the way the window does.
  const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const acting = environment.IS_REACT_ACT_ENVIRONMENT;
  environment.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    pictures.get("/qa/b.jpg")!({ jpegBase64: "QkJC", width: 4, height: 2 });
    pictures.get("/qa/a.jpg")!({ jpegBase64: "QUFB", width: 4, height: 2 });
    speciesReady();
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    environment.IS_REACT_ACT_ENVIRONMENT = acting;
  }
  await waitFor(() => expect(screen.getAllByRole("img").map((image) => image.getAttribute("alt"))).toEqual(["a.jpg", "b.jpg"]));
  expect(screen.queryByText("Loading")).toBeNull();
});
