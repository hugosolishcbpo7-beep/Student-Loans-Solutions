-- Fields the super admin creates on the Enrollment tab (⚙ Customize → + New field, owner request 2026-12-07: "the
-- entire system fully customizable … every tab and field"): each enrollment keeps the values typed in them.
ALTER TABLE program_enrollments ADD COLUMN IF NOT EXISTS custom jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(custom) = 'object');
