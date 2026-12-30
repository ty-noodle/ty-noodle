import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { capturePages, releasePages } from "../../src/lib/print/capture-pages.ts";
import { createImageArchive } from "../../src/lib/print/image-archive.ts";

const targets = Array.from({ length: 58 }, (_, i) => ({
  dataset: { captureWidth: "1123", captureHeight: "794" },
  textContent: `${i % 2 ? "เฮียอ๋อง" : "เสี่ยใหญ่ ปากน้ำ"}:page-${i + 1}`,
}));

test("58 monthly sheets keep every page, selected-shop contents and order without concurrent canvases", async () => {
  let active = 0;
  const progress = [];
  const pages = await capturePages(targets, {
    name: "ใบจัดของ-ธันวาคม", signal: new AbortController().signal,
    onProgress: (count) => progress.push(count),
    render: async (target, width, height) => {
      assert.equal(++active, 1);
      assert.equal(width, 1123); assert.equal(height, 794);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active--;
      return new Blob([target.textContent]);
    },
  });
  try {
    assert.equal(pages.length, 58);
    assert.deepEqual(progress, Array.from({ length: 58 }, (_, i) => i + 1));
    for (let i = 0; i < pages.length; i++) {
      assert.equal(await pages[i].blob.text(), targets[i].textContent);
      assert.equal(pages[i].name, `ใบจัดของ-ธันวาคม-หน้า${i + 1}.png`);
      assert.equal(pages[i].width, 2246);
    }
  } finally { releasePages(pages); }
});

test("failed or cancelled capture discards partial pages and revokes their URLs", async () => {
  const original = URL.revokeObjectURL;
  let revoked = 0;
  URL.revokeObjectURL = (url) => { revoked++; original(url); };
  try {
    let count = 0;
    await assert.rejects(capturePages(targets, {
      name: "sheet", signal: new AbortController().signal, onProgress() {},
      render: async () => { if (++count === 3) throw Error("page failed"); return new Blob(["png"]); },
    }), /page failed/);
    assert.equal(revoked, 2);
    const controller = new AbortController(); count = 0;
    await assert.rejects(capturePages(targets, {
      name: "sheet", signal: controller.signal,
      onProgress() { controller.abort(); },
      render: async () => { count++; return new Blob(["png"]); },
    }), { name: "AbortError" });
    assert.equal(count, 1);
    assert.equal(revoked, 3);
  } finally { URL.revokeObjectURL = original; }
});

test("one ZIP contains all 58 Thai filenames and unchanged bytes; independent unzip checks CRCs", async () => {
  const files = targets.map((target, i) => ({ name: `ใบจัดของ-หน้า${i + 1}.png`, blob: new Blob([target.textContent]) }));
  const zip = await createImageArchive(files);
  const result = spawnSync("python", ["-c", `
import io,sys,zipfile
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:
 assert archive.testzip() is None
 assert len(archive.infolist()) == 58
 for i,entry in enumerate(archive.infolist()):
  assert entry.filename == 'ใบจัดของ-หน้า'+str(i+1)+'.png'
  shop = 'เฮียอ๋อง' if i%2 else 'เสี่ยใหญ่ ปากน้ำ'
  assert archive.read(entry).decode('utf-8') == shop+':page-'+str(i+1)
print('58 entries and checksums passed')
`], { input: Buffer.from(await zip.arrayBuffer()), encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /58 entries and checksums passed/);
});
