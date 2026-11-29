/// <reference path="../pb_data/types.d.ts" />

// Additive server-managed authentication foundation. Browser clients never
// receive access to these collections. Rollback intentionally retains active
// session/challenge/audit material; expire or revoke records through the app.
migrate((app) => {
  const serverOnly = {
    listRule: null, viewRule: null, createRule: null, updateRule: null, deleteRule: null,
  };

  const users = app.findCollectionByNameOrId("users");
  if (!users.fields.getByName("phone")) users.fields.add(new TextField({ name: "phone", max: 40 }));
  if (!users.fields.getByName("phone_verified")) users.fields.add(new BoolField({ name: "phone_verified" }));
  app.save(users);

  const definitions = [
    {
      name: "app_sessions",
      fields: [
        { name: "session_hash", type: "text", required: true, max: 64 },
        { name: "user", type: "relation", required: true, maxSelect: 1, collectionId: users.id, cascadeDelete: false },
        { name: "csrf_hash", type: "text", required: true, max: 64 },
        { name: "expires_at", type: "date", required: true },
        { name: "last_seen_at", type: "date", required: true },
        { name: "revoked_at", type: "date" },
        { name: "ip_hash", type: "text", max: 64 },
        { name: "user_agent_hash", type: "text", max: 64 },
      ],
      indexes: [
        "CREATE UNIQUE INDEX idx_app_sessions_hash ON app_sessions (session_hash)",
        "CREATE INDEX idx_app_sessions_user_expiry ON app_sessions (user, expires_at)",
      ],
    },
    {
      name: "auth_challenges",
      fields: [
        { name: "challenge_hash", type: "text", required: true, max: 64 },
        { name: "user", type: "relation", required: true, maxSelect: 1, collectionId: users.id, cascadeDelete: false },
        { name: "pin_hash", type: "text", required: true, max: 64 },
        { name: "channel", type: "select", required: true, maxSelect: 1, values: ["email", "sms"] },
        { name: "purpose", type: "select", maxSelect: 1, values: ["sign_in", "phone"] },
        { name: "target_phone", type: "text", max: 40 },
        { name: "expires_at", type: "date", required: true },
        { name: "attempts", type: "number", min: 0, max: 5 },
        { name: "pin_verified_at", type: "date" },
        { name: "consumed_at", type: "date" },
      ],
      indexes: [
        "CREATE UNIQUE INDEX idx_auth_challenges_hash ON auth_challenges (challenge_hash)",
        "CREATE INDEX idx_auth_challenges_user_expiry ON auth_challenges (user, expires_at)",
      ],
    },
    {
      name: "user_mfa",
      fields: [
        { name: "user", type: "relation", required: true, maxSelect: 1, collectionId: users.id, cascadeDelete: false },
        { name: "totp_secret_ciphertext", type: "text", max: 512 },
        { name: "totp_secret_iv", type: "text", max: 64 },
        { name: "totp_secret_tag", type: "text", max: 64 },
        { name: "totp_enabled", type: "bool" },
        { name: "recovery_hashes", type: "json" },
      ],
      indexes: ["CREATE UNIQUE INDEX idx_user_mfa_user ON user_mfa (user)"],
    },
  ];

  for (const definition of definitions) {
    try {
      app.findCollectionByNameOrId(definition.name);
    } catch (_) {
      app.save(new Collection({
        name: definition.name,
        type: "base",
        ...serverOnly,
        fields: [
          ...definition.fields,
          { name: "created", type: "autodate", onCreate: true, onUpdate: false },
          { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
        ],
        indexes: definition.indexes,
      }));
    }
  }
}, (app) => {
  // Non-destructive rollback: retain sessions, challenges and MFA recovery
  // evidence. Revoke sessions and expire challenges before any operator removes
  // these collections in a separately approved maintenance operation.
});
