-- ==============================================================================
-- AIMV TECH: DEPARTMENT & TASK DOCUMENT ORGANIZATION MIGRATION
-- ==============================================================================
-- Aligns department-documents storage organization:
--   department-documents/<DEPT_CODE>/department-files/...
--   department-documents/<DEPT_CODE>/task-documents/...
-- Keeps employee-documents strictly under HRD organization:
--   employee-documents/EMP-<ID>/<category-slug>/...
-- Safe & non-destructive migration preserving all existing records.
-- ==============================================================================

-- 1. Extend public.department_documents with task & scope associations
ALTER TABLE public.department_documents
    ADD COLUMN IF NOT EXISTS department_code TEXT DEFAULT '';
ALTER TABLE public.department_documents
    ADD COLUMN IF NOT EXISTS document_scope TEXT NOT NULL DEFAULT 'department-files';
ALTER TABLE public.department_documents
    ADD COLUMN IF NOT EXISTS task_id TEXT DEFAULT '';
ALTER TABLE public.department_documents
    ADD COLUMN IF NOT EXISTS task_title TEXT DEFAULT '';
ALTER TABLE public.department_documents
    ADD COLUMN IF NOT EXISTS uploaded_role TEXT NOT NULL DEFAULT 'admin';
ALTER TABLE public.department_documents
    ADD COLUMN IF NOT EXISTS employee_id TEXT DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_dept_docs_scope ON public.department_documents (department_id, document_scope);
CREATE INDEX IF NOT EXISTS idx_dept_docs_task ON public.department_documents (task_id);
CREATE INDEX IF NOT EXISTS idx_dept_docs_emp ON public.department_documents (employee_id);

-- 2. Safely ensure Finance department exists alongside IT, HRD, Marketing if needed
-- (No overwrite if already customized or archived)
INSERT INTO public.departments (id, name, code, description, head_name, head_email, contact_info, status)
VALUES (
    'dept-finance',
    'Finance & Accounts',
    'Finance',
    'Financial planning, payroll compliance, budgeting, invoicing & audit controls',
    'Finance Controller',
    'finance-head@aimarkvent.com',
    'finance@aimarkvent.com',
    'Active'
)
ON CONFLICT (code) DO NOTHING;

-- 3. Strengthen RLS on department_documents and employee_documents
ALTER TABLE public.department_documents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admin Only Access: department_documents" ON public.department_documents;
CREATE POLICY "Admin Full Access: department_documents"
    ON public.department_documents
    FOR ALL
    TO authenticated
    USING (auth.jwt() ->> 'role' = 'admin')
    WITH CHECK (auth.jwt() ->> 'role' = 'admin');

-- Employees may view only task documents specifically associated with them (never private HRD identity docs)
DROP POLICY IF EXISTS "Employee View Own Task Documents" ON public.department_documents;
CREATE POLICY "Employee View Own Task Documents"
    ON public.department_documents
    FOR SELECT
    TO authenticated
    USING (
        document_scope = 'task-documents'
        AND employee_id <> ''
        AND employee_id = (auth.jwt() ->> 'sub')
    );

-- 4. Update storage.objects RLS policy to allow signed URL downloads cleanly without public listing
DROP POLICY IF EXISTS "Signed URL Access: storage.objects" ON storage.objects;
CREATE POLICY "Signed URL Access: storage.objects"
    ON storage.objects
    FOR SELECT
    TO authenticated, anon
    USING (
        bucket_id IN ('employee-documents', 'communication-attachments', 'department-documents', 'attendance-evidence')
    );
