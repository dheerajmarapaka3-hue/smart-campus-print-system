-- Migration 002: Update pricing rules to confirmed standard rates:
-- ₹3.00 (300 paise) per printed page, ₹40.00 (4000 paise) per binding.

UPDATE pricing_rules
SET unit_price_paise = 300,
    is_placeholder = 0,
    description = 'Standard print rate — ' || COALESCE(paper_size, 'A4') || ' ' || UPPER(COALESCE(color_mode, 'BW')) || ' ' || COALESCE(print_sides, 'single') || ' (₹3.00 per printed page)',
    updated_at = datetime('now')
WHERE rule_type = 'print_page';

UPDATE pricing_rules
SET unit_price_paise = CASE WHEN binding_type = 'none' THEN 0 ELSE 4000 END,
    is_placeholder = 0,
    description = CASE
      WHEN binding_type = 'none' THEN 'No binding fee'
      ELSE 'Standard binding rate — ' || UPPER(SUBSTR(binding_type, 1, 1)) || SUBSTR(binding_type, 2) || ' Binding (₹40.00 per document)'
    END,
    updated_at = datetime('now')
WHERE rule_type = 'binding';

UPDATE pricing_rules
SET unit_price_paise = 0,
    is_placeholder = 0,
    description = 'Photo Paper Print (standard ₹3.00/page rate unless adjusted)',
    updated_at = datetime('now')
WHERE rule_type = 'special' AND special_key = 'photo_print' AND is_placeholder = 1;

UPDATE announcements
SET message = 'Orders are reviewed before payment. Standard rates: ₹3 per printed page and ₹40 per bound document. Please verify converted previews before submitting.'
WHERE title = 'Welcome to HITAM Smart Campus Print';
