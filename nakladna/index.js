import express from "express";
import axios from "axios";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { toXlsx, toCsv, toPdf, fileName, calc } from "./docs.js";

// =======================
// Накладні для магазинів-партнерів (передача товару на комісію)
//
//   GET  /nakladna                       -> сторінка модуля
//   *    /nakladna/api/...               -> API (пароль або session token Shopify Admin)
//
// Створення накладної списує товар зі складу Shopify (available). Накладні й реквізити
// зберігаються в метаполях магазину: диск Render стирається, а репозиторій публічний,
// тому персональні дані ФОП у код не кладемо.
// =======================

const DIR = path.dirname(fileURLToPath(import.meta.url));
const NS = "nakladna";
const MAX_LINES = 150;
const NEED_SCOPES = ["read_products", "read_inventory", "write_inventory", "read_locations"];

const env = () => ({
  STORE: process.env.SHOPIFY_STORE,
  TOKEN: process.env.SHOPIFY_ADMIN_API_KEY,
  API: process.env.NAKLADNA_API_VERSION || "2026-07",
  PASSWORD: process.env.NAKLADNA_PASSWORD || "",
  CLIENT_ID: process.env.SHOPIFY_APP_CLIENT_ID || "",
  CLIENT_SECRET: process.env.SHOPIFY_APP_CLIENT_SECRET || "",
});

class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// ========================== SHOPIFY ==========================
async function gql(query, variables = {}) {
  const { STORE, TOKEN, API } = env();
  if (!STORE || !TOKEN) throw new UserError("На сервері не задано SHOPIFY_STORE або SHOPIFY_ADMIN_API_KEY", 500);
  const url = process.env.NAKLADNA_GQL_URL || `https://${STORE}/admin/api/${API}/graphql.json`;
  for (let attempt = 1; ; attempt++) {
    const { data } = await axios.post(url, { query, variables }, {
      headers: { "X-Shopify-Access-Token": TOKEN, "Content-Type": "application/json" },
      timeout: 20000,
    });
    if (!data.errors) return data.data;
    const errors = Array.isArray(data.errors) ? data.errors : [{ message: String(data.errors) }];
    const code = errors[0]?.extensions?.code;
    if (code === "THROTTLED" && attempt < 5) { // запит відхилено до виконання — повтор безпечний
      await new Promise((r) => setTimeout(r, 1000 * attempt));
      continue;
    }
    if (code === "ACCESS_DENIED") {
      throw new UserError(`Додатку Shopify бракує дозволу: ${errors[0].message}`, 403);
    }
    throw new Error(`Shopify GraphQL: ${errors.map((e) => e.message).join("; ")}`);
  }
}

let shopId;
const getShopId = async () => (shopId ??= (await gql(`{ shop { id } }`)).shop.id);

async function saveMeta(key, value) {
  const r = await gql(
    `mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { message } } }`,
    { m: [{ ownerId: await getShopId(), namespace: NS, key, type: "json", value: JSON.stringify(value) }] }
  );
  const e = r.metafieldsSet.userErrors;
  if (e.length) throw new Error(`metafieldsSet: ${e.map((x) => x.message).join("; ")}`);
}
async function loadMeta(key) {
  const r = await gql(`query($k: String!) { shop { metafield(namespace: "${NS}", key: $k) { value } } }`, { k: key });
  return r.shop.metafield ? JSON.parse(r.shop.metafield.value) : null;
}
async function deleteMeta(key) {
  const r = await gql(
    `mutation($m: [MetafieldIdentifierInput!]!) { metafieldsDelete(metafields: $m) { userErrors { message } } }`,
    { m: [{ ownerId: await getShopId(), namespace: NS, key }] }
  );
  const e = r.metafieldsDelete.userErrors;
  if (e.length) throw new Error(`metafieldsDelete: ${e.map((x) => x.message).join("; ")}`);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const actKey = (id) => {
  if (!UUID.test(String(id))) throw new UserError("Некоректний номер накладної");
  return `act_${id.replace(/-/g, "")}`;
};
async function loadAct(id) {
  const act = await loadMeta(actKey(id));
  if (!act) throw new UserError("Накладну не знайдено", 404);
  return act;
}

const STOCK = `id title sku price
  product { title status featuredMedia { preview { image { url } } } }
  inventoryItem { id tracked inventoryLevel(locationId: $loc) { quantities(names: ["available"]) { quantity } } }`;

function mapVariant(v) {
  const level = v.inventoryItem.inventoryLevel;
  const name = v.product.title.replace(/\s*\|\s*тобі можна\s*$/i, ""); // SEO-хвіст назви в накладній зайвий
  return {
    id: v.id,
    inventoryItemId: v.inventoryItem.id,
    title: v.title === "Default Title" ? name : `${name}, ${v.title}`,
    option: v.title === "Default Title" ? "" : v.title,
    sku: v.sku || "",
    price: Number(v.price),
    status: v.product.status,
    image: v.product.featuredMedia?.preview?.image?.url || null,
    tracked: v.inventoryItem.tracked,
    available: level ? level.quantities[0]?.quantity ?? 0 : null, // null = на цьому складі товару немає
  };
}

async function readVariants(ids, loc) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 50) {
    const r = await gql(`query($ids: [ID!]!, $loc: ID!) { nodes(ids: $ids) { ... on ProductVariant { ${STOCK} } } }`, { ids: ids.slice(i, i + 50), loc });
    for (const n of r.nodes) if (n?.id) out.set(n.id, mapVariant(n));
  }
  return out;
}

// sign: -1 списати, +1 повернути. from — залишки, прочитані перед записом.
async function adjust(act, sign, key) {
  const changes = act.items.filter((i) => i.tracked).map((i) => ({
    inventoryItemId: i.inventoryItemId,
    locationId: act.location.id,
    delta: sign * i.qty,
    changeFromQuantity: sign < 0 ? i.before : i.beforeReturn,
  }));
  if (!changes.length) return [];
  const r = await gql(
    `mutation($input: InventoryAdjustQuantitiesInput!, $key: String!) {
      inventoryAdjustQuantities(input: $input) @idempotent(key: $key) {
        inventoryAdjustmentGroup { id }
        userErrors { code message }
      }
    }`,
    { key, input: { name: "available", reason: "correction", referenceDocumentUri: `gid://tobimozhna/Nakladna/${act.id}`, changes } }
  );
  return r.inventoryAdjustQuantities.userErrors;
}
const stockError = (errors) =>
  new UserError(
    errors.some((e) => /STALE/.test(e.code || ""))
      ? "Залишки щойно змінилися (наприклад, хтось оформив замовлення). Нічого не списано. Оновіть товари й спробуйте ще раз."
      : `Shopify не змінив залишки: ${errors.map((e) => e.message).join("; ")}`,
    409
  );

// один акт — одна операція за раз (подвійний клік, дві вкладки)
const locks = new Map();
async function locked(id, fn) {
  while (locks.has(id)) await locks.get(id).catch(() => {});
  const p = fn();
  locks.set(id, p);
  try { return await p; } finally { locks.delete(id); }
}

// ========================== AUTH ==========================
const hmac = (secret, data) => crypto.createHmac("sha256", secret).update(data).digest();
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);
const secret = () => hmac(env().TOKEN || "", `nakladna:${env().PASSWORD}`); // зміна пароля скасовує всі входи

const COOKIE = "nakladna";
const REMEMBER_DAYS = 90;
function issue(ms) {
  const exp = String(Date.now() + ms);
  return `p.${exp}.${hmac(secret(), exp).toString("base64url")}`;
}
function validPasswordToken(t) {
  const [p, exp, sig] = t.split(".");
  return p === "p" && Boolean(env().PASSWORD) && Number(exp) > Date.now() && same(Buffer.from(sig || "", "base64url"), hmac(secret(), exp));
}
// session token (JWT HS256), який App Bridge видає сторінці всередині Shopify Admin
function validShopifyToken(t) {
  const { CLIENT_ID, CLIENT_SECRET, STORE } = env();
  if (!CLIENT_ID || !CLIENT_SECRET) return false;
  try {
    const [h, p, s] = t.split(".");
    if (JSON.parse(Buffer.from(h, "base64url")).alg !== "HS256") return false;
    if (!same(Buffer.from(s, "base64url"), hmac(CLIENT_SECRET, `${h}.${p}`))) return false;
    const c = JSON.parse(Buffer.from(p, "base64url"));
    const now = Date.now() / 1000;
    return c.aud === CLIENT_ID && c.exp > now - 5 && c.nbf < now + 5 && new URL(c.dest).hostname === STORE;
  } catch { return false; }
}
// вхід тримаємо в HttpOnly-cookie: localStorage Safari чистить через 7 днів, а cookie від сервера живе весь термін
const setCookie = (res, value, maxAge) =>
  res.setHeader("Set-Cookie", `${COOKIE}=${value}; Path=/nakladna; HttpOnly; Secure; SameSite=Strict${maxAge === undefined ? "" : `; Max-Age=${maxAge}`}`);
const readCookie = (req) => String(req.headers.cookie || "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) || "";
function auth(req, res, next) {
  const bearer = String(req.headers.authorization || "").replace(/^Bearer /, "");
  if (bearer ? validShopifyToken(bearer) : validPasswordToken(readCookie(req))) return next();
  res.status(401).json({ error: "Увійдіть ще раз" });
}

// ========================== ВАЛІДАЦІЯ ==========================
const str = (v, max, label, required = true) => {
  const s = String(v ?? "").replace(/\r\n/g, "\n").trim();
  if (required && !s) throw new UserError(`Заповніть поле «${label}»`);
  if (s.length > max) throw new UserError(`Поле «${label}» задовге`);
  return s;
};
function cleanSettings(b) {
  if (!Array.isArray(b?.stores) || !b.stores.length) throw new UserError("Додайте хоча б один магазин");
  if (b.stores.length > 40) throw new UserError("Забагато магазинів");
  return {
    city: str(b.city, 100, "Місто"),
    consignor: { intro: str(b.consignor?.intro, 1500, "Комітент — вступ"), details: str(b.consignor?.details, 1500, "Комітент — реквізити") },
    stores: b.stores.map((s) => {
      // магазин можна зберегти й без реквізитів, але накладну на нього не створити (див. isReady)
      const empty = String(s.discount ?? "").trim() === "";
      const discount = Number(s.discount);
      if (!empty && !(discount >= 0 && discount < 100)) throw new UserError("Знижка має бути від 0 до 99%");
      return {
        id: UUID.test(s.id) ? s.id : crypto.randomUUID(),
        name: str(s.name, 100, "Назва магазину"),
        discount: empty ? null : Math.round(discount * 100) / 100,
        intro: str(s.intro, 1500, "Комісіонер — вступ", false),
        details: str(s.details, 1500, "Комісіонер — реквізити", false),
      };
    }),
  };
}

const isReady = (s) => Boolean(s.intro && s.details && s.discount !== null);

// ========================== ROUTES ==========================
const router = express.Router();
const page = fs.readFileSync(path.join(DIR, "page.html"), "utf8");

router.get("/nakladna", (req, res) => {
  const { CLIENT_ID, STORE } = env();
  const bridge = CLIENT_ID
    ? `<meta name="shopify-api-key" content="${CLIENT_ID.replace(/[^\w-]/g, "")}"><script src="https://cdn.shopify.com/shopifycloud/app-bridge.js"></script>`
    : "";
  res.setHeader("Content-Security-Policy", `frame-ancestors ${CLIENT_ID ? `https://${STORE} https://admin.shopify.com` : "'none'"}`);
  res.setHeader("X-Robots-Tag", "noindex");
  res.setHeader("Cache-Control", "no-store");
  // App Bridge має працювати лише всередині адмінки: поза нею він перенаправляє сторінку
  res.type("html").send(page.replace("<!--BRIDGE-->", () => (req.query.host || req.query.embedded ? bridge : "")));
});

// веб-додаток на головному екрані телефона
router.get("/nakladna/app.webmanifest", (req, res) => {
  res.type("application/manifest+json").send(JSON.stringify({
    id: "/nakladna", name: "Накладні · Тобі можна", short_name: "Накладні", lang: "uk",
    start_url: "/nakladna", scope: "/nakladna", display: "standalone",
    background_color: "#faf8f5", theme_color: "#faf8f5",
    icons: [192, 512].map((n) => ({ src: `/nakladna/icons/tm-${n}.png`, sizes: `${n}x${n}`, type: "image/png", purpose: "any maskable" })),
  }));
});
router.use("/nakladna/icons", express.static(path.join(DIR, "icons"), { maxAge: "7d" }));

router.get("/nakladna/match.js", (req, res) => {
  res.setHeader("Cache-Control", "no-cache");
  res.type("js").sendFile(path.join(DIR, "match.js"));
});

const api = express.Router();
router.use("/nakladna/api", api);
const wrap = (fn) => async (req, res) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    const out = await fn(req, res);
    if (!res.headersSent) res.json(out ?? { ok: true });
  } catch (e) {
    if (e instanceof UserError) return res.status(e.status).json({ error: e.message });
    console.error("🚨 nakladna:", e?.response?.status || "", e?.response?.data || e?.message || e);
    res.status(502).json({ error: "Shopify не відповів як слід. Спробуйте ще раз.", detail: String(e?.message || e).slice(0, 300) });
  }
};

let fails = []; // обмеження підбору: 10 невдалих спроб на 10 хв
api.post("/login", wrap((req, res) => {
  const { PASSWORD } = env();
  if (!PASSWORD) throw new UserError("На сервері не задано NAKLADNA_PASSWORD", 503);
  fails = fails.filter((t) => t > Date.now() - 6e5);
  if (fails.length >= 10) throw new UserError("Забагато спроб. Зачекайте 10 хвилин.", 429);
  const h = (s) => crypto.createHash("sha256").update(String(s)).digest();
  if (!same(h(req.body?.password ?? ""), h(PASSWORD))) { fails.push(Date.now()); throw new UserError("Невірний пароль", 401); }
  // без «запам'ятати» — до закриття браузера, але не довше 12 годин
  if (req.body?.remember) setCookie(res, issue(REMEMBER_DAYS * 864e5), REMEMBER_DAYS * 86400);
  else setCookie(res, issue(12 * 36e5));
}));
api.post("/logout", wrap((req, res) => { setCookie(res, "", 0); }));

api.use(auth);

api.get("/init", wrap(async () => {
  const s = await gql(`{ currentAppInstallation { accessScopes { handle } } }`);
  const have = new Set(s.currentAppInstallation.accessScopes.map((x) => x.handle));
  const missing = NEED_SCOPES.filter((x) => !have.has(x) && !(x.startsWith("read_") && have.has(x.replace("read_", "write_"))));
  if (missing.length) return { missing };
  const [l, settings] = await Promise.all([gql(`{ locations(first: 50) { nodes { id name } } }`), loadMeta("settings")]);
  return { missing, locations: l.locations.nodes, settings };
}));

api.put("/settings", wrap(async (req) => {
  const s = cleanSettings(req.body);
  await saveMeta("settings", s);
  return s;
}));

api.get("/variants", wrap(async (req) => {
  const items = [];
  let after = null;
  do {
    const r = await gql(
      `query($loc: ID!, $after: String) { productVariants(first: 50, after: $after) { nodes { ${STOCK} } pageInfo { hasNextPage endCursor } } }`,
      { loc: String(req.query.location || ""), after }
    );
    items.push(...r.productVariants.nodes.map(mapVariant));
    after = r.productVariants.pageInfo.hasNextPage ? r.productVariants.pageInfo.endCursor : null;
  } while (after);
  return items.filter((v) => v.status !== "ARCHIVED").sort((a, b) => a.title.localeCompare(b.title, "uk"));
}));

// ---------- нумерація накладних: 1, 2, 3… у порядку створення; скасовані свій номер зберігають ----------
async function actsPage(after, first = 30) {
  const r = await gql(
    `query($after: String) { shop { metafields(namespace: "${NS}", first: ${first}, after: $after, reverse: true) { nodes { key value } pageInfo { hasNextPage endCursor } } } }`,
    { after }
  );
  const m = r.shop.metafields;
  return { acts: m.nodes.filter((n) => n.key.startsWith("act_")).map((n) => JSON.parse(n.value)), next: m.pageInfo.hasNextPage ? m.pageInfo.endCursor : null };
}
// накладні, створені до появи номерів, пронумеровуємо один раз
async function numberOld() {
  const all = [];
  let after = null;
  do { const p = await actsPage(after); all.push(...p.acts); after = p.next; } while (after);
  all.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  let max = Math.max(0, ...all.map((a) => a.num || 0));
  for (const a of all.filter((x) => !x.num && !x.archived)) {
    await locked(a.id, async () => {
      const fresh = await loadMeta(actKey(a.id));
      if (fresh && !fresh.num) { fresh.num = ++max; await saveMeta(actKey(a.id), fresh); }
    });
  }
  return max;
}
async function lastNumber() {
  let after = null;
  do {
    const { acts, next } = await actsPage(after);
    if (acts.some((a) => !a.num && !a.archived)) return numberOld();
    const nums = acts.map((a) => a.num).filter(Boolean);
    if (nums.length) return Math.max(...nums);
    after = next;
  } while (after);
  return 0;
}

const summary = (a) => {
  const c = calc(a);
  return { id: a.id, num: a.num, status: a.status, date: a.date, createdAt: a.createdAt, store: a.store.name, qty: c.qty, netSum: c.netSum / 100, retailSum: c.retailSum / 100, items: a.items.map((i) => ({ title: i.title, qty: i.qty })) };
};

api.get("/acts", wrap(async (req) => {
  let p = await actsPage(req.query.after || null);
  if (p.acts.some((a) => !a.num && !a.archived)) { await locked("numbers", numberOld); p = await actsPage(req.query.after || null); }
  const shown = p.acts.filter((a) => !a.archived);
  while (!shown.length && p.next) { p = await actsPage(p.next); shown.push(...p.acts.filter((a) => !a.archived)); }
  return { acts: shown.map(summary), next: p.next };
}));

async function writeOff(act, isNew) {
  const errors = await adjust(act, -1, act.id);
  if (errors.length) {
    if (isNew) { await deleteMeta(actKey(act.id)); throw stockError(errors); }
    throw new UserError("Залишки змінилися після першої спроби. Перевірте в Shopify історію залишків цих товарів: якщо товар не списано, видаліть цю накладну і створіть нову.", 409);
  }
  act.status = "done";
  await saveMeta(actKey(act.id), act);
  return summary(act);
}

api.post("/acts", wrap((req) => {
  const b = req.body || {};
  const key = actKey(b.id);
  return locked(b.id, async () => {
    // той самий id = повтор тієї ж накладної: вдруге не списуємо
    const existing = await loadMeta(key);
    if (existing) return existing.status === "pending" ? writeOff(existing, false) : summary(existing);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date) || new Date(`${b.date}T00:00:00Z`).toJSON()?.slice(0, 10) !== b.date) throw new UserError("Некоректна дата");
    if (!Array.isArray(b.items) || !b.items.length) throw new UserError("Додайте хоча б один товар");
    if (b.items.length > MAX_LINES) throw new UserError(`В одній накладній може бути до ${MAX_LINES} позицій`);
    if (new Set(b.items.map((i) => i.variantId)).size !== b.items.length) throw new UserError("Один товар додано двічі");

    const [settings, l] = await Promise.all([loadMeta("settings"), gql(`{ locations(first: 50) { nodes { id name } } }`)]);
    const store = settings?.stores.find((s) => s.id === b.storeId);
    if (!store) throw new UserError("Оберіть магазин");
    if (!isReady(store)) throw new UserError(`Заповніть реквізити магазину «${store.name}»`);
    const location = l.locations.nodes.find((x) => x.id === b.locationId);
    if (!location) throw new UserError("Оберіть склад");

    const fresh = await readVariants(b.items.map((i) => String(i.variantId)), location.id);
    const items = b.items.map((i) => {
      const v = fresh.get(i.variantId);
      if (!v) throw new UserError("Один із товарів уже видалено з магазину. Оновіть список.");
      const qty = Number(i.qty), price = Number(i.price);
      if (!Number.isInteger(qty) || qty < 1) throw new UserError(`${v.title}: вкажіть кількість`);
      if (!(price > 0 && price < 1e7)) throw new UserError(`${v.title}: вкажіть ціну`);
      if (v.tracked && (v.available ?? 0) < qty) throw new UserError(`${v.title}: на складі ${v.available ?? 0} шт., а в накладній ${qty}`, 409);
      return { variantId: v.id, inventoryItemId: v.inventoryItemId, title: v.title, sku: v.sku, qty, price: Math.round(price * 100) / 100, tracked: v.tracked, before: v.available };
    });

    const act = {
      id: b.id, status: "pending", createdAt: new Date().toISOString(), date: b.date, city: settings.city, location,
      consignor: settings.consignor, store, discount: store.discount, items,
    };
    await locked("numbers", async () => { act.num = (await lastNumber()) + 1; await saveMeta(key, act); }); // спершу документ, потім списання: товар не зникне без сліду
    return writeOff(act, true);
  });
}));

// незавершене (обрив зв'язку під час списання або повернення) — довести до кінця
api.post("/acts/:id/retry", wrap((req) => locked(req.params.id, async () => {
  const act = await loadAct(req.params.id);
  if (act.status === "pending") return writeOff(act, false);
  if (act.status === "cancelling") return giveBack(act, false);
  return summary(act);
})));

async function giveBack(act, isNew) {
  const errors = await adjust(act, 1, act.cancelKey);
  if (errors.length) {
    if (isNew) { act.status = "done"; await saveMeta(actKey(act.id), act); throw stockError(errors); }
    throw new UserError("Залишки змінилися після першої спроби. Перевірте в Shopify історію залишків цих товарів.", 409);
  }
  act.status = "cancelled";
  await saveMeta(actKey(act.id), act);
  return summary(act);
}

api.post("/acts/:id/cancel", wrap((req) => locked(req.params.id, async () => {
  const act = await loadAct(req.params.id);
  if (act.status !== "done") throw new UserError("Цю накладну не можна скасувати", 409);
  const fresh = await readVariants(act.items.map((i) => i.variantId), act.location.id);
  for (const i of act.items.filter((x) => x.tracked)) {
    const v = fresh.get(i.variantId);
    if (!v || v.available === null) throw new UserError(`${i.title}: товару вже немає на складі «${act.location.name}» у Shopify, повернути автоматично не вийде`, 409);
    i.beforeReturn = v.available;
  }
  act.status = "cancelling";
  act.cancelKey = crypto.randomUUID();
  await saveMeta(actKey(act.id), act);
  return giveBack(act, true);
})));

// скасовану накладну ховаємо з історії; запис лишається в метаполях, тож його можна повернути (archived: false)
api.post("/acts/:id/archive", wrap((req) => locked(req.params.id, async () => {
  const act = await loadAct(req.params.id);
  if (act.status !== "cancelled") throw new UserError("Прибрати з історії можна лише скасовану накладну", 409);
  act.archived = true;
  await saveMeta(actKey(act.id), act);
})));

// почати нумерацію з 1, коли прибрали пробні накладні: лише якщо всі прибрані створені раніше за чинні
api.post("/renumber", wrap(() => locked("numbers", async () => {
  const all = [];
  let after = null;
  do { const p = await actsPage(after); all.push(...p.acts); after = p.next; } while (after);
  all.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const first = all.findIndex((a) => !a.archived);
  if (first < 0 || all.slice(first).some((a) => a.archived)) throw new UserError("Перенумерувати не можна: серед чинних накладних є прибрані", 409);
  for (const [i, a] of all.entries()) {
    await locked(a.id, async () => {
      const f = await loadAct(a.id);
      if (f.archived) { f.oldNum ??= f.num; f.num = null; } else { f.oldNum ??= f.num; f.num = i - first + 1; }
      await saveMeta(actKey(a.id), f);
    });
  }
})));

// видаляє лише незавершений документ, залишків не чіпає
api.delete("/acts/:id", wrap((req) => locked(req.params.id, async () => {
  const act = await loadAct(req.params.id);
  if (act.status !== "pending") throw new UserError("Видалити можна лише незавершену накладну", 409);
  await deleteMeta(actKey(act.id));
})));

const FORMATS = {
  xlsx: [toXlsx, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  pdf: [toPdf, "application/pdf"],
  csv: [toCsv, "text/csv; charset=utf-8"],
};
api.get("/acts/:id/file/:format", wrap(async (req, res) => {
  const f = Object.hasOwn(FORMATS, req.params.format) && FORMATS[req.params.format];
  if (!f) throw new UserError("Невідомий формат");
  const act = await loadAct(req.params.id);
  if (act.status !== "done") throw new UserError("Накладну не завершено або скасовано", 409);
  const buf = await f[0](act);
  res.setHeader("Content-Type", f[1]);
  res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(fileName(act, req.params.format))}`);
  res.send(buf);
}));

export default router;
