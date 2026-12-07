import { describe, expect, it } from "vitest";
import { birdCenteredCrop, rotateCropClockwise, flipCropHorizontal, type Crop } from "./crop";

describe("bird-centered cropping", () => {
  const image = { width: 6000, height: 4000 };
  it("centers the bird with breathing room", () => {
    const crop = birdCenteredCrop([0.4, 0.3, 0.2, 0.2], null, image)!;
    expect(crop[0] + crop[2] / 2).toBeCloseTo(0.5);
    expect(crop[1] + crop[3] / 2).toBeCloseTo(0.4);
    expect(crop[2]).toBeCloseTo(0.3);
    expect(crop[3]).toBeCloseTo(0.3);
  });
  it("preserves the selected pixel ratio near photo edges", () => {
    const crop = birdCenteredCrop([0.85, 0.85, 0.15, 0.15], 1, image)!;
    expect(crop[2] * image.width / (crop[3] * image.height)).toBeCloseTo(1);
    expect(crop[0] + crop[2]).toBeCloseTo(1);
    expect(crop[1] + crop[3]).toBeCloseTo(1);
  });
  it("centers on the transformed bird after rotation and mirroring", () => {
    const box = flipCropHorizontal(rotateCropClockwise([0.1, 0.2, 0.2, 0.3]));
    const crop = birdCenteredCrop(box, null, { width: 4000, height: 6000 })!;
    expect(crop[0] + crop[2] / 2).toBeCloseTo(0.35);
    expect(crop[1] + crop[3] / 2).toBeCloseTo(0.2);
  });
  it.each<Crop>([[0, 0, 0, 0], [NaN, 0, 1, 1], [2, 2, 0.1, 0.1]])("rejects unusable detection %j", (...box) => {
    expect(birdCenteredCrop(box, null, image)).toBeNull();
  });
});
