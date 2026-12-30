# Monthly packing image export

The previous exporter serialized all computed CSS for every element through
html-to-image, retained each PNG as both a base64 string and a Blob, and mounted
all decoded previews while rendering subsequent pages. A 58-page December
export became unresponsive and the original browser tab eventually crashed.

Packing sheets now copy the CSS used by their text, grid and table layout and
rasterize one detached SVG/canvas at a time. Fonts are embedded once per font
set. PNG encoding uses asynchronous canvas.toBlob; canvases are released after
each page. Previews use Blob URLs and lazy decoding, and appear only once every
page succeeds. Closing or navigating away aborts capture and releases URLs;
failed pages cannot be saved as an apparently complete document.

Multiple PNGs download as a single uncompressed ZIP with UTF-8 filenames and CRC
checksums, avoiding automatic multiple-download blocking. On iOS, supported
native file sharing sends the PNG files directly so they can be saved to Photos.
iPhone/iPad never fall back to ZIP: unsupported or failed sharing retains the
preview and explains how to long-press individual images to save them. Cancelling
the share sheet also retains the preview. Single-page documents download as PNG
on other platforms.
Other document types retain their html-to-image rendering path. Selection,
date filters, pagination, quantities and database records are unchanged.

## Verification

Local production build, December 1–31, 2026, selecting only TYS031 (เสี่ยใหญ่
ปากน้ำ) and TYS055 (เฮียอ๋อง):

- Standard layout: all 58 images completed in approximately 9.8 seconds on the
  first run; repeated runs at 390×844 and 768×1024 completed in 8.5 and 8.4 seconds.
- Closing during capture and immediately starting again worked. No browser
  errors were recorded. The transposed layout also completed all 58 images.
- The actual downloaded ZIP passed Python zipfile.testzip. It contains 58 valid
  PNGs, all 2246×1588 pixels, totalling 8,362,915 image bytes.
- Independently read the numbers in each PNG using local OCR per table cell:
  all 654 quantity/total cells matched the source HTML. The store-name bitmap
  in every page matched one of the two selected store names, in the expected
  alternating page order. No quantity or store-name differences were found.
- The source HTML was previously checked against all 58 selected orders / 327
  lines in the database: 16 products, 4,415 kg, 2,600 tubes and 8 dozen.
- Automated regression tests cover 58-page order/content preservation, resource
  cleanup on cancellation/failure, independent extraction and CRC verification
  of all 58 ZIP entries, plus existing selection and monthly-pagination tests.

Viewport emulation is not a physical iPad/Safari or native share-sheet test.
No SQL migration is needed. Deploy the application to update the hosted site.
