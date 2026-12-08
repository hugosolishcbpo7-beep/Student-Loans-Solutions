import { z } from 'zod';

const key = z.string().regex(/^[a-z][a-z0-9_]{1,60}$/, 'lowercase key: letters, digits, underscore');

export const FIELD_TYPES = ['text', 'long_text', 'number', 'currency', 'percentage', 'date', 'time', 'datetime', 'boolean',
  'dropdown', 'multi_select', 'email', 'phone', 'address', 'url', 'file', 'image', 'signature', 'user', 'reference', 'formula'] as const;

export const fieldSchema = z.object({
  key, label: z.string().min(1).max(80), type: z.enum(FIELD_TYPES),
  required: z.boolean().default(false), unique: z.boolean().default(false), searchable: z.boolean().default(false),
  internal_only: z.boolean().default(false),
  options: z.array(z.string().min(1)).optional(),
  default: z.unknown().optional(),
  min: z.number().optional(), max: z.number().optional(), max_length: z.number().int().positive().optional(),
  formula: z.string().max(300).optional(),
  ref_entity: key.optional(),
}).superRefine((f, ctx) => {
  if ((f.type === 'dropdown' || f.type === 'multi_select') && !f.options?.length) ctx.addIssue({ code: 'custom', message: `${f.key}: options required` });
  if (f.type === 'formula' && !f.formula) ctx.addIssue({ code: 'custom', message: `${f.key}: formula required` });
  if (f.type === 'reference' && !f.ref_entity) ctx.addIssue({ code: 'custom', message: `${f.key}: ref_entity required` });
});

export const entityDoc = z.object({
  label: z.string().min(1), plural: z.string().min(1),
  title_field: key,
  fields: z.array(fieldSchema).min(1).max(150),
  statuses: z.array(z.string().min(1)).default([]),
}).superRefine((e, ctx) => {
  const keys = e.fields.map((f) => f.key);
  if (new Set(keys).size !== keys.length) ctx.addIssue({ code: 'custom', message: 'duplicate field keys' });
  if (!keys.includes(e.title_field)) ctx.addIssue({ code: 'custom', message: 'title_field must be one of the fields' });
});

const condition = z.object({ field: z.string(), op: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'empty', 'not_empty']), value: z.unknown().optional() });

export const formDoc = z.object({
  entity: key, title: z.string().min(1), customer_facing: z.boolean().default(false), save_and_resume: z.boolean().default(false),
  steps: z.array(z.object({
    title: z.string().min(1),
    fields: z.array(z.object({ key, visible_if: condition.optional(), help: z.string().optional() })).min(1),
  })).min(1),
});

export const workflowStep = z.discriminatedUnion('type', [
  z.object({ id: key, type: z.literal('condition'), condition, on_false: z.enum(['stop', 'continue']).default('stop') }),
  z.object({ id: key, type: z.literal('set_field'), field: key, value: z.unknown() }),
  z.object({ id: key, type: z.literal('set_status'), status: z.string().min(1) }),
  z.object({ id: key, type: z.literal('create_task'), title: z.string().min(1), due_in_hours: z.number().positive().optional() }),
  z.object({ id: key, type: z.literal('notify'), message: z.string().min(1) }),
  z.object({ id: key, type: z.literal('require_approval'), summary: z.string().min(1) }),
]);
export const workflowDoc = z.object({
  name: z.string().min(1),
  enabled: z.boolean().default(true),
  trigger: z.object({ event: z.enum(['record.created', 'record.updated', 'lead.created', 'manual']), entity: key.optional() }),
  max_retries: z.number().int().min(0).max(5).default(1),
  steps: z.array(workflowStep).min(1).max(50),
});

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const brandingDoc = z.object({
  product_name: z.string().min(1).max(60), tagline: z.string().max(120).optional(),
  colors: z.object({ gold: hex, blue: hex, cyan: hex, navy: hex, background: hex }).partial(),
  font_display: z.enum(['Cinzel', 'Orbitron', 'Inter', 'system']).optional(),
  animation_intensity: z.number().min(0).max(1).optional(),
});

export const navigationDoc = z.object({
  items: z.array(z.object({ label: z.string().min(1), path: z.string().regex(/^\/[a-z0-9\-/:]*$/), group: z.string().optional() })).max(60),
});

export const sceneDoc = z.object({
  globe: z.object({ color: hex, metalness: z.number().min(0).max(1), roughness: z.number().min(0).max(1) }).partial().optional(),
  rings: z.array(z.object({ radius: z.number().min(1.1).max(4), tilt_deg: z.number().min(-90).max(90), speed: z.number().min(-2).max(2), color: hex })).max(8).optional(),
  rotation_speed: z.number().min(0).max(2).optional(),
  show_labels: z.boolean().optional(),
  node_scale: z.number().min(0.3).max(3).optional(),
});

export const workspaceDoc = z.object({
  name: z.string().min(1), description: z.string().optional(), icon: z.string().optional(),
  order: z.number().int().default(0),
  modules: z.array(key).default([]), dashboards: z.array(key).default([]),
  default_path: z.string().regex(/^\/[a-z0-9\-/:]*$/).default('/'),
  business_id: z.string().uuid().optional(), roles: z.array(key).default([]),
});

export const moduleDoc = z.object({
  name: z.string().min(1), description: z.string().optional(), icon: z.string().optional(),
  entities: z.array(key).default([]), forms: z.array(key).default([]), workflows: z.array(key).default([]), reports: z.array(key).default([]),
  active: z.boolean().default(true),
});

export const dashboardDoc = z.object({
  name: z.string().min(1),
  widgets: z.array(z.object({
    id: key, type: z.enum(['metric', 'table', 'chart', 'kanban', 'activity', 'list', 'status', 'network3d']),
    title: z.string().min(1), source: z.enum(['leads', 'tasks', 'records', 'payments', 'ai_tasks', 'audit', 'workflow_runs']),
    entity: key.optional(), group_by: z.string().optional(),
    x: z.number().int().min(0).max(11), y: z.number().int().min(0), w: z.number().int().min(1).max(12), h: z.number().int().min(1).max(8),
  })).max(40),
});

export const reportDoc = z.object({
  name: z.string().min(1), source: z.enum(['leads', 'tasks', 'records', 'payments', 'journal_lines']),
  entity: key.optional(), group_by: z.string().min(1), metric: z.enum(['count', 'sum']), sum_field: z.string().optional(),
});

// ───── Customization of built-in modules ─────
/** Built-in modules whose records accept custom fields (key of the layout document = module):
 *  leads (client file contact / Additional Information), accounts, service_info (client file → Agreement Info, incl. the
 *  Student Loan Calculator facts), debts (Debts and Loans tabs), budget (extra Monthly Budget Analysis lines: currency
 *  fields with an income/expense group, counted in the totals). */
export const LAYOUT_MODULES = ['leads', 'accounts', 'service_info', 'debts', 'budget'] as const;
export type LayoutModule = (typeof LAYOUT_MODULES)[number];
export const LAYOUT_FIELD_TYPES = ['text', 'long_text', 'number', 'currency', 'percentage', 'date', 'time', 'datetime', 'boolean',
  'dropdown', 'multi_select', 'email', 'phone', 'url', 'formula'] as const;
export const layoutField = z.object({
  key, label: z.string().min(1).max(80), type: z.enum(LAYOUT_FIELD_TYPES),
  required: z.boolean().default(false), help: z.string().max(200).optional(),
  options: z.array(z.string().min(1).max(80)).max(100).optional(),
  default: z.unknown().optional(),
  min: z.number().optional(), max: z.number().optional(), max_length: z.number().int().positive().max(10_000).optional(),
  formula: z.string().max(300).optional(),
  /** Budget lines only: whether the amount is monthly income or a monthly expense. */
  budget_group: z.enum(['income', 'expense']).optional(),
}).superRefine((f, ctx) => {
  if ((f.type === 'dropdown' || f.type === 'multi_select') && !f.options?.length) ctx.addIssue({ code: 'custom', message: `${f.key}: options required` });
  if (f.type === 'formula' && !f.formula) ctx.addIssue({ code: 'custom', message: `${f.key}: formula required` });
});
export const layoutDoc = z.object({
  sections: z.array(z.object({
    id: key, title: z.string().min(1).max(80), columns: z.union([z.literal(1), z.literal(2)]).default(2),
    fields: z.array(layoutField).max(100),
    /** show this section only on client files of these file types (e.g. the MCA application for 'mca_financing') */
    file_types: z.array(z.string().regex(/^[a-z_]{2,40}$/)).max(20).optional(),
  })).min(1).max(20),
  list_columns: z.array(key).max(8).default([]),
}).superRefine((d, ctx) => {
  const keys = d.sections.flatMap((s) => s.fields.map((f) => f.key));
  if (new Set(keys).size !== keys.length) ctx.addIssue({ code: 'custom', message: 'duplicate field keys' });
  const ids = d.sections.map((s) => s.id);
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: 'duplicate section ids' });
  for (const c of d.list_columns) if (!keys.includes(c)) ctx.addIssue({ code: 'custom', message: `list column '${c}' is not a field` });
});

const navPath = z.string().regex(/^\/[a-z0-9\-/:]*$/).max(120);
/** Sidebar tabs. Items are matched to built-in tabs by path; unknown paths add links (e.g. to /records/:entity). */
export const tabsDoc = z.object({
  items: z.array(z.object({
    path: navPath, label: z.string().min(1).max(40).optional(), hidden: z.boolean().optional(),
    group: z.string().min(1).max(30).optional(), order: z.number().int().min(0).max(999).optional(),
  })).max(80),
}).superRefine((d, ctx) => {
  const paths = d.items.map((i) => i.path);
  if (new Set(paths).size !== paths.length) ctx.addIssue({ code: 'custom', message: 'duplicate tab paths' });
  // The designer itself can never be hidden, so an administrator cannot lock themselves out of undoing a change.
  if (d.items.some((i) => i.path === '/designer' && i.hidden)) ctx.addIssue({ code: 'custom', message: 'the System Designer tab cannot be hidden' });
});

/** Enrollment base plans offered on the client file's Enrollment screen, plus the custodial accounts to choose from. */
export const plansDoc = z.object({
  plans: z.array(z.object({
    key, name: z.string().min(1).max(120), program: z.enum(['debt_settlement', 'student_loan', 'mca_debt_resolution']),
    // term_months 1 = paid in full (owner request 2026-12-06)
    term_months: z.number().int().min(1).max(84), fee_pct: z.number().min(0).max(35), description: z.string().max(300).optional(), active: z.boolean().default(true),
  })).max(50),
  custodial_accounts: z.array(z.string().min(1).max(80)).max(20).default([]),
}).superRefine((d, ctx) => {
  const keys = d.plans.map((p) => p.key);
  if (new Set(keys).size !== keys.length) ctx.addIssue({ code: 'custom', message: 'duplicate plan keys' });
});

/** A client-file table as the super admin set it up for everyone (owner request 2026-12-06: "fully customizable … edit and
 *  delete any field in the tab"): column names, order and hidden columns, the section titles, and dropdown choices
 *  (e.g. the Loans tab's Consolidation Type). Keys: 'loans', 'loan_consolidation', 'loan_programs'. */
const gridKey = z.string().regex(/^[a-z][a-z0-9_]{0,59}$/);
export const gridDoc = z.object({
  columns: z.array(z.object({ key: gridKey, label: z.string().trim().min(1).max(60).optional(), hidden: z.boolean().optional(), order: z.number().int().min(0).max(999).optional() })).max(100).default([]),
  titles: z.record(gridKey, z.string().trim().min(1).max(80)).default({}),
  options: z.record(gridKey, z.array(z.string().trim().min(1).max(80)).max(80)).default({}),
}).superRefine((d, ctx) => {
  const keys = d.columns.map((c) => c.key);
  if (new Set(keys).size !== keys.length) ctx.addIssue({ code: 'custom', message: 'duplicate columns' });
});

export const DOC_SCHEMAS = {
  entity: entityDoc, form: formDoc, workflow: workflowDoc, branding: brandingDoc, navigation: navigationDoc,
  scene: sceneDoc, workspace: workspaceDoc, module: moduleDoc, dashboard: dashboardDoc, report: reportDoc,
  layout: layoutDoc, tabs: tabsDoc, plans: plansDoc, grid: gridDoc,
} as const;
export type ConfigKind = keyof typeof DOC_SCHEMAS;
export const CONFIG_KINDS = Object.keys(DOC_SCHEMAS) as ConfigKind[];
export const SCOPE_ORDER = ['platform', 'tenant', 'business', 'department', 'team', 'role', 'user'] as const;
export type ScopeLevel = (typeof SCOPE_ORDER)[number];
