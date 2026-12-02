-- Additive HRD employee profile fields. Existing records and residential_address
-- are preserved; legacy residential values are copied into both new addresses.
ALTER TABLE public.employee_profiles
  ADD COLUMN IF NOT EXISTS current_address TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS permanent_address TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS college_id TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS college_name TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS university_name TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS pan_number TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS aadhaar_number TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS salary NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS employment_type TEXT DEFAULT '';

ALTER TABLE public.intern_details
  ADD COLUMN IF NOT EXISTS stipend NUMERIC(12,2);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'employee_profiles_pan_format') THEN
    ALTER TABLE public.employee_profiles ADD CONSTRAINT employee_profiles_pan_format
      CHECK (COALESCE(pan_number, '') = '' OR pan_number ~ '^[A-Z]{5}[0-9]{4}[A-Z]$');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'employee_profiles_aadhaar_format') THEN
    ALTER TABLE public.employee_profiles ADD CONSTRAINT employee_profiles_aadhaar_format
      CHECK (COALESCE(aadhaar_number, '') = '' OR aadhaar_number ~ '^[0-9]{12}$');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'employee_profiles_salary_nonnegative') THEN
    ALTER TABLE public.employee_profiles ADD CONSTRAINT employee_profiles_salary_nonnegative
      CHECK (salary IS NULL OR salary >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'intern_details_stipend_nonnegative') THEN
    ALTER TABLE public.intern_details ADD CONSTRAINT intern_details_stipend_nonnegative
      CHECK (stipend IS NULL OR stipend >= 0);
  END IF;
END $$;

UPDATE public.employee_profiles
SET current_address = COALESCE(NULLIF(current_address, ''), residential_address, ''),
    permanent_address = COALESCE(NULLIF(permanent_address, ''), residential_address, '')
WHERE COALESCE(current_address, '') = '' OR COALESCE(permanent_address, '') = '';

-- Preserve values already stored in the intern-specific college fields while
-- making the same education fields available to experienced employee records.
UPDATE public.employee_profiles AS ep
SET college_name = COALESCE(NULLIF(ep.college_name, ''), id.college_name, ''),
    university_name = COALESCE(NULLIF(ep.university_name, ''), id.university_name, '')
FROM public.intern_details AS id
WHERE id.employee_id = ep.employee_id
  AND (COALESCE(ep.college_name, '') = '' OR COALESCE(ep.university_name, '') = '');

-- Sensitive HR data is available to the backend service role and Admin JWTs only.
ALTER TABLE public.employee_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.intern_details ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "HRD Admin Only: employee_profiles" ON public.employee_profiles;
CREATE POLICY "HRD Admin Only: employee_profiles" ON public.employee_profiles
  FOR ALL TO authenticated USING (auth.jwt() ->> 'role' = 'admin')
  WITH CHECK (auth.jwt() ->> 'role' = 'admin');
DROP POLICY IF EXISTS "HRD Admin Only: intern_details" ON public.intern_details;
CREATE POLICY "HRD Admin Only: intern_details" ON public.intern_details
  FOR ALL TO authenticated USING (auth.jwt() ->> 'role' = 'admin')
  WITH CHECK (auth.jwt() ->> 'role' = 'admin');
DROP POLICY IF EXISTS "Service Role Full Access: employee_profiles" ON public.employee_profiles;
CREATE POLICY "Service Role Full Access: employee_profiles" ON public.employee_profiles
  FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "Service Role Full Access: intern_details" ON public.intern_details;
CREATE POLICY "Service Role Full Access: intern_details" ON public.intern_details
  FOR ALL TO service_role USING (true) WITH CHECK (true);
