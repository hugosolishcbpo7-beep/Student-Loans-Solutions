/// <reference path="../pb_data/types.d.ts" />

migrate(
  (app) => {
    const users = app.findCollectionByNameOrId('users');
    const email = 'hugoobednajerasolis81@gmail.com';

    // Already seeded (e.g. re-applied on a fresh DB) — leave it as-is.
    try {
      app.findAuthRecordByEmail('users', email);
      return;
    } catch (_) {
      // not found, continue to create
    }

    const admin = new Record(users);
    // Stable id derived from the email so the record is identical in preview
    // and published (see SEED_DATA.md).
    admin.set('id', $security.sha256('users:' + email).substring(0, 15));
    admin.setEmail(email);
    admin.setPassword($security.randomString(32));
    admin.set('name', 'Hugo Obed Najera Solis');
    admin.set('role', 'admin');
    admin.set('verified', true);
    app.save(admin);
  },
  (app) => {
    try {
      const admin = app.findAuthRecordByEmail('users', 'hugoobednajerasolis81@gmail.com');
      app.delete(admin);
    } catch (_) {
      // already gone
    }
  },
);
