-- =====================================================================
-- VC Ops Additive Upgrade Migration (100% safe for live pilot data)
-- Project: Vintage Cool Natural Mineral Water (Askpro Hub Ltd)
-- Rules:
--   * Strictly additive: ZERO DROP, TRUNCATE, DELETE, or column renames.
--   * Fully idempotent: safe to run multiple times in Supabase SQL Editor.
--   * 100% backward compatible with existing live pilot tables and rows.
-- =====================================================================

-- 1. Business Expenses (Owner & Manager entry -> Owner Profit & Loss)
CREATE TABLE IF NOT EXISTS public.expenses (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,                  -- YYYY-MM-DD (local business date)
  department TEXT DEFAULT 'sales',     -- 'production' | 'sales'
  category TEXT NOT NULL,              -- e.g. 'Water', 'Electricity', 'Fuel', etc.
  amount NUMERIC NOT NULL DEFAULT 0,
  "paymentMethod" TEXT DEFAULT 'cash', -- 'cash' | 'momo' | 'bank'
  note TEXT,
  "recordedBy" TEXT,                   -- role ('owner' | 'manager')
  "recordedByName" TEXT,               -- person's full name
  ts BIGINT
);
ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS department TEXT DEFAULT 'sales';
CREATE INDEX IF NOT EXISTS idx_expenses_date ON public.expenses (date);

-- 2. Audit Log (who created, approved, rejected, adjusted, or deleted)
CREATE TABLE IF NOT EXISTS public.audit_log (
  id TEXT PRIMARY KEY,
  date TEXT,
  actor TEXT,
  role TEXT,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  "entityId" TEXT,
  details JSONB,
  ts BIGINT
);
CREATE INDEX IF NOT EXISTS idx_audit_log_ts ON public.audit_log (ts DESC);

-- 3. Trips: per-trip load confirmation, return reconciliation & truck label
--    Enables multiple trips per employee per day + fleet scaling (+2 trucks)
ALTER TABLE public.trips
  ADD COLUMN IF NOT EXISTS "truckLabel" TEXT,
  ADD COLUMN IF NOT EXISTS "loadStatus" TEXT DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS "loadConfirmedBy" TEXT,
  ADD COLUMN IF NOT EXISTS "loadConfirmedByName" TEXT,
  ADD COLUMN IF NOT EXISTS "loadConfirmedAt" BIGINT,
  ADD COLUMN IF NOT EXISTS "bagsReturned" NUMERIC,
  ADD COLUMN IF NOT EXISTS "cashReturned" NUMERIC,
  ADD COLUMN IF NOT EXISTS "momoReturned" NUMERIC,
  ADD COLUMN IF NOT EXISTS "returnStatus" TEXT,
  ADD COLUMN IF NOT EXISTS "returnReportedAt" BIGINT,
  ADD COLUMN IF NOT EXISTS "returnConfirmedBy" TEXT,
  ADD COLUMN IF NOT EXISTS "returnConfirmedByName" TEXT,
  ADD COLUMN IF NOT EXISTS "returnConfirmedAt" BIGINT,
  ADD COLUMN IF NOT EXISTS "discrepancyNote" TEXT;

-- 4. Day Sales: future-ready product field + credit rejection sync + price override flag
ALTER TABLE public.day_sales
  ADD COLUMN IF NOT EXISTS product TEXT DEFAULT 'sachet',
  ADD COLUMN IF NOT EXISTS "creditStatus" TEXT,       -- null | 'pending' | 'approved' | 'rejected'
  ADD COLUMN IF NOT EXISTS "priceOverride" BOOLEAN DEFAULT FALSE;

-- 5. Credit Transactions: named reviewer trail, trip link & optional due date
ALTER TABLE public.credit_transactions
  ADD COLUMN IF NOT EXISTS "reviewedByName" TEXT,
  ADD COLUMN IF NOT EXISTS "tripId" TEXT,
  ADD COLUMN IF NOT EXISTS "dueDate" TEXT;

-- 6. Customer Payments: link route debt collections to driver & trip
ALTER TABLE public.customer_payments
  ADD COLUMN IF NOT EXISTS "tripId" TEXT,
  ADD COLUMN IF NOT EXISTS "collectedById" TEXT;

-- 7. Settings: additive JSONB columns for segmented expenses, targets & products
ALTER TABLE public.settings
  ADD COLUMN IF NOT EXISTS "expenseCategories" JSONB,
  ADD COLUMN IF NOT EXISTS "expenseSegments" JSONB,
  ADD COLUMN IF NOT EXISTS targets JSONB,
  ADD COLUMN IF NOT EXISTS products JSONB;

-- 8. Ensure portal API key can read/write the two new tables cleanly
GRANT ALL ON TABLE public.expenses TO anon, authenticated;
GRANT ALL ON TABLE public.audit_log TO anon, authenticated;
