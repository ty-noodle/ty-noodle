export function isApplePhotoDevice(device: Pick<Navigator, "userAgent" | "platform" | "maxTouchPoints">) {
  return /iPad|iPhone|iPod/.test(device.userAgent) || (device.platform === "MacIntel" && device.maxTouchPoints > 1);
}

export async function shareImagesToPhotos(
  files: File[],
  title: string,
  device: Pick<Navigator, "share" | "canShare">,
): Promise<"shared" | "cancelled"> {
  const fallbackMessage = "เปิดเมนูบันทึกรูปไม่ได้ กรุณากดค้างที่ภาพแล้วเลือกบันทึกไปยังแอปรูปภาพ หรือลองเปิดหน้านี้ใน Safari";
  try {
    if (!device.share || !device.canShare || !device.canShare({ files })) throw new Error(fallbackMessage);
    // Pass PNG files directly to the native share sheet, never an archive.
    await device.share({ files, title });
    return "shared";
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") return "cancelled";
    throw new Error(fallbackMessage);
  }
}
