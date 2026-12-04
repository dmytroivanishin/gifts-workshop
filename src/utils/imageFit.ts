export interface Size {
  width: number;
  height: number;
}

// The long side becomes at most `maxSide`; a smaller picture is never enlarged.
export function fitInside({ width, height }: Size, maxSide: number): Size {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export type SourceFormat = "jpeg" | "png";

// Judged by the first bytes, not by the file name or the type the picker reports.
export function sourceFormat(head: Uint8Array): SourceFormat | undefined {
  const startsWith = (...bytes: number[]): boolean => bytes.every((byte, index) => head[index] === byte);
  if (startsWith(0xff, 0xd8, 0xff)) return "jpeg";
  if (startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "png";
  return undefined;
}
