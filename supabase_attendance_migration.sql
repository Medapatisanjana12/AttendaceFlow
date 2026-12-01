-- ==============================================================================
-- AIMV TECH: GPS + QR ATTENDANCE & SIMPLIFIED VERIFICATION MIGRATION
-- ==============================================================================
-- Safe, non-destructive migration for office_locations, attendance_records,
-- attendance_verifications (without raw employee coordinates), qr_tokens,
-- private 'attendance-evidence' bucket, and strict RLS policies.
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. PRIVATE BUCKET: attendance-evidence
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'attendance-evidence',
    'attendance-evidence',
    false, -- STRICTLY PRIVATE: No public access
    5242880, -- 5 MB max per file
    ARRAY[
        'application/json',
        'text/plain',
        'application/pdf',
        'image/jpeg',
        'image/png'
    ]
)
ON CONFLICT (id) DO UPDATE SET
    public = false,
    file_size_limit = 5242880,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

-- 2. OFFICE LOCATIONS TABLE (Admin-registered via Browser Geolocation API)
CREATE TABLE IF NOT EXISTS public.office_locations (
    id TEXT PRIMARY KEY DEFAULT uuid_generate_v4()::TEXT,
    office_name TEXT NOT NULL DEFAULT 'AIMV Tech HQ',
    latitude DOUBLE PRECISION NOT NULL,
    longitude DOUBLE PRECISION NOT NULL,
    registration_accuracy_meters DOUBLE PRECISION DEFAULT 0,
    allowed_radius_meters INTEGER NOT NULL DEFAULT 100,
    is_active BOOLEAN NOT NULL DEFAULT true,
    registered_by TEXT DEFAULT 'Admin',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Enforce single active office location at database level
CREATE UNIQUE INDEX IF NOT EXISTS idx_office_locations_single_active
    ON public.office_locations (is_active)
    WHERE is_active = true;

-- 3. ATTENDANCE RECORDS TABLE
CREATE TABLE IF NOT EXISTS public.attendance_records (
    id TEXT PRIMARY KEY DEFAULT uuid_generate_v4()::TEXT,
    employee_id TEXT NOT NULL,
    employee_name TEXT NOT NULL,
    employee_email TEXT DEFAULT '',
    department TEXT DEFAULT 'IT',
    attendance_date TEXT NOT NULL,
    check_in_at TIMESTAMPTZ,
    check_out_at TIMESTAMPTZ,
    status TEXT NOT NULL DEFAULT 'Checked In', -- 'Checked In' | 'Checked Out'
    check_in_distance_meters DOUBLE PRECISION,
    check_out_distance_meters DOUBLE PRECISION,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_att_records_emp_date ON public.attendance_records (employee_id, attendance_date);

-- 4. ATTENDANCE VERIFICATIONS TABLE (SIMPLIFIED - NO EMPLOYEE RAW LAT/LNG)
CREATE TABLE IF NOT EXISTS public.attendance_verifications (
    id TEXT PRIMARY KEY DEFAULT uuid_generate_v4()::TEXT,
    attendance_id TEXT REFERENCES public.attendance_records(id) ON DELETE SET NULL,
    employee_id TEXT NOT NULL,
    event_type TEXT NOT NULL, -- 'CHECK_IN' | 'CHECK_OUT'
    gps_verified BOOLEAN NOT NULL DEFAULT false,
    gps_accuracy_meters DOUBLE PRECISION DEFAULT 0,
    distance_from_office_meters DOUBLE PRECISION,
    qr_verified BOOLEAN NOT NULL DEFAULT false,
    verification_status TEXT NOT NULL, -- 'VERIFIED' | 'REJECTED'
    failure_reason TEXT DEFAULT '',
    verified_at TIMESTAMPTZ DEFAULT NOW()
);

-- Safe migration cleanup if legacy raw coordinate columns ever existed
ALTER TABLE public.attendance_verifications DROP COLUMN IF EXISTS latitude;
ALTER TABLE public.attendance_verifications DROP COLUMN IF EXISTS longitude;

CREATE INDEX IF NOT EXISTS idx_att_verif_emp ON public.attendance_verifications (employee_id);
CREATE INDEX IF NOT EXISTS idx_att_verif_time ON public.attendance_verifications (verified_at DESC);

-- 5. DYNAMIC SINGLE-USE QR TOKENS TABLE
CREATE TABLE IF NOT EXISTS public.qr_tokens (
    id TEXT PRIMARY KEY DEFAULT uuid_generate_v4()::TEXT,
    token_hash TEXT NOT NULL UNIQUE,
    office_id TEXT REFERENCES public.office_locations(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    is_used BOOLEAN NOT NULL DEFAULT false,
    used_at TIMESTAMPTZ,
    used_by TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_qr_tokens_hash ON public.qr_tokens (token_hash);

-- 6. ROW LEVEL SECURITY (RLS) POLICIES
ALTER TABLE public.office_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.qr_tokens ENABLE ROW LEVEL SECURITY;

-- Service Role full access
DROP POLICY IF EXISTS "Service Role Full Access: office_locations" ON public.office_locations;
CREATE POLICY "Service Role Full Access: office_locations"
    ON public.office_locations FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Service Role Full Access: attendance_records" ON public.attendance_records;
CREATE POLICY "Service Role Full Access: attendance_records"
    ON public.attendance_records FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Service Role Full Access: attendance_verifications" ON public.attendance_verifications;
CREATE POLICY "Service Role Full Access: attendance_verifications"
    ON public.attendance_verifications FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Service Role Full Access: qr_tokens" ON public.qr_tokens;
CREATE POLICY "Service Role Full Access: qr_tokens"
    ON public.qr_tokens FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Strict Admin-only access to office_locations & qr_tokens (Employees CANNOT read raw office lat/lng!)
DROP POLICY IF EXISTS "Admin Only Access: office_locations" ON public.office_locations;
CREATE POLICY "Admin Only Access: office_locations"
    ON public.office_locations FOR ALL TO authenticated
    USING (auth.jwt() ->> 'role' = 'admin')
    WITH CHECK (auth.jwt() ->> 'role' = 'admin');

DROP POLICY IF EXISTS "Admin Only Access: qr_tokens" ON public.qr_tokens;
CREATE POLICY "Admin Only Access: qr_tokens"
    ON public.qr_tokens FOR ALL TO authenticated
    USING (auth.jwt() ->> 'role' = 'admin')
    WITH CHECK (auth.jwt() ->> 'role' = 'admin');

-- Employees can only read their own attendance_records and attendance_verifications; Admins read all
DROP POLICY IF EXISTS "Employee Own Attendance Access: attendance_records" ON public.attendance_records;
CREATE POLICY "Employee Own Attendance Access: attendance_records"
    ON public.attendance_records FOR SELECT TO authenticated
    USING (auth.jwt() ->> 'role' = 'admin' OR employee_id = (auth.jwt() ->> 'sub'));

DROP POLICY IF EXISTS "Employee Own Verifications Access: attendance_verifications" ON public.attendance_verifications;
CREATE POLICY "Employee Own Verifications Access: attendance_verifications"
    ON public.attendance_verifications FOR SELECT TO authenticated
    USING (auth.jwt() ->> 'role' = 'admin' OR employee_id = (auth.jwt() ->> 'sub'));
