import { describe, it, expect } from "vitest";
import sharp from "sharp";
import { rotateJpeg, type RotateDirection } from "@/utils/jpegOrientation";

// 80x40, left half red, right half blue: every turn puts red on a different side.
async function picture(): Promise<Buffer> {
  const blue = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#0000ff" } }).png().toBuffer();
  return sharp({ create: { width: 80, height: 40, channels: 3, background: "#ff0000" } })
    .composite([{ input: blue, left: 40, top: 0 }])
    .jpeg({ progressive: true })
    .toBuffer();
}

// Where the red half ends up once a viewer has applied the note.
async function redSide(jpeg: Buffer): Promise<string> {
  const { data, info } = await sharp(jpeg).autoOrient().raw().toBuffer({ resolveWithObject: true });
  const isRed = (x: number, y: number): boolean => {
    const at = (y * info.width + x) * info.channels;
    return data[at] > data[at + 2];
  };
  if (info.width > info.height) return isRed(2, info.height / 2) ? "left" : "right";
  return isRed(info.width / 2, 2) ? "top" : "bottom";
}

const rotate = (jpeg: Buffer, ...turns: RotateDirection[]): Buffer => turns.reduce(rotateJpeg, jpeg);
const pixels = (jpeg: Buffer): Promise<Buffer> => sharp(jpeg).raw().toBuffer();

describe("rotateJpeg", () => {
  it.each<[string, RotateDirection[], string]>([
    ["right", ["right"], "top"],
    ["right twice", ["right", "right"], "right"],
    ["right three times", ["right", "right", "right"], "bottom"],
    ["four times right", ["right", "right", "right", "right"], "left"],
    ["left", ["left"], "bottom"],
    ["right then left", ["right", "left"], "left"],
  ])("shows the picture turned: %s", async (_name, turns, side) => {
    expect(await redSide(rotate(await picture(), ...turns))).toBe(side);
  });

  it("never recompresses: the stored pixels stay identical and the file stops growing", async () => {
    const original = await picture();
    const once = rotate(original, "right");
    const many = rotate(once, "right", "right", "left", "right", "right", "right", "left");
    expect((await pixels(many)).equals(await pixels(original))).toBe(true);
    expect(many.length).toBe(once.length);
  });

  it.each([1, 6])("changes the note of a file that already has EXIF data (orientation %i)", async (orientation) => {
    const withExif = await sharp(await picture()).withMetadata({ orientation }).toBuffer();
    const turned = rotate(withExif, "right");
    expect((await sharp(turned).metadata()).orientation).toBe(orientation === 1 ? 6 : 3);
    expect(turned.length).toBe(withExif.length);
  });

  it("refuses a file that is not a JPEG", () => {
    expect(() => rotateJpeg(Buffer.from("not an image"), "left")).toThrow("cannot be rotated");
  });
});
