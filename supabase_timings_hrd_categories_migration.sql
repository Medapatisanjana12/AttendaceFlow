-- ==============================================================================
-- AIMV TECH: OFFICE TIMINGS, LATE/EARLY ATTENDANCE & HRD EMPLOYEE CATEGORIES
-- ==============================================================================
-- Safe, additive, non-destructive migration for:
--   1. attendance_settings (10:00 AM - 7:00 PM Asia/Kolkata default + grace periods)
--   2. attendance_records extensions (arrival_status, departure_status, duration, audit)
--   3. employee_profiles, intern_details, previous_employment, professional_references
--   4. Strict Row Level Security (RLS) protecting parent & reference contacts
-- ==============================================================================

-- 1. OFFICE TIMING SETTINGS TABLE
CREATE TABLE IF NOT EXISTS public.attendance_settings (
    id TEXT PRIMARY KEY DEFAULT 'default',
    office_start_time TEXT NOT NULL DEFAULT '10:00', -- 24h HH:mm (10:00 AM)
    office_end_time TEXT NOT NULL DEFAULT '19:00',   -- 24h HH:mm (7:00 PM)
    timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    late_grace_period_minutes INTEGER NOT NULL DEFAULT 0,
    early_departure_grace_period_minutes INTEGER NOT NULL DEFAULT 0,
    updated_by TEXT DEFAULT 'Admin',
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

INSERT INTO public.attendance_settings (
    id, office_start_time, office_end_time, timezone,
    late_grace_period_minutes, early_departure_grace_period_minutes, updated_by
)
VALUES ('default', '10:00', '19:00', 'Asia/Kolkata', 0, 0, 'System Default')
ON CONFLICT (id) DO NOTHING;

-- 2. EXTEND ATTENDANCE RECORDS FOR ARRIVAL/DEPARTURE CLASSIFICATIONS & CORRECTIONS
ALTER TABLE public.attendance_records
    ADD COLUMN IF NOT EXISTS arrival_status TEXT DEFAULT '';
ALTER TABLE public.attendance_records
    ADD COLUMN IF NOT EXISTS departure_status TEXT DEFAULT '';
ALTER TABLE public.attendance_records
    ADD COLUMN IF NOT EXISTS working_duration_minutes INTEGER;
ALTER TABLE public.attendance_records
    ADD COLUMN IF NOT EXISTS working_duration_label TEXT DEFAULT '';
ALTER TABLE public.attendance_records
    ADD COLUMN IF NOT EXISTS correction_reason TEXT DEFAULT '';
ALTER TABLE public.attendance_records
    ADD COLUMN IF NOT EXISTS corrected_by TEXT DEFAULT '';
ALTER TABLE public.attendance_records
    ADD COLUMN IF NOT EXISTS corrected_at TIMESTAMPTZ;

-- 3. HRD EMPLOYEE PROFILES (INTERN / EXPERIENCED)
CREATE TABLE IF NOT EXISTS public.employee_profiles (
    employee_id TEXT PRIMARY KEY,
    employee_category TEXT NOT NULL DEFAULT 'EXPERIENCED' CHECK (employee_category IN ('INTERN', 'EXPERIENCED')),
    date_of_birth TEXT DEFAULT '',
    gender TEXT DEFAULT '',
    residential_address TEXT DEFAULT '',
    department TEXT DEFAULT 'IT',
    reporting_manager TEXT DEFAULT '',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 4. INTERN EMPLOYEE DETAILS (PARENT CONTACTS, COLLEGE, INTERNSHIP)
CREATE TABLE IF NOT EXISTS public.intern_details (
    employee_id TEXT PRIMARY KEY REFERENCES public.employee_profiles(employee_id) ON DELETE CASCADE,
    father_name TEXT DEFAULT '',
    father_contact TEXT DEFAULT '',
    father_email TEXT DEFAULT '',
    mother_name TEXT DEFAULT '',
    mother_contact TEXT DEFAULT '',
    mother_email TEXT DEFAULT '',
    college_name TEXT DEFAULT '',
    university_name TEXT DEFAULT '',
    course TEXT DEFAULT '',
    specialization TEXT DEFAULT '',
    academic_year TEXT DEFAULT '',
    graduation_year TEXT DEFAULT '',
    college_address TEXT DEFAULT '',
    college_contact TEXT DEFAULT '',
    internship_start_date TEXT DEFAULT '',
    internship_end_date TEXT DEFAULT '',
    assigned_department TEXT DEFAULT '',
    reporting_manager TEXT DEFAULT '',
    internship_role TEXT DEFAULT '',
    internship_status TEXT DEFAULT 'Active',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 5. EXPERIENCED EMPLOYEE PREVIOUS EMPLOYMENT HISTORY
CREATE TABLE IF NOT EXISTS public.previous_employment (
    id TEXT PRIMARY KEY DEFAULT uuid_generate_v4()::TEXT,
    employee_id TEXT NOT NULL REFERENCES public.employee_profiles(employee_id) ON DELETE CASCADE,
    company_name TEXT NOT NULL,
    company_location TEXT DEFAULT '',
    designation TEXT NOT NULL DEFAULT '',
    department TEXT DEFAULT '',
    employment_start_date TEXT DEFAULT '',
    employment_end_date TEXT DEFAULT '',
    reason_for_leaving TEXT DEFAULT '',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_prev_emp_employee ON public.previous_employment (employee_id);

-- 6. EXPERIENCED EMPLOYEE CONFIDENTIAL PROFESSIONAL REFERENCES (2 COLLEAGUES)
CREATE TABLE IF NOT EXISTS public.professional_references (
    id TEXT PRIMARY KEY DEFAULT uuid_generate_v4()::TEXT,
    employee_id TEXT NOT NULL REFERENCES public.employee_profiles(employee_id) ON DELETE CASCADE,
    reference_index INTEGER NOT NULL DEFAULT 1,
    reference_name TEXT NOT NULL,
    designation TEXT NOT NULL DEFAULT '',
    company_name TEXT NOT NULL DEFAULT '',
    relationship TEXT DEFAULT '',
    contact_number TEXT NOT NULL DEFAULT '',
    official_email TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_prof_ref_employee ON public.professional_references (employee_id);

-- 7. STRICT ROW LEVEL SECURITY POLICIES (CONFIDENTIAL HR & TIMING CONTROLS)
ALTER TABLE public.attendance_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.intern_details ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.previous_employment ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.professional_references ENABLE ROW LEVEL SECURITY;

-- Service role full access for backend API operations
DROP POLICY IF EXISTS "Service Role Full Access: attendance_settings" ON public.attendance_settings;
CREATE POLICY "Service Role Full Access: attendance_settings" ON public.attendance_settings FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "Service Role Full Access: employee_profiles" ON public.employee_profiles;
CREATE POLICY "Service Role Full Access: employee_profiles" ON public.employee_profiles FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "Service Role Full Access: intern_details" ON public.intern_details;
CREATE POLICY "Service Role Full Access: intern_details" ON public.intern_details FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "Service Role Full Access: previous_employment" ON public.previous_employment;
CREATE POLICY "Service Role Full Access: previous_employment" ON public.previous_employment FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "Service Role Full Access: professional_references" ON public.professional_references;
CREATE POLICY "Service Role Full Access: professional_references" ON public.professional_references FOR ALL TO service_role USING (true) WITH CHECK (true);

-- attendance_settings: Admin can read/write; employees can read working hours policy only
DROP POLICY IF EXISTS "Admin Manage Attendance Settings" ON public.attendance_settings;
CREATE POLICY "Admin Manage Attendance Settings" ON public.attendance_settings FOR ALL TO authenticated USING (auth.jwt() ->> 'role' = 'admin') WITH CHECK (auth.jwt() ->> 'role' = 'admin');
DROP POLICY IF EXISTS "Authenticated Read Attendance Settings" ON public.attendance_settings;
CREATE POLICY "Authenticated Read Attendance Settings" ON public.attendance_settings FOR SELECT TO authenticated USING (true);

-- Admin / HR ONLY access for confidential employee profiles, parent contacts, and professional references
DROP POLICY IF EXISTS "Admin Only Access: employee_profiles" ON public.employee_profiles;
CREATE POLICY "Admin Only Access: employee_profiles" ON public.employee_profiles FOR ALL TO authenticated USING (auth.jwt() ->> 'role' = 'admin') WITH CHECK (auth.jwt() ->> 'role' = 'admin');
DROP POLICY IF EXISTS "Admin Only Access: intern_details" ON public.intern_details;
CREATE POLICY "Admin Only Access: intern_details" ON public.intern_details FOR ALL TO authenticated USING (auth.jwt() ->> 'role' = 'admin') WITH CHECK (auth.jwt() ->> 'role' = 'admin');
DROP POLICY IF EXISTS "Admin Only Access: previous_employment" ON public.previous_employment;
CREATE POLICY "Admin Only Access: previous_employment" ON public.previous_employment FOR ALL TO authenticated USING (auth.jwt() ->> 'role' = 'admin') WITH CHECK (auth.jwt() ->> 'role' = 'admin');
DROP POLICY IF EXISTS "Admin Only Access: professional_references" ON public.professional_references;
CREATE POLICY "Admin Only Access: professional_references" ON public.professional_references FOR ALL TO authenticated USING (auth.jwt() ->> 'role' = 'admin') WITH CHECK (auth.jwt() ->> 'role' = 'admin');
