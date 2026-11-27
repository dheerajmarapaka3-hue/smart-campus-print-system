import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PDFDocument } from 'pdf-lib';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';
import { imageSize } from 'image-size';
import { AppError } from '../../middleware/errorHandler.js';

const execFileAsync = promisify(execFile);

export const ALLOWED_EXTENSIONS = new Set([
  'pdf',
  'doc',
  'docx',
  'ppt',
  'pptx',
  'txt',
  'rtf',
  'jpg',
  'jpeg',
  'png',
  'webp',
  'xls',
  'xlsx',
  'csv',
]);

export type FileCategory = 'pdf' | 'word' | 'presentation' | 'spreadsheet' | 'text' | 'image';

export interface AnalyzedFileResult {
  extension: string;
  category: FileCategory;
  mimeType: string;
  sha256: string;
  detectedPagesOrSlides: number | null;
  analysisStatus: 'analyzed' | 'estimated' | 'manual_required' | 'failed';
  analysisNote: string;
  convertedPdfKey: string | null;
  previewData: Record<string, unknown>;
}

export function getFileCategory(ext: string): FileCategory {
  if (ext === 'pdf') return 'pdf';
  if (ext === 'doc' || ext === 'docx') return 'word';
  if (ext === 'ppt' || ext === 'pptx') return 'presentation';
  if (ext === 'xls' || ext === 'xlsx' || ext === 'csv') return 'spreadsheet';
  if (ext === 'txt' || ext === 'rtf') return 'text';
  return 'image';
}

export function getSafeMimeType(ext: string): string {
  const map: Record<string, string> = {
    pdf: 'application/pdf',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ppt: 'application/vnd.ms-powerpoint',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    txt: 'text/plain; charset=utf-8',
    rtf: 'application/rtf',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    csv: 'text/csv; charset=utf-8',
  };
  return map[ext] ?? 'application/octet-stream';
}

function validateMagicBytes(buffer: Buffer, ext: string): void {
  if (buffer.length === 0) {
    throw new AppError(400, 'Uploaded file is empty (0 bytes)', 'EMPTY_FILE');
  }

  if (ext === 'pdf') {
    const head = buffer.subarray(0, 1024).toString('latin1');
    if (!head.includes('%PDF-')) {
      throw new AppError(400, 'File does not look like a valid PDF document', 'CORRUPTED_OR_INVALID_FILE');
    }
    return;
  }

  if (ext === 'jpg' || ext === 'jpeg') {
    if (buffer.length < 3 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
      throw new AppError(400, 'Invalid JPEG image header', 'CORRUPTED_OR_INVALID_FILE');
    }
    return;
  }

  if (ext === 'png') {
    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (buffer.length < 8 || !buffer.subarray(0, 8).equals(pngSig)) {
      throw new AppError(400, 'Invalid PNG image header', 'CORRUPTED_OR_INVALID_FILE');
    }
    return;
  }

  if (ext === 'webp') {
    const riff = buffer.subarray(0, 4).toString('ascii');
    const webp = buffer.subarray(8, 12).toString('ascii');
    if (buffer.length < 12 || riff !== 'RIFF' || webp !== 'WEBP') {
      throw new AppError(400, 'Invalid WEBP image header', 'CORRUPTED_OR_INVALID_FILE');
    }
    return;
  }

  if (ext === 'docx' || ext === 'pptx' || ext === 'xlsx') {
    if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
      throw new AppError(
        400,
        `Invalid .${ext} file signature. Ensure it is not corrupted or password-encrypted.`,
        'CORRUPTED_OR_INVALID_FILE'
      );
    }
    return;
  }

  if (ext === 'rtf') {
    const start = buffer.subarray(0, 16).toString('latin1').trimStart();
    if (!start.startsWith('{\\rtf')) {
      throw new AppError(400, 'Invalid RTF document header', 'CORRUPTED_OR_INVALID_FILE');
    }
    return;
  }

  if (ext === 'txt' || ext === 'csv') {
    // Reject binary executables masquerading as plain text/csv
    const sample = buffer.subarray(0, 4096);
    if (sample.includes(0x00)) {
      throw new AppError(400, `Binary bytes detected inside .${ext} file`, 'CORRUPTED_OR_INVALID_FILE');
    }
    return;
  }

  if (ext === 'doc' || ext === 'ppt' || ext === 'xls') {
    const oleSig = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    const isOle = buffer.length >= 8 && buffer.subarray(0, 8).equals(oleSig);
    const isTextXml = ext === 'xls' && buffer.subarray(0, 100).toString('utf8').includes('<');
    if (!isOle && !isTextXml) {
      throw new AppError(400, `Invalid legacy .${ext} file format`, 'CORRUPTED_OR_INVALID_FILE');
    }
  }
}

async function tryLibreOfficeConversion(
  sourcePath: string,
  convertedDir: string,
  libreOfficePath: string
): Promise<string | null> {
  try {
    fs.mkdirSync(convertedDir, { recursive: true });
    await execFileAsync(
      libreOfficePath,
      ['--headless', '--norestore', '--convert-to', 'pdf', '--outdir', convertedDir, sourcePath],
      { timeout: 30000 }
    );
    const base = path.basename(sourcePath, path.extname(sourcePath));
    const expectedPdf = path.join(convertedDir, `${base}.pdf`);
    if (fs.existsSync(expectedPdf)) {
      return expectedPdf;
    }
    return null;
  } catch {
    // LibreOffice not installed or conversion failed -> fall back gracefully
    return null;
  }
}

function classifyPaperDimensions(widthPts: number, heightPts: number): string {
  const minDim = Math.min(widthPts, heightPts);
  const maxDim = Math.max(widthPts, heightPts);
  if (Math.abs(minDim - 595) < 25 && Math.abs(maxDim - 842) < 25) return 'A4';
  if (Math.abs(minDim - 842) < 30 && Math.abs(maxDim - 1191) < 30) return 'A3';
  if (Math.abs(minDim - 612) < 25 && Math.abs(maxDim - 1008) < 25) return 'Legal';
  if (Math.abs(minDim - 612) < 25 && Math.abs(maxDim - 792) < 25) return 'Letter';
  return 'Custom';
}

export async function analyzeUploadedFile(params: {
  absoluteFilePath: string;
  storageRoot: string;
  originalFilename: string;
  libreOfficePath: string;
}): Promise<AnalyzedFileResult> {
  const ext = path.extname(params.originalFilename).replace('.', '').toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new AppError(
      400,
      `Unsupported file format ".${ext || 'unknown'}". Supported: PDF, Word, PowerPoint, Excel/CSV, TXT/RTF, JPG/PNG/WEBP.`,
      'UNSUPPORTED_FORMAT'
    );
  }

  const buffer = fs.readFileSync(params.absoluteFilePath);
  validateMagicBytes(buffer, ext);

  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const category = getFileCategory(ext);
  const mimeType = getSafeMimeType(ext);

  // 1. PDF Analysis
  if (category === 'pdf') {
    let pageCount = 0;
    let firstSize = { width: 595, height: 842 };
    try {
      const doc = await PDFDocument.load(buffer, { ignoreEncryption: false });
      if (doc.isEncrypted) {
        throw new AppError(
          400,
          'This PDF is password-protected. Please remove the password lock and re-upload.',
          'PASSWORD_PROTECTED_FILE'
        );
      }
      const pages = doc.getPages();
      pageCount = pages.length;
      if (pageCount === 0) {
        throw new AppError(400, 'PDF contains 0 pages', 'CORRUPTED_FILE');
      }
      firstSize = pages[0].getSize();
    } catch (err) {
      if (err instanceof AppError) throw err;
      const msg = err instanceof Error ? err.message.toLowerCase() : '';
      if (msg.includes('encrypt') || buffer.includes('/Encrypt')) {
        throw new AppError(
          400,
          'This PDF is password-protected. Please remove the password lock and re-upload.',
          'PASSWORD_PROTECTED_FILE'
        );
      }
      try {
        const probe = await PDFDocument.load(buffer, { ignoreEncryption: true });
        if (probe.isEncrypted) {
          throw new AppError(
            400,
            'This PDF is password-protected. Please remove the password lock and re-upload.',
            'PASSWORD_PROTECTED_FILE'
          );
        }
      } catch (innerErr) {
        if (innerErr instanceof AppError) throw innerErr;
      }
      throw new AppError(400, 'PDF appears corrupted or unreadable. Please re-export and try again.', 'CORRUPTED_FILE');
    }

    const detectedPaper = classifyPaperDimensions(firstSize.width, firstSize.height);

    return {
      extension: ext,
      category,
      mimeType,
      sha256,
      detectedPagesOrSlides: pageCount,
      analysisStatus: 'analyzed',
      analysisNote: `Verified PDF (${pageCount} ${pageCount === 1 ? 'page' : 'pages'}, ${detectedPaper} layout)`,
      convertedPdfKey: null,
      previewData: {
        kind: 'pdf',
        pageCount,
        detectedPaper,
        widthPts: Math.round(firstSize.width),
        heightPts: Math.round(firstSize.height),
      },
    };
  }

  // 2. Image Analysis
  if (category === 'image') {
    let dims: { width?: number; height?: number; type?: string };
    try {
      dims = imageSize(buffer);
    } catch {
      throw new AppError(400, 'Image file is corrupted or unreadable', 'CORRUPTED_FILE');
    }
    const width = dims.width ?? 0;
    const height = dims.height ?? 0;
    if (width <= 0 || height <= 0) {
      throw new AppError(400, 'Could not read valid image dimensions', 'CORRUPTED_FILE');
    }

    const lowResolution = Math.max(width, height) < 800;
    return {
      extension: ext,
      category,
      mimeType,
      sha256,
      detectedPagesOrSlides: 1,
      analysisStatus: 'analyzed',
      analysisNote: lowResolution
        ? `Image ${width}×${height}px — Low resolution warning: may look blurry on full A4.`
        : `Image ${width}×${height}px (${width >= height ? 'Landscape' : 'Portrait'})`,
      convertedPdfKey: null,
      previewData: {
        kind: 'image',
        width,
        height,
        orientation: width >= height ? 'landscape' : 'portrait',
        lowResolution,
      },
    };
  }

  // 3. Word Analysis (.docx / .doc)
  if (category === 'word') {
    const convertedRelDir = 'converted';
    const convertedAbs = await tryLibreOfficeConversion(
      params.absoluteFilePath,
      path.join(params.storageRoot, convertedRelDir),
      params.libreOfficePath
    );

    let convertedKey: string | null = null;
    let exactPages: number | null = null;
    if (convertedAbs) {
      try {
        const pdfBuf = fs.readFileSync(convertedAbs);
        const pdfDoc = await PDFDocument.load(pdfBuf);
        exactPages = pdfDoc.getPageCount();
        convertedKey = path.posix.join(convertedRelDir, path.basename(convertedAbs));
      } catch {
        convertedKey = null;
      }
    }

    if (ext === 'docx') {
      let zip: JSZip;
      try {
        zip = await JSZip.loadAsync(buffer);
      } catch {
        throw new AppError(400, 'DOCX archive is corrupted or unreadable', 'CORRUPTED_FILE');
      }
      if (!zip.file('word/document.xml')) {
        if (zip.file('EncryptedPackage')) {
          throw new AppError(400, 'This Word file is password-protected. Please unlock it first.', 'PASSWORD_PROTECTED_FILE');
        }
        throw new AppError(400, 'Invalid DOCX structure (missing document body)', 'CORRUPTED_FILE');
      }

      let htmlPreview = '';
      let textSnippet = '';
      let wordCount = 0;
      try {
        const htmlRes = await mammoth.convertToHtml({ buffer });
        htmlPreview = htmlRes.value.slice(0, 60000);
        const rawText = await mammoth.extractRawText({ buffer });
        textSnippet = rawText.value.trim().slice(0, 1500);
        wordCount = rawText.value.trim() ? rawText.value.trim().split(/\s+/).length : 0;
      } catch {
        // Non-fatal preview fallback
      }

      let appXmlPages: number | null = null;
      const appXml = zip.file('docProps/app.xml');
      if (appXml) {
        const xmlText = await appXml.async('string');
        const match = xmlText.match(/<Pages>(\d+)<\/Pages>/i);
        if (match) appXmlPages = Number(match[1]);
      }

      const estimatedPages = exactPages ?? appXmlPages ?? Math.max(1, Math.ceil(wordCount / 320));
      const isExact = exactPages !== null;

      return {
        extension: ext,
        category,
        mimeType,
        sha256,
        detectedPagesOrSlides: estimatedPages,
        analysisStatus: isExact ? 'analyzed' : 'estimated',
        analysisNote: isExact
          ? `Converted DOCX to PDF (${estimatedPages} pages). Note: Word fonts may slightly alter pagination.`
          : `Estimated ~${estimatedPages} pages (${wordCount} words). Shopkeeper will verify exact page count before payment.`,
        convertedPdfKey: convertedKey,
        previewData: {
          kind: 'word',
          wordCount,
          estimatedPages,
          convertedToPdf: isExact,
          htmlPreview,
          textSnippet,
        },
      };
    }

    // Legacy .doc
    return {
      extension: ext,
      category,
      mimeType,
      sha256,
      detectedPagesOrSlides: exactPages,
      analysisStatus: exactPages ? 'analyzed' : 'manual_required',
      analysisNote: exactPages
        ? `Converted legacy .doc to PDF (${exactPages} pages)`
        : 'Legacy .doc file cannot be auto-counted accurately without LibreOffice. Shopkeeper will inspect and confirm pages.',
      convertedPdfKey: convertedKey,
      previewData: {
        kind: 'word',
        convertedToPdf: Boolean(convertedKey),
        legacyDoc: true,
      },
    };
  }

  // 4. PowerPoint Analysis (.pptx / .ppt)
  if (category === 'presentation') {
    const convertedRelDir = 'converted';
    const convertedAbs = await tryLibreOfficeConversion(
      params.absoluteFilePath,
      path.join(params.storageRoot, convertedRelDir),
      params.libreOfficePath
    );
    const convertedKey = convertedAbs ? path.posix.join(convertedRelDir, path.basename(convertedAbs)) : null;

    if (ext === 'pptx') {
      let zip: JSZip;
      try {
        zip = await JSZip.loadAsync(buffer);
      } catch {
        throw new AppError(400, 'PPTX archive is corrupted', 'CORRUPTED_FILE');
      }
      if (!zip.file('ppt/presentation.xml')) {
        throw new AppError(400, 'Invalid PPTX file structure', 'CORRUPTED_FILE');
      }

      const slideFiles = Object.keys(zip.files)
        .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
        .sort((a, b) => {
          const numA = Number(a.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
          const numB = Number(b.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
          return numA - numB;
        });

      const slideCount = slideFiles.length;
      if (slideCount === 0) {
        throw new AppError(400, 'PPTX presentation contains 0 slides', 'CORRUPTED_FILE');
      }

      const slidePreviews: Array<{ slideNumber: number; text: string }> = [];
      for (let i = 0; i < Math.min(slideFiles.length, 25); i += 1) {
        const xml = await zip.file(slideFiles[i])!.async('string');
        const texts = Array.from(xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)).map((m) => m[1]);
        slidePreviews.push({
          slideNumber: i + 1,
          text: texts.join(' ').trim().slice(0, 240) || '(Visual / image slide)',
        });
      }

      return {
        extension: ext,
        category,
        mimeType,
        sha256,
        detectedPagesOrSlides: slideCount,
        analysisStatus: 'analyzed',
        analysisNote: `Detected ${slideCount} ${slideCount === 1 ? 'slide' : 'slides'}. Choose "Slides per Sheet" to adjust page count.`,
        convertedPdfKey: convertedKey,
        previewData: {
          kind: 'presentation',
          slideCount,
          convertedToPdf: Boolean(convertedKey),
          slidePreviews,
        },
      };
    }

    return {
      extension: ext,
      category,
      mimeType,
      sha256,
      detectedPagesOrSlides: null,
      analysisStatus: 'manual_required',
      analysisNote: 'Legacy .ppt format — shopkeeper will verify exact slide count before payment.',
      convertedPdfKey: convertedKey,
      previewData: { kind: 'presentation', legacyPpt: true, convertedToPdf: Boolean(convertedKey) },
    };
  }

  // 5. Spreadsheet Analysis (.xlsx / .xls / .csv)
  if (category === 'spreadsheet') {
    let workbook: XLSX.WorkBook;
    try {
      workbook = XLSX.read(buffer, { type: 'buffer' });
    } catch {
      throw new AppError(400, 'Spreadsheet appears corrupted or encrypted', 'CORRUPTED_FILE');
    }

    const sheetNames = workbook.SheetNames;
    if (sheetNames.length === 0) {
      throw new AppError(400, 'Spreadsheet contains no worksheets', 'CORRUPTED_FILE');
    }

    const hiddenSheets: string[] = [];
    const sheetMeta = workbook.Workbook?.Sheets ?? [];
    sheetNames.forEach((name, idx) => {
      if (sheetMeta[idx]?.Hidden) hiddenSheets.push(name);
    });

    const previews: Array<{ name: string; rows: string[][]; rowCount: number; colCount: number }> = [];
    let estPages = 0;

    for (let i = 0; i < Math.min(sheetNames.length, 5); i += 1) {
      const sheetName = sheetNames[i];
      const sheet = workbook.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, defval: '' }) as string[][];
      const rowCount = rows.length;
      const colCount = rows.reduce((max, r) => Math.max(max, r.length), 0);
      const colChunks = Math.max(1, Math.ceil(colCount / 7));
      const rowChunks = Math.max(1, Math.ceil(rowCount / 38));
      estPages += colChunks * rowChunks;
      previews.push({
        name: sheetName,
        rowCount,
        colCount,
        rows: rows.slice(0, 15).map((r) => r.slice(0, 10).map((cell) => String(cell ?? ''))),
      });
    }

    if (sheetNames.length > 5) {
      estPages += sheetNames.length - 5;
    }

    const convertedRelDir = 'converted';
    const convertedAbs = await tryLibreOfficeConversion(
      params.absoluteFilePath,
      path.join(params.storageRoot, convertedRelDir),
      params.libreOfficePath
    );
    const convertedKey = convertedAbs ? path.posix.join(convertedRelDir, path.basename(convertedAbs)) : null;

    return {
      extension: ext,
      category,
      mimeType,
      sha256,
      detectedPagesOrSlides: Math.max(1, estPages),
      analysisStatus: 'estimated',
      analysisNote: `Spreadsheet (${sheetNames.length} sheet${sheetNames.length > 1 ? 's' : ''}${hiddenSheets.length ? `, ${hiddenSheets.length} hidden` : ''
        }). Wide tables may split across pages—shopkeeper will verify final pages.`,
      convertedPdfKey: convertedKey,
      previewData: {
        kind: 'spreadsheet',
        sheetNames,
        hiddenSheets,
        previews,
        convertedToPdf: Boolean(convertedKey),
      },
    };
  }

  // 6. Plain Text / RTF
  const rawText = buffer.toString('utf8');
  const cleanText =
    ext === 'rtf'
      ? rawText
        .replace(/\\[a-z]+\d* ?/gi, '')
        .replace(/[{}]/g, '')
        .trim()
      : rawText;
  const lines = cleanText.split(/\r?\n/);
  const estimatedPages = Math.max(1, Math.ceil(lines.length / 45));

  return {
    extension: ext,
    category: 'text',
    mimeType,
    sha256,
    detectedPagesOrSlides: estimatedPages,
    analysisStatus: 'estimated',
    analysisNote: `Text document (~${estimatedPages} estimated ${estimatedPages === 1 ? 'page' : 'pages'}, ${lines.length} lines)`,
    convertedPdfKey: null,
    previewData: {
      kind: 'text',
      lineCount: lines.length,
      textSnippet: cleanText.slice(0, 4000),
    },
  };
}

