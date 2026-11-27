import type { DbQueryExecutor } from '../../db/database.js';
import { AppError } from '../../middleware/errorHandler.js';

export const DEFAULT_PRINT_PAGE_PAISE = 300; // ₹3.00 per printed page
export const DEFAULT_BINDING_PAISE = 4000; // ₹40.00 per bound document

export interface FilePrintConfigInput {
  colorMode: string;
  printSides: string;
  copies: number;
  paperSize: string;
  pageRange: string;
  bindingType: string;
  slidesPerSheet: number;
  photoOption: string;
  fileNotes?: string | null;
}

export interface CalculatedItemPrice {
  effectiveSourcePages: number;
  printableSidesCount: number;
  totalPrintedPages: number;
  bindingCount: number;
  unitPagePaise: number;
  bindingPaisePerCopy: number;
  specialPaisePerCopy: number;
  itemTotalPaise: number;
  breakdownText: string;
}

export function countSelectedPages(pageRange: string, totalPages: number): number {
  const clean = pageRange.trim().toLowerCase();
  if (!clean || clean === 'all') {
    return Math.max(1, totalPages);
  }

  const selected = new Set<number>();
  const parts = clean.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return Math.max(1, totalPages);

  for (const part of parts) {
    if (part.includes('-')) {
      const [startRaw, endRaw] = part.split('-').map((n) => Number(n.trim()));
      if (!Number.isInteger(startRaw) || !Number.isInteger(endRaw) || startRaw < 1 || endRaw < startRaw) {
        throw new AppError(400, `Invalid page range "${part}". Use formats like "1-5, 8".`, 'INVALID_PAGE_RANGE');
      }
      if (endRaw > totalPages) {
        throw new AppError(
          400,
          `Page range "${part}" exceeds document length (${totalPages} pages).`,
          'INVALID_PAGE_RANGE'
        );
      }
      for (let p = startRaw; p <= endRaw; p += 1) {
        selected.add(p);
      }
    } else {
      const pageNum = Number(part);
      if (!Number.isInteger(pageNum) || pageNum < 1 || pageNum > totalPages) {
        throw new AppError(
          400,
          `Page "${part}" is outside valid document pages (1-${totalPages}).`,
          'INVALID_PAGE_RANGE'
        );
      }
      selected.add(pageNum);
    }
  }

  return Math.max(1, selected.size);
}

export async function validateLiveShopAvailability(
  db: DbQueryExecutor,
  shopId: number,
  config: FilePrintConfigInput
): Promise<void> {
  const services = await db.queryAll<{
    category: string;
    option_key: string;
    display_name: string;
    is_available: number;
    unavailable_reason: string | null;
  }>(
    'SELECT category, option_key, display_name, is_available, unavailable_reason FROM shop_services WHERE shop_id = ?',
    [shopId]
  );

  const findService = (category: string, key: string) =>
    services.find((s) => s.category === category && s.option_key === key);

  const checks: Array<[string, string, string]> = [
    ['color_mode', config.colorMode, 'Color mode'],
    ['print_sides', config.printSides, 'Print sides'],
    ['paper_size', config.paperSize, 'Paper size'],
    ['binding', config.bindingType, 'Binding option'],
  ];

  if (config.photoOption === 'photo_paper') {
    checks.push(['special', 'photo_print', 'Photo Paper Print']);
  }

  for (const [category, key, label] of checks) {
    const svc = findService(category, key);
    if (!svc) {
      throw new AppError(400, `${label} "${key}" is not supported by this shop.`, 'SERVICE_NOT_SUPPORTED');
    }
    if (Number(svc.is_available) !== 1) {
      throw new AppError(
        409,
        `${svc.display_name} is currently unavailable${svc.unavailable_reason ? `: ${svc.unavailable_reason}` : '.'}`,
        'SERVICE_UNAVAILABLE',
        { category, optionKey: key, unavailableReason: svc.unavailable_reason }
      );
    }
  }
}

export async function calculateFilePrintPrice(
  db: DbQueryExecutor,
  shopId: number,
  sourcePageCount: number,
  fileCategory: string,
  config: FilePrintConfigInput
): Promise<CalculatedItemPrice> {
  const safeTotalPages = Math.max(1, sourcePageCount);
  const selectedSourcePages =
    fileCategory === 'image' ? 1 : countSelectedPages(config.pageRange, safeTotalPages);

  // Printed page count calculation: double-sided printing still charges strictly per printed page,
  // never halving to physical sheets or doubling. Presentations divide by slides-per-sheet if > 1.
  const slidesPerSheet = fileCategory === 'presentation' ? Math.max(1, config.slidesPerSheet) : 1;
  const printableSidesCount = Math.max(1, Math.ceil(selectedSourcePages / slidesPerSheet));
  const totalPrintedPages = printableSidesCount * config.copies;

  const pageRule = await db.queryOne<{ unit_price_paise: number }>(
    `
    SELECT unit_price_paise FROM pricing_rules
    WHERE shop_id = ? AND rule_type = 'print_page'
      AND color_mode = ? AND print_sides = ? AND paper_size = ?
    LIMIT 1
  `,
    [shopId, config.colorMode, config.printSides, config.paperSize]
  );

  const fallbackPageRule =
    pageRule ??
    (await db.queryOne<{ unit_price_paise: number }>(
      `
      SELECT unit_price_paise FROM pricing_rules
      WHERE shop_id = ? AND rule_type = 'print_page'
        AND color_mode = ? AND print_sides = ?
      LIMIT 1
    `,
      [shopId, config.colorMode, config.printSides]
    ));

  const unitPagePaise = Number(fallbackPageRule?.unit_price_paise ?? DEFAULT_PRINT_PAGE_PAISE);

  let bindingPaisePerCopy = 0;
  let bindingCount = 0;
  if (config.bindingType && config.bindingType !== 'none') {
    const bindRule = await db.queryOne<{ unit_price_paise: number }>(
      `
      SELECT unit_price_paise FROM pricing_rules
      WHERE shop_id = ? AND rule_type = 'binding' AND binding_type = ?
      LIMIT 1
    `,
      [shopId, config.bindingType]
    );
    bindingPaisePerCopy = Number(bindRule?.unit_price_paise ?? DEFAULT_BINDING_PAISE);
    bindingCount = config.copies;
  }

  let specialPaisePerCopy = 0;
  if (config.photoOption === 'photo_paper') {
    const photoRule = await db.queryOne<{ unit_price_paise: number }>(
      `
      SELECT unit_price_paise FROM pricing_rules
      WHERE shop_id = ? AND rule_type = 'special' AND special_key = 'photo_print'
      LIMIT 1
    `,
      [shopId]
    );
    specialPaisePerCopy = Number(photoRule?.unit_price_paise ?? 0);
  }

  const pagesCost = totalPrintedPages * unitPagePaise;
  const bindingCost = bindingPaisePerCopy * bindingCount;
  const specialCost = specialPaisePerCopy * config.copies;
  const itemTotalPaise = pagesCost + bindingCost + specialCost;

  const breakdownParts = [
    `${totalPrintedPages} printed page${totalPrintedPages > 1 ? 's' : ''} × ₹${(unitPagePaise / 100).toFixed(2)}`,
  ];
  if (bindingCost > 0) {
    breakdownParts.push(
      `${bindingCount} binding${bindingCount > 1 ? 's' : ''} × ₹${(bindingPaisePerCopy / 100).toFixed(2)}`
    );
  }
  if (specialCost > 0) {
    breakdownParts.push(`Photo add-on ₹${(specialCost / 100).toFixed(2)}`);
  }

  return {
    effectiveSourcePages: selectedSourcePages,
    printableSidesCount,
    totalPrintedPages,
    bindingCount,
    unitPagePaise,
    bindingPaisePerCopy,
    specialPaisePerCopy,
    itemTotalPaise,
    breakdownText: breakdownParts.join(' + '),
  };
}
