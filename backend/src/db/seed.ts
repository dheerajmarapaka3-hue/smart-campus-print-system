import bcrypt from 'bcryptjs';
import type { DbClient } from './database.js';

export interface SeedOptions {
  seedDemoAccounts: boolean;
  bootstrapAdminEmail?: string;
  bootstrapAdminPassword?: string;
  bootstrapShopkeeperEmail?: string;
  bootstrapShopkeeperPassword?: string;
}

export async function seedInitialData(db: DbClient, options: SeedOptions): Promise<void> {
  await db.transaction(async (tx) => {
    // 1. Ensure singleton platform settings row
    await tx.execute(`
      INSERT OR IGNORE INTO platform_settings (
        id, max_file_size_mb, max_files_per_order, default_retention_days, payment_expiry_hours, allow_self_registration
      ) VALUES (1, 25, 20, 14, 24, 1)
    `);

    // 2. Ensure HITAM campus exists
    await tx.execute(`
      INSERT OR IGNORE INTO campuses (code, name, city, is_active)
      VALUES ('HITAM', 'Hyderabad Institute of Technology and Management', 'Hyderabad', 1)
    `);

    const campus = (await tx.queryOne<{ id: number }>(
      'SELECT id FROM campuses WHERE code = ?',
      ['HITAM']
    ))!;

    // 3. Ensure HITAM primary Xerox shop exists
    const existingShop = await tx.queryOne<{ id: number }>(
      'SELECT id FROM shops WHERE campus_id = ? LIMIT 1',
      [campus.id]
    );

    let shopId: number;
    if (!existingShop) {
      shopId = await tx.insert(
        `
        INSERT INTO shops (
          campus_id, name, location_text, operational_status,
          allow_orders_when_closed, opening_hours_text, payment_expiry_hours, file_retention_days
        ) VALUES (?, ?, ?, 'accepting', 0, 'Mon-Sat, 9:00 AM - 5:00 PM', 24, 14)
      `,
        [campus.id, 'HITAM Campus Xerox & Print Shop', 'Ground Floor, Main Academic Block']
      );
    } else {
      shopId = existingShop.id;
    }

    // 4. Default toggleable services
    const defaultServices: Array<{
      category: string;
      optionKey: string;
      displayName: string;
    }> = [
      { category: 'color_mode', optionKey: 'bw', displayName: 'Black & White' },
      { category: 'color_mode', optionKey: 'color', displayName: 'Color Printing' },
      { category: 'print_sides', optionKey: 'single', displayName: 'Single-Sided' },
      { category: 'print_sides', optionKey: 'double', displayName: 'Double-Sided' },
      { category: 'paper_size', optionKey: 'A4', displayName: 'A4 Paper' },
      { category: 'paper_size', optionKey: 'A3', displayName: 'A3 Paper' },
      { category: 'paper_size', optionKey: 'Legal', displayName: 'Legal Paper' },
      { category: 'binding', optionKey: 'none', displayName: 'No Binding (Loose / Clip)' },
      { category: 'binding', optionKey: 'spiral', displayName: 'Spiral Binding' },
      { category: 'binding', optionKey: 'soft', displayName: 'Soft Binding' },
      { category: 'special', optionKey: 'photo_print', displayName: 'Photo Paper Print' },
    ];

    for (const svc of defaultServices) {
      await tx.execute(
        `
        INSERT OR IGNORE INTO shop_services (shop_id, category, option_key, display_name, is_available, unavailable_reason)
        VALUES (?, ?, ?, ?, 1, NULL)
      `,
        [shopId, svc.category, svc.optionKey, svc.displayName]
      );
    }

    // 5. Confirmed Standard Pricing Rules:
    // ₹3.00 (300 paise) per printed page across single & double-sided printing
    // ₹40.00 (4000 paise) per bound document
    const existingPricing = (await tx.queryOne<{ count: number }>(
      'SELECT COUNT(*) as count FROM pricing_rules WHERE shop_id = ?',
      [shopId]
    ))!;

    if (existingPricing.count === 0) {
      const pageRules: Array<[string, string, string, number, string]> = [
        ['bw', 'single', 'A4', 300, 'Standard print rate — A4 BW single (₹3.00 per printed page)'],
        ['bw', 'double', 'A4', 300, 'Standard print rate — A4 BW double (₹3.00 per printed page)'],
        ['color', 'single', 'A4', 300, 'Standard print rate — A4 COLOR single (₹3.00 per printed page)'],
        ['color', 'double', 'A4', 300, 'Standard print rate — A4 COLOR double (₹3.00 per printed page)'],
        ['bw', 'single', 'A3', 300, 'Standard print rate — A3 BW single (₹3.00 per printed page)'],
        ['bw', 'double', 'A3', 300, 'Standard print rate — A3 BW double (₹3.00 per printed page)'],
        ['color', 'single', 'A3', 300, 'Standard print rate — A3 COLOR single (₹3.00 per printed page)'],
        ['color', 'double', 'A3', 300, 'Standard print rate — A3 COLOR double (₹3.00 per printed page)'],
        ['bw', 'single', 'Legal', 300, 'Standard print rate — Legal BW single (₹3.00 per printed page)'],
        ['bw', 'double', 'Legal', 300, 'Standard print rate — Legal BW double (₹3.00 per printed page)'],
        ['color', 'single', 'Legal', 300, 'Standard print rate — Legal COLOR single (₹3.00 per printed page)'],
        ['color', 'double', 'Legal', 300, 'Standard print rate — Legal COLOR double (₹3.00 per printed page)'],
      ];

      for (const [color, sides, paper, paise, desc] of pageRules) {
        await tx.execute(
          `
          INSERT INTO pricing_rules (
            shop_id, rule_type, color_mode, print_sides, paper_size, binding_type, special_key,
            unit_price_paise, is_placeholder, description
          ) VALUES (?, 'print_page', ?, ?, ?, NULL, NULL, ?, 0, ?)
        `,
          [shopId, color, sides, paper, paise, desc]
        );
      }

      await tx.execute(
        `
        INSERT INTO pricing_rules (
          shop_id, rule_type, binding_type, unit_price_paise, is_placeholder, description
        ) VALUES (?, 'binding', 'none', 0, 0, 'No binding fee')
      `,
        [shopId]
      );
      await tx.execute(
        `
        INSERT INTO pricing_rules (
          shop_id, rule_type, binding_type, unit_price_paise, is_placeholder, description
        ) VALUES (?, 'binding', 'spiral', 4000, 0, 'Standard binding rate — Spiral Binding (₹40.00 per document)')
      `,
        [shopId]
      );
      await tx.execute(
        `
        INSERT INTO pricing_rules (
          shop_id, rule_type, binding_type, unit_price_paise, is_placeholder, description
        ) VALUES (?, 'binding', 'soft', 4000, 0, 'Standard binding rate — Soft Binding (₹40.00 per document)')
      `,
        [shopId]
      );
      await tx.execute(
        `
        INSERT INTO pricing_rules (
          shop_id, rule_type, special_key, unit_price_paise, is_placeholder, description
        ) VALUES (?, 'special', 'photo_print', 0, 0, 'Photo Paper Print (standard ₹3.00/page rate unless adjusted)')
      `,
        [shopId]
      );
    }

    // 6. Demo Accounts (ONLY when explicitly enabled in non-production)
    if (options.seedDemoAccounts) {
      const userCount = (await tx.queryOne<{ count: number }>('SELECT COUNT(*) as count FROM users'))!;
      if (userCount.count === 0) {
        const defaultHash = bcrypt.hashSync('Password123!', 10);

        await tx.insert(
          'INSERT INTO users (email, password_hash, role, is_active, email_verified) VALUES (?, ?, ?, 1, 1)',
          ['admin@hitam.org', defaultHash, 'admin']
        );

        const shopUserId = await tx.insert(
          'INSERT INTO users (email, password_hash, role, is_active, email_verified) VALUES (?, ?, ?, 1, 1)',
          ['shop@hitam.org', defaultHash, 'shopkeeper']
        );
        await tx.execute(
          `INSERT INTO shopkeepers (user_id, shop_id, full_name, staff_role, is_active) VALUES (?, ?, 'HITAM Xerox Counter', 'owner', 1)`,
          [shopUserId, shopId]
        );

        const stu1Id = await tx.insert(
          'INSERT INTO users (email, password_hash, role, is_active, email_verified) VALUES (?, ?, ?, 1, 1)',
          ['student@hitam.org', defaultHash, 'student']
        );
        await tx.execute(
          `INSERT INTO student_profiles (user_id, campus_id, full_name, roll_number, phone, department, year_of_study)
           VALUES (?, ?, 'Aarav Reddy', '23E51A0501', '9876543210', 'CSE', '3rd Year')`,
          [stu1Id, campus.id]
        );

        const stu2Id = await tx.insert(
          'INSERT INTO users (email, password_hash, role, is_active, email_verified) VALUES (?, ?, ?, 1, 1)',
          ['student2@hitam.org', defaultHash, 'student']
        );
        await tx.execute(
          `INSERT INTO student_profiles (user_id, campus_id, full_name, roll_number, phone, department, year_of_study)
           VALUES (?, ?, 'Sneha Sharma', '23E51A0542', '9876500002', 'CSE', '3rd Year')`,
          [stu2Id, campus.id]
        );

        await tx.execute(
          `
          INSERT INTO announcements (shop_id, title, message, severity, is_active, created_by_user_id)
          VALUES (?, 'Welcome to HITAM Smart Campus Print', 'Orders are reviewed before payment. Standard rates: ₹3 per printed page and ₹40 per bound document. Please verify converted previews before submitting.', 'info', 1, ?)
        `,
          [shopId, shopUserId]
        );
      }
    }

    // 7. Production-Safe Bootstrap Accounts via Hosting Environment Secrets
    if (options.bootstrapAdminEmail && options.bootstrapAdminPassword && options.bootstrapAdminPassword.length >= 8) {
      const existingAdmin = await tx.queryOne<{ id: number }>(
        "SELECT id FROM users WHERE role = 'admin' LIMIT 1"
      );
      if (!existingAdmin) {
        await tx.insert(
          'INSERT INTO users (email, password_hash, role, is_active, email_verified) VALUES (?, ?, ?, 1, 1)',
          [options.bootstrapAdminEmail, bcrypt.hashSync(options.bootstrapAdminPassword, 10), 'admin']
        );
      }
    }

    if (
      options.bootstrapShopkeeperEmail &&
      options.bootstrapShopkeeperPassword &&
      options.bootstrapShopkeeperPassword.length >= 8
    ) {
      const existingShopkeeper = await tx.queryOne<{ id: number }>(
        'SELECT user_id as id FROM shopkeepers WHERE shop_id = ? LIMIT 1',
        [shopId]
      );
      if (!existingShopkeeper) {
        const skUserId = await tx.insert(
          'INSERT INTO users (email, password_hash, role, is_active, email_verified) VALUES (?, ?, ?, 1, 1)',
          [
            options.bootstrapShopkeeperEmail,
            bcrypt.hashSync(options.bootstrapShopkeeperPassword, 10),
            'shopkeeper',
          ]
        );
        await tx.execute(
          "INSERT INTO shopkeepers (user_id, shop_id, full_name, staff_role, is_active) VALUES (?, ?, 'HITAM Xerox Counter', 'owner', 1)",
          [skUserId, shopId]
        );
      }
    }
  });
}
