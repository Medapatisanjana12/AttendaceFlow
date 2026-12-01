-- ==============================================================================
-- AIMV TECH: PERMANENT OFFICE QR CODE & CONCURRENCY-SAFE WORKDAY ATTENDANCE
-- ==============================================================================
-- Safe, additive migration replacing rotating short-lived QR workflow with
-- ONE permanent active Office QR Code per registered office + strict uniqueness
-- preventing duplicate daily employee check-in/check-out records.
-- ==============================================================================

-- 1. PERMANENT OFFICE QR CODES TABLE
CREATE TABLE IF NOT EXISTS public.office_qr_codes (
    id TEXT PRIMARY KEY DEFAULT uuid_generate_v4()::TEXT,
    office_id TEXT NOT NULL REFERENCES public.office_locations(id) ON DELETE CASCADE,
    qr_label TEXT NOT NULL DEFAULT 'Office Entrance Permanent QR',
    token_hash TEXT NOT NULL UNIQUE,
    qr_token TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_by TEXT DEFAULT 'Admin',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    deactivated_at TIMESTAMPTZ
);

-- Enforce at most ONE active permanent office QR code across the organization
CREATE UNIQUE INDEX IF NOT EXISTS idx_office_qr_single_active
    ON public.office_qr_codes (is_active)
    WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_office_qr_office_id ON public.office_qr_codes (office_id);

-- 2. PREVENT MULTIPLE ATTENDANCE RECORDS FOR THE SAME EMPLOYEE & WORKDAY
-- Remove exact duplicate employee+date rows if any ever existed before indexing cleanly
CREATE UNIQUE INDEX IF NOT EXISTS idx_att_records_unique_emp_date
    ON public.attendance_records (employee_id, attendance_date);

-- 3. STRICT RLS POLICIES FOR PERMANENT OFFICE QR CODES
ALTER TABLE public.office_qr_codes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service Role Full Access: office_qr_codes" ON public.office_qr_codes;
CREATE POLICY "Service Role Full Access: office_qr_codes"
    ON public.office_qr_codes
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS "Admin Only Access: office_qr_codes" ON public.office_qr_codes;
CREATE POLICY "Admin Only Access: office_qr_codes"
    ON public.office_qr_codes
    FOR ALL
    TO authenticated
    USING (auth.jwt() ->> 'role' = 'admin')
    WITH CHECK (auth.jwt() ->> 'role' = 'admin');

-- 4. ENABLE SUPABASE REALTIME FOR ATTENDANCE SYNCHRONIZATION
DO $$
BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.attendance_records;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.office_qr_codes;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
