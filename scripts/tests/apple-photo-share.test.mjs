import assert from "node:assert/strict";
import test from "node:test";
import { isApplePhotoDevice, shareImagesToPhotos } from "../../src/lib/print/apple-photo-share.ts";

test("iPhone and both iPad user-agent modes use Photos; desktops do not", () => {
  for (const device of [
    { userAgent: "iPhone", platform: "iPhone", maxTouchPoints: 5 },
    { userAgent: "iPad", platform: "iPad", maxTouchPoints: 5 },
    { userAgent: "Macintosh", platform: "MacIntel", maxTouchPoints: 5 },
  ]) assert.equal(isApplePhotoDevice(device), true);
  assert.equal(isApplePhotoDevice({ userAgent: "Macintosh", platform: "MacIntel", maxTouchPoints: 0 }), false);
  assert.equal(isApplePhotoDevice({ userAgent: "Windows", platform: "Win32", maxTouchPoints: 10 }), false);
});

test("58 PNGs are sent unchanged to the native share sheet", async () => {
  const files = Array.from({ length: 58 }, (_, i) => new File([`page-${i + 1}`], `หน้า${i + 1}.png`, { type: "image/png" }));
  let shared;
  assert.equal(await shareImagesToPhotos(files, "ใบจัดของ", {
    canShare: (data) => { assert.equal(data.files, files); return true; },
    share: async (data) => { shared = data; },
  }), "shared");
  assert.equal(shared.files, files);
  assert.equal(shared.files.length, 58);
  assert.ok(shared.files.every((file) => file.type === "image/png"));
});

test("unsupported, oversized and failed sharing report the photo fallback; cancellation is quiet", async () => {
  for (const device of [
    {},
    { canShare: () => false, share: async () => assert.fail("unsupported files must not be shared") },
    { canShare: () => true, share: async () => { throw new Error("Too many files"); } },
  ]) await assert.rejects(shareImagesToPhotos([], "ใบจัดของ", device), /กดค้างที่ภาพ/);
  assert.equal(await shareImagesToPhotos([], "ใบจัดของ", { canShare: () => true, share: async () => { throw new DOMException("Cancelled", "AbortError"); } }), "cancelled");
});
