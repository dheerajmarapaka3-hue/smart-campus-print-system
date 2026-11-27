# Phase 15 & 16 — Deployment & HITAM Pilot Guide
## Smart Campus Print Management System

---

## 1. Local Development Runbook

1. **Backend:**
   ```bash
   cd backend
   npm install
   cp .env.example .env
   npm run dev
   ```
   - Automatically initializes `data/campus_print.db` (SQLite locally, or PostgreSQL when `DATABASE_URL` is configured), runs migrations, and seeds HITAM campus, default shop, standard `₹3/page` + `₹40/binding` rates, and dev-only demo accounts when `NODE_ENV=development`.
2. **Frontend:**
   ```bash
   cd frontend
   npm install
   npm run dev
   ```

---

## 2. Production Deployment Checklist

- **Environment Secrets:** Change `JWT_SECRET`, `PAYMENT_SANDBOX_SECRET`, and configure `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` / `RAZORPAY_WEBHOOK_SECRET`.
- **Docker Production Container:** Use the root `Dockerfile` which bundles Node.js + **LibreOffice (`soffice`)** + standard fonts (`fonts-liberation`, `fonts-dejavu`) so Word/PowerPoint/Excel conversions automatically produce exact PDFs in production.
- **HTTPS & Domain:** Serve behind a reverse proxy (Nginx / Caddy / Cloud Load Balancer) with valid TLS certificates (`HTTPS`), setting `FRONTEND_ORIGIN` strictly to your campus domain.
- **Database Backups & Retention:** Schedule daily snapshots of the persistent database volume; built-in cleanup jobs automatically purge expired private student print files after the configured retention window.
- **SMTP Email:** Configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` to enable off-screen email notifications for `Order Accepted`, `Ready for Pickup`, and `Rejected`.

---

## 3. HITAM Real-World Pilot Checklist (Phase 16)

Before letting students pay real money at HITAM:
1. Sit with the HITAM Xerox shopkeeper and verify exact supported paper sizes, binding types, and photo services in **Shopkeeper -> Services & Pricing**.
2. Verify standard shop pricing (`₹3.00` per printed page, `₹40.00` per bound document) and any additional shop options in **Shopkeeper -> Services & Pricing**.
3. Verify shop opening hours, after-hours `Closed` policy, and counter printer workflow with 5–10 test orders alongside the shopkeeper.
4. Connect Razorpay Test Keys -> verify end-to-end payment + webhook + refund -> switch to Razorpay Live Keys only after test sign-off.
5. Pilot with one class section (20–30 students) for 3–5 days, measure counter wait-time reduction and shopkeeper feedback, then open campus-wide.

