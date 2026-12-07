import { afterEach, beforeEach, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { App } from "@/App";
import { PhotoCard } from "@/components/PhotoGrid";
import { resetSettings, settings, updateSettings } from "@/lib/settings";
import type { BirdInsight, FolderBrowser } from "@/model/browse";
import { resetFieldGuide } from "@/model/fieldGuide";
import { chooseSmartRecognition, fireEvent, render, screen, waitFor, within } from "@/test-utils";
import { FIELD_GUIDE_LIMIT, speciesKey, type FieldGuide, type FieldGuideRequest } from "../../../shared/fieldGuide";

// jsdom has no layout, so render every row the virtual grid would.
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    scrollToIndex() {},
    getTotalSize: () => count * 268,
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 268 })),
  }),
}));

const original = window.still;
beforeEach(() => {
  resetSettings();
  updateSettings({ didOfferTour: true });
  resetFieldGuide();
});
afterEach(() => { window.still = original; });

const SPECIES: Record<string, [string, string]> = {
  k: ["Collared Kingfisher", "colkin1"],
  o: ["Black-naped Oriole", "bknori1"],
};

/** A window bridge with a field guide kept in memory, behaving like the main process. */
function bridge(start: FieldGuide = { folder: "/guide", species: [] }) {
  let guide = start;
  let next = 1;
  const fieldGuide = vi.fn(async (request: FieldGuideRequest): Promise<FieldGuide | null> => {
    if (request.action === "add") {
      for (const photo of request.photos) {
        const key = speciesKey(photo.code, photo.label);
        let species = guide.species.find((item) => item.key === key);
        if (!species) {
          species = { key, code: photo.code, label: photo.label, scientificName: photo.scientificName, firstCollectedAt: next, photos: [] };
          guide = { ...guide, species: [...guide.species, species] };
        }
        const id = String(next++);
        const entry = { id, file: id, filePath: `/guide/${id}.jpg`, previewPath: `/guide/p/${id}.jpg`, sourcePath: photo.sourcePath, name: photo.sourcePath.split("/").pop()!, collectedAt: next };
        if (photo.replace) species.photos = species.photos.map((item) => (item.id === photo.replace ? entry : item));
        else if (species.photos.length >= FIELD_GUIDE_LIMIT) throw new Error("This species already has three photos. Choose one to replace.");
        else species.photos = [...species.photos, entry];
      }
    } else if (request.action === "remove") {
      guide = { ...guide, species: guide.species.map((item) => (item.key === request.key ? { ...item, photos: item.photos.filter((photo) => photo.id !== request.photo) } : item)).filter((item) => item.photos.length > 0) };
    }
    return structuredClone(guide);
  });
  window.still = {
    platform: "darwin", chrome: "mac", track: vi.fn(), setLanguage: vi.fn(), fieldGuide,
    birdModels: async () => ({ installed: true, downloadBytes: 1, installedBytes: 1 }),
    onBirdModelsProgress: () => () => {},
    windowState: async () => ({ maximized: false, fullscreen: false, focused: true }),
    onWindowState: () => () => {}, onMenuCommand: () => () => {},
  } as unknown as NonNullable<typeof window.still>;
  return { fieldGuide, guide: () => guide };
}

function insight(path: string): BirdInsight {
  const [label, code] = SPECIES[path.split("/").pop()![0]];
  return { path, label, level: "species", confidence: 0.9, detectorScore: 0.9, qualityScore: 70, focusScore: 70, exposureScore: 70, subjectSizeScore: 70, recommended: false, speciesCode: code, scientificName: null };
}

/** A folder of kingfisher and oriole photos; `identified` ones already carry their species. */
function folder(names: string[], identified: string[] = []): FolderBrowser {
  return {
    startupFolder: async () => "/pics", pickFolder: async () => null,
    scanFolder: async (path) => ({
      photos: names.map((name) => ({ name, relativePath: name, path: `${path}/${name}`, bytes: 10, modifiedUnixMs: 1, extension: "jpg" })),
      birds: identified.map((name) => insight(`${path}/${name}`)),
      reviewWarning: null,
    }),
    thumbnail: async () => ({ jpegBase64: "QUFB", width: 4, height: 2 }),
    birdStatus: async () => ({ ready: true, detail: "" }),
    identifyPhoto: async (path) => insight(path),
    speciesList: async () => ({
      regionId: "singapore", region: "Singapore", confirmed: true, regions: [{ id: "singapore", name: "Singapore" }],
      species: [
        { code: "colkin1", commonName: "Collared Kingfisher", scientificName: "Todiramphus chloris" },
        { code: "bknori1", commonName: "Black-naped Oriole", scientificName: "Oriolus chinensis" },
        { code: "copbar1", commonName: "Coppersmith Barbet", scientificName: "Psilopogon haemacephalus" },
      ],
    }),
    setRegion: async () => {},
  };
}

it("offers the new species after identification and collects the chosen ones", async () => {
  const { fieldGuide } = bridge();
  render(<App browser={folder(["k1.jpg", "k2.jpg", "o1.jpg"])} />);
  await screen.findByText("k1.jpg");
  expect(screen.getByRole("button", { name: "Field guide" })).toHaveTextContent("0 species");

  await chooseSmartRecognition("Bird identification");
  const prompt = await screen.findByTestId("new-birds");
  expect(within(prompt).getByRole("heading")).toHaveTextContent("2 new birds for your field guide!");
  expect(within(prompt).getByText("2 photos in this folder")).toBeInTheDocument();
  // Leave the oriole for later.
  fireEvent.click(within(prompt).getByRole("checkbox", { name: "Collect Black-naped Oriole" }));
  fireEvent.click(within(prompt).getByRole("button", { name: "Collect 1 species" }));

  await waitFor(() => expect(screen.queryByTestId("new-birds")).not.toBeInTheDocument());
  const added = fieldGuide.mock.calls.map(([request]) => request).find((request) => request.action === "add");
  expect(added?.action === "add" && added.photos.map((photo) => [photo.sourcePath, photo.code])).toEqual([["/pics/k1.jpg", "colkin1"]]);
  expect(await screen.findByTestId("field-guide-toast")).toHaveTextContent("New species collected: Collared Kingfisher");
  expect(screen.getByTestId("field-guide-toast")).toHaveTextContent("No. 1 in your field guide");
  expect(screen.getByRole("button", { name: "Field guide" })).toHaveTextContent("1 species");
  // The gallery marks what each photo is to the guide now.
  expect(screen.getAllByTestId("in-guide-badge")).toHaveLength(1);
  expect(screen.getAllByTestId("new-bird-badge")).toHaveLength(1);
  expect(screen.getAllByTestId("new-species-dot")).toHaveLength(1);
});

it("stops offering new birds once the person says so, and Settings turns the gallery badges off", async () => {
  bridge();
  const user = userEvent.setup();
  render(<App browser={folder(["k1.jpg", "o1.jpg"])} />);
  await screen.findByText("k1.jpg");
  await chooseSmartRecognition("Bird identification");
  const prompt = await screen.findByTestId("new-birds");
  await user.click(within(prompt).getByRole("checkbox", { name: "Don't show this again" }));
  await user.click(within(prompt).getByRole("button", { name: "Not now" }));
  expect(settings().fieldGuidePrompt).toBe(false);

  // Identifying again finds the same new species, and stays quiet.
  await chooseSmartRecognition("Bird identification");
  await screen.findByText("Every photo in this folder already has the selected analysis.");
  expect(screen.queryByTestId("new-birds")).not.toBeInTheDocument();

  expect(screen.getAllByTestId("new-bird-badge")).toHaveLength(2);
  await user.click(screen.getByRole("button", { name: "Settings" }));
  await user.click(await screen.findByRole("checkbox", { name: "Mark new birds in the gallery" }));
  expect(screen.queryByTestId("new-bird-badge")).not.toBeInTheDocument();
  expect(screen.queryByTestId("new-species-dot")).not.toBeInTheDocument();
  await user.click(screen.getByRole("checkbox", { name: "Suggest new birds after identification" }));
  expect(settings()).toMatchObject({ fieldGuidePrompt: true, fieldGuideBadges: false });
});

it("adds a photo from the gallery, and asks which to replace once a species has three", async () => {
  const { fieldGuide, guide } = bridge();
  const names = ["k1.jpg", "k2.jpg", "k3.jpg", "k4.jpg"];
  const user = userEvent.setup();
  render(<App browser={folder(names, names)} />);
  await screen.findByText("k1.jpg");
  const add = async (name: string) => {
    fireEvent.contextMenu(screen.getByText(name));
    await user.click(await screen.findByRole("menuitem", { name: "Add to field guide" }));
  };
  // The badge on a new bird adds it directly.
  await user.click(screen.getAllByTestId("new-bird-badge")[0]);
  await waitFor(() => expect(guide().species[0]?.photos).toHaveLength(1));
  await add("k2.jpg");
  await waitFor(() => expect(guide().species[0].photos).toHaveLength(2));
  await add("k3.jpg");
  await waitFor(() => expect(guide().species[0].photos).toHaveLength(3));
  expect(await screen.findByTestId("field-guide-toast")).toHaveTextContent("3 of 3 photos");

  await add("k4.jpg");
  const dialog = await screen.findByTestId("replace-photo");
  expect(within(dialog).getByRole("heading")).toHaveTextContent("Collared Kingfisher already has three photos");
  expect(within(dialog).getByRole("button", { name: "Replace" })).toBeDisabled();
  await user.click(within(dialog).getByRole("radio", { name: "Replace photo 2" }));
  await user.click(within(dialog).getByRole("button", { name: "Replace" }));
  await waitFor(() => expect(screen.queryByTestId("replace-photo")).not.toBeInTheDocument());
  expect(guide().species[0].photos.map((photo) => photo.name)).toEqual(["k1.jpg", "k4.jpg", "k3.jpg"]);
  const last = fieldGuide.mock.calls.at(-1)![0];
  expect(last.action === "add" && last.photos[0].replace).toBe("2");
});

it("shows the collection, the collector's level, and the region's species still to find", async () => {
  bridge({
    folder: "/guide",
    species: [{
      key: "colkin1", code: "colkin1", label: "Collared Kingfisher", scientificName: "Todiramphus chloris", firstCollectedAt: 1,
      photos: [{ id: "1", file: "a.jpg", filePath: "/guide/a.jpg", previewPath: "/guide/p/1.jpg", sourcePath: "/elsewhere/a.jpg", name: "a.jpg", collectedAt: 1 }],
    }],
  });
  const user = userEvent.setup();
  render(<App browser={folder(["k1.jpg", "o1.jpg"], ["k1.jpg", "o1.jpg"])} />);
  await screen.findByText("k1.jpg");
  await user.click(screen.getByRole("button", { name: "Field guide" }));

  const page = await screen.findByTestId("field-guide");
  expect(within(page).getByTestId("field-guide-count")).toHaveTextContent("1");
  expect(page).toHaveTextContent("First feather");
  expect(page).toHaveTextContent("4 more species to reach Fledgling");
  expect(page).toHaveTextContent("1 new species is waiting in this folder");
  expect(within(page).getByRole("button", { name: "Collared Kingfisher, 1 of 3 photos" })).toBeInTheDocument();
  const missing = within(page).getByRole("region", { name: "Still to find" });
  expect(missing).toHaveTextContent("Coppersmith Barbet");
  // A missing species with photos in the open folder leads straight to them.
  await user.click(within(missing).getByRole("button", { name: /Black-naped Oriole/ }));
  expect(screen.queryByTestId("field-guide")).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Black-naped Oriole");

  await user.click(screen.getByRole("button", { name: "Field guide" }));
  await user.click(within(await screen.findByTestId("field-guide")).getByRole("button", { name: "Collared Kingfisher, 1 of 3 photos" }));
  const species = await screen.findByRole("dialog");
  expect(species).toHaveTextContent("No. 001");
  await user.click(within(species).getByRole("button", { name: "Remove from field guide" }));
  await user.click(within(species).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(within(screen.getByTestId("field-guide")).getByTestId("field-guide-count")).toHaveTextContent("0"));
  expect(screen.getByTestId("field-guide")).toHaveTextContent("Your first bird is waiting");
});

it("browses the field guide by order and family, with the region's species still to find", async () => {
  bridge({
    folder: "/guide",
    species: [{
      key: "colkin1", code: "colkin1", label: "Collared Kingfisher", scientificName: "Todiramphus chloris", firstCollectedAt: 1,
      photos: [{ id: "1", file: "a.jpg", filePath: "/guide/a.jpg", previewPath: "/guide/p/1.jpg", sourcePath: "/elsewhere/a.jpg", name: "a.jpg", collectedAt: 1 }],
    }],
  });
  const user = userEvent.setup();
  render(<App browser={folder(["k1.jpg"], ["k1.jpg"])} />);
  await screen.findByText("k1.jpg");
  await user.click(screen.getByRole("button", { name: "Field guide" }));
  const page = await screen.findByTestId("field-guide");
  await user.click(within(page).getByRole("radio", { name: "Taxonomy" }));
  expect(settings().fieldGuideView).toBe("taxonomy");

  const browser = within(page).getByTestId("field-guide-taxonomy");
  // Kingfishers (Coraciiformes) come before barbets (Piciformes), each with what's collected of it.
  const coraciiformes = within(browser).getByRole("region", { name: "Coraciiformes" });
  expect(coraciiformes.compareDocumentPosition(within(browser).getByRole("region", { name: "Piciformes" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const kingfishers = within(browser).getByRole("region", { name: "Kingfishers" });
  expect(within(kingfishers).getByRole("button", { name: "Collared Kingfisher, 1 of 3 photos" })).toBeInTheDocument();
  expect(within(kingfishers).getByLabelText("1 of 1 species collected")).toBeInTheDocument();
  const barbets = within(browser).getByRole("region", { name: "Asian Barbets" });
  expect(within(barbets).getByRole("list", { name: "Still to find" })).toHaveTextContent("Coppersmith Barbet");

  // Choosing an order shows only it, and the toolbar can hide the species still to find.
  const outline = within(browser).getByRole("navigation", { name: "Orders and families" });
  await user.click(within(outline).getByRole("button", { name: /^Coraciiformes/ }));
  expect(within(browser).queryByRole("region", { name: "Asian Barbets" })).not.toBeInTheDocument();
  await user.click(within(outline).getByRole("button", { name: /^All orders/ }));
  await user.click(within(page).getByRole("button", { name: "Show species still to find" }));
  expect(within(browser).queryByRole("region", { name: "Asian Barbets" })).not.toBeInTheDocument();
  expect(within(browser).getByRole("region", { name: "Kingfishers" })).toBeInTheDocument();

  // The species' page shows where it sits.
  await user.click(within(browser).getByRole("button", { name: "Collared Kingfisher, 1 of 3 photos" }));
  expect(within(await screen.findByRole("dialog")).getByTestId("taxon-path")).toHaveTextContent("CoraciiformesKingfishersTodiramphus");
});

it("hides the field guide where there is no window bridge, and marks cards from their status", () => {
  render(<PhotoCard name="a.jpg" path="/a.jpg" focused={false} rating={0} mark="none" selected={false} thumbnailSrc="x" guideStatus="new" menu={{ onCollect: () => {} }} />);
  expect(screen.getByTestId("new-bird-badge")).toHaveTextContent("New bird");
  render(<PhotoCard name="b.jpg" path="/b.jpg" focused={false} rating={0} mark="none" selected={false} thumbnailSrc="x" guideStatus="new" newBirdBadge={false} />);
  expect(screen.getAllByTestId("new-bird-badge")).toHaveLength(1);
  render(<PhotoCard name="c.jpg" path="/c.jpg" focused={false} rating={0} mark="none" selected={false} thumbnailSrc="x" guideStatus="known" />);
  expect(screen.queryByTestId("in-guide-badge")).not.toBeInTheDocument();
});
