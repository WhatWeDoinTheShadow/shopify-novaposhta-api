// Розпізнавання списку товарів, вставленого текстом. Працює в браузері й у Node (тести).
// Принцип: додаємо автоматично лише однозначні збіги, решту віддаємо людині на вибір.
(() => {
  const LAT = { a: "а", b: "в", c: "с", e: "е", h: "н", i: "і", k: "к", m: "м", o: "о", p: "р", t: "т", x: "х", y: "у" };
  const STOP = new Set(["розмір", "розміру", "размер", "р", "см", "мм", "з", "зі", "із", "та", "і", "й", "в", "у", "або", "на", "арт", "артикул", "sku", "тобі", "можна", "по", "ще", "також", "потім", "плюс", "а", "е", "о", "ну", "от", "ось", "так", "там", "це", "цей", "ця", "ці", "давай", "додай", "додайте", "додати", "запиши", "запишіть", "мені", "треба", "потрібно", "потрібна", "будь", "ласка", "значить", "типу", "далі"]);
  const isNum = (t) => /^\d+(\.\d+)?$/.test(t);

  const tokens = (s) =>
    (String(s).toLowerCase().replace(/(\d),(\d)/g, "$1.$2").replace(/[’'`ʼ]/g, "").match(/\d+(?:\.\d+)?|\p{L}+/gu) || []).map((t) =>
      isNum(t) ? t : /[а-яіїєґ]/.test(t) || t.length === 1 ? t.replace(/[a-z]/g, (c) => LAT[c] || c) : t
    );
  const key = (s) => ` ${tokens(s).join(" ")} `;
  const normSku = (s) => String(s || "").trim().toLowerCase().replace(/(\d),(\d)/g, "$1.$2").replace(/\s+/g, " ");
  // як кажуть люди -> як названо на сайті
  const SYN = [[/^золот/, "позолот"], [/^(?:єго|еґо|його|еgо|эго)$/, "его"], [/^(?:перст(?:ень|ен|н)|кільц|кілець|колечк|обручк|кольц)\p{L}*$/u, "каблучка"], [/^(?:кулон|медальйон|подвеск)\p{L}*$/u, "підвіска"], [/^(?:серг|серьг|серьож|сірьож|кульчик)\p{L}*$/u, "сережка"], [/^ланцюг\p{L}*$/u, "ланцюжок"]];
  const canon = (w) => SYN.reduce((x, [re, to]) => x.replace(re, to), w);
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
    if ((m = line.match(/^(.*?)[\s,:(–—-]*(?<![\d.,])(\d{1,3})\s*(?:шт|штук[аиу]?|pcs)\.?\)?$/iu)) && m[1]) {
      const found = find(m[1], idx), q = +m[2];
      // на слух «Сила двадцять дві штуки» — це й 22 шт., і розмір 20, 2 шт.: пропонуємо друге, але перепитуємо
      if (found.length !== 1 && q > 20 && q < 25) {
        const f = find(`${m[1]} 20`, idx);
        if (f.length === 1) return { qty: q - 20, found: f, doubt: true };
      }
      return { qty: q, found };
    }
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
    // «дві каблучки Сила 17»
    const lead = !whole.length && !cut.length && line.match(/^(\d{1,2})\s+(\p{L}.*)$/u);
    if (lead) return { qty: +lead[1] || 1, found: find(lead[2], idx) };
    return whole.length ? { qty: 1, found: whole } : { qty: cut.length && !size ? +m[2] : 1, found: cut };
  }
  const qtyAfter = (cells, i) => cells.slice(i + 1).map(intCell).find(Boolean) || 1;

  // ---------- надиктований текст ----------
  const UNITS = { один: 1, одна: 1, одне: 1, одну: 1, два: 2, дві: 2, три: 3, чотири: 4, одній: 1, одного: 1, двох: 2, трьох: 3, пять: 5, шість: 6, сім: 7, вісім: 8, девять: 9 };
  const TEENS = { десять: 10, одинадцять: 11, дванадцять: 12, тринадцять: 13, чотирнадцять: 14, пятнадцять: 15, шістнадцять: 16, сімнадцять: 17, вісімнадцять: 18, девятнадцять: 19 };
  const TENS = { двадцять: 20, тридцять: 30, сорок: 40, пятдесят: 50, шістдесят: 60, сімдесят: 70, вісімдесят: 80, девяносто: 90 };
  const word = (w) => w.toLowerCase().replace(/[’'`ʼ]/g, "");
  const has = (o, w) => Object.prototype.hasOwnProperty.call(o, w);

  // «сімнадцять з половиною» -> 17.5, «двадцять крапка два» -> 20.2
  function digits(text) {
    const w = String(text).split(/(\s+)/);
    const out = [];
    for (let i = 0; i < w.length; i++) {
      const [, core, tail] = w[i].match(/^(.*?)([.,;:!?]*)$/s);
      const k = word(core);
      if (has(TENS, k)) {
        const n = !tail && w[i + 2] && w[i + 2].match(/^(.*?)([.,;:!?]*)$/s);
        if (n && has(UNITS, word(n[1]))) { out.push(TENS[k] + UNITS[word(n[1])] + n[2]); i += 2; } else out.push(TENS[k] + tail);
      } else out.push(has(TEENS, k) ? TEENS[k] + tail : has(UNITS, k) ? UNITS[k] + tail : w[i]);
    }
    return out.join("")
      .replace(/(?<!\p{L})(?:штуц[іи]|штуч(?:ка|ки|ку|ці|ок))(?!\p{L})/giu, "шт")
      .replace(/(\d+),?\s+(?:з|із|і|й|та)?\s*(?:половиною|половина|пів)(?=$|[\s.,;])/giu, "$1.5")
      .replace(/(\d+)\s+(?:крапка|точка|кома)\s+(\d+)/giu, "$1.$2")
      .replace(/(?<![\d.,])(1[3-9]|2[0-4])\s+(?:і|й)\s+5(?![\d.,])/giu, "$1.5")
      .replace(/(\d),(\d)/g, "$1.$2");
  }

  const TYPE = "(?:моно)?сереж(?:ка|ки|ок|ку)|каблуч(?:ка|ки|ок|ку)|перст(?:ень|ені|ні)|кільц[еяі]|кулони?|підвіс(?:ка|ки|ок|ку|и)?|каф(?:а|и|у)|браслет(?:и|ів)?|ланцюжок|ланцюжки|кольє|брошка";
  // розмовні слова на початку фрази: «а підвіска…», «ну і ще каблучка…»
  const FILL = /^(?:(?:а|е|ну|от|ось|так|і|й|та|ще|потім|також|плюс|давай|додай|додайте|додати|запиши|запишіть|значить|типу|мені|треба|потрібно)[\s,]+)+/iu;
  const UNIT = "(?:штук[аиу]?|шт)\\.?";
  // «все по одній штуці» — кількість для всього списку
  const ALL = new RegExp(`^(?:(все|всі|усе|усі|всього|кожн\\p{L}*|кожен)\\s+)?(?:товар\\p{L}*\\s+)?по\\s+(\\d{1,3})(?:\\s*${UNIT})?\\.?$`, "iu");
  // розбиває суцільний текст на товари: після «N штук» і перед назвою виробу, якщо попередній товар уже з числом
  function spokenLines(text) {
    const out = [];
    for (const row of String(text).split(/\r?\n/)) {
      const t = digits(row)
        .replace(/[\s,.;]+(?=(?:все|всі|усе|усі|кожного|кожної|кожен)\s+по\s+\d)/giu, "\n")
        .replace(new RegExp(`\\s*[,.;]\\s+(?=по\\s+\\d{1,3}\\s*${UNIT}\\s*\\.?$)`, "giu"), "\n")
        .replace(/[\s,.;]*(?<!\p{L})(?:далі|наступн(?:ий|а|е)(?: товар)?|новий рядок|з нового рядка)(?!\p{L})[\s,.;:]*/giu, "\n")
        .replace(new RegExp(`((?<![\\d.])\\d{1,3}\\s*${UNIT})(?!\\p{L})[\\s,.;]+(?=[\\p{L}\\d])`, "giu"), "$1\n")
        // «… 17 дві каблучки вістря»: число перед множиною належить наступному товару
        .replace(new RegExp(`(\\d)[\\s,.;]+(\\d{1,2}\\s+(?:(?:моно)?сережки|каблучки|підвіски|підвіси|кафи|браслети|ланцюжки))(?!\\p{L})`, "giu"), "$1\n$2")
        .replace(new RegExp(`(\\p{L}{3,}[^\\n]*?\\d)[\\s,.;]+(?=(?:${TYPE})(?!\\p{L}))`, "giu"), "$1\n");
      // «2 шт» на початку («2 штуки Сила 17») — не окремий рядок
      const parts = t.split("\n").map((x) => x.replace(/^[\s,.;:]+|[\s,;:]+$/g, "").replace(/(\d)\.$/, "$1").replace(FILL, "")).filter(Boolean);
      for (const [i, x] of parts.entries()) {
        const lone = i > 0 && new RegExp(`^\\d{1,3}\\s*${UNIT}$`, "iu").test(parts[i - 1]) && !/\p{L}{3}/u.test(parts[i - 1].replace(new RegExp(UNIT, "iu"), ""));
        if (lone && i === 1) out[out.length - 1] += " " + x; else out.push(x);
      }
    }
    return out;
  }
  // дописує нову фразу до вже надиктованого: «дві штуки» після паузи — це кількість попереднього товару
  globalThis.addSpoken = (before, phrase, variants) => {
    const rows = before.replace(/\s+$/, "").split("\n").filter((x) => x.trim());
    const idx = variants && index(variants);
    const lines = spokenLines(phrase).flatMap((x) => (idx && !ALL.test(x) ? resolve(x, idx).map((p) => p.text) : [x]));
    for (const x of lines) {
      const last = rows[rows.length - 1];
      const qty = new RegExp(`^\\d{1,3}(?:\\s*${UNIT})?$`, "iu").test(x);
      const more = /^(?:розмір|срібл|позолот|золот|з ланцюж|без ланцюж)/iu.test(x) || (/^\d/.test(x) && last && !/\d/.test(last));
      if (last && !ALL.test(last) && !new RegExp(`\\d\\s*${UNIT}$`, "iu").test(last) && (qty || more)) rows[rows.length - 1] = `${last} ${x}`;
      else rows.push(x);
    }
    return rows.join("\n") + (rows.length ? "\n" : "");
  };

  const GENERIC = new RegExp(`^(?:${TYPE}|срібл\\p{L}*|срібн\\p{L}*|(?:по)?золот\\p{L}*)$`, "iu");
  const named = (t) => tokens(t).some((w) => !isNum(w) && w.length > 2 && !STOP.has(w) && !GENERIC.test(w));

  // «підвіска сміливість перстень віддзеркалення»: чисел між товарами немає — ділимо за назвами з каталогу
  function splitUnknown(l, idx) {
    const good = (list) => {
      const x = list.map((t) => t.replace(/^[\s,.;:]+|[\s,.;:]+$/g, "")).filter(Boolean).map((t) => ({ text: t, r: parseLine(t, idx) }));
      return x.length > 1 && x.every((y) => y.r.found.length && (named(y.text) || /^\d+\.\d+/.test(y.text))) ? x : null;
    };
    const byType = l.split(new RegExp(`\\s+(?=(?:${TYPE})(?!\\p{L}))`, "iu"));
    const byAnd = l.split(/\s*,\s+|\s+(?:і|й|та|плюс|потім|також|ще)\s+/iu);
    const both = byType.flatMap((t) => t.split(/\s*,\s+|\s+(?:і|й|та|плюс|потім|також|ще)\s+/iu));
    const known = good(byType) || good(byAnd) || good(both);
    if (known) return known;
    // найдовший шматок, що ще є в каталозі, — один товар
    const w = l.split(/\s+/), out = [];
    let cur = [];
    for (const x of w) {
      const isUnit = new RegExp(`^${UNIT}$`, "iu").test(x);
      const next = [...cur, x].join(" ");
      if (!cur.length || isUnit || /^\d+(?:\.\d+)?$/.test(x) || !tokens(x).length || STOP.has(tokens(x)[0]) || find(next, idx).length || !find(cur.join(" "), idx).length) cur.push(x);
      else { out.push(cur.join(" ")); cur = [x]; }
      if (isUnit) { out.push(cur.join(" ")); cur = []; }
    }
    if (cur.length) out.push(cur.join(" "));
    return good(out);
  }

  const lev = (a, b) => {
    let p = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const c = [i];
      for (let j = 1; j <= b.length; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      p = c;
    }
    return p[b.length];
  };
  const soft = (w) => w.replace(/ґ/g, "г").replace(/^є/, "е").replace(/[иї]/g, "і");
  // нічого не збіглося точно: пропонуємо схоже (почуто з помилкою, немає такого розміру), але завжди перепитуємо
  function near(text, idx) {
    const q = tokens(text).filter((t) => !isNum(t) && t.length > 2 && !STOP.has(t) && !GENERIC.test(t));
    const like = (a, b) => same(a, b) || (b.length > 2 && lev(soft(a), soft(b)) <= (a.length > 10 ? 3 : a.length > 5 ? 2 : a.length > 3 ? 1 : 0)) || soft(a) === soft(b);
    const extra = tokens(text);
    const sc = idx.map((x) => {
      const hit = q.filter((w) => x.all.some((t) => !isNum(t) && !GENERIC.test(t) && like(w, t))).length;
      return { x, s: hit ? hit * 100 + extra.filter((w) => x.all.some((t) => same(w, t))).length + x.opt.filter((t) => extra.some((w) => same(w, t))).length : 0 };
    });
    const best = Math.max(0, ...sc.map((y) => y.s));
    return best ? sc.filter((y) => Math.floor(y.s / 100) === Math.floor(best / 100)).sort((a, b) => b.s - a.s).slice(0, 40).map((y) => y.x) : [];
  }

  // рядок може містити кілька надиктованих товарів (мікрофон клавіатури не ставить переносів)
  function resolve(l, idx) {
    const raw = { text: l, r: parseLine(l, idx) };
    if (/[\t;]/.test(l)) return [raw];
    const parts = spokenLines(l).map((t) => ({ text: t, r: parseLine(t, idx) })).flatMap((x) => (x.r.found.length ? [x] : splitUnknown(x.text, idx) || [x]));
    if (parts.length > 1 && parts.every((x) => x.r.found.length)) return parts;
    if (raw.r.found.length === 1 && !raw.r.doubt) return [raw];
    if (parts.length > 1) return parts;
    return parts.length && parts[0].r.found.length && (!raw.r.found.length || parts[0].r.found.length < raw.r.found.length) ? parts : [raw];
  }

  // -> [{ text, qty, options: [variant…], doubt }]; додавати без питань можна, лише якщо options.length === 1 і !doubt
  globalThis.matchList = (text, variants) => {
    const idx = index(variants);
    const rows = String(text).split(/\r?\n/).map((l) => l.replace(/\u00a0/g, " ").replace(/[ ]+$/, "")).filter((l) => {
      const t = tokens(l);
      return t.length && t[0] !== "разом" && (t[0] !== "всього" || t[1] === "по") && !(t.includes("артикул") && t.some((w) => /^(наймен|назв|кільк)/.test(w))) && !/^[;\s]*разом/i.test(l);
    }).flatMap((l) => {
      if (/[\t;]/.test(l)) return [{ l }];
      const parts = spokenLines(l); // команду «все по одній» відокремлюємо, решту рядка лишаємо як є
      return parts.some((x) => ALL.test(x)) ? parts.map((x, i) => ({ l: x, from: i ? null : "start", inline: parts.length > 1 })) : [{ l, from: "start" }];
    });
    const out = [];
    let rowStart = 0;
    for (const { l, from, inline } of rows) {
      if (from) rowStart = out.length;
      const all = digits(l).trim().match(ALL);
      if (all) {
        // «все по 2» — усьому списку; просто «по 2» — лише тим, де кількість не названо (у межах своєї фрази)
        for (const o of all[1] || !inline ? out : out.slice(rowStart)) if (all[1] || !o.explicit) o.qty = Math.max(1, +all[2]);
        continue;
      }
      for (const { text: t, r } of resolve(l, idx)) {
        const found = r.found.length ? r.found : near(t, idx);
        out.push({
          text: t.trim().replace(/[\t;]+/g, " · "),
          qty: Math.min(QTY, Math.max(1, r.qty)),
          options: found.map((x) => x.v),
          doubt: Boolean(r.doubt || !r.found.length),
          explicit: new RegExp(`\\d\\s*${UNIT}|[xх×*]\\s*\\d`, "iu").test(digits(t)),
        });
      }
    }
    return out;
  };
})();
