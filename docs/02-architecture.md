# Phase 3 — System Architecture
## Smart Campus Print Management System

---

## 1. Technology Stack Decisions & Tradeoffs

| Layer | Chosen Stack (Local & Production Ready) | Why This Choice & Simple Tradeoffs |
| :--- | :--- | :--- |
| **Frontend** | React + TypeScript + Vite | Fast, crisp responsive UI without complex server-rendering coupling; strict TypeScript catches state/API bugs early; builds into lightweight static assets deployable anywhere. |
| **Backend API** | Node.js (v24) + Express + TypeScript | Matches frontend language cleanly, handles streaming uploads, Server-Sent Events (SSE), and payment webhooks reliably with mature security middleware. |
| **Database** | Built-in `node:sqlite` (WAL + Foreign Keys) for zero-setup local dev + Production PostgreSQL schema parity | Zero native compilation risk on Windows while preserving real SQL migrations, foreign keys, constraints, and atomic transactions. Production `Dockerfile` + `docker-compose.yml` supports PostgreSQL seamlessly. |
| **File Storage** | Private local disk storage (`storage/private/`) behind authenticated streaming routes (S3-compatible adapter ready) | Zero public URL exposure; files are served strictly after backend authorization checks and cleaned automatically by retention worker. |
| **Document Processing** | Layered parser (`pdf-lib`, `jszip`, `mammoth`, `xlsx`, `image-size`) + optional `LibreOffice` (`soffice`) bridge | Performs real binary checks, page/slide/sheet counting, encryption detection, and browser previews immediately on any OS—and automatically upgrades to full Office->PDF conversion when LibreOffice is present (such as in the production Docker image). |
| **Payment Gateway** | Pluggable Gateway Adapter (`Sandbox Test Gateway` built-in + `Razorpay` real HMAC-SHA256 adapter) | Allows testing genuine cryptographic verification, webhooks, retries, idempotency, and refunds right away without fake credentials, and switches to Razorpay Test/Live immediately once API keys are configured. |
| **Realtime & Alerts** | Server-Sent Events (`/api/events/stream`) + smart polling/tab-focus fallback + optional Nodemailer SMTP | Zero external Redis/broker required initially, automatic reconnect on campus mobile networks, plus non-blocking optional email alerts. |

---

## 2. Monorepo Folder Layout

```text
smart-campus-print-system/
├── docs/                        # Phase 2-4 & Deployment/Pilot documentation
├── backend/
│   ├── src/
│   │   ├── config/              # Env config, constants
│   │   ├── db/                  # SQLite connection, migrations, seed data
│   │   ├── middleware/          # Auth JWT, RBAC, rate limiting, error handler
│   │   ├── modules/
│   │   │   ├── auth/            # Register, login, profile, password
│   │   │   ├── uploads/         # Staged uploads, magic-byte validation, file analysis
│   │   │   ├── shops/           # Shop status, service toggles, pricing rules, announcements
│   │   │   ├── orders/          # Pricing engine, order lifecycle state machine, cloning
│   │   │   ├── payments/        # Payment adapter (Sandbox + Razorpay), webhooks, refunds
│   │   │   ├── notifications/   # In-app alerts, SSE stream, optional email helper
│   │   │   └── admin/           # Users, shops, complaints, analytics, audit logs
│   │   ├── jobs/                # Retention cleanup & unpaid order expiry tasks
│   │   └── app.ts / server.ts
│   ├── tests/                   # Comprehensive API, security, payment, and workflow tests
│   └── package.json
├── frontend/
│   ├── src/
│   │   ├── api/                 # Typed API client + token handling + SSE listener
│   │   ├── components/          # Shared UI, badges, file preview modal, status timeline
│   │   ├── pages/
│   │   │   ├── auth/            # Login, Register
│   │   │   ├── student/         # Dashboard, New Order Builder, Order Detail & Payment
│   │   │   ├── shopkeeper/      # Split-View Workbench, Queue, Pickup, Shop Settings
│   │   │   └── admin/           # Platform Overview, Shops/Users, Complaints, Audit Logs
│   │   └── App.tsx
│   └── package.json
├── Dockerfile                   # Production image (Node + LibreOffice for exact Office->PDF)
├── docker-compose.yml           # Production deployment blueprint
└── README.md
```

---

## 3. Key Architectural Safeguards

1. **Staged Upload Flow:** Files upload individually first (`POST /api/uploads`) -> validated & analyzed immediately -> linked atomically into an order on `POST /api/orders`. Network drops on file #4 never wipe files #1–3.
2. **Authoritative Server Pricing:** Totals are always recalculated on the server in integer **paise** (`100 paise = ₹1`) using live shop rules—never trusting browser-submitted prices.
3. **Immutable Order Snapshots:** Every `print_configurations` row stores a frozen JSON snapshot of settings and applied rates at submission/acceptance time.
4. **Strict Anti-IDOR File Access:** Uploaded files live outside any static public directory and stream only after checking `student` ownership, `shopkeeper` shop assignment, or logged `admin` dispute authorization.
5. **Cryptographic Payment Verification:** Checkout transitions `paid_queued` strictly via verified gateway signatures/webhooks, protected by idempotency keys against repeat events.

