/// <reference path="../pb_data/types.d.ts" />
// Forwards each new lead (from the public inquiry form) to Reach so the owner's
// email-marketing account picks up the sign-up. A failed Reach call is logged
// but never blocks the local save — the lead is always kept in PocketBase.
onRecordAfterCreateSuccess((e) => {
  const email = e.record.get("email");
  // Reach requires an email — skip the sync when the submission has none.
  if (!email) {
    e.next();
    return;
  }
  try {
    $http.send({
      url: $os.getenv("REACH_API_URL") + "/api/public/v1/contacts",
      method: "POST",
      headers: {
        Authorization: "Bearer " + $os.getenv("REACH_API_TOKEN"),
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        groupName: "Hostinger AI Builder inquiry form",
        contacts: [
          {
            email: email,
            name: e.record.get("name"),
            surname: "",
            phone: e.record.get("phone"),
          },
        ],
      }),
    });
  } catch (err) {
    $app.logger().error("Reach contact sync failed", "err", String(err));
  }
  e.next();
}, "leads");
