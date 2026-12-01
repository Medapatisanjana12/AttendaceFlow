-- ==============================================================================
-- AIMV TECH: DEPARTMENTS & DEPARTMENT DOCUMENTS MIGRATION (ADDITIVE & SAFE)
-- ==============================================================================
-- Run this script in Supabase SQL Editor (Dashboard > SQL Editor)
-- It adds the private 'department-documents' bucket, 'departments' &
-- 'department_documents' tables, enhances 'employee_documents', and applies RLS.
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. CREATE PRIVATE STORAGE BUCKET FOR DEPARTMENT DOCUMENTS
-- (Reuses existing 'employee-documents' and 'communication-attachments' buckets)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'department-documents',
    'department-documents',
    false, -- STRICTLY PRIVATE: No public URLs
    10485760, -- 10 MB max per file
    ARRAY[
        'application/pdf',
        'image/jpeg',
        'image/png',
        'image/webp',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.ms-excel',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'text/plain',
        'text/csv'
    ]
)
ON CONFLICT (id) DO UPDATE SET
    public = false,
    file_size_limit = 10485760,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

-- 2. DEPARTMENTS TABLE
CREATE TABLE IF NOT EXISTS public.departments (
    id TEXT PRIMARY KEY DEFAULT uuid_generate_v4()::TEXT,
    name TEXT NOT NULL UNIQUE,
    code TEXT NOT NULL UNIQUE,
    description TEXT DEFAULT '',
    head_name TEXT DEFAULT '',
    head_email TEXT DEFAULT '',
    contact_info TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'Active', -- 'Active' | 'Archived'
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_departments_code ON public.departments (code);
CREATE INDEX IF NOT EXISTS idx_departments_status ON public.departments (status);

-- Seed core departments safely
INSERT INTO public.departments (id, name, code, description, head_name, contact_info, status)
VALUES
    ('dept-it', 'Information Technology', 'IT', 'Software development, bug fixes, architecture & infrastructure', 'Engineering Lead', 'it-dept@aimarkvent.com', 'Active'),
    ('dept-hrd', 'Human Resource Development', 'HRD', 'Talent management, compliance, onboarding, employee records & team performance', 'HR Director', 'hrd@aimarkvent.com', 'Active'),
    ('dept-marketing', 'Marketing & Growth', 'Marketing', 'Brand visibility, campaigns, digital outreach & client proposals', 'Marketing Lead', 'marketing@aimarkvent.com', 'Active'),
    ('dept-finance', 'Finance', 'Finance', 'Company financial statements, invoices, tax/GST filings, budgets, payroll & audit documents', 'Finance Head', 'finance@aimarkvent.com', 'Active')
ON CONFLICT (code) DO NOTHING;

-- 3. DEPARTMENT DOCUMENTS TABLE
CREATE TABLE IF NOT EXISTS public.department_documents (
    id TEXT PRIMARY KEY DEFAULT uuid_generate_v4()::TEXT,
    department_id TEXT NOT NULL REFERENCES public.departments(id) ON DELETE RESTRICT,
    department_name TEXT NOT NULL,
    document_name TEXT NOT NULL,
    original_file_name TEXT NOT NULL,
    category TEXT NOT NULL, -- 'Department Policy', 'SOP', 'Training Material', 'Department Guideline', 'Internal Report', 'Template', 'Meeting Document', 'Other'
    bucket_name TEXT NOT NULL DEFAULT 'department-documents',
    storage_path TEXT NOT NULL,
    mime_type TEXT DEFAULT 'application/octet-stream',
    file_size BIGINT DEFAULT 0,
    description TEXT DEFAULT '',
    uploaded_by TEXT DEFAULT 'Admin',
    uploaded_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_dept_docs_department_id ON public.department_documents (department_id);
CREATE INDEX IF NOT EXISTS idx_dept_docs_category ON public.department_documents (category);

-- 4. ENHANCE EXISTING employee_documents TABLE (NON-DESTRUCTIVE)
ALTER TABLE public.employee_documents ADD COLUMN IF NOT EXISTS employee_code TEXT DEFAULT '';
ALTER TABLE public.employee_documents ADD COLUMN IF NOT EXISTS document_status TEXT NOT NULL DEFAULT 'Active';
ALTER TABLE public.employee_documents ADD COLUMN IF NOT EXISTS updated_by TEXT DEFAULT 'Admin';

-- 5. ENABLE ROW LEVEL SECURITY (RLS)
ALTER TABLE public.departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.department_documents ENABLE ROW LEVEL SECURITY;

-- Service role full access
DROP POLICY IF EXISTS "Service Role Full Access: departments" ON public.departments;
CREATE POLICY "Service Role Full Access: departments"
    ON public.departments
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

DROP POLICY IF EXISTS "Service Role Full Access: department_documents" ON public.department_documents;
CREATE POLICY "Service Role Full Access: department_documents"
    ON public.department_documents
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

-- Strict Admin-only RLS policy for departments & department_documents via authenticated JWT
DROP POLICY IF EXISTS "Admin Only Access: departments" ON public.departments;
CREATE POLICY "Admin Only Access: departments"
    ON public.departments
    FOR ALL
    TO authenticated
    USING (auth.jwt() ->> 'role' = 'admin')
    WITH CHECK (auth.jwt() ->> 'role' = 'admin');

DROP POLICY IF EXISTS "Admin Only Access: department_documents" ON public.department_documents;
CREATE POLICY "Admin Only Access: department_documents"
    ON public.department_documents
    FOR ALL
    TO authenticated
    USING (auth.jwt() ->> 'role' = 'admin')
    WITH CHECK (auth.jwt() ->> 'role' = 'admin');

-- Update storage.objects policy so department-documents and employee-documents are NOT readable by anon directly
DROP POLICY IF EXISTS "Signed URL Access: storage.objects" ON storage.objects;
CREATE POLICY "Authenticated Admin/Owner Access: storage.objects"
    ON storage.objects
    FOR SELECT
    TO authenticated
    USING (
        auth.jwt() ->> 'role' = 'admin' OR
        bucket_id = 'communication-attachments'
    );
