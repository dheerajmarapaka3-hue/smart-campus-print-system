export type UserRole = 'student' | 'shopkeeper' | 'admin';

export type OrderStatus =
  | 'pending_review'
  | 'rejected'
  | 'awaiting_payment'
  | 'payment_processing'
  | 'paid_queued'
  | 'printing'
  | 'ready_for_pickup'
  | 'completed'
  | 'cancelled'
  | 'refund_pending'
  | 'refunded';

export type FileCategory = 'pdf' | 'word' | 'presentation' | 'spreadsheet' | 'text' | 'image';

export interface UserProfile {
  id: number;
  email: string;
  role: UserRole;
  fullName: string;
  rollNumber?: string | null;
  phone?: string | null;
  department?: string | null;
  yearOfStudy?: string | null;
  campusId?: number | null;
  campusName?: string | null;
  campusCode?: string | null;
  shopId?: number | null;
  shopName?: string | null;
  staffRole?: string;
}

export interface Shop {
  id: number;
  campus_id: number;
  campus_code?: string;
  campus_name?: string;
  name: string;
  location_text: string;
  operational_status: 'accepting' | 'paused' | 'closed';
  allow_orders_when_closed: number;
  opening_hours_text: string;
  contact_phone: string | null;
  payment_expiry_hours: number;
  file_retention_days: number;
  active_queue_orders?: number;
  active_queue_pages?: number;
}

export interface ShopService {
  id: number;
  category: 'color_mode' | 'print_sides' | 'paper_size' | 'binding' | 'special';
  option_key: string;
  display_name: string;
  is_available: number;
  unavailable_reason: string | null;
  updated_at: string;
}

export interface PricingRule {
  id: number;
  rule_type: 'print_page' | 'binding' | 'special';
  color_mode: string | null;
  print_sides: string | null;
  paper_size: string | null;
  binding_type: string | null;
  special_key: string | null;
  unit_price_paise: number;
  is_placeholder: number;
  description: string;
}

export interface Announcement {
  id: number;
  title: string;
  message: string;
  severity: 'info' | 'warning' | 'critical';
  created_at: string;
}

export interface StagedUpload {
  id: number;
  originalFilename: string;
  extension: string;
  category: FileCategory;
  mimeType: string;
  fileSizeBytes: number;
  detectedPagesOrSlides: number | null;
  analysisStatus: 'analyzed' | 'estimated' | 'manual_required' | 'failed';
  analysisNote: string;
  hasConvertedPdf: boolean;
  previewData: Record<string, unknown>;
  duplicateWarning?: string | null;
}

export interface PrintConfigInput {
  stagedUploadId: number;
  colorMode: string;
  printSides: string;
  copies: number;
  paperSize: string;
  pageRange: string;
  bindingType: string;
  slidesPerSheet: number;
  photoOption: 'standard' | 'photo_paper';
  fileNotes: string;
}

export interface OrderFileDetail {
  id: number;
  order_id: number;
  original_filename: string;
  file_extension: string;
  category: FileCategory;
  mime_type: string;
  file_size_bytes: number;
  hasConvertedPdf: boolean;
  detected_pages_or_slides: number | null;
  verified_pages_or_slides: number | null;
  analysis_status: string;
  analysis_note: string | null;
  files_purged_at: string | null;
  previewData: Record<string, unknown>;
  config: {
    color_mode: string;
    print_sides: string;
    copies: number;
    paper_size: string;
    page_range: string;
    binding_type: string;
    slides_per_sheet: number;
    photo_option: 'standard' | 'photo_paper';
    file_notes: string | null;
    estimated_unit_paise: number;
    estimated_binding_paise: number;
    estimated_item_total_paise: number;
    confirmed_item_total_paise: number | null;
  };
}

export interface PaymentRecord {
  id: number;
  gateway: 'sandbox' | 'razorpay';
  gateway_order_id: string;
  gateway_payment_id: string | null;
  amount_paise: number;
  currency: string;
  status: string;
  signature_verified: number;
  webhook_verified: number;
  failure_reason: string | null;
  refund_id: string | null;
  refund_reason: string | null;
  created_at: string;
  paid_at: string | null;
}

export interface OrderSummary {
  id: number;
  order_number: string;
  student_id: number;
  shop_id: number;
  shop_name?: string;
  student_name?: string;
  roll_number?: string;
  student_phone?: string;
  status: OrderStatus;
  estimated_total_paise: number;
  final_total_paise: number | null;
  price_adjustment_note: string | null;
  rejection_reason: string | null;
  student_notes: string | null;
  deadline_note: string | null;
  submitted_at: string;
  accepted_at: string | null;
  payment_expires_at: string | null;
  paid_at: string | null;
  ready_at: string | null;
  completed_at: string | null;
  file_count?: number;
  total_pages?: number;
  locked_by_user_id?: number | null;
  locked_by_email?: string | null;
}

export interface OrderDetail extends OrderSummary {
  shop_location: string;
  shop_status: string;
  student_email: string;
  department: string | null;
  queuePosition: number | null;
  files: OrderFileDetail[];
  payments: PaymentRecord[];
  history: Array<{
    id: number;
    from_status: string | null;
    to_status: string;
    note: string | null;
    changed_by_email: string | null;
    changed_by_role: string | null;
    created_at: string;
  }>;
}

export interface NotificationItem {
  id: number;
  order_id: number | null;
  type: string;
  title: string;
  message: string;
  is_read: number;
  created_at: string;
}
