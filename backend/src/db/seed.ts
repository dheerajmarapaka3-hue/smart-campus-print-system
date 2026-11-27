import bcrypt from 'bcryptjs';
import type { DatabaseSync } from 'node:sqlite';
import { withTransaction } from './database.js';

export interface SeedOptions {
  seedDemoAccounts: boolean;
}

export function seedInitialData(db: DatabaseSync, options: SeedOptions): void {
  withTransaction(db, () => {
    // 1. Ensure singleton platform settings row
    db.prepare(`
      INSERT OR IGNORE INTO platform_settings (
        id, max_file_size_mb, max_files_per_order, default_retention_days, payment_expiry_hours, allow_self_registration
      ) VALUES (1, 25, 20, 14, 24, 1)
    `).run();

    // 2. Ensure HITAM campus exists
    db.prepare(`
      INSERT OR IGNORE INTO campuses (code, name, city, is_active)
      VALUES ('HITAM', 'Hyderabad Institute of Technology and Management', 'Hyderabad', 1)
    `).run();

    const campus = db
      .prepare('SELECT id FROM campuses WHERE code = ?')
      .get('HITAM') as { id: number };

    // 3. Ensure HITAM primary Xerox shop exists
    const existingShop = db
      .prepare('SELECT id FROM shops WHERE campus_id = ? LIMIT 1')
      .get(campus.id) as { id: number } | undefined;

    let shopId: number;
    if (!existingShop) {
      const insertShop = db
        .prepare(`
          INSERT INTO shops (
            campus_id, name, location_text, operational_status,
            allow_orders_when_closed, opening_hours_text, payment_expiry_hours, file_retention_days
          ) VALUES (?, ?, ?, 'accepting', 0, 'Mon-Sat, 9:00 AM - 5:00 PM (Configurable)', 24, 14)
        `)
        .run(campus.id, 'HITAM Campus Xerox & Print Shop', 'Ground Floor, Main Academic Block (Configurable)');
      shopId = Number(insertShop.lastInsertRowid);
    } else {
      shopId = existingShop.id;
    }

    // 4. Default toggleable services (configurable by shopkeeper as real capabilities are confirmed)
    const defaultServices: Array<{
      category: string;
      optionKey: string;
      displayName: string;
      isAvailable: number;
      unavailableReason: string | null;
    }> = [
      { category: 'color_mode', optionKey: 'bw', displayName: 'Black & White', isAvailable: 1, unavailableReason: null },
      { category: 'color_mode', optionKey: 'color', displayName: 'Color Printing', isAvailable: 1, unavailableReason: null },
      { category: 'print_sides', optionKey: 'single', displayName: 'Single-Sided', isAvailable: 1, unavailableReason: null },
      { category: 'print_sides', optionKey: 'double', displayName: 'Double-Sided', isAvailable: 1, unavailableReason: null },
      { category: 'paper_size', optionKey: 'A4', displayName: 'A4 Paper', isAvailable: 1, unavailableReason: null },
      { category: 'paper_size', optionKey: 'A3', displayName: 'A3 Paper', isAvailable: 1, unavailableReason: null },
      { category: 'paper_size', optionKey: 'Legal', displayName: 'Legal Paper', isAvailable: 1, unavailableReason: null },
      { category: 'binding', optionKey: 'none', displayName: 'No Binding (Loose / Clip)', isAvailable: 1, unavailableReason: null },
      { category: 'binding', optionKey: 'spiral', displayName: 'Spiral Binding', isAvailable: 1, unavailableReason: null },
      { category: 'binding', optionKey: 'soft', displayName: 'Soft Binding', isAvailable: 1, unavailableReason: null },
      { category: 'special', optionKey: 'photo_print', displayName: 'Photo Paper Print', isAvailable: 1, unavailableReason: null },
    ];

    const insertService = db.prepare(`
      INSERT OR IGNORE INTO shop_services (shop_id, category, option_key, display_name, is_available, unavailable_reason)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const svc of defaultServices) {
      insertService.run(shopId, svc.category, svc.optionKey, svc.displayName, svc.isAvailable, svc.unavailableReason);
    }

    // 5. Configurable Placeholder Pricing Rules
    // NOTE: These initial numbers are STRICTLY placeholders for development & calculation testing.
    // The Shopkeeper Pricing panel flags `is_placeholder = 1` prominently until real HITAM Xerox rates are entered.
    const existingPricing = db
      .prepare('SELECT COUNT(*) as count FROM pricing_rules WHERE shop_id = ?')
      .get(shopId) as { count: number };

    if (existingPricing.count === 0) {
      const insertRule = db.prepare(`
        INSERT INTO pricing_rules (
          shop_id, rule_type, color_mode, print_sides, paper_size, binding_type, special_key,
          unit_price_paise, is_placeholder, description
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
      `);

      // Page-rate placeholders (per printable page/face in paise; 100 paise = ₹1.00)
      const pageRules: Array<[string, string, string, number, string]> = [
        ['bw', 'single', 'A4', 100, 'Placeholder rate — A4 B&W Single-Sided (per page)'],
        ['bw', 'double', 'A4', 75, 'Placeholder rate — A4 B&W Double-Sided (per side)'],
        ['color', 'single', 'A4', 500, 'Placeholder rate — A4 Color Single-Sided (per page)'],
        ['color', 'double', 'A4', 450, 'Placeholder rate — A4 Color Double-Sided (per side)'],
        ['bw', 'single', 'A3', 300, 'Placeholder rate — A3 B&W Single-Sided (per page)'],
        ['bw', 'double', 'A3', 250, 'Placeholder rate — A3 B&W Double-Sided (per side)'],
        ['color', 'single', 'A3', 1000, 'Placeholder rate — A3 Color Single-Sided (per page)'],
        ['color', 'double', 'A3', 900, 'Placeholder rate — A3 Color Double-Sided (per side)'],
        ['bw', 'single', 'Legal', 150, 'Placeholder rate — Legal B&W Single-Sided (per page)'],
        ['bw', 'double', 'Legal', 120, 'Placeholder rate — Legal B&W Double-Sided (per side)'],
        ['color', 'single', 'Legal', 600, 'Placeholder rate — Legal Color Single-Sided (per page)'],
        ['color', 'double', 'Legal', 550, 'Placeholder rate — Legal Color Double-Sided (per side)'],
      ];
      for (const [color, sides, paper, paise, desc] of pageRules) {
        insertRule.run(shopId, 'print_page', color, sides, paper, null, null, paise, desc);
      }

      // Binding placeholders (per booklet/copy)
      insertRule.run(shopId, 'binding', null, null, null, 'none', null, 0, 'No binding fee');
      insertRule.run(shopId, 'binding', null, null, null, 'spiral', null, 2500, 'Placeholder rate — Spiral Binding per copy');
      insertRule.run(shopId, 'binding', null, null, null, 'soft', null, 3500, 'Placeholder rate — Soft Binding per copy');

      // Photo / special add-on placeholder
      insertRule.run(shopId, 'special', null, null, null, null, 'photo_print', 1000, 'Placeholder rate — Photo Paper Print add-on per copy');
    }

    // 6. Demo Accounts (ONLY when explicitly enabled in non-production)
    if (options.seedDemoAccounts) {
      const userCount = db.prepare('SELECT COUNT(*) as count FROM users').get() as { count: number };
      if (userCount.count === 0) {
        const defaultHash = bcrypt.hashSync('Password123!', 10);

        const insertUser = db.prepare(`
          INSERT INTO users (email, password_hash, role, is_active, email_verified)
          VALUES (?, ?, ?, 1, 1)
        `);

        // Admin
        insertUser.run('admin@hitam.org', defaultHash, 'admin');

        // Shopkeeper
        const shopUserRes = insertUser.run('shop@hitam.org', defaultHash, 'shopkeeper');
        const shopUserId = Number(shopUserRes.lastInsertRowid);
        db.prepare(`
          INSERT INTO shopkeepers (user_id, shop_id, full_name, staff_role, is_active)
          VALUES (?, ?, 'HITAM Xerox Counter', 'owner', 1)
        `).run(shopUserId, shopId);

        // Students
        const stu1Res = insertUser.run('student@hitam.org', defaultHash, 'student');
        db.prepare(`
          INSERT INTO student_profiles (user_id, campus_id, full_name, roll_number, phone, department, year_of_study)
          VALUES (?, ?, 'Aarav Reddy', '23E51A0501', '9876543210', 'CSE', '3rd Year')
        `).run(Number(stu1Res.lastInsertRowid), campus.id);

        const stu2Res = insertUser.run('student2@hitam.org', defaultHash, 'student');
        db.prepare(`
          INSERT INTO student_profiles (user_id, campus_id, full_name, roll_number, phone, department, year_of_study)
          VALUES (?, ?, 'Sneha Sharma', '23E51A0542', '9876500002', 'CSE', '3rd Year')
        `).run(Number(stu2Res.lastInsertRowid), campus.id);

        // Welcome shop announcement explaining placeholder pricing clearly
        db.prepare(`
          INSERT INTO announcements (shop_id, title, message, severity, is_active, created_by_user_id)
          VALUES (?, 'Welcome to HITAM Smart Campus Print', 'Orders are reviewed before payment. Please verify converted previews before submitting. (Displayed rates are configurable placeholders until finalized with the HITAM counter.)', 'info', 1, ?)
        `).run(shopId, shopUserId);
      }
    }
  });
}

