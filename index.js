import express from "express";
import axios from "axios";
import dotenv from "dotenv";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { handleNovaPoshta } from "./np-handler.js";
import monoPayRouter from "./mono-pay.js";
import monoWebhookRouter from "./mono-webhook.js";
import nakladnaRouter from "./nakladna/index.js";

dotenv.config();

// ========================== PATH HELPERS ==========================
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ========================== INIT SERVER ==========================
const app = express();
// keep raw body for Monobank X-Sign verification
app.use(
  express.json({
    verify: (req, res, buf) => {
      req.rawBody = buf;
    },
  })
);

// ========================== LABELS FOLDER ==========================
const LABELS_DIR = path.resolve(__dirname, "./labels");
if (!fs.existsSync(LABELS_DIR)) fs.mkdirSync(LABELS_DIR);

// роздаємо PDF з етикетками.
// Диск безкоштовного Render стирається при засинанні/деплої, тому якщо файлу вже немає —
// заново завантажуємо етикетку з Нової пошти за номером ТТН з імені файлу і кешуємо.
app.use("/labels", express.static(LABELS_DIR));
app.get("/labels/label-:ttn.pdf", async (req, res) => {
  const ttn = String(req.params.ttn || "").replace(/\D/g, "");
  if (!/^\d{14}$/.test(ttn)) return res.status(400).send("Некоректний номер ТТН");
  if (!process.env.NP_API_KEY) return res.status(500).send("NP_API_KEY не задано");
  const npUrl = `https://my.novaposhta.ua/orders/printMarking100x100/orders[]/${ttn}/type/pdf/apiKey/${process.env.NP_API_KEY}/zebra`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await axios.get(npUrl, {
        responseType: "arraybuffer",
        timeout: 30000,
        headers: { Accept: "application/pdf" },
      });
      const buf = Buffer.from(r.data || []);
      if (buf.slice(0, 4).toString("utf8") !== "%PDF") throw new Error("НП повернула не PDF");
      try { fs.writeFileSync(path.join(LABELS_DIR, `label-${ttn}.pdf`), buf); } catch {}
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="label-${ttn}.pdf"`);
      return res.send(buf);
    } catch (e) {
      console.warn(`⚠️ /labels ${ttn}: спроба ${attempt}/3 —`, e?.message || e);
      await new Promise((r) => setTimeout(r, 700 * attempt));
    }
  }
  return res.status(502).send("Не вдалося отримати етикетку з Нової пошти. Спробуйте ще раз за хвилину.");
});

// ========================== MONOBANK PAYMENT (customer-facing) ==========================
// GET /pay/:orderId → redirect to Monobank payment page
app.use(monoPayRouter);

// POST /api/mono/webhook → mark Shopify order as paid
app.use(monoWebhookRouter);

// ========================== НАКЛАДНІ ДЛЯ МАГАЗИНІВ ==========================
// GET /nakladna → вибір товарів, списання зі складу Shopify, XLSX / PDF / CSV
app.use(nakladnaRouter);

// ========================== HEALTHCHECK ==========================
// легкий пінг для keep-alive (GitHub Actions .github/workflows/keepalive.yml)
app.get("/healthz", (req, res) => res.status(200).send("ok"));

app.get("/", (req, res) => {
  res.send(`
    <h2>🚚 Shopify → Nova Poshta + Monobank API</h2>
    <p>Сервіс працює. Основні маршрути:</p>
    <ul>
      <li>GET <code>/api/nova-poshta</code> — тестова сторінка</li>
      <li>POST <code>/api/nova-poshta</code> — вебхук з Shopify (order/create)</li>
      <li>GET <code>/labels/&lt;filename&gt;.pdf</code> — доступ до збережених етикеток</li>
    </ul>
  `);
});

// ========================== TEST PAGE (GET) ==========================
app.get("/api/nova-poshta", (req, res) => {
  res.status(200).send(`
    <h2>🚚 Shopify → Нова Пошта API</h2>
    <p>Цей маршрут очікує <strong>POST</strong> запит із JSON-даними Shopify (order/create).</p>
    <p>Приклад payload:</p>
    <pre>{
  "id": 1234567890,
  "name": "#1002",
  "total_price": "450",
  "shipping_address": {
    "city": "Київ",
    "address1": "Відділення №1",
    "name": "Буздиган Лариса Василівна",
    "phone": "+380673334455"
  },
  "line_items": [{ "name": "Моносережка ОПОРА", "quantity": 1, "price": "450" }],
  "payment_gateway_names": ["Cash on Delivery (COD)"]
}</pre>
  `);
});

// ========================== MAIN WEBHOOK (POST) ==========================
// Shopify Webhook: Orders → order/create → POST https://.../api/nova-poshta
app.post("/api/nova-poshta", async (req, res) => {
  try {
    await handleNovaPoshta(req, res);
  } catch (err) {
    console.error("🚨 Помилка у головному маршруті /api/nova-poshta:", err);
    if (!res.headersSent) {
      res.status(500).json({ error: "Internal server error" });
    }
  }
});

// ========================== ERROR HANDLERS ==========================
process.on("unhandledRejection", (reason) => {
  console.error("⚠️ Unhandled Rejection:", reason);
});
process.on("uncaughtException", (err) => {
  console.error("🔥 Uncaught Exception:", err);
});

// ========================== SERVER START ==========================
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT}`);
  console.log(`📦 Test GET (Nova Poshta): http://localhost:${PORT}/api/nova-poshta`);
  console.log(`🌐 Labels:                 http://localhost:${PORT}/labels/<filename>.pdf`);
});
