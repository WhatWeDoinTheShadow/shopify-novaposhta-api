// Розпізнавання списку товарів, вставленого текстом. Працює в браузері й у Node (тести).
// Принцип: додаємо автоматично лише однозначні збіги, решту віддаємо людині на вибір.
(() => {
  const LAT = { a: "а", b: "в", c: "с", e: "е", h: "н", i: "і", k: "к", m: "м", o: "о", p: "р", t: "т", x: "х", y: "у" };
  const STOP = new Set(["розмір", "розміру", "размер", "р", "см", "мм", "з", "зі", "із", "та", "і", "й", "в", "у", "або", "на", "арт", "артикул", "sku", "тобі", "можна"]);
  const isNum = (t) => /^\d+(\.\d+)?$/.test(t);

  const tokens = (s) =>
    (String(s).toLowerCase().replace(/(\d),(\d)/g, "$1.$2").replace(/[’'`ʼ]/g, "").match(/\d+(?:\.\d+)?|\p{L}+/gu) || []).map((t) =>
      isNum(t) ? t : /[а-яіїєґ]/.test(t) || t.length === 1 ? t.replace(/[a-z]/g, (c) => LAT[c] || c) : t
    );
  const key = (s) => ` ${tokens(s).join(" ")} `;
  const normSku = (s) => String(s || "").trim().toLowerCase().replace(/(\d),(\d)/g, "$1.$2").replace(/\s+/g, " ");
  const canon = (w) => w.replace(/^золот/, "позолот");
  // «каблучки» ~ «каблучка», «срібна» ~ «срібло»: порівнюємо основу слова; числа — тільки точно
  const same = (q, t) => {
    if (isNum(q) || isNum(t)) return q === t;
    q = canon(q); t = canon(t);
    if (t.startsWith(q)) return q.length > 2 || q === t;
    const n = Math.max(4, Math.min(q.length, t.length) - 2);
    return q.length >= 4 && t.length >= 4 && q.slice(0, n) === t.slice(0, n);
  };

  function index(variants) {
    return variants.map((v) => ({ v, key: key(v.title), sku: normSku(v.sku), all: tokens(v.title), opt: tokens(v.option || "") }));
  }

  // -> масив можливих варіантів; рівно один = однозначно
  function find(text, idx) {
    const k = key(text);
    // повна назва, як у нашій накладній
    const full = idx.filter((x) => x.key.trim() && k.includes(x.key)).sort((a, b) => b.key.length - a.key.length);
    if (full.length) return full.filter((x) => x.key.length === full[0].key.length);

    // увесь рядок — артикул
    const s = normSku(text).replace(/^(?:артикул|арт|sku)[.:\s]*/, "");
    const bySku = s ? idx.filter((x) => x.sku === s) : [];
    if (bySku.length) {
      // Excel перетворює 21.10 на 21.1, тож якщо існують обидва артикули — перепитуємо
      const twin = /^\d+\.\d+$/.test(s) ? idx.filter((x) => x.sku === `${s}0`) : [];
      return [...bySku, ...twin];
    }

    const match = (q, list) => list.filter((x) => q.every((w) => x.all.some((t) => same(w, t))));
    const q = tokens(text).filter((t) => !STOP.has(t));
    // артикул на початку + назва того ж товару
    const first = normSku(text).split(" ")[0];
    const lead = idx.filter((x) => x.sku && x.sku === first);
    if (lead.length) {
      const rest = tokens(text).slice(tokens(first).length).filter((t) => !STOP.has(t));
      const ok = rest.some((t) => !isNum(t)) ? match(rest, lead) : [];
      if (ok.length) return ok;
    }

    if (!q.some((t) => !isNum(t) && t.length > 2)) return []; // самі числа — не вгадуємо
    let c = match(q, idx);
    // у списку «Моносережка Его», на сайті «Сережка ЕГО»
    if (!c.length && q.some((t) => t.startsWith("моно"))) c = match(q.map((t) => t.replace(/^моно(?=\p{L}{4})/u, "")), idx);
    if (c.length < 2) return c;
    // про ланцюжок не сказано — значить, підвіска без нього
    if (!q.some((t) => /^(ланцюж|анкер|снейк)/.test(t))) {
      const bare = c.filter((x) => x.key.includes(" без ланцюжка "));
      if (bare.length) c = bare;
    }
    // «Вістря срібло 15.5»: «срібло» є в назві обох, але варіант точніше збігається в одного
    const score = (x) => x.opt.filter((t) => q.some((w) => same(w, t))).length;
    const best = Math.max(...c.map(score));
    return c.filter((x) => score(x) === best);
  }

  const QTY = 999;
  const intCell = (c) => (/^\d{1,3}(?:[.,]0+)?(?:\s*шт\.?)?$/i.test(c.trim()) && parseInt(c, 10) > 0 ? parseInt(c, 10) : 0);

  function parseLine(raw, idx) {
    // рядок таблиці (копія з Excel, CSV або нашої накладної)
    const cells = raw.split(/\t|;/).map((c) => c.trim().replace(/^"|"$/g, ""));
    if (cells.filter(Boolean).length > 1) {
      let many = null;
      const words = cells.map((c, i) => i).filter((i) => /\p{L}{3}/u.test(cells[i]));
      const codes = cells.map((c, i) => i).filter((i) => cells[i] && !words.includes(i) && !(i === 0 && cells.length > 2 && /^\d+$/.test(cells[i])));
      for (const i of [...words, ...codes.slice(0, 2)]) {
        const f = find(cells[i], idx);
        if (f.length === 1) return { qty: qtyAfter(cells, i), found: f };
        if (f.length && !many) many = { qty: qtyAfter(cells, i), found: f };
      }
      // артикул в одній клітинці уточнює неоднозначну назву в іншій
      if (many) {
        const s = many.found.filter((x) => x.sku && cells.some((c) => normSku(c) === x.sku));
        return s.length === 1 ? { ...many, found: s } : many;
      }
    }

    const line = raw.replace(/[\t;]+/g, " ").replace(/^\s*(?:[-–—•*·]|\d{1,3}[.)])\s+/, "").trim();
    let m;
    // кількість указана явно: «2 шт», «x2», «2 x …»
    if ((m = line.match(/^(.*?)[\s,:(–—-]*(?<![\d.,])(\d{1,3})\s*(?:шт|штук[аи]?|pcs)\.?\)?$/iu)) && m[1]) return { qty: +m[2], found: find(m[1], idx) };
    if ((m = line.match(/^(.*?)[\s,:(–—-]*[xх×*]\s*(\d{1,3})\)?$/iu)) && m[1]) return { qty: +m[2], found: find(m[1], idx) };
    if ((m = line.match(/^(\d{1,3})\s*(?:шт\.?|штук[аи]?|[xх×*])\s+(.+)$/iu))) return { qty: +m[1], found: find(m[2], idx) };

    // «СИЛА 17 - 2» чи «СИЛА - 17»? Беремо те прочитання, яке дає рівно один товар
    const whole = find(line, idx);
    m = line.match(/^(.*?)(?:\s*[-–—:=,]\s*|\s+)(\d{1,3})$/u);
    const cut = m && m[1] && +m[2] > 0 ? find(m[1], idx) : [];
    if (whole.length === 1) return { qty: 1, found: whole };
    // «Сила 21» — це, найімовірніше, відсутній розмір, а не 21 штука: перепитуємо
    const size = m && +m[2] >= 10;
    if (cut.length === 1) {
      const v = cut[0].v;
      return size && v.tracked && +m[2] > (v.available ?? 0) ? { qty: 1, found: cut, doubt: true } : { qty: +m[2], found: cut };
    }
    return whole.length ? { qty: 1, found: whole } : { qty: cut.length && !size ? +m[2] : 1, found: cut };
  }
  const qtyAfter = (cells, i) => cells.slice(i + 1).map(intCell).find(Boolean) || 1;

  // -> [{ text, qty, options: [variant…], doubt }]; додавати без питань можна, лише якщо options.length === 1 і !doubt
  globalThis.matchList = (text, variants) => {
    const idx = index(variants);
    return String(text).split(/\r?\n/).map((l) => l.replace(/\u00a0/g, " ").replace(/[ ]+$/, "")).filter((l) => {
      const t = tokens(l);
      return t.length && t[0] !== "разом" && t[0] !== "всього" && !(t.includes("артикул") && t.some((w) => /^(наймен|назв|кільк)/.test(w))) && !/^[;\s]*разом/i.test(l);
    }).map((l) => {
      const r = parseLine(l, idx);
      return { text: l.trim().replace(/[\t;]+/g, " · "), qty: Math.min(QTY, Math.max(1, r.qty)), options: r.found.map((x) => x.v), doubt: Boolean(r.doubt) };
    });
  };
})();
