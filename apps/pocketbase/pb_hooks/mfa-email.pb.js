/// <reference path="../pb_data/types.d.ts" />

// Transactional MFA email delivery. This route is available only to the
// server-side PocketBase superuser client; the browser never receives PB auth.
routerAdd("POST", "/api/aetherion/mfa/email", (e) => {
  const data = new DynamicModel({ to: "", pin: "" });
  e.bindBody(data);

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.to) || !/^\d{6}$/.test(data.pin)) {
    throw new BadRequestError("Invalid MFA delivery request");
  }

  const settings = e.app.settings();
  const message = new MailerMessage({
    from: {
      address: settings.meta.senderAddress,
      name: settings.meta.senderName || "Aetherion BOSS",
    },
    to: [{ address: data.to }],
    subject: "Your Aetherion BOSS verification code",
    text: "Your Aetherion BOSS verification code is " + data.pin + ". It expires in 3 minutes. If you did not request this code, ignore this message.",
    html: "<p>Your Aetherion BOSS verification code is:</p><p style='font-size:28px;font-weight:700;letter-spacing:8px'>" + data.pin + "</p><p>This code expires in 3 minutes. If you did not request it, ignore this message.</p>",
  });

  e.app.newMailClient().send(message);
  return e.json(200, { ok: true });
}, $apis.requireSuperuserAuth());
