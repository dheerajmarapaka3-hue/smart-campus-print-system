-- PostgreSQL Migration 002: Standard Pricing ₹3/printed page, ₹40/binding
UPDATE pricing_rules
SET unit_price_paise = 300,
    is_placeholder = 0,
    description = 'Standard print rate — ' || COALESCE(paper_size, 'A4') || ' ' || UPPER(COALESCE(color_mode, 'BW')) || ' ' || COALESCE(print_sides, 'single') || ' (₹3.00 per printed page)',
    updated_at = to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
WHERE rule_type = 'print_page';

UPDATE pricing_rules
SET unit_price_paise = CASE WHEN binding_type = 'none' THEN 0 ELSE 4000 END,
    is_placeholder = 0,
    description = CASE
      WHEN binding_type = 'none' THEN 'No binding fee'
      ELSE 'Standard binding rate — ' || INITCAP(binding_type) || ' Binding (₹40.00 per document)'
    END,
    updated_at = to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
WHERE rule_type = 'binding';
