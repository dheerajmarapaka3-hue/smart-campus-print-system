-- Smart Campus Print Management System — PostgreSQL Initial Schema

CREATE TABLE IF NOT EXISTS schema_migrations (
  id SERIAL PRIMARY KEY,
  filename TEXT NOT NULL UNIQUE,
  applied_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);

CREATE TABLE IF NOT EXISTS campuses (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  city TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('student', 'shopkeeper', 'admin')),
  is_active INTEGER NOT NULL DEFAULT 1,
  email_verified INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
  updated_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);

CREATE TABLE IF NOT EXISTS student_profiles (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  campus_id INTEGER NOT NULL REFERENCES campuses(id) ON DELETE RESTRICT,
  full_name TEXT NOT NULL,
  roll_number TEXT NOT NULL,
  phone TEXT,
  department TEXT,
  year_of_study TEXT,
  created_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
  updated_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
  UNIQUE (campus_id, roll_number)
);

CREATE TABLE IF NOT EXISTS shops (
  id SERIAL PRIMARY KEY,
  campus_id INTEGER NOT NULL REFERENCES campuses(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  location_text TEXT NOT NULL,
  operational_status TEXT NOT NULL DEFAULT 'accepting' CHECK (operational_status IN ('accepting', 'paused', 'closed')),
  allow_orders_when_closed INTEGER NOT NULL DEFAULT 0,
  opening_hours_text TEXT NOT NULL DEFAULT 'Mon-Sat, 9:00 AM - 5:00 PM',
  contact_phone TEXT,
  payment_expiry_hours INTEGER NOT NULL DEFAULT 24,
  file_retention_days INTEGER NOT NULL DEFAULT 14,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
  updated_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);

CREATE TABLE IF NOT EXISTS shopkeepers (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  staff_role TEXT NOT NULL DEFAULT 'owner' CHECK (staff_role IN ('owner', 'staff')),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);

CREATE TABLE IF NOT EXISTS shop_services (
  id SERIAL PRIMARY KEY,
  shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (category IN ('color_mode', 'print_sides', 'paper_size', 'binding', 'special')),
  option_key TEXT NOT NULL,
  display_name TEXT NOT NULL,
  is_available INTEGER NOT NULL DEFAULT 1,
  unavailable_reason TEXT,
  updated_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
  UNIQUE (shop_id, category, option_key)
);

CREATE TABLE IF NOT EXISTS pricing_rules (
  id SERIAL PRIMARY KEY,
  shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  rule_type TEXT NOT NULL CHECK (rule_type IN ('print_page', 'binding', 'special')),
  color_mode TEXT,
  print_sides TEXT,
  paper_size TEXT,
  binding_type TEXT,
  special_key TEXT,
  unit_price_paise INTEGER NOT NULL CHECK (unit_price_paise >= 0),
  is_placeholder INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL,
  updated_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);

CREATE TABLE IF NOT EXISTS announcements (
  id SERIAL PRIMARY KEY,
  shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'critical')),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
  expires_at TEXT
);

CREATE TABLE IF NOT EXISTS staged_uploads (
  id SERIAL PRIMARY KEY,
  student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  original_filename TEXT NOT NULL,
  file_extension TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size_bytes BIGINT NOT NULL,
  sha256_hash TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  converted_pdf_key TEXT,
  detected_pages_or_slides INTEGER,
  analysis_status TEXT NOT NULL CHECK (analysis_status IN ('analyzed', 'estimated', 'manual_required', 'failed')),
  analysis_note TEXT,
  preview_json TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);

CREATE TABLE IF NOT EXISTS orders (
  id SERIAL PRIMARY KEY,
  order_number TEXT NOT NULL UNIQUE,
  student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  shop_id INTEGER NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK (status IN (
    'pending_review',
    'rejected',
    'awaiting_payment',
    'payment_processing',
    'paid_queued',
    'printing',
    'ready_for_pickup',
    'completed',
    'cancelled',
    'refund_pending',
    'refunded'
  )),
  estimated_total_paise INTEGER NOT NULL CHECK (estimated_total_paise >= 0),
  final_total_paise INTEGER CHECK (final_total_paise IS NULL OR final_total_paise >= 0),
  price_adjustment_note TEXT,
  rejection_reason TEXT,
  student_notes TEXT,
  deadline_note TEXT,
  idempotency_key TEXT NOT NULL,
  locked_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  locked_at TEXT,
  submitted_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
  accepted_at TEXT,
  payment_expires_at TEXT,
  paid_at TEXT,
  printing_started_at TEXT,
  ready_at TEXT,
  completed_at TEXT,
  previous_status_before_complete TEXT,
  created_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
  updated_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
  UNIQUE (student_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS order_files (
  id SERIAL PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  original_filename TEXT NOT NULL,
  file_extension TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size_bytes BIGINT NOT NULL,
  sha256_hash TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  converted_pdf_key TEXT,
  preview_json TEXT,
  detected_pages_or_slides INTEGER,
  verified_pages_or_slides INTEGER,
  analysis_status TEXT NOT NULL CHECK (analysis_status IN ('analyzed', 'estimated', 'manual_required', 'failed')),
  analysis_note TEXT,
  files_purged_at TEXT,
  created_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);

CREATE TABLE IF NOT EXISTS print_configurations (
  id SERIAL PRIMARY KEY,
  order_file_id INTEGER NOT NULL UNIQUE REFERENCES order_files(id) ON DELETE CASCADE,
  color_mode TEXT NOT NULL,
  print_sides TEXT NOT NULL,
  copies INTEGER NOT NULL CHECK (copies >= 1 AND copies <= 500),
  paper_size TEXT NOT NULL,
  page_range TEXT NOT NULL DEFAULT 'all',
  binding_type TEXT NOT NULL DEFAULT 'none',
  slides_per_sheet INTEGER NOT NULL DEFAULT 1,
  photo_option TEXT NOT NULL DEFAULT 'standard',
  file_notes TEXT,
  estimated_unit_paise INTEGER NOT NULL DEFAULT 0,
  estimated_binding_paise INTEGER NOT NULL DEFAULT 0,
  estimated_item_total_paise INTEGER NOT NULL DEFAULT 0,
  confirmed_item_total_paise INTEGER,
  config_snapshot_json TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);

CREATE TABLE IF NOT EXISTS payments (
  id SERIAL PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  gateway TEXT NOT NULL CHECK (gateway IN ('sandbox', 'razorpay')),
  gateway_order_id TEXT NOT NULL UNIQUE,
  gateway_payment_id TEXT,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL CHECK (status IN ('created', 'processing', 'paid', 'failed', 'refund_pending', 'refunded')),
  signature_verified INTEGER NOT NULL DEFAULT 0,
  webhook_verified INTEGER NOT NULL DEFAULT 0,
  idempotency_key TEXT NOT NULL,
  failure_reason TEXT,
  refund_id TEXT,
  refund_reason TEXT,
  raw_metadata_json TEXT,
  created_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
  updated_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
  paid_at TEXT,
  UNIQUE (order_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS order_status_history (
  id SERIAL PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status TEXT NOT NULL,
  changed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);

CREATE TABLE IF NOT EXISTS notifications (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);

CREATE TABLE IF NOT EXISTS complaints (
  id SERIAL PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  raised_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  subject TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_review', 'resolved', 'dismissed')),
  admin_resolution_note TEXT,
  resolved_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
  updated_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id SERIAL PRIMARY KEY,
  actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  reason TEXT,
  metadata_json TEXT,
  created_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);

CREATE TABLE IF NOT EXISTS platform_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  max_file_size_mb INTEGER NOT NULL DEFAULT 25,
  max_files_per_order INTEGER NOT NULL DEFAULT 20,
  default_retention_days INTEGER NOT NULL DEFAULT 14,
  payment_expiry_hours INTEGER NOT NULL DEFAULT 24,
  allow_self_registration INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);

CREATE INDEX IF NOT EXISTS idx_orders_student_status ON orders(student_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_shop_status ON orders(shop_id, status, paid_at);
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON notifications(user_id, is_read, created_at);
CREATE INDEX IF NOT EXISTS idx_staged_uploads_student ON staged_uploads(student_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id, status);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
