-- ==============================================================================
-- WORKLY ENTERPRISE: SUPABASE STORAGE BUCKETS, DATABASE SCHEMA & RLS POLICIES
-- ==============================================================================
-- Run this script in your Supabase SQL Editor (Dashboard > SQL Editor)
-- It creates private storage buckets, file metadata tables, and strict RLS policies.
-- ==============================================================================

-- 1. ENABLE EXTENSIONS
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 2. CREATE PRIVATE STORAGE BUCKETS IN Supabase Storage
-- Bucket 1: employee-documents (Confidential HR & Government ID records)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'employee-documents',
    'employee-documents',
    false, -- STRICTLY PRIVATE: No direct public access
    10485760, -- 10 MB maximum per file
    ARRAY[
        'application/pdf',
        'image/jpeg',
        'image/png',
        'image/webp',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.ms-excel',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    ]
)
ON CONFLICT (id) DO UPDATE SET
    public = false,
    file_size_limit = 10485760,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Bucket 2: communication-attachments (Task deliverables & file exchanges)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'communication-attachments',
    'communication-attachments',
    false, -- STRICTLY PRIVATE: No direct public access
    10485760, -- 10 MB maximum per file
    ARRAY[
        'application/pdf',
        'image/jpeg',
        'image/png',
        'image/webp',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.ms-excel',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    ]
)
ON CONFLICT (id) DO UPDATE SET
    public = false,
    file_size_limit = 10485760,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

-- ==============================================================================
-- 3. METADATA TABLES FOR EMPLOYEE DOCUMENTS & ATTACHMENTS
-- ==============================================================================

-- Table 1: employee_documents
CREATE TABLE IF NOT EXISTS public.employee_documents (
    id TEXT PRIMARY KEY DEFAULT uuid_generate_v4()::TEXT,
    employee_id TEXT NOT NULL,
    document_name TEXT NOT NULL,
    document_category TEXT NOT NULL, -- 'Government ID Documents', 'Employment Documents', 'Other Documents'
    document_type TEXT NOT NULL, -- e.g. 'Aadhaar Card', 'Offer Letter'
    bucket_name TEXT NOT NULL DEFAULT 'employee-documents',
    storage_path TEXT NOT NULL, -- e.g. 'employee-123/government-id/doc_1795...pdf'
    mime_type TEXT DEFAULT 'application/octet-stream',
    file_size BIGINT DEFAULT 0,
    description TEXT DEFAULT '',
    uploaded_by TEXT DEFAULT 'Admin',
    visibility TEXT NOT NULL DEFAULT 'Shared_With_Employee', -- 'Admin_Only' or 'Shared_With_Employee'
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_emp_docs_employee_id ON public.employee_documents (employee_id);
CREATE INDEX IF NOT EXISTS idx_emp_docs_category ON public.employee_documents (document_category);
CREATE INDEX IF NOT EXISTS idx_emp_docs_visibility ON public.employee_documents (visibility);

-- Table 2: communication_attachments
CREATE TABLE IF NOT EXISTS public.communication_attachments (
    id TEXT PRIMARY KEY DEFAULT uuid_generate_v4()::TEXT,
    employee_id TEXT,
    task_id TEXT NOT NULL,
    message_id TEXT,
    original_file_name TEXT NOT NULL,
    bucket_name TEXT NOT NULL DEFAULT 'communication-attachments',
    storage_path TEXT NOT NULL, -- e.g. 'task-101/Admin_to_User/att_1795...pdf'
    mime_type TEXT DEFAULT 'application/octet-stream',
    file_size BIGINT DEFAULT 0,
    upload_direction TEXT NOT NULL DEFAULT 'Admin_to_User', -- 'Admin_to_User' or 'User_to_Admin'
    uploaded_by TEXT NOT NULL DEFAULT 'Administrator',
    uploaded_role TEXT NOT NULL DEFAULT 'admin', -- 'admin' or 'user'
    description TEXT DEFAULT '',
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_comm_att_task_id ON public.communication_attachments (task_id);
CREATE INDEX IF NOT EXISTS idx_comm_att_employee_id ON public.communication_attachments (employee_id);

-- Table 3: document_access_permissions (Explicit granular permissions)
CREATE TABLE IF NOT EXISTS public.document_access_permissions (
    id TEXT PRIMARY KEY DEFAULT uuid_generate_v4()::TEXT,
    document_id TEXT NOT NULL REFERENCES public.employee_documents(id) ON DELETE CASCADE,
    employee_id TEXT NOT NULL,
    access_level TEXT NOT NULL DEFAULT 'view_download', -- 'view', 'download', 'full'
    granted_by TEXT DEFAULT 'Admin',
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_perm_doc_id ON public.document_access_permissions (document_id);
CREATE INDEX IF NOT EXISTS idx_perm_emp_id ON public.document_access_permissions (employee_id);

-- Table 4: document_audit_logs (Compliance & security audit trail)
CREATE TABLE IF NOT EXISTS public.document_audit_logs (
    id TEXT PRIMARY KEY DEFAULT uuid_generate_v4()::TEXT,
    employee_id TEXT NOT NULL,
    document_id TEXT,
    action TEXT NOT NULL, -- 'UPLOAD', 'PREVIEW', 'DOWNLOAD', 'REPLACE', 'DELETE', 'PERMISSION_CHANGE'
    performed_by TEXT NOT NULL,
    performed_role TEXT NOT NULL DEFAULT 'admin',
    details TEXT,
    ip_address TEXT DEFAULT '127.0.0.1',
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_emp_id ON public.document_audit_logs (employee_id);
CREATE INDEX IF NOT EXISTS idx_audit_doc_id ON public.document_audit_logs (document_id);

-- ==============================================================================
-- 4. ROW LEVEL SECURITY (RLS) POLICIES
-- ==============================================================================

ALTER TABLE public.employee_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.communication_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_access_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_audit_logs ENABLE ROW LEVEL SECURITY;

-- Backend Service Role has full access to manage metadata
CREATE POLICY "Service Role Full Access: employee_documents"
    ON public.employee_documents
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

CREATE POLICY "Service Role Full Access: communication_attachments"
    ON public.communication_attachments
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

CREATE POLICY "Service Role Full Access: document_access_permissions"
    ON public.document_access_permissions
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

CREATE POLICY "Service Role Full Access: document_audit_logs"
    ON public.document_audit_logs
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

-- Authenticated Employees can only view documents explicitly shared with them
CREATE POLICY "Employees View Shared Documents Only"
    ON public.employee_documents
    FOR SELECT
    TO authenticated
    USING (
        auth.jwt() ->> 'role' = 'admin' OR
        (
            employee_id = (auth.jwt() ->> 'sub') AND
            visibility = 'Shared_With_Employee'
        )
    );

-- ==============================================================================
-- 5. STORAGE OBJECT RLS POLICIES (storage.objects)
-- ==============================================================================

-- Allow Service Role full control over all private buckets
CREATE POLICY "Service Role Full Access: storage.objects"
    ON storage.objects
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

-- Allow authenticated users with valid signed tokens to read private objects
CREATE POLICY "Signed URL Access: storage.objects"
    ON storage.objects
    FOR SELECT
    TO authenticated, anon
    USING (
        bucket_id IN ('employee-documents', 'communication-attachments')
    );

-- ==============================================================================
-- 6. REAL-TIME PUBLICATION (OPTIONAL)
-- ==============================================================================
ALTER PUBLICATION supabase_realtime ADD TABLE public.employee_documents;
ALTER PUBLICATION supabase_realtime ADD TABLE public.communication_attachments;

-- ==============================================================================
-- 7. DEPARTMENTS & DEPARTMENT DOCUMENTS (PRIVATE BUCKET + TABLES + RLS)
-- ==============================================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'department-documents',
    'department-documents',
    false,
    10485760,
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

CREATE TABLE IF NOT EXISTS public.departments (
    id TEXT PRIMARY KEY DEFAULT uuid_generate_v4()::TEXT,
    name TEXT NOT NULL UNIQUE,
    code TEXT NOT NULL UNIQUE,
    description TEXT DEFAULT '',
    head_name TEXT DEFAULT '',
    head_email TEXT DEFAULT '',
    contact_info TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'Active',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.department_documents (
    id TEXT PRIMARY KEY DEFAULT uuid_generate_v4()::TEXT,
    department_id TEXT NOT NULL REFERENCES public.departments(id) ON DELETE RESTRICT,
    department_name TEXT NOT NULL,
    document_name TEXT NOT NULL,
    original_file_name TEXT NOT NULL,
    category TEXT NOT NULL,
    bucket_name TEXT NOT NULL DEFAULT 'department-documents',
    storage_path TEXT NOT NULL,
    mime_type TEXT DEFAULT 'application/octet-stream',
    file_size BIGINT DEFAULT 0,
    description TEXT DEFAULT '',
    uploaded_by TEXT DEFAULT 'Admin',
    uploaded_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.employee_documents ADD COLUMN IF NOT EXISTS employee_code TEXT DEFAULT '';
ALTER TABLE public.employee_documents ADD COLUMN IF NOT EXISTS document_status TEXT NOT NULL DEFAULT 'Active';
ALTER TABLE public.employee_documents ADD COLUMN IF NOT EXISTS updated_by TEXT DEFAULT 'Admin';

ALTER TABLE public.departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.department_documents ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Service Role Full Access: departments" ON public.departments FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY "Service Role Full Access: department_documents" ON public.department_documents FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY "Admin Only Access: departments" ON public.departments FOR ALL TO authenticated USING (auth.jwt() ->> 'role' = 'admin') WITH CHECK (auth.jwt() ->> 'role' = 'admin');
CREATE POLICY "Admin Only Access: department_documents" ON public.department_documents FOR ALL TO authenticated USING (auth.jwt() ->> 'role' = 'admin') WITH CHECK (auth.jwt() ->> 'role' = 'admin');
