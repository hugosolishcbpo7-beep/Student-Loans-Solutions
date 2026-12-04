/**
 * DEFAULT ACCESS POLICY — not agent definitions.
 * The AI Swarm agents themselves live in the existing Sun Studio installation (Helios). When an agent is
 * discovered from Helios whose key matches one of these roles, Aetherion proposes this default set of
 * Aetherion business tools it may call. Administrators can change any grant. Unknown agents get no tools.
 */
export const GRANT_TEMPLATES: Record<string, string[]> = {
  business_ops: ['crm.lead_summary', 'tasks.create', 'workforce.open_tasks'],
  crm: ['crm.lead_summary', 'crm.find_leads', 'tasks.create'],
  marketing: ['crm.lead_summary', 'marketing.attribution'],
  sales: ['crm.find_leads', 'crm.lead_summary', 'tasks.create'],
  finance: ['finance.ledger_balances', 'finance.refund_request'],
  workforce: ['workforce.open_tasks', 'tasks.create'],
  bpo_ops: ['workforce.open_tasks', 'crm.lead_summary'],
  data_analysis: ['crm.lead_summary', 'finance.ledger_balances', 'marketing.attribution'],
  security: ['security.recent_events'],
  qa: ['workforce.open_tasks', 'crm.lead_summary'],
  document_analysis: ['docs.list'],
  knowledge: [],
  system_admin: ['security.recent_events', 'docs.list'],
};
