import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system';

/**
 * Extracts text from a PDF using Mozilla's pdf.js (pdfjs-dist).
 * Returns { pages, headings, bodyFontSize, bodyLineGap }.
 *
 * Each page: { page, text, lines }
 * Each line: { text, type, fontSize, gapAbove }
 *   type: 'header' | 'footer' | 'heading' | 'body' | 'footnote'
 * headings: array of { text, page, pageIndex } — table of contents
 */
export async function extractTextFromPdf(uri) {
  if (Platform.OS === 'web') {
    return extractTextWeb(uri);
  }
  return extractTextNative(uri);
}

function getFontSize(item) {
  if (item.height && item.height > 0) return item.height;
  return Math.abs(item.transform[3]);
}

function detectBodyFontSize(allItems) {
  const sizeCharCounts = {};
  for (const item of allItems) {
    if (!item.str || item.str.trim().length === 0) continue;
    const size = Math.round(getFontSize(item) * 10) / 10;
    if (size <= 0) continue;
    sizeCharCounts[size] = (sizeCharCounts[size] || 0) + item.str.length;
  }
  let bodySize = 0;
  let maxChars = 0;
  for (const [size, chars] of Object.entries(sizeCharCounts)) {
    if (chars > maxChars) {
      maxChars = chars;
      bodySize = parseFloat(size);
    }
  }
  return bodySize;
}

function detectBodyLineGap(allItems) {
  const sorted = [...allItems]
    .filter((item) => item.str && item.str.trim().length > 0)
    .sort((a, b) => {
      if (a._pageNum !== b._pageNum) return a._pageNum - b._pageNum;
      return b.transform[5] - a.transform[5];
    });

  const gaps = [];
  let lastY = null;
  let lastPage = null;

  for (const item of sorted) {
    const y = item.transform[5];
    if (lastY !== null && lastPage === item._pageNum) {
      const gap = Math.abs(lastY - y);
      if (gap > 2 && gap < 100) {
        gaps.push(Math.round(gap * 10) / 10);
      }
    }
    if (lastPage !== item._pageNum || (lastY !== null && Math.abs(lastY - y) > 2)) {
      lastY = y;
    }
    lastPage = item._pageNum;
  }

  if (gaps.length === 0) return 15;

  const gapCounts = {};
  for (const g of gaps) {
    const rounded = Math.round(g);
    gapCounts[rounded] = (gapCounts[rounded] || 0) + 1;
  }

  let bodyGap = 15;
  let maxCount = 0;
  for (const [gap, count] of Object.entries(gapCounts)) {
    if (count > maxCount) {
      maxCount = count;
      bodyGap = parseFloat(gap);
    }
  }
  return bodyGap;
}

/**
 * Detect repeating header/footer patterns across pages.
 *
 * Strategy: collect the topmost and bottommost line from each page.
 * Group by (font size, Y position rounded). If a specific combo of font size + Y
 * appears on 40%+ of pages, it's a running header or footer.
 * Also collect the actual text to detect repeating strings (like author names).
 */
function detectHeaderFooterPatterns(pageItemSets, bodyFontSize) {
  // For each page, extract the top line and bottom line info
  const topLineInfos = [];
  const bottomLineInfos = [];

  for (const { items } of pageItemSets) {
    const textItems = items.filter(
      (item) => item.str !== undefined && item.str.trim().length > 0
    );
    if (textItems.length < 3) continue;

    const sorted = [...textItems].sort(
      (a, b) => b.transform[5] - a.transform[5]
    );

    // Top line: group items at the same Y
    const topY = sorted[0].transform[5];
    const topItems = sorted.filter(
      (item) => Math.abs(item.transform[5] - topY) < 2
    );
    const topText = topItems.map((item) => item.str).join('').trim();
    const topFontSize = Math.round(Math.max(...topItems.map(getFontSize)) * 10) / 10;

    topLineInfos.push({
      text: topText,
      fontSize: topFontSize,
      y: Math.round(topY),
    });

    // Bottom line: group items at the same Y
    const bottomY = sorted[sorted.length - 1].transform[5];
    const bottomItems = sorted.filter(
      (item) => Math.abs(item.transform[5] - bottomY) < 2
    );
    const bottomText = bottomItems.map((item) => item.str).join('').trim();
    const bottomFontSize =
      Math.round(Math.max(...bottomItems.map(getFontSize)) * 10) / 10;

    bottomLineInfos.push({
      text: bottomText,
      fontSize: bottomFontSize,
      y: Math.round(bottomY),
    });
  }

  const threshold = pageItemSets.length * 0.4;

  // Find repeating top patterns: same font size + same Y position on many pages
  // AND font must be smaller than body (headers are never body-sized or larger)
  const topPatterns = {};
  for (const info of topLineInfos) {
    const key = `${info.fontSize}|${info.y}`;
    topPatterns[key] = (topPatterns[key] || 0) + 1;
  }

  let headerSignature = null;
  for (const [key, count] of Object.entries(topPatterns)) {
    if (count >= threshold) {
      const [fontSize, y] = key.split('|').map(Number);
      if (fontSize < bodyFontSize) {
        headerSignature = { fontSize, y };
      }
    }
  }

  // Find repeating bottom patterns
  const bottomPatterns = {};
  for (const info of bottomLineInfos) {
    const key = `${info.fontSize}|${info.y}`;
    bottomPatterns[key] = (bottomPatterns[key] || 0) + 1;
  }

  let footerSignature = null;
  for (const [key, count] of Object.entries(bottomPatterns)) {
    if (count >= threshold) {
      const [fontSize, y] = key.split('|').map(Number);
      if (fontSize < bodyFontSize) {
        footerSignature = { fontSize, y };
      }
    }
  }

  return { headerSignature, footerSignature };
}

/**
 * Build structured page data with line type classification.
 *
 * Line types:
 * - header: top of page, small/matching font, short text (running header, page number)
 * - footer: bottom of page, small/matching font, short text
 * - heading: larger font than body, preceded by large gap, short line
 * - footnote: smaller font than body, in bottom portion of page, often starts with number
 * - body: everything else
 */
function buildPageData(
  items,
  bodyFontSize,
  bodyLineGap,
  pageHeight,
  headerFooterPatterns
) {
  const textItems = items.filter(
    (item) => item.str !== undefined && item.str.length > 0
  );

  if (textItems.length === 0) return { text: '', lines: [] };

  // Sort by visual position: top-to-bottom, left-to-right
  textItems.sort((a, b) => {
    const yDiff = b.transform[5] - a.transform[5];
    if (Math.abs(yDiff) < 2) {
      return a.transform[4] - b.transform[4];
    }
    return yDiff;
  });

  // Group into lines
  const rawLines = [];
  let currentLine = { items: [], y: textItems[0].transform[5] };

  for (const item of textItems) {
    const y = item.transform[5];
    if (currentLine.items.length > 0 && Math.abs(y - currentLine.y) > 2) {
      rawLines.push(currentLine);
      currentLine = { items: [], y };
    }
    currentLine.items.push(item);
    currentLine.y = y;
  }
  if (currentLine.items.length > 0) {
    rawLines.push(currentLine);
  }

  if (rawLines.length === 0) return { text: '', lines: [] };

  const { headerSignature, footerSignature } = headerFooterPatterns;

  // Thresholds
  const headingSizeThreshold = bodyFontSize * 1.15;
  const headingGapThreshold = bodyLineGap * 1.5;
  const footnoteSizeThreshold = bodyFontSize * 0.92;
  const footnoteStartPattern = /^\d+[\s.\-)]/;

  const lines = [];
  let lastY = null;
  let foundFootnoteBreak = false;

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i];
    const text = rawLine.items.map((item) => item.str).join('').trim();
    if (text.length === 0) continue;

    const lineFontSize = Math.max(...rawLine.items.map(getFontSize));
    const avgFontSize =
      rawLine.items.reduce((sum, item) => sum + getFontSize(item), 0) /
      rawLine.items.length;
    const gapAbove = lastY !== null ? Math.abs(lastY - rawLine.y) : 0;
    const roundedY = Math.round(rawLine.y);
    const roundedFontSize = Math.round(lineFontSize * 10) / 10;

    let type = 'body';

    // --- Header detection ---
    // Must match the repeating signature: same font size AND same Y position
    // Only check the first line on the page
    if (
      i === 0 &&
      headerSignature &&
      roundedFontSize === headerSignature.fontSize &&
      Math.abs(roundedY - headerSignature.y) <= 3
    ) {
      type = 'header';
    }

    // --- Footer detection ---
    // Must match the repeating signature: same font size AND same Y position
    // Only check the last line on the page
    else if (
      i === rawLines.length - 1 &&
      footerSignature &&
      roundedFontSize === footerSignature.fontSize &&
      Math.abs(roundedY - footerSignature.y) <= 3
    ) {
      type = 'footer';
    }

    // --- Heading detection ---
    else if (
      lineFontSize >= headingSizeThreshold &&
      (lastY === null || gapAbove >= headingGapThreshold) &&
      text.length < 120
    ) {
      type = 'heading';
    }

    // --- Footnote detection ---
    // Once we find the first footnote, remaining small lines are also footnotes
    if (type === 'body' && avgFontSize <= footnoteSizeThreshold) {
      if (foundFootnoteBreak) {
        type = 'footnote';
      } else if (
        gapAbove >= headingGapThreshold &&
        footnoteStartPattern.test(text)
      ) {
        // Footnote break: large gap + smaller font + starts with number
        type = 'footnote';
        foundFootnoteBreak = true;
      } else if (footnoteStartPattern.test(text) && text.length < 200) {
        // Footnote without a huge gap but clearly starts with a number reference
        type = 'footnote';
        foundFootnoteBreak = true;
      }
    }

    lines.push({
      text,
      type,
      fontSize: Math.round(lineFontSize * 10) / 10,
      gapAbove: Math.round(gapAbove * 10) / 10,
    });

    lastY = rawLine.y;
  }

  const fullText = lines.map((l) => l.text).join('\n');
  return { text: fullText, lines };
}

async function loadPdf(pdf) {
  const totalPages = pdf.numPages;
  const allItems = [];
  const pageItemSets = [];
  const pageHeights = [];

  // First pass: collect all items with page numbers and page dimensions
  for (let i = 1; i <= totalPages; i++) {
    const page = await pdf.getPage(i);
    const viewport = page.getViewport({ scale: 1.0 });
    const content = await page.getTextContent();
    const items = content.items.map((item) => ({ ...item, _pageNum: i }));
    allItems.push(...items);
    pageItemSets.push({ pageNum: i, items });
    pageHeights.push(viewport.height);

    if (i % 50 === 0) {
      console.log(`Scanned ${i}/${totalPages} pages...`);
    }
  }

  const bodyFontSize = detectBodyFontSize(allItems);
  const bodyLineGap = detectBodyLineGap(allItems);
  const headerFooterPatterns = detectHeaderFooterPatterns(pageItemSets, bodyFontSize);

  console.log(
    `Body font: ${bodyFontSize}, Body gap: ${bodyLineGap}, ` +
      `Header sig: ${JSON.stringify(headerFooterPatterns.headerSignature)}, ` +
      `Footer sig: ${JSON.stringify(headerFooterPatterns.footerSignature)}`
  );

  // Second pass: build structured pages
  const pages = [];
  const headings = [];

  for (let idx = 0; idx < pageItemSets.length; idx++) {
    const { pageNum, items } = pageItemSets[idx];
    const pageHeight = pageHeights[idx];
    const pageData = buildPageData(
      items,
      bodyFontSize,
      bodyLineGap,
      pageHeight,
      headerFooterPatterns
    );

    const pageIndex = pages.length;
    pages.push({
      page: pageNum,
      text: pageData.text,
      lines: pageData.lines,
    });

    for (const line of pageData.lines) {
      if (line.type === 'heading') {
        headings.push({
          text: line.text,
          page: pageNum,
          pageIndex,
          fontSize: line.fontSize,
        });
      }
    }
  }

  return { pages, headings, bodyFontSize, bodyLineGap };
}

async function extractTextWeb(uri) {
  const pdfjsLib = await import('pdfjs-dist');
  pdfjsLib.GlobalWorkerOptions.workerSrc = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${pdfjsLib.version}/pdf.worker.min.js`;

  let data;
  if (uri.startsWith('blob:') || uri.startsWith('data:')) {
    const response = await fetch(uri);
    data = await response.arrayBuffer();
  } else {
    data = uri;
  }

  const pdf = await pdfjsLib.getDocument({ data }).promise;
  console.log(`PDF loaded: ${pdf.numPages} pages`);
  return loadPdf(pdf);
}

async function extractTextNative(uri) {
  const base64 = await FileSystem.readAsStringAsync(uri, {
    encoding: FileSystem.EncodingType.Base64,
  });

  const binaryString = atob(base64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }

  const pdfjsLib = await import('pdfjs-dist');
  pdfjsLib.GlobalWorkerOptions.workerSrc = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${pdfjsLib.version}/pdf.worker.min.js`;

  const pdf = await pdfjsLib.getDocument({ data: bytes.buffer }).promise;
  return loadPdf(pdf);
}
