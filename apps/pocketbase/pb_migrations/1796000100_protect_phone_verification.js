/// <reference path="../pb_data/types.d.ts" />

// Additive guard: phone ownership can only be asserted by the server-side
// verification flow. Ordinary PocketBase user updates cannot change either field.
migrate((app) => {
  const users = app.findCollectionByNameOrId("users");
  users.updateRule = "((id = @request.auth.id && @request.body.role:changed = false && @request.body.phone:changed = false && @request.body.phone_verified:changed = false) || (@request.auth.role = 'admin' && @request.body.phone:changed = false && @request.body.phone_verified:changed = false))";
  app.save(users);

  const challenges = app.findCollectionByNameOrId("auth_challenges");
  if (!challenges.fields.getByName("purpose")) challenges.fields.add(new SelectField({ name: "purpose", maxSelect: 1, values: ["sign_in", "phone"] }));
  if (!challenges.fields.getByName("target_phone")) challenges.fields.add(new TextField({ name: "target_phone", max: 40 }));
  app.save(challenges);
}, (app) => {
  const users = app.findCollectionByNameOrId("users");
  users.updateRule = "(id = @request.auth.id && @request.body.role:changed = false) || @request.auth.role = 'admin'";
  app.save(users);
  // Keep the additive challenge fields during rollback; historical verification
  // records remain readable by the server and no user data is discarded.
});
