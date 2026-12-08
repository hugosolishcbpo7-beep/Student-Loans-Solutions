-- Notification bell (owner request 2026-12-07): each user's opened / "mark all as read" alerts, so the bell counts only
-- unread ones on every device. Users may be platform-level accounts, so (like user_signatures) the table is reached only
-- through the account routes, for the caller's own rows.
CREATE TABLE notification_reads (
  user_id uuid NOT NULL REFERENCES users(id),
  key text NOT NULL CHECK (length(key) <= 300),
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);
ALTER TABLE notification_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_reads FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_only ON notification_reads USING (app_platform()) WITH CHECK (app_platform());
