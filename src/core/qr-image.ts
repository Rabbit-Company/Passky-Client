import { readQRCode } from "@rabbit-company/qrcode/reader";

const maximumSide = 4000;

export async function readQrImage(image: Blob): Promise<string | null> {
  if (!image.type.startsWith("image/")) return null;

  const bitmap = await createImageBitmap(image);
  const scale = Math.min(
    1,
    maximumSide / Math.max(bitmap.width, bitmap.height),
  );
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));

  const canvas =
    typeof OffscreenCanvas === "function"
      ? new OffscreenCanvas(width, height)
      : Object.assign(document.createElement("canvas"), { width, height });
  const context = canvas.getContext("2d", { willReadFrequently: true }) as
    OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
  if (!context) return null;

  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  return readQRCode(context.getImageData(0, 0, width, height))?.text ?? null;
}

export function imageFrom(transfer: DataTransfer | null): File | null {
  return (
    [...(transfer?.files ?? [])].find((file) =>
      file.type.startsWith("image/"),
    ) ?? null
  );
}
