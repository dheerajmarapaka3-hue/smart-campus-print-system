# Smart Campus Print Management System (HITAM)

A full-stack, production-structured web platform digitizing the campus printing and Xerox workflow between students, campus print shops, and platform administrators.

## Structure
- `docs/` — Phase 2–4 requirements, system architecture, UI/UX plan, and HITAM pilot & deployment guide
- `backend/` — Node.js + Express + TypeScript API, SQLite relational database (`node:sqlite`), private file storage & document analyzer, payment gateway adapter (Sandbox + Razorpay), SSE realtime events, and retention cleanup jobs
- `frontend/` — Responsive React + TypeScript + Vite web application (Student Portal, Shopkeeper Workbench, Admin Console)

## Quick Start (Local Development)

### 1. Backend
```bash
cd backend
npm install
copy .env.example .env
npm run dev
```
Runs API on `http://localhost:4000` and auto-creates/seeds `backend/data/campus_print.db`.

### 2. Frontend
```bash
cd frontend
npm install
npm run dev
```
Runs UI on `http://localhost:5173` (proxying `/api` to `http://localhost:4000`).

### 3. Tests
```bash
cd backend && npm test
cd ../frontend && npm test
```

> **Note on Rates & Credentials:** Initial shop rates are explicitly marked as configurable placeholders until actual HITAM Xerox shop rates are collected. Payment runs in Sandbox Test Mode until Razorpay Test/Live API keys are configured in `.env`.

