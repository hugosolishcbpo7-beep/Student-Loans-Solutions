/// <reference path="../pb_data/types.d.ts" />
migrate((app) => {
  const users = app.findCollectionByNameOrId('users');
  const leads = app.findCollectionByNameOrId('leads');
  let agreements;
  try { agreements = app.findCollectionByNameOrId('agreements'); } catch (_) {
    agreements = new Collection({
      name: 'agreements', type: 'base',
      // Admin-only: the borrower signs through the token-gated /sign route,
      // which uses the superuser server client. No direct REST access for anyone else.
      listRule: "@request.auth.role = 'admin'",
      viewRule: "@request.auth.role = 'admin'",
      createRule: "@request.auth.role = 'admin'",
      updateRule: "@request.auth.role = 'admin'",
      deleteRule: "@request.auth.role = 'admin'",
      fields: [
        { name: 'title', type: 'text', required: true, max: 200 },
        { name: 'body', type: 'text', required: true, max: 50000 },
        { name: 'lead', type: 'relation', required: true, maxSelect: 1, collectionId: leads.id, cascadeDelete: true },
        { name: 'status', type: 'select', required: true, maxSelect: 1, values: ['draft', 'sent', 'signed', 'declined', 'voided'] },
        { name: 'token', type: 'text', required: true, max: 64 },
        { name: 'created_by', type: 'relation', maxSelect: 1, collectionId: users.id },
        { name: 'sent_at', type: 'date' },
        { name: 'viewed_at', type: 'date' },
        { name: 'signed_at', type: 'date' },
        { name: 'signer_name', type: 'text', max: 120 },
        { name: 'signer_consent', type: 'bool' },
        { name: 'signer_ip', type: 'text', max: 64 },
        { name: 'signer_user_agent', type: 'text', max: 500 },
        { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
        { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true }
      ],
      indexes: [
        'CREATE UNIQUE INDEX idx_agreements_token ON agreements (token)',
        'CREATE INDEX idx_agreements_lead ON agreements (lead)'
      ]
    });
    app.save(agreements);
  }
}, (app) => {
  try { app.delete(app.findCollectionByNameOrId('agreements')); } catch (_) {}
});
