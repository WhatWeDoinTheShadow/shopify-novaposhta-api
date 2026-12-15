import axios from "axios";

// =======================
// Лист покупцю «Замовлення оплачене» — після успішної оплати plata by mono
//
// Shopify не шле листа, коли замовлення позначається Paid через API,
// тому лист шле сервер через Resend (HTTPS API — SMTP-порти на безкоштовному Render закриті).
//
// ENV: RESEND_API_KEY, MAIL_FROM (необов'язково, "Тобі можна <hello@tobimozhna.com>"),
//      MAIL_REPLY_TO (необов'язково, tobimozhna.com@gmail.com), INSTAGRAM_URL (необов'язково)
// =======================

const env = () => ({
  SHOPIFY_STORE: process.env.SHOPIFY_STORE,
  SHOPIFY_ADMIN_TOKEN: process.env.SHOPIFY_ADMIN_API_KEY,
  RESEND_API_KEY: process.env.RESEND_API_KEY,
  MAIL_FROM: process.env.MAIL_FROM || "Тобі можна <hello@tobimozhna.com>",
  MAIL_REPLY_TO: process.env.MAIL_REPLY_TO || "tobimozhna.com@gmail.com",
  INSTAGRAM_URL: process.env.INSTAGRAM_URL || "https://www.instagram.com/tobimozhna_jewelry/",
  SHOP_URL: process.env.SHOP_PUBLIC_URL || "https://tobimozhna.com",
});

async function sendViaResend({ to, subject, text, html, idempotencyKey }) {
  const { RESEND_API_KEY, MAIL_FROM, MAIL_REPLY_TO } = env();
  const r = await axios.post(
    "https://api.resend.com/emails",
    { from: MAIL_FROM, to: [to], reply_to: MAIL_REPLY_TO, subject, text, html },
    {
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        "Content-Type": "application/json",
        // захист від дубля, якщо Monobank повторить вебхук
        "Idempotency-Key": idempotencyKey,
      },
      timeout: 15000,
    }
  );
  return r.data; // { id }
}

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

async function getOrder(orderId) {
  const { SHOPIFY_STORE, SHOPIFY_ADMIN_TOKEN } = env();
  const r = await axios.get(`https://${SHOPIFY_STORE}/admin/api/2024-10/orders/${orderId}.json`, {
    params: { fields: "id,name,email,customer,shipping_address,billing_address,order_status_url,tags" },
    headers: { "X-Shopify-Access-Token": SHOPIFY_ADMIN_TOKEN },
    timeout: 15000,
  });
  return r.data?.order || null;
}

async function addTag(orderId, currentTags, tag) {
  const { SHOPIFY_STORE, SHOPIFY_ADMIN_TOKEN } = env();
  const tags = String(currentTags || "").split(",").map((t) => t.trim()).filter(Boolean);
  if (tags.includes(tag)) return;
  tags.push(tag);
  await axios.put(
    `https://${SHOPIFY_STORE}/admin/api/2024-10/orders/${orderId}.json`,
    { order: { id: orderId, tags: tags.join(", ") } },
    { headers: { "X-Shopify-Access-Token": SHOPIFY_ADMIN_TOKEN, "Content-Type": "application/json" }, timeout: 15000 }
  );
}

function buildEmail({ firstName, orderName, statusUrl }) {
  const { INSTAGRAM_URL, SHOP_URL } = env();
  const hello = firstName ? `Дякуємо, ${firstName}, ваше замовлення оплачене!` : "Дякуємо, ваше замовлення оплачене!";
  const subject = `Замовлення ${orderName} оплачене — Тобі можна`;

  const text = [
    hello,
    "",
    `Замовлення ${orderName}. Відправимо протягом 1–2 днів.`,
    "За потреби зв'яжемося з вами, щоб уточнити деталі доставки.",
    `Або напишіть нам у Direct в Instagram: @tobimozhna_jewelry — ${INSTAGRAM_URL}`,
    "",
    statusUrl ? `Переглянути замовлення: ${statusUrl}` : "",
    "",
    "Тобі можна",
    SHOP_URL,
  ].join("\n");

  const html = `<!doctype html><html lang="uk"><body style="margin:0;padding:0;background:#FAF8F5">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FAF8F5;padding:24px 0">
<tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;font-family:'Commissioner','Helvetica Neue',Helvetica,Arial,sans-serif;color:#1A1A1A;border:1px solid #E8E2D6">
<tr><td style="padding:32px 32px 8px;font-family:'Cormorant Garamond',Georgia,'Times New Roman',serif;font-size:28px"><a href="${esc(SHOP_URL)}" style="color:#1A1A1A;text-decoration:none">tobi mozhna</a></td></tr>
<tr><td style="padding:16px 32px 0;font-family:'Cormorant Garamond',Georgia,'Times New Roman',serif;font-size:30px;font-weight:400;line-height:1.2;color:#1A1A1A">${esc(hello)}</td></tr>
<tr><td style="padding:16px 32px 0;font-size:15px;line-height:1.6;color:#4A4A4A">
Замовлення <b>${esc(orderName)}</b>. Відправимо протягом 1–2 днів.<br>
За потреби зв'яжемося з вами, щоб уточнити деталі доставки.
</td></tr>
<tr><td style="padding:16px 32px 0;font-size:15px;line-height:1.6;color:#4A4A4A">
Або напишіть нам у Direct в Instagram:
<a href="${esc(INSTAGRAM_URL)}" style="color:#1A1A1A;font-weight:600;text-decoration:none">@tobimozhna_jewelry</a>
</td></tr>
${statusUrl ? `<tr><td style="padding:24px 32px 0"><a href="${esc(statusUrl)}" style="display:inline-block;background:#1A1A1A;color:#FFFFFF;text-decoration:none;padding:20px 44px;font-size:13px;font-weight:400;letter-spacing:.2em;text-transform:uppercase;border:1px solid #1A1A1A">Переглянути замовлення</a></td></tr>` : ""}
<tr><td style="padding:32px;font-size:12px;color:#888888;border-top:1px solid #E8E2D6">Тобі можна · <a href="${esc(SHOP_URL)}" style="color:#888">tobimozhna.com</a></td></tr>
</table></td></tr></table></body></html>`;

  return { subject, text, html };
}

// Надсилає лист один раз на замовлення (тег paid_email_sent). Помилки не кидає — лише логує й ставить тег.
export async function sendPaidEmail(orderId) {
  try {
    if (!env().RESEND_API_KEY) {
      console.warn("✉️ RESEND_API_KEY не задано — лист про оплату не надіслано");
      return { skipped: "not_configured" };
    }
    const order = await getOrder(orderId);
    if (!order?.email) {
      console.warn(`✉️ ${order?.name || orderId}: у замовленні немає email — лист не надіслано`);
      return { skipped: "no_email" };
    }
    if (String(order.tags || "").includes("paid_email_sent")) return { skipped: "already_sent" };

    const firstName =
      order.customer?.first_name || order.shipping_address?.first_name || order.billing_address?.first_name || "";
    const { subject, text, html } = buildEmail({
      firstName: String(firstName).trim(),
      orderName: order.name,
      statusUrl: order.order_status_url,
    });

    await sendViaResend({ to: order.email, subject, text, html, idempotencyKey: `paid-email-${order.id}` });
    await addTag(order.id, order.tags, "paid_email_sent");
    console.log(`✉️ ${order.name}: лист «оплачене» надіслано на ${order.email}`);
    return { ok: true };
  } catch (e) {
    console.error(`🚨 Лист про оплату для ${orderId} не надіслано:`, e?.response?.data || e?.message || e);
    try {
      const o = await getOrder(orderId);
      if (o) await addTag(o.id, o.tags, "paid_email_failed");
    } catch {}
    return { ok: false, error: e?.message };
  }
}
