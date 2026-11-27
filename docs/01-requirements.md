# Phase 2 — Requirements Finalization
## Smart Campus Print Management System (Initial Campus: HITAM)

> **Important Note on Configurable Rates & Services:** Actual HITAM Xerox shop pricing and exact hardware capabilities have not yet been collected from the counter. All rates and optional services are modeled as configurable database records marked clearly as placeholders until real shop data is entered.

---

## 1. Functional Requirements

### 1.1 Authentication & Account Management
- **FR-AUTH-01:** Students can register with Full Name, HITAM Roll Number, Email, Password, and optional Phone/Department/Year.
- **FR-AUTH-02:** Passwords are hashed irreversibly before persistence; sessions use signed expiring tokens.
- **FR-AUTH-03:** Students can log in, log out, view/update non-sensitive profile details, and change password.
- **FR-AUTH-04:** Role-Based Access Control (RBAC) enforces separation across `student`, `shopkeeper`, and `admin` roles on every API route.

### 1.2 Student Portal & Multi-File Ordering
- **FR-STU-01:** Student dashboard shows live shop status (`Accepting Orders`, `Paused`, `Closed`), active announcements, current paid-queue workload depth, quick actions, active orders grouped by state, unread notifications, and order history.
- **FR-STU-02:** Shop selector defaults seamlessly to HITAM's active shop when only one active shop exists, while supporting multiple shops cleanly when added.
- **FR-STU-03:** Students can upload multiple files per order individually with per-file progress tracking and retry capability (`PDF`, `DOC`, `DOCX`, `PPT`, `PPTX`, `TXT`, `RTF`, `JPG`, `JPEG`, `PNG`, `WEBP`, `XLS`, `XLSX`, `CSV`).
- **FR-STU-04:** Each uploaded file is validated via magic bytes, file size caps, corruption checks, and PDF password-protection checks.
- **FR-STU-05:** Automated file analysis determines page/slide/sheet counts, pixel resolution, and generates previews where supported, explicitly labeling estimated vs verified counts.
- **FR-STU-06:** Students configure each file independently (B&W/Color, Single/Double-sided, Copies, Paper Size, Page Range, Binding, Slides-per-Sheet, Photo layout, Instructions). Irrelevant options for a given file type are hidden; unavailable shop services stay visible in a disabled state with explanation.
- **FR-STU-07:** Live itemized price calculation shows per-file cost breakdown and estimated order total before submission, recalculated authoritatively on the backend.
- **FR-STU-08:** Students review the complete order summary and submit with idempotency protection against accidental double-clicks.
- **FR-STU-09:** Students can cancel orders freely while `pending_review` or `awaiting_payment`, clone rejected/past orders into an editable draft with live re-validation (safe reorder), and raise order complaints.

### 1.3 Shopkeeper Operations & Service Management
- **FR-SHOP-01:** Incoming queue highlights new unreviewed orders with student name, roll number, file count, estimated pages, estimated total, timestamp, and deadline notes.
- **FR-SHOP-02:** Single-screen review workspace shows student details, per-file settings, inline document/image/table previews, and download links for both original and converted PDF files.
- **FR-SHOP-03:** Shopkeeper can adjust verified page counts, print configurations, and final price (requiring a student-visible explanation note whenever adjusted), then **Accept** or **Reject** (with mandatory reason).
- **FR-SHOP-04:** Paid orders enter the Printing Queue strictly in payment-verified FIFO order; shopkeeper transitions orders `paid_queued -> printing -> ready_for_pickup`.
- **FR-SHOP-05:** Concurrency soft-lock / optimistic status validation prevents two staff sessions from printing or accepting the same order simultaneously.
- **FR-SHOP-06:** Pickup lookup searches by Student Name, Roll Number, or Order Number; shopkeeper confirms verbal identity and marks `completed` (no PIN/OTP/QR required), with a logged short-window Undo for accidental misclicks.
- **FR-SHOP-07:** Shopkeeper can toggle individual services ON/OFF with optional unavailability reasons, update shop pricing rules, toggle shop status (`accepting`, `paused`, `closed`), and publish/deactivate shop announcements.
- **FR-SHOP-08:** Service/price changes never mutate already-submitted/accepted/paid order snapshots.

### 1.4 Payment System
- **FR-PAY-01:** Checkout unlocks only when order status is `awaiting_payment` (after shopkeeper acceptance and final price confirmation).
- **FR-PAY-02:** Backend verifies payments cryptographically via gateway signature + webhook verification before moving orders to `paid_queued`.
- **FR-PAY-03:** Supports Test/Sandbox Mode for development and Razorpay gateway adapter configuration for live UPI/Card/Netbanking.
- **FR-PAY-04:** Handles payment failures/cancellations (safe retry), missing redirect confirmation (webhook + server status reconciliation check), duplicate webhook idempotency, and post-payment cancellations (`refund_pending -> refunded`).

### 1.5 Notifications & Admin Panel
- **FR-NOTIF-01:** In-app notification center + real-time updates (SSE with polling fallback) notify students and shopkeepers across lifecycle events; shopkeeper supports toggleable audio alerts.
- **FR-NOTIF-02:** Optional email delivery hooks send critical alerts when SMTP is configured without blocking core API transactions if email fails.
- **FR-ADM-01:** Admin panel manages campuses, shops, shopkeepers, users, platform limits, payment/order oversight, complaint resolution, analytics, and immutable audit logs.
- **FR-ADM-02:** Private student documents are never openly browsable by admins; dispute file access requires a complaint reference and creates an audit log entry.

---

## 2. Non-Functional Requirements
- **NFR-01 Usability:** Zero-manual student order placement (< 2 minutes); fast low-click desktop shopkeeper workflow.
- **NFR-02 Responsiveness:** Mobile-first student layout (`360px+`) and multi-pane desktop shopkeeper workbench.
- **NFR-03 Persistence & Integrity:** Relational database with foreign keys, integer-paise monetary accuracy, atomic transactions, and versioned migrations.
- **NFR-04 Security & Privacy:** Private storage (no public static URLs), anti-IDOR ownership checks, magic-byte validation, rate limiting, helmet security headers, and automated post-completion file cleanup.
- **NFR-05 Extensibility:** Campus/shop-scoped entities allowing seamless multi-shop and multi-campus expansion.

---

## 3. Role Permissions Matrix

| Capability | Student | Shopkeeper | Admin |
| :--- | :--- | :--- | :--- |
| Register / Manage own profile | Own only | Own only | All users (status/role) |
| Upload files & create orders | Own only | No | No |
| View orders & download private files | Own orders only | Assigned shop active orders | Metadata/logs only (files only via logged dispute) |
| Review, adjust price, accept/reject, print, pickup | No | Assigned shop only | Oversight / emergency cancel |
| Toggle services, shop status, announcements, prices | View only | Assigned shop only | View / override if required |
| Initiate payment | Own `awaiting_payment` orders | No | View payment logs & trigger refund |
| Manage shops, shopkeepers, global limits, audit logs | No | No | Full platform access |

---

## 4. Order Lifecycle State Machine (Allowed Transitions)

- `pending_review` -> `awaiting_payment` | `rejected` | `cancelled`
- `rejected` -> *(terminal; student may clone into a fresh order)*
- `awaiting_payment` -> `payment_processing` | `cancelled` (student cancel or payment expiry)
- `payment_processing` -> `paid_queued` (verified webhook/API) | `awaiting_payment` (failed/cancelled payment)
- `paid_queued` -> `printing` | `refund_pending` (exceptional failure)
- `printing` -> `ready_for_pickup` | `refund_pending` (exceptional failure)
- `ready_for_pickup` -> `completed`
- `completed` -> `ready_for_pickup` *(ONLY via logged accidental-click Undo within 30 minutes)*
- `refund_pending` -> `refunded`
- `cancelled` / `refunded` -> *(terminal)*

