export type CapturedPage = {
  url: string;
  blob: Blob;
  name: string;
  width: number;
  height: number;
};

// Packing sheets contain text, grids and tables. Copy only the CSS that paints
// those elements, instead of serializing hundreds of browser defaults per cell.
const PACKING_STYLES = [
  "display", "position", "top", "right", "bottom", "left", "box-sizing",
  "width", "height", "min-width", "min-height", "max-width", "max-height",
  "margin-top", "margin-right", "margin-bottom", "margin-left",
  "padding-top", "padding-right", "padding-bottom", "padding-left",
  "border-top", "border-right", "border-bottom", "border-left", "border-radius",
  "border-collapse", "border-spacing", "table-layout", "caption-side", "empty-cells",
  "background-color", "background-image", "color", "opacity", "visibility",
  "overflow", "overflow-x", "overflow-y", "overflow-wrap", "word-break",
  "font-family", "font-size", "font-weight", "font-style", "font-stretch",
  "font-variant", "font-feature-settings", "font-kerning", "line-height",
  "letter-spacing", "word-spacing", "white-space", "text-align", "text-indent",
  "text-transform", "text-decoration", "text-overflow", "vertical-align",
  "direction", "writing-mode", "flex-direction", "flex-wrap", "flex-grow",
  "flex-shrink", "flex-basis", "align-items", "align-self", "align-content",
  "justify-content", "order", "row-gap", "column-gap", "grid-template-columns",
  "grid-template-rows", "grid-column", "grid-row", "grid-auto-flow",
  "-webkit-line-clamp", "-webkit-box-orient", "-webkit-text-fill-color",
];

export function pageFileName(base: string, page: number) {
  const safe = base.replace(/[^\w\u0E00-\u0E7F-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return `${safe || "packing-list"}-หน้า${page}.png`;
}

export function releasePages(pages: CapturedPage[]) {
  for (const page of pages) URL.revokeObjectURL(page.url);
}

export async function capturePages(
  targets: HTMLElement[],
  options: {
    name: string;
    signal: AbortSignal;
    render: (target: HTMLElement, width: number, height: number) => Promise<Blob>;
    onProgress: (completed: number) => void;
  },
): Promise<CapturedPage[]> {
  const pages: CapturedPage[] = [];
  try {
    for (const target of targets) {
      options.signal.throwIfAborted();
      // Let input, progress updates and close/cancel paint between pages.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      options.signal.throwIfAborted();
      const width = Number(target.dataset.captureWidth) || target.offsetWidth || 1123;
      const height = Number(target.dataset.captureHeight) || target.offsetHeight || 794;
      const blob = await options.render(target, width, height);
      options.signal.throwIfAborted();
      if (!blob.size) throw new Error(`สร้างรูปหน้า ${pages.length + 1} ไม่สำเร็จ`);
      pages.push({ blob, url: URL.createObjectURL(blob), name: pageFileName(options.name, pages.length + 1), width: width * 2, height: height * 2 });
      options.onProgress(pages.length);
    }
    return pages;
  } catch (error) {
    releasePages(pages);
    throw error;
  }
}

export async function renderPackingPage(target: HTMLElement, width: number, height: number, fontCSS: string): Promise<Blob> {
  const clone = target.cloneNode(true) as HTMLElement;
  const originals = [target, ...target.querySelectorAll<HTMLElement>("*")];
  const copies = [clone, ...clone.querySelectorAll<HTMLElement>("*")];
  originals.forEach((element, index) => {
    const computed = getComputedStyle(element);
    const copy = copies[index];
    copy.removeAttribute("style");
    for (const property of PACKING_STYLES) {
      copy.style.setProperty(property, computed.getPropertyValue(property));
    }
  });
  Object.assign(clone.style, { width: `${width}px`, height: `${height}px`, maxWidth: "none", maxHeight: "none", margin: "0", boxShadow: "none", transform: "none", transformOrigin: "top left" });
  clone.setAttribute("xmlns", "http://www.w3.org/1999/xhtml");
  const fonts = document.createElement("style");
  fonts.textContent = fontCSS;
  clone.prepend(fonts);
  const markup = new XMLSerializer().serializeToString(clone);
  // A data URI keeps foreignObject canvas origin-clean in Chromium/Safari.
  // This temporary SVG is discarded per page; PNGs are kept only as Blobs.
  const source = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><foreignObject width="100%" height="100%">${markup}</foreignObject></svg>`)}`;
  const canvas = document.createElement("canvas");
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { image.src = ""; reject(new Error("สร้างภาพใบจัดของใช้เวลานานเกินไป กรุณาลองใหม่")); }, 15000);
      image.onload = () => { clearTimeout(timer); resolve(); };
      image.onerror = () => { clearTimeout(timer); reject(new Error("สร้างภาพใบจัดของไม่สำเร็จ")); };
      image.src = source;
    });
    canvas.width = width * 2;
    canvas.height = height * 2;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("อุปกรณ์ไม่รองรับการสร้างรูป");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("บันทึกภาพไม่สำเร็จ")), "image/png"));
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
