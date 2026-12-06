/** Permission catalogue. Enforced server-side on every route; UI visibility is a convenience only. */
export const PERMISSIONS = {
  'platform.admin': 'Administer the whole platform (Solis Software Development)',
  'tenant.manage': 'Manage tenant structure: businesses, departments, teams',
  'users.manage': 'Manage users and role assignments',
  'crm.read': 'View CRM leads, contacts, activities', 'crm.write': 'Create and edit CRM records',
  'crm.pii': 'Reveal full protected identifiers (SSN) — every view is audited',
  'marketing.write': 'Manage campaigns and lead capture',
  'tasks.read': 'View tasks', 'tasks.write': 'Create and update tasks',
  'designer.read': 'View System Designer configuration', 'designer.write': 'Draft configuration', 'designer.publish': 'Publish / roll back configuration',
  'records.read': 'Read custom-entity records', 'records.write': 'Write custom-entity records',
  'workflow.run': 'Run workflows manually',
  'docs.read': 'Download documents', 'docs.write': 'Upload documents',
  'ai.use': 'Submit Sun Studio tasks', 'ai.approve': 'Approve AI actions that require human authority', 'ai.admin': 'Configure agents',
  'finance.read': 'View ledger and payments', 'finance.post': 'Post journal entries and record payments', 'finance.approve': 'Approve refunds, payouts, reversals',
  'approvals.decide': 'Decide pending approvals',
  'agreements.read': 'View agreement templates and packets', 'agreements.send': 'Prepare and send agreements for signature', 'agreements.template': 'Approve agreement templates',
  'workforce.read': 'View employees, schedules and attendance', 'workforce.manage': 'Manage employees, shifts and QA',
  'bpo.read': 'View BPO operations', 'bpo.manage': 'Manage BPO clients, campaigns and queues', 'bpo.work': 'Work BPO queue items', 'bpo.client': 'BPO client: view own account only',
  'academy.manage': 'Manage academy courses (instructor)', 'academy.learn': 'Take academy courses',
  'portal.employee': 'Use the employee portal', 'portal.customer': 'Use the customer portal', 'portal.manage': 'Invite customers and answer portal messages',
  'cases.read': 'View applications and cases', 'cases.write': 'Create and work applications and cases', 'cases.decide': 'Approve or decline applications (four-eyes)',
  'backup.manage': 'Run and verify platform backups',
  'sentinel.read': 'View audit and security events', 'sentinel.admin': 'Rotate keys, verify chain',
} as const;
export type Permission = keyof typeof PERMISSIONS;

const ALL = Object.keys(PERMISSIONS) as Permission[];
/** Customizing the system — System Designer (fields, tabs, layouts, workflows) and agreement templates (fields placed,
 *  what is required, approval) — belongs to the super admin only: the Platform Owner (owner decision 2026-12-06,
 *  "fully customizable for the super admin that is me and only me"). No tenant role can hold or grant these. */
export const OWNER_ONLY: Permission[] = ['designer.write', 'designer.publish', 'agreements.template'];
export const SYSTEM_ROLES: { key: string; name: string; permissions: string[] }[] = [
  { key: 'platform_owner', name: 'Platform Owner (Phoenix)', permissions: ['*'] },
  { key: 'tenant_admin', name: 'Tenant Administrator', permissions: ALL.filter((p) => !['platform.admin', 'backup.manage', 'portal.customer', 'bpo.client', ...OWNER_ONLY].includes(p)) },
  { key: 'manager', name: 'Manager', permissions: ['cases.read', 'cases.write', 'cases.decide', 'workforce.read', 'workforce.manage', 'bpo.read', 'bpo.work', 'academy.learn', 'portal.employee', 'portal.manage', 'agreements.read', 'agreements.send', 'crm.read', 'crm.write', 'crm.pii', 'marketing.write', 'tasks.read', 'tasks.write', 'records.read', 'records.write', 'designer.read', 'docs.read', 'docs.write', 'ai.use', 'finance.read', 'workflow.run', 'approvals.decide', 'ai.approve'] },
  { key: 'staff', name: 'Staff', permissions: ['cases.read', 'cases.write', 'bpo.work', 'academy.learn', 'portal.employee', 'agreements.read', 'crm.read', 'crm.write', 'tasks.read', 'tasks.write', 'records.read', 'records.write', 'docs.read', 'docs.write', 'ai.use'] },
  { key: 'customer', name: 'Customer (portal)', permissions: ['portal.customer'] },
  { key: 'bpo_client', name: 'BPO client (own account only)', permissions: ['bpo.client'] },
  { key: 'student', name: 'Academy student', permissions: ['academy.learn'] },
  { key: 'auditor', name: 'Auditor (read-only)', permissions: ['cases.read', 'agreements.read', 'crm.read', 'records.read', 'finance.read', 'sentinel.read', 'designer.read', 'tasks.read', 'docs.read'] },
];

export const hasPerm = (perms: Set<string>, p: Permission) => perms.has('*') || perms.has(p);
