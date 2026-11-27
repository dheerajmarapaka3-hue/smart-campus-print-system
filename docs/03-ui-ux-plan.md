# Phase 4 — UI/UX Planning
## Smart Campus Print Management System

---

## 1. Design Direction & Visual Identity

Instead of a cluttered generic admin template, the interface uses a **"Clean Print Studio"** aesthetic inspired by crisp stationery, clear ink typography, and fast operational clarity:

- **Color Palette:**
  - Canvas / Background: Cool Paper `#F6F8FB`
  - Elevated Cards: Pure Paper White `#FFFFFF` with subtle `1px solid #E2E8F0` borders
  - Primary Text (Ink): Deep Slate `#0F172A`
  - Secondary Text: Slate `#475569`
  - Primary Brand Accent: Print Indigo `#2563EB` (clean high-contrast buttons & active selections)
  - Status Semantics:
    - `Pending Review`: Warm Amber (`#FEF3C7` / `#92400E`)
    - `Awaiting Payment`: Indigo (`#E0E7FF` / `#3730A3`)
    - `Paid / Queued`: Sky Cyan (`#E0F2FE` / `#075985`)
    - `Printing`: Violet (`#F3E8FF` / `#6B21A8`)
    - `Ready for Pickup`: Emerald Green (`#D1FAE5` / `#065F46`) — high visibility!
    - `Rejected` / `Cancelled`: Rose (`#FFE4E6` / `#9F1239`)
- **Typography:** Clean sans-serif UI headings/body paired with tabular monospace numbers (`font-variant-numeric: tabular-nums`) for order IDs (`HTM-1001`), roll numbers, page counts, and rupee prices (`₹`) so columns align neatly.

---

## 2. Interface Layouts by Role

### A. Student Portal (Mobile-First, Thumb-Friendly)
1. **Top Status Strip:** Always displays live Shop Operational Status pill (`Accepting Orders` / `Paused` / `Closed`), queue load indicator (*e.g., "4 orders ahead in queue"*), and dismissible/pinned Shop Announcements.
2. **Student Dashboard:**
   - Giant, clear **"+ New Print Order"** call-to-action card.
   - Highlighted **"Action Needed / Ready"** cards at top (`Awaiting Payment` with direct **Pay Now**, and `Ready for Pickup` showing counter pickup reminder: *"Visit counter and share your Name / Roll Number"*).
   - Active orders list & searchable Order History with **"View Details"** and **"Reorder (Review & Confirm)"** buttons.
3. **Guided Order Builder (3-Zone Flow):**
   - *Zone 1 — Upload Files:* Drag/tap multi-file picker with per-file progress bar, immediate format/encryption errors, and retry button on failure.
   - *Zone 2 — Configure Each File:* Accordion/card per file showing page/slide preview badge, adaptive options (only showing relevant settings!), disabled-with-reason chips for unavailable shop services, optional page range/notes, and quick **"Apply to other images"** helper when multiple images exist.
   - *Zone 3 — Sticky Cost Summary & Submit:* Transparent itemized breakdown per file, clearly labeled **"Estimated Total — Confirmed after shop review"**, plus **Review & Submit Order** button.
4. **Order Detail & Tracking Page:** Visual vertical/horizontal progress stepper, full itemized file list, estimated vs final confirmed price comparison (with shopkeeper note if adjusted), Checkout modal (Sandbox Test / Razorpay), Cancel button (when permitted), and Complaint button.

### B. Shopkeeper Dashboard (Desktop Split-Workbench for Speed)
1. **Always-Visible Operational Header:** Instant `Accepting / Paused / Closed` toggle, quick Announcement composer + 1-click preset chips, audio chime toggle, and quick navigation tabs:
   - `Incoming Review` (badge count)
   - `Awaiting Payment`
   - `Print Queue (Paid FIFO)` (badge count)
   - `Ready for Pickup` (badge count)
   - `Completed / History`
   - `Services & Pricing`
2. **Split-Screen Review & Queue Workbench:**
   - **Left Column:** Compact scannable queue cards (Order #, Student Name, Roll #, Time, File Count, Pages, Total, Deadline note).
   - **Right Column (Detail & Action Pane):**
     - Student info + instructions + concurrency indicator.
     - File tabs/cards with **inline preview viewer** (PDF / Image / DOCX HTML / XLSX table / TXT) + 1-click **Download Original** and **Download Print-Ready / Converted PDF** (with auto-formatted descriptive filename).
     - Quick page-count / setting overrides + Final Price input + adjustment note.
     - Single-click **Accept & Request Payment** or **Reject (with reason picker/input)**, or in Print Queue: **Start Printing** -> **Mark Ready for Pickup**, and in Pickup tab: instant search by Name/Roll/Order # + **Mark Completed** (with 30-min Undo safeguard).
3. **Services & Pricing Manager:** Clean ON/OFF switches with inline reason text for every service category, plus editable rate table showing clear `"Placeholder Rate — Update with HITAM Shop Rates"` banner until confirmed.

### C. Admin Panel (Clean Platform Governance)
- Platform overview KPIs (Orders, Paid Volume, Rejections, Active Shops, Open Complaints).
- **Shops & Shopkeepers** management (create shop, onboard shopkeeper/staff accounts, toggle active).
- **Users** directory (search students/staff, activate/suspend).
- **Orders & Payments Oversight** (filter stuck/refunded/disputed orders, view transaction logs, trigger refund status updates).
- **Complaints & Audit Logs** (resolve student/shopkeeper issues with logged audit reasons; scoped dispute document inspection).
- **Platform Settings** (max file size MB, max files per order, file retention days, payment expiry hours).

