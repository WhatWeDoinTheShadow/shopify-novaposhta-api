import path from "path";
import { fileURLToPath } from "url";
import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";

// Акт прийому-передачі товару на комісію: XLSX / PDF / CSV з одного об'єкта act.
const DIR = path.dirname(fileURLToPath(import.meta.url));
const MONTHS = ["січня", "лютого", "березня", "квітня", "травня", "червня", "липня", "серпня", "вересня", "жовтня", "листопада", "грудня"];

export const dateShort = (iso) => iso.split("-").reverse().join(".");
export const dateLong = (iso) => {
  const [y, m, d] = iso.split("-");
  return `«${d}» ${MONTHS[Number(m) - 1]} ${y} р.`;
};

// усі гроші рахуємо в копійках, щоб не накопичувати похибку
export function calc(act) {
  const rows = act.items.map((it, i) => {
    const retail = Math.round(it.price * 100);
    const net = Math.round((retail * (100 - act.discount)) / 100);
    return { n: i + 1, sku: it.sku || "", title: it.title, qty: it.qty, net, netSum: net * it.qty, retail, retailSum: retail * it.qty };
  });
  const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
  return { rows, qty: sum("qty"), netSum: sum("netSum"), retailSum: sum("retailSum") };
}

export function fileName(act, ext) {
  const store = act.store.name.replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_+|_+$/g, "") || "магазин";
  return `Накладна_${act.num ? `${act.num}_` : ""}Тобі_Можна_${store}_${dateShort(act.date)}.${ext}`;
}

const HEAD = ["№", "Артикул", "Найменування Товару", "Кількість шт."];
const netHead = (act) => `Ціна реалізації, грн.\n- ${String(act.discount).replace(".", ",")}%`;
const RETAIL_HEAD = "Рекомендована роздрібна, грн.";

// ========================== XLSX ==========================
export async function toXlsx(act) {
  const { rows, qty, netSum, retailSum } = calc(act);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Накладна", {
    views: [{ showGridLines: false }],
    pageSetup: {
      paperSize: 9, orientation: "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: "8:9",
      margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 },
    },
  });
  ws.columns = [5, 12, 36, 10, 12, 12, 12, 12].map((width) => ({ width }));

  const lines = (text, chars) => String(text).split("\n").reduce((s, l) => s + Math.max(1, Math.ceil(l.length / chars)), 0);
  const put = (range, value, { size = 10, bold = false, h = "left", v = "top" } = {}) => {
    if (range.includes(":")) ws.mergeCells(range);
    const c = ws.getCell(range.split(":")[0]);
    c.value = value;
    c.font = { name: "Arial", size, bold };
    c.alignment = { horizontal: h, vertical: v, wrapText: true };
    return c;
  };

  put("A1:H1", `Акт\nприйому-передачі товару на комісію від ${dateShort(act.date)}`, { size: 14, bold: true, h: "center", v: "middle" });
  ws.getRow(1).height = 40;
  put("A3:C3", act.city);
  put("F3:H3", dateLong(act.date), { h: "right" });
  put("A5:H5", act.consignor.intro);
  ws.getRow(5).height = 13.5 * lines(act.consignor.intro, 105) + 3;
  put("A6:H6", act.store.intro);
  ws.getRow(6).height = 13.5 * lines(act.store.intro, 105) + 3;

  const thin = { style: "thin", color: { argb: "FF000000" } };
  const border = { top: thin, left: thin, bottom: thin, right: thin };
  const headStyle = { size: 9, bold: true, h: "center", v: "middle" };
  ["A", "B", "C", "D"].forEach((c, i) => put(`${c}8:${c}9`, HEAD[i], headStyle));
  put("E8:F8", netHead(act), headStyle);
  put("G8:H8", RETAIL_HEAD, headStyle);
  ["Ціна", "Сума", "Ціна", "Сума"].forEach((t, i) => put(`${"EFGH"[i]}9`, t, headStyle));
  ws.getRow(8).height = 27;
  for (const r of [8, 9]) for (const c of "ABCDEFGH") {
    ws.getCell(`${c}${r}`).border = border;
    ws.getCell(`${c}${r}`).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEEEEEE" } };
  }

  const first = 10;
  const line = (r, values, bold) => {
    values.forEach((v, i) => {
      const c = put(`${"ABCDEFGH"[i]}${r}`, v, { size: 9, bold, h: i === 0 || i === 3 ? "center" : i > 3 ? "right" : "left" });
      if (i > 3) c.numFmt = "#,##0.00";
      c.border = border;
    });
  };
  rows.forEach((x, i) => {
    const r = first + i;
    line(r, [
      x.n, x.sku, x.title, x.qty,
      { formula: `ROUND(G${r}*(1-${act.discount}%),2)`, result: x.net / 100 },
      { formula: `E${r}*D${r}`, result: x.netSum / 100 },
      x.retail / 100,
      { formula: `G${r}*D${r}`, result: x.retailSum / 100 },
    ]);
    ws.getRow(r).height = 12.5 * Math.max(lines(x.title, 36), lines(x.sku, 11)) + 3;
  });
  const last = first + rows.length - 1;
  const total = last + 1;
  const S = (c, result) => ({ formula: `SUM(${c}${first}:${c}${last})`, result });
  line(total, ["", "", "Разом:", S("D", qty), "", S("F", netSum / 100), "", S("H", retailSum / 100)], true);

  const s = total + 2;
  put(`A${s}:C${s}`, "Товар передав:", { bold: true });
  put(`E${s}:H${s}`, "Товар прийняв:", { bold: true });
  put(`A${s + 1}:C${s + 1}`, "КОМІТЕНТ", { bold: true });
  put(`E${s + 1}:H${s + 1}`, "КОМІСІОНЕР", { bold: true });
  put(`A${s + 2}:C${s + 2}`, act.consignor.details);
  put(`E${s + 2}:H${s + 2}`, act.store.details);
  ws.getRow(s + 2).height = Math.min(400, 13.5 * Math.max(lines(act.consignor.details, 50), lines(act.store.details, 46)) + 8);

  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ========================== CSV ==========================
// «;» + кома в дробах + BOM — так файл без майстра імпорту відкриває український Excel
export function toCsv(act) {
  const { rows, qty, netSum, retailSum } = calc(act);
  const m = (k) => (k / 100).toFixed(2).replace(".", ",");
  const q = (v) => {
    let t = String(v);
    if (/^[=+@\t-]/.test(t)) t = `'${t}`; // щоб Excel не виконав назву товару як формулу
    return /[";\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const d = String(act.discount).replace(".", ",");
  const table = [
    ["№", "Артикул", "Найменування товару", "Кількість, шт.", `Ціна реалізації (-${d}%), грн`, "Сума реалізації, грн", "Рекомендована роздрібна ціна, грн", "Рекомендована роздрібна сума, грн"],
    ...rows.map((r) => [r.n, r.sku, r.title, r.qty, m(r.net), m(r.netSum), m(r.retail), m(r.retailSum)]),
    ["", "", "Разом:", qty, "", m(netSum), "", m(retailSum)],
  ];
  return Buffer.from("\ufeff" + table.map((r) => r.map(q).join(";")).join("\r\n") + "\r\n", "utf8");
}

// ========================== PDF ==========================
export function toPdf(act) {
  return new Promise((resolve, reject) => {
    const { rows, qty, netSum, retailSum } = calc(act);
    const doc = new PDFDocument({ size: "A4", margin: 36, info: { Title: fileName(act, "pdf").slice(0, -4) } });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.registerFont("R", path.join(DIR, "fonts/LiberationSans-Regular.ttf"));
    doc.registerFont("B", path.join(DIR, "fonts/LiberationSans-Bold.ttf"));

    const X = 36, W = doc.page.width - 72, bottom = doc.page.height - 36;
    const cols = [24, 58, 0, 48, 58, 62, 58, 62];
    cols[2] = W - cols.reduce((a, b) => a + b, 0);
    const xs = cols.map((_, i) => X + cols.slice(0, i).reduce((a, b) => a + b, 0));
    const m = (k) => {
      const [i, f] = (k / 100).toFixed(2).split(".");
      return `${i.replace(/\B(?=(\d{3})+$)/g, "\u00a0")},${f}`;
    };
    const cell = (x, y, w, h, text, { font = "R", size = 8, align = "left", fill, middle } = {}) => {
      if (fill) doc.rect(x, y, w, h).fill(fill);
      doc.lineWidth(0.6).rect(x, y, w, h).stroke("#000");
      doc.font(font).fontSize(size).fillColor("#000");
      const th = doc.heightOfString(String(text) || " ", { width: w - 6, align });
      doc.text(String(text), x + 3, y + (middle ? (h - th) / 2 : 3), { width: w - 6, align });
    };

    doc.font("B").fontSize(14).text(`Акт\nприйому-передачі товару на комісію від ${dateShort(act.date)}`, X, 36, { width: W, align: "center" });
    let y = doc.y + 12;
    doc.font("R").fontSize(10).text(act.city, X, y, { width: W / 2 });
    doc.text(dateLong(act.date), X + W / 2, y, { width: W / 2, align: "right" });
    doc.text(act.consignor.intro, X, y + 24, { width: W });
    doc.text(act.store.intro, X, doc.y + 6, { width: W });
    y = doc.y + 12;

    const head = () => {
      const o = { font: "B", size: 8, align: "center", fill: "#eeeeee", middle: true };
      HEAD.forEach((t, i) => cell(xs[i], y, cols[i], 40, t, o));
      cell(xs[4], y, cols[4] + cols[5], 26, netHead(act), o);
      cell(xs[6], y, cols[6] + cols[7], 26, RETAIL_HEAD, o);
      ["Ціна", "Сума", "Ціна", "Сума"].forEach((t, i) => cell(xs[4 + i], y + 26, cols[4 + i], 14, t, o));
      y += 40;
    };
    const row = (vals, font = "R") => {
      doc.font(font).fontSize(8);
      const h = Math.max(15, ...vals.map((v, i) => doc.heightOfString(String(v) || " ", { width: cols[i] - 6 }) + 6));
      if (y + h > bottom) { doc.addPage(); y = 36; head(); }
      vals.forEach((v, i) => cell(xs[i], y, cols[i], h, v, { font, align: i === 0 || i === 3 ? "center" : i > 3 ? "right" : "left" }));
      y += h;
    };
    head();
    rows.forEach((r) => row([r.n, r.sku, r.title, r.qty, m(r.net), m(r.netSum), m(r.retail), m(r.retailSum)]));
    row(["", "", "Разом:", qty, "", m(netSum), "", m(retailSum)], "B");

    // підписи не розриваємо між сторінками
    const half = (W - 20) / 2, x2 = X + half + 20;
    doc.font("R").fontSize(9);
    const dh = Math.max(doc.heightOfString(act.consignor.details, { width: half }), doc.heightOfString(act.store.details, { width: half }));
    y += 18;
    if (y + 34 + dh > bottom) { doc.addPage(); y = 36; }
    doc.font("B").fontSize(10);
    doc.text("Товар передав:", X, y, { width: half }).text("КОМІТЕНТ", X, y + 14, { width: half });
    doc.text("Товар прийняв:", x2, y, { width: half }).text("КОМІСІОНЕР", x2, y + 14, { width: half });
    doc.font("R").fontSize(9);
    doc.text(act.consignor.details, X, y + 34, { width: half });
    doc.text(act.store.details, x2, y + 34, { width: half });
    doc.end();
  });
}
