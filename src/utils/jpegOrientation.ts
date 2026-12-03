import { ValidationError } from "@/common/errors/validation";

// Turns a stored JPEG by changing only its EXIF orientation note: the compressed picture is copied byte
// for byte, so nothing is lost however many times it is turned. Browsers apply the note when they show it.
export type RotateDirection = "left" | "right";

const SOI = 0xffd8;
const APP0 = 0xffe0;
const APP1 = 0xffe1;
const START_OF_SCAN = 0xffda;
const ORIENTATION_TAG = 0x0112;
// The EXIF values for 0, 90, 180 and 270 degrees clockwise. The other four values are mirrored ones,
// which the upload pipeline never produces.
const CLOCKWISE_VALUES = [1, 6, 3, 8] as const;

function unsupported(reason: string): ValidationError {
  return new ValidationError("This image cannot be rotated.", [{ field: "file", message: reason }]);
}

function turn(value: number, direction: RotateDirection): number {
  const step = CLOCKWISE_VALUES.indexOf(value as (typeof CLOCKWISE_VALUES)[number]);
  if (step < 0) throw unsupported(`Unexpected orientation value ${value}`);
  return CLOCKWISE_VALUES[(step + (direction === "right" ? 1 : 3)) % 4];
}

// A minimal EXIF segment holding the orientation and nothing else.
function orientationSegment(value: number): Buffer {
  return Buffer.from([
    0xff, 0xe1, 0x00, 0x22,
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // "Exif"
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // big-endian TIFF header
    0x00, 0x01, // one entry
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, value, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, // no further directory
  ]);
}

// Rewrites the value inside an existing EXIF segment that starts at `start`; false if it holds none.
function patchExif(jpeg: Buffer, start: number, direction: RotateDirection): boolean {
  const tiff = start + 10;
  const littleEndian = jpeg.toString("ascii", tiff, tiff + 2) === "II";
  const read16 = (at: number): number => (littleEndian ? jpeg.readUInt16LE(at) : jpeg.readUInt16BE(at));
  const read32 = (at: number): number => (littleEndian ? jpeg.readUInt32LE(at) : jpeg.readUInt32BE(at));
  const directory = tiff + read32(tiff + 4);
  for (let index = 0; index < read16(directory); index++) {
    const entry = directory + 2 + index * 12;
    if (read16(entry) !== ORIENTATION_TAG) continue;
    const next = turn(read16(entry + 8), direction);
    if (littleEndian) jpeg.writeUInt16LE(next, entry + 8);
    else jpeg.writeUInt16BE(next, entry + 8);
    return true;
  }
  return false;
}

export function rotateJpeg(source: Buffer, direction: RotateDirection): Buffer {
  if (source.length < 4 || source.readUInt16BE(0) !== SOI) throw unsupported("Not a JPEG file");
  const jpeg = Buffer.from(source);
  // A new segment goes right after the start marker, or after the JFIF header when there is one.
  let insertAt = 2;
  let at = 2;
  while (at + 4 <= jpeg.length) {
    const marker = jpeg.readUInt16BE(at);
    if (marker === START_OF_SCAN) break;
    const end = at + 2 + jpeg.readUInt16BE(at + 2);
    if (marker === APP0 && at === 2) insertAt = end;
    if (marker === APP1 && jpeg.toString("ascii", at + 4, at + 8) === "Exif") {
      if (!patchExif(jpeg, at, direction)) throw unsupported("EXIF data without an orientation entry");
      return jpeg;
    }
    at = end;
  }
  // No note yet means the picture is shown as stored (value 1).
  return Buffer.concat([jpeg.subarray(0, insertAt), orientationSegment(turn(1, direction)), jpeg.subarray(insertAt)]);
}
