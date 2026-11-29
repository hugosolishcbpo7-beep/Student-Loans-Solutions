/// <reference path="../pb_data/types.d.ts" />
migrate((app) => {
  const users = app.findCollectionByNameOrId('users');
  if (!users.fields.getByName('role')) users.fields.add(new SelectField({ name: 'role', maxSelect: 1, values: ['admin', 'member'] }));
  users.createRule = null;
  users.updateRule = "(id = @request.auth.id && @request.body.role:changed = false) || @request.auth.role = 'admin'";
  users.deleteRule = null;
  app.save(users);
  let leads;
  try { leads = app.findCollectionByNameOrId('leads'); } catch (_) {
    leads = new Collection({
      name: 'leads', type: 'base',
      listRule: "@request.auth.role = 'admin'", viewRule: "@request.auth.role = 'admin'",
      createRule: "@request.auth.role = 'admin' || (consent = true && status = 'New' && notes = '' && follow_up = '')",
      updateRule: "@request.auth.role = 'admin'", deleteRule: "@request.auth.role = 'admin'",
      fields: [
        { name: 'name', type: 'text', required: true, max: 120 },
        { name: 'email', type: 'email', required: true },
        { name: 'phone', type: 'text', max: 40 },
        { name: 'loan_type', type: 'select', maxSelect: 1, values: ['Federal', 'Private', 'Both', 'Not sure'] },
        { name: 'balance', type: 'select', maxSelect: 1, values: ['Under $10,000', '$10,000–$25,000', '$25,000–$50,000', '$50,000–$100,000', 'Over $100,000', 'Not sure'] },
        { name: 'employment', type: 'select', maxSelect: 1, values: ['Government or nonprofit', 'Education', 'Healthcare', 'Private sector', 'Other'] },
        { name: 'message', type: 'text', max: 3000 },
        { name: 'consent', type: 'bool' },
        { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['New', 'Contacted', 'In review', 'Qualified', 'Closed'] },
        { name: 'notes', type: 'text', max: 10000 },
        { name: 'follow_up', type: 'date' },
        { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
        { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true }
      ], indexes: ['CREATE INDEX idx_leads_status ON leads (status)', 'CREATE INDEX idx_leads_created ON leads (created)']
    });
    app.save(leads);
  }
}, (app) => {
  app.delete(app.findCollectionByNameOrId('leads'));
});
