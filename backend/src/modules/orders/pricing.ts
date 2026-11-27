import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '../../middleware/errorHandler.js';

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

export function validateLiveShopAvailability(
  db: DatabaseSync,
  shopId: number,
  config: FilePrintConfigInput
): void {
  const services = db
    .prepare('SELECT category, option_key, display_name, is_available, unavailable_reason FROM shop_services WHERE shop_id = ?')
    .all(shopId) as Array<{
    category: string;
    option_key: string;
    display_name: string;
    is_available: number;
    unavailable_reason: string | null;
  }>;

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
    if (svc.is_available !== 1) {
      throw new AppError(
        409,
        `${svc.display_name} is currently unavailable${svc.unavailable_reason ? `: ${svc.unavailable_reason}` : '.'}`,
        'SERVICE_UNAVAILABLE',
        { category, optionKey: key, unavailableReason: svc.unavailable_reason }
      );
    }
  }
}

export function calculateFilePrintPrice(
  db: DatabaseSync,
  shopId: number,
  sourcePageCount: number,
  fileCategory: string,
  config: FilePrintConfigInput
): CalculatedItemPrice {
  const safeTotalPages = Math.max(1, sourcePageCount);
  const selectedSourcePages =
    fileCategory === 'image' ? 1 : countSelectedPages(config.pageRange, safeTotalPages);

  const slidesPerSheet = fileCategory === 'presentation' ? Math.max(1, config.slidesPerSheet) : 1;
  const printableSidesCount = Math.max(1, Math.ceil(selectedSourcePages / slidesPerSheet));

  const pageRule = db
    .prepare(`
      SELECT unit_price_paise FROM pricing_rules
      WHERE shop_id = ? AND rule_type = 'print_page'
        AND color_mode = ? AND print_sides = ? AND paper_size = ?
      LIMIT 1
    `)
    .get(shopId, config.colorMode, config.printSides, config.paperSize) as { unit_price_paise: number } | undefined;

  const fallbackPageRule =
    pageRule ??
    (db
      .prepare(`
        SELECT unit_price_paise FROM pricing_rules
        WHERE shop_id = ? AND rule_type = 'print_page'
          AND color_mode = ? AND print_sides = ?
        LIMIT 1
      `)
      .get(shopId, config.colorMode, config.printSides) as { unit_price_paise: number } | undefined);

  const unitPagePaise = fallbackPageRule?.unit_price_paise ?? 100;

  let bindingPaisePerCopy = 0;
  if (config.bindingType && config.bindingType !== 'none') {
    const bindRule = db
      .prepare(`
        SELECT unit_price_paise FROM pricing_rules
        WHERE shop_id = ? AND rule_type = 'binding' AND binding_type = ?
        LIMIT 1
      `)
      .get(shopId, config.bindingType) as { unit_price_paise: number } | undefined;
    bindingPaisePerCopy = bindRule?.unit_price_paise ?? 0;
  }

  let specialPaisePerCopy = 0;
  if (config.photoOption === 'photo_paper') {
    const photoRule = db
      .prepare(`
        SELECT unit_price_paise FROM pricing_rules
        WHERE shop_id = ? AND rule_type = 'special' AND special_key = 'photo_print'
        LIMIT 1
      `)
      .get(shopId) as { unit_price_paise: number } | undefined;
    specialPaisePerCopy = photoRule?.unit_price_paise ?? 0;
  }

  const pagesCost = printableSidesCount * unitPagePaise * config.copies;
  const bindingCost = bindingPaisePerCopy * config.copies;
  const specialCost = specialPaisePerCopy * config.copies;
  const itemTotalPaise = pagesCost + bindingCost + specialCost;

  const breakdownParts = [
    `${printableSidesCount} printable page${printableSidesCount > 1 ? 's' : ''} × ${config.copies} cop${
      config.copies > 1 ? 'ies' : 'y'
    } @ ₹${(unitPagePaise / 100).toFixed(2)}`,
  ];
  if (bindingCost > 0) {
    breakdownParts.push(`${config.bindingType} binding ₹${(bindingCost / 100).toFixed(2)}`);
  }
  if (specialCost > 0) {
    breakdownParts.push(`Photo paper ₹${(specialCost / 100).toFixed(2)}`);
  }

  return {
    effectiveSourcePages: selectedSourcePages,
    printableSidesCount,
    unitPagePaise,
    bindingPaisePerCopy,
    specialPaisePerCopy,
    itemTotalPaise,
    breakdownText: breakdownParts.join(' + '),
  };
}

