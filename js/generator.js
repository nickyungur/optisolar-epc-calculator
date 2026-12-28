// =========================================
// ГЕНЕРАТОР ПОЗИЦИЙ — калькулятор v2
// Вход: сегмент, продукт, кВтп, кВт, кВт·ч, напряжение, расстояния.
// Выход: позиции в формате движка calculator.js (category, name, unit,
// quantity, cost — MDL без TVA за единицу, coefficient, vatPct) + пометки.
// Движок calculateProject не меняется.
// =========================================

(function () {
    "use strict";

    // Выработка СЭС, кВт·ч в год на кВтп панелей — осторожная база для оффера и окупаемости
    // (решение пользователя 2026-11-04; норма yieldKwhPerKwp базы ставок больше не используется)
    const YIELD_KWH_PER_KWP = 1100;

    function rb() {
        return window.RATEBOOK_ACTIVE || window.RATEBOOK;
    }

    function vatDivisor(rate) {
        if (rate.vat === "incl") return 1 + rb().vatPct / 100;
        if (rate.vat === "incl21") return 1.21;
        return 1;
    }

    // Цена ставки за единицу в MDL без TVA. kw — для ставок вида {base, perKw}.
    function netMdl(rateId, kw) {
        const rate = rb().rates[rateId];
        if (!rate) throw new Error("Нет ставки " + rateId);
        let price = rate.price;
        if (price && typeof price === "object") {
            price = Number(price.base || 0) + Number(price.perKw || 0) * Number(kw || 0);
        }
        const fx = Number(rb().fx[rate.cur] || 1);
        return Number(price) * fx / vatDivisor(rate);
    }

    function pickStd(sizes, value) {
        for (const size of sizes) {
            if (size >= value) return size;
        }
        return sizes[sizes.length - 1];
    }

    function round2(x) {
        return Math.round(x * 100) / 100;
    }

    function fmtKw(kw) {
        return kw >= 1000 ? `${round2(kw / 1000)} MW` : `${round2(kw)} kW`;
    }

    function fmtKwh(kwh) {
        return kwh >= 1000 ? `${round2(kwh / 1000)} MWh` : `${round2(kwh)} kWh`;
    }

    function parseRateDate(text) {
        const m = String(text || "").match(/(\d{2})\.(\d{4})/);
        if (m) return new Date(Number(m[2]), Number(m[1]) - 1, 15);
        const y = String(text || "").match(/(\d{4})/);
        if (y) return new Date(Number(y[1]), 5, 30);
        return null;
    }

    const IMPORTED = new Set(["pv_module_wp", "inv_ongrid", "inv_hybrid", "bat_lv_kwh", "ci_cabinet", "container_kwh", "pcs_kw", "ems_ci", "mount_roof_kwp", "mount_ground_kwp"]);

    // Блок оффера (section): pv — солнечная станция, bess — аккумулятор / BESS.
    // Ставки, которые бывают только у накопителя, — в блоке BESS. Общие работы (проект, сдача,
    // линия и оборудование СН) — в блоке СЭС: блок BESS показывает, сколько добавляет батарея.
    const BESS_RATES = new Set(["foundation_design", "foundation_design_small", "bat_lv_kwh", "ci_cabinet", "ems_ci", "container_kwh", "pcs_kw",
        "ac_dc_home_bess", "grounding_cab", "fire_post", "dc_cable_185", "lug_185", "small_mat_mwh", "lightning_set", "lv_cable_m", "corrugated_90",
        "foundation_m3", "geodesy", "site_m2", "gravel_t", "crane_h", "crane_km", "crane_cw", "lowboy_km",
        "home_bess_install", "cabinet_install", "bess_install_mwh", "lv_cable_lay_m", "bess_comm_ci", "ecology",
        "bess_freight_kwh", "bess_eco_kwh", "foundation_design_unit", "mv_feeder_cell"]);

    // TVA работ (ст. 103 ч. (1) п. 30 НК; проверено по legis.md 2026-10-30 — knowledge/norms/tva-scutire-montaj-sre.md):
    // строительно-монтажные работы станции на ВИЭ — scutit (0%), в том числе дома и на собственное потребление;
    // накопитель — не станция (Закон 164/2025, ст. 2 п. 64): его монтаж и стройка — 20%, как и услуги
    // (проект, геодезия, испытания, сдача) и товар (щебень). Пусконаладка СН своей бригадой — часть монтажа станции.
    const PV_EXEMPT_WORKS = {
        civil: new Set(["foundation_m3", "site_m2", "trench_m", "site_prep_pv_kwp"]),
        commissioning: new Set(["mv_connect", "rza_comm_cell", "shot_comm"])
    };
    // работы, которые бывают только у накопителя: 20% на любом листе (и в «+ Позиция» на листе СЭС)
    const BESS_WORKS = new Set(["home_bess_install", "cabinet_install", "bess_install_mwh", "bess_comm_ci", "bess_supervision_2500", "gotion_fat_sat"]);
    function workVat(cat, rateId, section, vatPct) {
        if (section === "bess" || BESS_WORKS.has(rateId)) return vatPct;
        if (cat === "electrical") return 0;
        return PV_EXEMPT_WORKS[cat] && PV_EXEMPT_WORKS[cat].has(rateId) ? 0 : vatPct;
    }

    // =========================================
    // ПОДБОР ОБОРУДОВАНИЯ ПО МОДЕЛЯМ (RATEBOOK.equipment; цены — из файла импорта)
    // Инвертор, аккумулятор и аксессуары — самый дешёвый подходящий вариант
    // по уровню цены RATEBOOK.equipmentLevel; бренд и модели можно выбрать вручную.
    // Модели куплены в Молдове — в «импорт и таможня» не входят.
    // =========================================
    // Sigenergy — только выбором бренда: в «Авто» не участвует (2026-11-10)
    // KSTAR — тоже только выбором бренда (2026-12-10): прайс из Роттердама, к цене добавляются доставка и таможня
    const BRAND_FAMS = { auto: ["luna", "lv", "hv", "grid"], huawei: ["luna", "grid"], solis: ["lv", "hv"], sigen: ["sigen"], kstar: ["kstar"], market: [] };
    // Инвертор может быть до 5% меньше расчётной мощности (панели ÷ 1,15): перегруз DC/AC до ≈ 1,2
    const KW_TOL = 0.95;

    function eqAll() {
        return Object.entries(rb().equipment || {}).map(([id, e]) => ({ id, ...e }));
    }

    function eqGet(id) {
        const e = (rb().equipment || {})[id];
        return e ? { id, ...e } : null;
    }

    // Цена модели за шт в MDL без TVA по выбранному уровню; 0 — цены нет
    function eqNet(e, raw) {
        const lvl = rb().equipmentLevel || "angro";
        const p = e.price;
        const v = raw != null ? raw : (p && typeof p === "object" ? Number(p[lvl] ?? p.angro) : Number(p));
        if (!(v > 0)) return 0;
        const fx = Number(rb().fx[e.cur || "MDL"] || 1);
        return v * fx / (e.vat === "excl" ? 1 : 1 + rb().vatPct / 100);
    }

    function eqLabel(e) {
        return `${e.brand} ${e.model}`;
    }

    // Модули поровну по стойкам; у LUNA цена модуля ниже, когда в стойке их больше
    function stackSplit(n, perStack) {
        const stacks = Math.max(1, Math.ceil(n / perStack - 1e-9));
        const sizes = [];
        for (let s = 0; s < stacks; s++) sizes.push(Math.floor(n / stacks) + (s < n % stacks ? 1 : 0));
        return sizes;
    }

    // Батарея семейства на ёмкость kwh: [{e, n, unitCost}], ёмкость, цена
    function batterySet(fam, kwh, phases, choiceId) {
        const all = eqAll().filter(e => e.fam === fam && eqNet(e) > 0);
        if (fam === "luna") {
            const mod = all.find(e => e.kind === "bat");
            const pm = all.find(e => e.kind === "batpm");
            const guard = all.find(e => e.kind === "guard" && e.phases === (phases === 1 ? 1 : 3));
            if (!mod || !pm) return null;
            const n = Math.max(1, Math.ceil(kwh / mod.kwh - 1e-9));
            const sizes = stackSplit(n, mod.perStack || 3);
            const disc = eqNet(mod, mod.stackDiscount || 0);
            const modCost = sizes.reduce((s, k) => s + k * (eqNet(mod) - disc * (k - 1)), 0);
            const parts = [{ e: mod, n, unitCost: modCost / n }, { e: pm, n: sizes.length }];
            if (guard) parts.push({ e: guard, n: 1 });
            return { fam, parts, kwh: n * mod.kwh, stacks: sizes.length, cost: parts.reduce((s, p) => s + p.n * (p.unitCost ?? eqNet(p.e)), 0) };
        }
        if (fam === "lv") {
            let best = null;
            all.filter(e => e.kind === "bat" && (!choiceId || e.id === choiceId)).forEach(e => {
                const n = Math.max(1, Math.ceil(kwh / e.kwh - 1e-9));
                const cost = n * eqNet(e);
                if (!best || cost < best.cost - 0.5 || (Math.abs(cost - best.cost) <= 0.5 && n < best.parts[0].n)) {
                    best = { fam, parts: [{ e, n }], kwh: n * e.kwh, stacks: n, cost };
                }
            });
            return best;
        }
        if (fam === "hv") {
            const mod = all.find(e => e.kind === "bat");
            const bdu = all.find(e => e.kind === "batpm");
            if (!mod || !bdu) return null;
            const n = Math.max(mod.minPerStack || 1, Math.ceil(kwh / mod.kwh - 1e-9));
            const stacks = Math.ceil(n / (mod.perStack || 15) - 1e-9);
            const parts = [{ e: mod, n }, { e: bdu, n: stacks }];
            return { fam, parts, kwh: n * mod.kwh, stacks, cost: parts.reduce((s, p) => s + p.n * eqNet(p.e), 0) };
        }
        return null;
    }

    // Инверторы на мощность need: один тип × n или крупный × k + один меньший того же бренда (не меньше 1/5 крупного).
    // Сравнение: цена + 4% за каждый лишний инвертор (монтаж, защита, кабели) → меньше запас.
    function inverterCombo(cands, need, maxUnits) {
        let best = null;
        const consider = parts => {
            const cost = parts.reduce((s, p) => s + p.n * eqNet(p.e), 0);
            const kw = parts.reduce((s, p) => s + p.n * p.e.kw, 0);
            const units = parts.reduce((s, p) => s + p.n, 0);
            if (kw + 1e-9 < need * KW_TOL || units > maxUnits) return;
            const rank = cost * (1 + 0.04 * (units - 1));
            if (!best || rank < best.rank - 0.5 || (Math.abs(rank - best.rank) <= 0.5 && kw < best.kw)) {
                best = { parts, cost, kw, units, rank };
            }
        };
        cands.forEach(a => {
            const n = Math.max(1, Math.ceil(need * KW_TOL / a.kw - 1e-9));
            consider([{ e: a, n }]);
            for (let k = 1; k < n; k++) {
                const rest = need * KW_TOL - k * a.kw;
                cands.forEach(b => { if (b.id !== a.id && b.kw < a.kw && b.kw >= a.kw / 5 && b.brand === a.brand && b.kw + 1e-9 >= rest) consider([{ e: a, n: k }, { e: b, n: 1 }]); });
            }
        });
        return best;
    }

    const fmtNum = x => String(round2(x)).replace(".", ",");

    // Sigenergy C&I (бренд «Sigenergy», 2026-11-10): гибриды M1 50–125 кВт, СЭС садится на них же.
    // Серия: цель «Резерв» — HYB Backup, иначе HYA; выбранный вручную инвертор задаёт модель и серию.
    // Батарея — наборы SigenStack, не больше одного на инвертор (4–21 модулей BAT 12.0, даташит M1-HYA):
    // ёмкость больше 253 кВт·ч × инверторы — инверторов больше. Наборы одного размера; при резерве — на каждом инверторе.
    // Накопитель — только 0,4 кВ или до порога контейнеров (sigenBess); иначе BESS считается как без бренда, СЭС — на HYA.
    // Бизнес «СЭС + BESS» — два листа. Лист СЭС на Sigen (pvForBess — рядом вариант BESS на Sigen): серия — по цели.
    // Лист BESS на Sigen рядом с листом СЭС на Sigen (pvSigen — его инверторы): наборы садятся только на них,
    // своих инверторов у листа BESS нет (решение пользователя 2026-12-10: мощность BESS — инверторы СЭС, отдельных
    // инверторов не ставим). Лист СЭС рядом с такими вариантами (pvBess — их ёмкость) берёт инверторов не меньше,
    // чем наборов на самый ёмкий вариант: на инвертор — один набор.
    function selectSigen(p, out, inv, chosenInv, chosenBat) {
        if (p.seg !== "biz") {
            if (p.hasPv || p.hasBess) out.warnings.push("Sigenergy C&I — только для бизнеса (3 фазы, от 50 кВт): посчитано по рыночной ставке.");
            return out;
        }
        const bess = p.hasBess && p.sigenBess;
        const sets = eqAll().filter(e => e.fam === "sigen" && e.kind === "bat" && eqNet(e) > 0).sort((a, b) => a.kwh - b.kwh);
        if (bess && !sets.length) out.warnings.push("Нет цен наборов SigenStack — накопитель посчитан без Sigen.");
        const withBat = bess && sets.length > 0;
        if (!withBat && !p.hasPv) return out;
        const onPv = withBat && !p.hasPv ? (p.pvSigen || []).map(x => ({ e: eqGet(x.id), n: Number(x.n) || 0 })).filter(x => x.e && x.e.fam === "sigen" && x.n > 0) : [];
        const hostOnly = onPv.length > 0;
        const pvUnits = onPv.reduce((s, x) => s + x.n, 0);
        const backup = chosenInv ? !!chosenInv.backup : onPv.length ? !!onPv[0].e.backup : (withBat || p.pvForBess) && p.goal === "backup";
        const cands = inv.filter(e => !!e.backup === backup);
        const need = Math.max(withBat ? p.bessKw : 0, p.hasPv ? p.pvAcKw : 0);
        const maxSet = sets.length ? sets[sets.length - 1].kwh : 0;
        const minUnits = withBat ? Math.max(1, Math.ceil(p.bessKwh / maxSet - 1e-9)) : 1;
        // лист СЭС: наборов на самый ёмкий вариант BESS рядом (выбранный там набор или самый большой)
        const setOf = b => { const e = b.bat ? eqGet(b.bat) : null; return e && e.fam === "sigen" && e.kind === "bat" ? e.kwh : maxSet; };
        const pvMin = !withBat && p.hasPv && maxSet > 0 ? Math.max(1, ...(p.pvBess || []).map(b => Math.ceil(b.kwh / setOf(b) - 1e-9))) : 1;
        // инверторы на мощность needKw, не меньше minN штук
        const buy = (needKw, minN) => {
            if (chosenInv) {
                const n = Math.max(minN, Math.ceil(needKw * KW_TOL / chosenInv.kw - 1e-9));
                return n > 0 ? { parts: [{ e: chosenInv, n }], kw: n * chosenInv.kw, units: n, cost: n * eqNet(chosenInv) } : null;
            }
            let c = needKw > 0 ? inverterCombo(cands, needKw, 999) : null;
            if (minN > 0 && (!c || c.units < minN)) {
                // ёмкость не помещается на эти инверторы — столько инверторов, сколько наборов, самые дешёвые подходящие
                const fit = cands.filter(e => e.kw * minN + 1e-9 >= needKw * KW_TOL).sort((a, b) => eqNet(a) - eqNet(b))[0];
                if (fit) c = { parts: [{ e: fit, n: minN }], kw: minN * fit.kw, units: minN, cost: minN * eqNet(fit) };
            }
            return c;
        };
        // наборы на инверторах листа СЭС — своих инверторов нет; иначе — инверторы на мощность и ёмкость
        const combo = hostOnly ? null : buy(need, withBat ? minUnits : pvMin);
        out.invOptions = hostOnly ? [] : inv.slice();
        if (!combo && !hostOnly) return out;
        out.family = "sigen";
        if (combo && combo.kw + 1e-9 < need * KW_TOL) out.warnings.push(`Инверторы Sigen — ${round2(combo.kw)} кВт, а нужно ≈ ${round2(need)} кВт.`);
        if (!withBat) {
            out.pvInv = combo;
            const plain = pvMin > 1 ? buy(need, 1) : null;
            if (plain && plain.units < combo.units) {
                // вариант BESS, которому нужно больше всего инверторов
                const top = p.pvBess.slice().sort((a, b) => b.kwh / setOf(b) - a.kwh / setOf(a))[0];
                out.warnings.push(`Инверторов Sigen — ${combo.units}: накопитель ${fmtNum(top.kwh)} кВт·ч листа BESS садится на инверторы СЭС, на инвертор — один набор SigenStack (до ${fmtNum(setOf(top))} кВт·ч).`);
            }
            return out;
        }
        if (p.shared && p.pvBrand && p.pvBrand !== "sigen") {
            out.warnings.push(`Лист СЭС — не на Sigenergy: гибридные инверторы Sigen посчитаны на листе BESS. Чтобы наборы сели на инверторы СЭС, на листе СЭС выбери Sigenergy или «Авто».`);
        }
        // набор: выбранный вручную — сколько нужно на ёмкость; иначе самый дешёвый из m одинаковых наборов (m ≤ инверторов).
        // Мощность накопителя — только инверторы с набором (крупные первыми): их должно хватать на «BESS, кВт»
        const unitKw = [...onPv, ...(combo ? combo.parts : [])].flatMap(x => Array(x.n).fill(x.e.kw)).sort((a, b) => b - a);
        const units = unitKw.length;
        const kwOf = m => unitKw.slice(0, m).reduce((s, k) => s + k, 0);
        let mPow = 1;
        while (mPow < units && kwOf(mPow) + 1e-9 < p.bessKw * KW_TOL) mPow++;
        const mMin = backup ? units : mPow;
        const chosenSet = chosenBat && chosenBat.fam === "sigen" && chosenBat.kind === "bat" ? chosenBat : null;
        let bat = null;
        const consider = (e, m) => {
            const cost = m * eqNet(e);
            if (!bat || cost < bat.cost - 0.5 || (Math.abs(cost - bat.cost) <= 0.5 && m < bat.stacks)) {
                bat = { fam: "sigen", parts: [{ e, n: m }], kwh: m * e.kwh, stacks: m, cost };
            }
        };
        if (chosenSet) {
            const m = Math.max(mMin, Math.ceil(p.bessKwh / chosenSet.kwh - 1e-9));
            consider(chosenSet, hostOnly ? Math.min(units, m) : m);
        }
        else {
            for (let m = mMin; m <= units; m++) {
                const e = sets.find(s => m * s.kwh + 1e-9 >= p.bessKwh);
                if (e) consider(e, m);
            }
            // ёмкость не помещается на инверторы листа СЭС — самый большой набор на каждый
            if (!bat && hostOnly) consider(sets[sets.length - 1], units);
        }
        if (!bat) return out;
        bat.kw = kwOf(bat.stacks);
        out.hybInv = combo;
        out.battery = bat;
        out.topology = "hv";
        out.pvOnHybrid = !!p.hasPv;
        out.sigenOnPv = pvUnits;
        if (hostOnly) {
            out.warnings.push(`Наборы SigenStack (${bat.stacks}) — на инверторы Sigen листа СЭС (${pvUnits} шт, ${fmtNum(unitKw.reduce((s, k) => s + k, 0))} кВт); своих инверторов на листе BESS нет.`);
            if (bat.kwh + 0.5 < p.bessKwh) out.warnings.push(`Ёмкость ${fmtNum(p.bessKwh)} кВт·ч не помещается на инверторы листа СЭС (на инвертор — один набор): посчитано ${fmtNum(bat.kwh)} кВт·ч. Больше ёмкости — больше инверторов Sigen на листе СЭС.`);
            if (bat.kw + 1e-9 < p.bessKw * KW_TOL) out.warnings.push(`Мощность BESS — ${fmtNum(bat.kw)} кВт: инверторы листа СЭС с наборами (в поле — ${fmtNum(p.bessKw)} кВт). Своих инверторов накопителю не ставим.`);
        }
        out.batOptions = sets.map(e => ({ id: e.id, label: `${eqLabel(e)} ${e.kwh} кВт·ч · ${Math.round(eqNet(e)).toLocaleString("ru-RU")} MDL без TVA` }));
        if (bat.stacks > units) out.warnings.push(`Наборов SigenStack (${bat.stacks}) больше, чем инверторов (${units}): на инвертор — не больше одного набора (до 21 модуля). Выбери набор крупнее.`);
        out.warnings.push("Sigenergy: входит ли Battery Controller в наборы SigenStack и что цены прайса — с TVA, сверить с поставщиком.");
        return out;
    }

    // KSTAR C&I (бренд «KSTAR», 2026-12-10): гибриды KAC40/50/125DP2 (PV + батарея + резерв), к каждому — не больше
    // одного батарейного шкафа из совместимых (поле inv модели шкафа — комплекты прайса KSTAR: KAC40 — BC80;
    // KAC50 — BC100/107/120; KAC125 — BC200…BC260, BC260DLE, BIS260E; BIS260E для помещений — только вручную).
    // Шкафы одной модели; мощность пары —
    // меньшее из инвертора и 0,5C шкафа. Шкафы стоят отдельно, на фундаменте — топология «cabinet».
    // Лист СЭС на KSTAR — гибриды KAC без батарей. Лист BESS на KSTAR рядом с ним (pvSigen — его инверторы):
    // шкафы садятся только на совместимые инверторы СЭС, своих инверторов у листа BESS нет (2026-12-10, как у Sigen).
    // Лист СЭС рядом с такими вариантами (pvBess) берёт инверторы, на которые их шкафы помещаются по ёмкости и мощности.
    // Выбор: самый дешёвый вариант (шкафы + свои инверторы); выбранные вручную инвертор и шкаф его ограничивают.
    function selectKstar(p, out, inv, chosenInv, chosenBat) {
        if (p.seg !== "biz") {
            if (p.hasPv || p.hasBess) out.warnings.push("KSTAR C&I — только для бизнеса (3 фазы): посчитано по рыночной ставке.");
            return out;
        }
        const bess = p.hasBess && p.sigenBess;
        const cabs = eqAll().filter(e => e.fam === "kstar" && e.kind === "bat" && eqNet(e) > 0).sort((a, b) => a.kwh - b.kwh || eqNet(a) - eqNet(b));
        if (bess && !cabs.length) out.warnings.push("Нет цен батарейных шкафов KSTAR — накопитель посчитан без KSTAR.");
        const withBat = bess && cabs.length > 0;
        if (!withBat && !p.hasPv) return out;
        const fits = (i, c) => (c.inv || []).includes(i.id);
        const pairKw = (i, c) => Math.min(i.kw, c.kwh * (c.cRate || 0.5));
        // шкафы варианта BESS: выбранный там вручную или любые, кроме шкафа для помещений (BIS260E — только вручную)
        const cabsFor = bat => { const e = bat ? eqGet(bat) : null; return e && e.fam === "kstar" && e.kind === "bat" ? [e] : cabs.filter(c => !c.indoor); };
        // СЭС без накопителя: гибриды KAC как сетевые инверторы
        if (!withBat) {
            const nOf = (a, n) => ({ parts: [{ e: a, n }], kw: n * a.kw, units: n, cost: n * eqNet(a) });
            let combo = chosenInv ? nOf(chosenInv, Math.max(1, Math.ceil(p.pvAcKw * KW_TOL / chosenInv.kw - 1e-9))) : inverterCombo(inv, p.pvAcKw, 999);
            // рядом варианты BESS на KSTAR (pvBess): их шкафы садятся на эти инверторы — по одному на инвертор. Нужно уместить
            // ёмкость и мощность: «= инверторы СЭС» (kw 0) — все инверторы, своё число — не больше их
            // (шкаф, выбранный вручную, — только по ёмкости)
            const bessList = p.pvBess || [];
            const hosts = (units, b) => cabsFor(b.bat).some(c => {
                const h = units.filter(i => fits(i, c));
                const all = units.reduce((s, i) => s + i.kw, 0);
                const kw = b.bat ? 0 : b.kw > 0 ? Math.min(b.kw, all) : all;
                return h.length * c.kwh + 1e-6 >= b.kwh && h.reduce((s, i) => s + pairKw(i, c), 0) + 1e-9 >= kw * KW_TOL;
            });
            const unitsOf = cb => cb.parts.flatMap(x => Array(x.n).fill(x.e));
            if (bessList.length && cabs.length && !(combo && bessList.every(b => hosts(unitsOf(combo), b)))) {
                // не помещаются — одна модель a: штук на мощность СЭС и на ёмкость самого ёмкого варианта,
                // шкаф отдаёт всю мощность инвертора (0,5C). Выбор — по цене инверторов и шкафов этого варианта
                let pick = null;
                (chosenInv ? [chosenInv] : inv).forEach(a => {
                    const nPow = Math.max(1, Math.ceil(p.pvAcKw * KW_TOL / a.kw - 1e-9));
                    let n = nPow, cabCost = 0;
                    for (const b of bessList) {
                        const opts = cabsFor(b.bat).filter(c => fits(a, c) && (b.bat || pairKw(a, c) + 1e-9 >= a.kw * KW_TOL))
                            .map(c => { const m = Math.ceil(b.kwh / c.kwh - 1e-9); const nn = Math.max(nPow, m); return { m: nn, cost: nn * eqNet(a) + nn * eqNet(c), cc: nn * eqNet(c) }; })
                            .sort((x, y) => x.cost - y.cost);
                        if (!opts.length) return;
                        n = Math.max(n, opts[0].m);
                        cabCost = Math.max(cabCost, opts[0].cc);
                    }
                    const cost = n * eqNet(a) + cabCost;
                    if (!pick || cost < pick.cost - 0.5) pick = { a, n, cost };
                });
                if (pick) {
                    combo = nOf(pick.a, pick.n);
                    const kwh = Math.max(...bessList.map(b => b.kwh));
                    out.warnings.push(`Инверторы KSTAR — ${pick.n} × ${eqLabel(pick.a)}: накопитель ${fmtNum(kwh)} кВт·ч листа BESS садится на инверторы СЭС, на инвертор — один шкаф.`);
                }
            }
            if (!combo) return out;
            out.invOptions = inv.slice();
            out.family = "kstar";
            out.pvInv = combo;
            return out;
        }
        const onPv = !p.hasPv ? (p.pvSigen || []).map(x => ({ e: eqGet(x.id), n: Number(x.n) || 0 })).filter(x => x.e && x.e.fam === "kstar" && x.n > 0) : [];
        const pvUnits = onPv.flatMap(x => Array(x.n).fill(x.e)).sort((a, b) => b.kw - a.kw);
        // шкафы на инверторах листа СЭС — своих инверторов нет (ни на ёмкость, ни на мощность)
        const hostOnly = pvUnits.length > 0;
        const chosenCab = chosenBat && chosenBat.fam === "kstar" && chosenBat.kind === "bat" ? chosenBat : null;
        // шкаф для помещений (BIS260E) — только выбором вручную
        const cabList = chosenCab ? [chosenCab] : cabs.filter(c => !c.indoor);
        const ownList = hostOnly ? [] : chosenInv ? [chosenInv] : inv;
        out.invOptions = ownList.slice();
        if (!hostOnly && p.shared && p.pvBrand && p.pvBrand !== "kstar") {
            out.warnings.push(`Лист СЭС — не на KSTAR: гибридные инверторы KAC посчитаны на листе BESS. Чтобы шкафы сели на инверторы СЭС, на листе СЭС выбери KSTAR или «Авто».`);
        }
        let best = null;
        cabList.forEach(c => {
            const host = pvUnits.filter(i => fits(i, c));
            const mKwh = Math.max(1, Math.ceil(p.bessKwh / c.kwh - 1e-9));
            // k шкафов — на инверторы листа СЭС, o — на свои инверторы модели a.
            // Только инверторы СЭС: не хватило ёмкости или мощности — сколько поместилось (short — недобор кВт·ч)
            const tryOwn = a => {
                let k = Math.min(host.length, mKwh);
                let o = a ? mKwh - k : 0;
                if (mKwh > k && !a && !hostOnly) return;
                const pow = () => host.slice(0, k).reduce((s, i) => s + pairKw(i, c), 0) + (a ? o * pairKw(a, c) : 0);
                while (pow() + 1e-9 < p.bessKw * KW_TOL) {
                    if (k < host.length) k++;
                    else if (a) o++;
                    else if (hostOnly) break;
                    else return;
                }
                const m = k + o;
                const short = Math.max(0, p.bessKwh - m * c.kwh);
                const cost = m * eqNet(c) + (a ? o * eqNet(a) : 0);
                const better = !best || short < best.short - 0.5 || (Math.abs(short - best.short) <= 0.5
                    && (cost < best.cost - 0.5 || (Math.abs(cost - best.cost) <= 0.5 && m < best.m)));
                if (better) best = { c, a: o > 0 ? a : null, k, o, m, cost, short, kw: pow() };
            };
            if (host.length) tryOwn(null);
            ownList.filter(a => fits(a, c)).forEach(tryOwn);
        });
        // список шкафов для выбора — подходящие к инверторам расчёта
        const invIds = new Set([...pvUnits, ...ownList].map(i => i.id));
        out.batOptions = cabs.filter(c => (c.inv || []).some(id => invIds.has(id))).map(c => ({
            id: c.id,
            label: `${eqLabel(c)} ${String(c.kwh).replace(".", ",")} кВт·ч → ${(c.inv || []).map(id => (eqGet(id) || {}).model).filter(Boolean).join(", ")} · ${Math.round(eqNet(c)).toLocaleString("ru-RU")} MDL без TVA`
        }));
        if (!best) {
            const pvModels = uniq(pvUnits).map(eqLabel).join(", ");
            const why = hostOnly ? `${chosenCab ? eqLabel(chosenCab) + " не подходит" : "нет шкафа, подходящего"} к инверторам листа СЭС (${pvModels})`
                : chosenCab && chosenInv && !fits(chosenInv, chosenCab) ? `${eqLabel(chosenCab)} не подходит к ${eqLabel(chosenInv)}` : "нет подходящего комплекта инвертор + шкаф";
            out.warnings.push(`KSTAR: ${why} — накопитель посчитан по рыночной ставке шкафа.`);
            return out;
        }
        const parts = best.a ? [{ e: best.a, n: best.o }] : [];
        // один лист со СЭС и накопителем: инверторов с батареей не хватает на СЭС — добавить гибриды без шкафов
        let extra = null;
        if (p.hasPv) {
            const kw0 = parts.reduce((s, x) => s + x.n * x.e.kw, 0);
            const rest = p.pvAcKw * KW_TOL - kw0;
            if (rest > 1e-9) {
                extra = inverterCombo(inv, rest / KW_TOL, 999);
                if (extra) extra.parts.forEach(x => {
                    const same = parts.find(y => y.e.id === x.e.id);
                    if (same) same.n += x.n; else parts.push({ ...x });
                });
            }
        }
        const units = parts.reduce((s, x) => s + x.n, 0);
        out.family = "kstar";
        out.hybInv = units ? { parts, kw: parts.reduce((s, x) => s + x.n * x.e.kw, 0), units, cost: parts.reduce((s, x) => s + x.n * eqNet(x.e), 0) } : null;
        out.battery = { fam: "kstar", parts: [{ e: best.c, n: best.m }], kwh: best.m * best.c.kwh, stacks: best.m, kw: best.kw, cost: best.m * eqNet(best.c) };
        out.topology = "cabinet";
        out.pvOnHybrid = !!p.hasPv;
        out.kstarOnPv = best.k;
        // инверторов KAC в системе: на листе СЭС и свои — от двух нужен EMS01D
        out.kstarUnits = pvUnits.length + units;
        if (hostOnly) {
            out.warnings.push(`Шкафы KSTAR (${best.k}) — на инверторы KAC листа СЭС (${pvUnits.length} шт, ${fmtNum(pvUnits.reduce((s, i) => s + i.kw, 0))} кВт); своих инверторов на листе BESS нет.`);
            if (best.short > 0.5) out.warnings.push(`Ёмкость ${fmtNum(p.bessKwh)} кВт·ч не помещается на инверторы листа СЭС (на инвертор — один шкаф): посчитано ${fmtNum(best.m * best.c.kwh)} кВт·ч. Больше ёмкости — больше инверторов KAC на листе СЭС.`);
            if (best.kw + 1e-9 < p.bessKw * KW_TOL) out.warnings.push(`Мощность BESS — ${fmtNum(best.kw)} кВт: инверторы листа СЭС со шкафами (в поле — ${fmtNum(p.bessKw)} кВт). Своих инверторов накопителю не ставим.`);
        } else if (best.kw + 1e-9 < p.bessKw * KW_TOL) out.warnings.push(`KSTAR: мощность накопителя ${fmtNum(best.kw)} кВт, а нужно ≈ ${fmtNum(p.bessKw)} кВт.`);
        const capped = best.c.kwh * (best.c.cRate || 0.5);
        if ([...pvUnits.slice(0, best.k), ...(best.a ? [best.a] : [])].some(i => capped + 1e-9 < i.kw)) {
            out.warnings.push(`Шкаф ${eqLabel(best.c)} (0,5C) отдаёт до ${fmtNum(capped)} кВт — меньше мощности инвертора.`);
        }
        out.warnings.push("KSTAR — цены EXW/FCA Роттердам без TVA: доставка и таможня — в строке «Доставка импорта и таможня». Сверить срок прайса и наличие с KSTAR.");
        return out;
    }

    // p: {seg, hasPv, hasBess, pvAcKw, homeKw, bessKw, bessKwh, phases, brand, invChoice, batChoice, smallBiz, cabinetCost, sigenBess, goal,
    //     pvForBess, pvSigen, pvBess, shared, pvBrand}
    // → {hybInv, battery, pvInv, topology, family, invOptions, batOptions, warnings}
    //   hybInv — гибридный инвертор с батареей (дом; малый BESS бизнеса), pvInv — сетевые инверторы СЭС
    function selectEquipment(p) {
        const out = { hybInv: null, battery: null, pvInv: null, topology: null, family: "", invOptions: [], batOptions: [], warnings: [] };
        const brand = BRAND_FAMS[p.brand] ? p.brand : "auto";
        const fams = BRAND_FAMS[brand];
        if (!fams.length || !Object.keys(rb().equipment || {}).length) return out;
        const phases = p.seg === "home" && Number(p.phases) === 1 ? 1 : 3;
        const inv = eqAll().filter(e => e.kind === "inv" && eqNet(e) > 0 && fams.includes(e.fam) && e.phases === phases);
        // выбор вручную действует, только если модель подходит к этому расчёту (бренд, фазы)
        let chosenInv = p.invChoice ? eqGet(p.invChoice) : null;
        let chosenBat = p.batChoice && p.batChoice !== "cabinet" ? eqGet(p.batChoice) : null;
        if (chosenInv && !inv.some(e => e.id === chosenInv.id)) { chosenInv = null; out.ignoredInv = true; }
        if (chosenBat && !fams.includes(chosenBat.fam)) { chosenBat = null; out.ignoredBat = true; }
        const one = e => ({ parts: [{ e, n: 1 }], kw: e.kw, units: 1, cost: eqNet(e) });
        const tag = x => `${Math.round(x).toLocaleString("ru-RU")} MDL без TVA`;
        if (brand === "sigen" || brand === "kstar") {
            (brand === "sigen" ? selectSigen : selectKstar)(p, out, inv, chosenInv, chosenBat);
            const usedS = (c, id) => !!c && c.parts.some(x => x.e.id === id);
            if (chosenInv && !usedS(out.hybInv, chosenInv.id) && !usedS(out.pvInv, chosenInv.id)) out.ignoredInv = true;
            if (chosenBat && !usedS(out.battery, chosenBat.id)) out.ignoredBat = true;
            return out;
        }

        // ---------- гибрид с батареей: дом с батареей или малый BESS бизнеса (0,4 кВ, до 50 кВт) ----------
        const homeBess = p.seg === "home" && p.hasBess;
        const bizSmall = p.seg === "biz" && p.hasBess && p.smallBiz;
        let pvOnHybrid = false;
        if (homeBess || bizSmall) {
            // бизнес: Solis LV (до 15 кВт) + Dyness LV или Solis HV + STACK280 (LV для бизнеса — с 2026-11-05)
            const famList = (homeBess ? ["luna", "lv"] : ["lv", "hv"]).filter(f => fams.includes(f));
            const hybChoice = chosenInv && famList.includes(chosenInv.fam) ? chosenInv : null;
            const hybBat = chosenBat && famList.includes(chosenBat.fam) ? chosenBat : null;
            if (homeBess && chosenInv && !hybChoice) { out.ignoredInv = true; chosenInv = null; }
            if (chosenBat && !hybBat) { out.ignoredBat = true; chosenBat = null; }
            const variants = [];
            famList.forEach(fam => {
                const cands = inv.filter(e => e.fam === fam);
                // у бизнеса СЭС садится на гибрид, если влезает; иначе у неё свои сетевые инверторы
                const maxKw = Math.max(0, ...cands.map(e => e.kw));
                const need = homeBess ? p.homeKw : (Math.max(p.bessKw, p.pvAcKw) <= maxKw ? Math.max(p.bessKw, p.pvAcKw) : p.bessKw);
                // LV-гибрид у бизнеса — только когда СЭС садится на него же (или выбран вручную):
                // сетевой инвертор рядом с ним делит zero export с гибридом, и батарея может не заряжаться
                if (!homeBess && fam === "lv" && p.hasPv && need < p.pvAcKw && !(hybChoice && hybChoice.fam === "lv")) return;
                const fit = cands.filter(e => e.kw + 1e-9 >= need * KW_TOL);
                out.invOptions.push(...fit);
                const pick = hybChoice && hybChoice.fam === fam ? hybChoice : fit.slice().sort((a, b) => eqNet(a) - eqNet(b))[0];
                if (!pick) return;
                const bat = batterySet(fam, p.bessKwh, phases, hybBat && hybBat.fam === fam ? hybBat.id : "");
                if (!bat) return;
                variants.push({ fam, need, inv: one(pick), bat, cost: eqNet(pick) + bat.cost });
                if (fam === "lv") eqAll().filter(e => e.fam === "lv" && e.kind === "bat" && eqNet(e) > 0)
                    .forEach(e => out.batOptions.push({ id: e.id, label: `${eqLabel(e)} ${e.kwh} кВт·ч · ${tag(eqNet(e))}` }));
                else {
                    const mod = bat.parts[0].e;
                    out.batOptions.push({ id: mod.id, label: `${eqLabel(mod)} — модули по ${String(mod.kwh).replace(".", ",")} кВт·ч · ${tag(eqNet(mod))}` });
                }
            });
            if (bizSmall) out.batOptions.push({ id: "cabinet", label: "Шкаф BESS C&I 100 кВт / 215 кВт·ч (рыночная ставка)" });
            let v = null;
            if (hybChoice) v = variants.find(x => x.fam === hybChoice.fam) || null;
            if (!v && hybBat) v = variants.find(x => x.fam === hybBat.fam) || null;
            if (!v) v = variants.slice().sort((a, b) => a.cost - b.cost)[0] || null;
            // бизнес: шкаф по рыночной ставке, если выбран вручную или если он дешевле
            if (bizSmall && p.batChoice === "cabinet" && !hybChoice) v = null;
            if (v && bizSmall && !hybChoice && !hybBat && brand === "auto" && v.cost > p.cabinetCost) v = null;
            if (v) {
                out.hybInv = v.inv;
                out.battery = v.bat;
                out.family = v.fam;
                out.topology = homeBess ? "home" : "hv";
                pvOnHybrid = homeBess || v.need >= p.pvAcKw;
                out.pvOnHybrid = pvOnHybrid && p.hasPv;
                const ie = v.inv.parts[0].e;
                if (ie.kw + 1e-9 < v.need * KW_TOL) out.warnings.push(`Инвертор ${eqLabel(ie)} — ${ie.kw} кВт, а нужно ≈ ${round2(v.need)} кВт.`);
                if (hybBat && hybBat.fam !== v.fam) out.warnings.push(`${eqLabel(hybBat)} не подходит к ${eqLabel(ie)} — батарея подобрана автоматически.`);
                if (v.fam === "luna" && v.bat.stacks > 2) out.warnings.push(`LUNA2000: ${v.bat.stacks} стойки на один инвертор — сверить с Huawei.`);
                if (v.fam === "hv") out.warnings.push("Dyness STACK280: 3–15 модулей на один SBDU 200 — по данным магазинов, сверить с даташитом и поставщиком.");
            } else if (homeBess) {
                out.warnings.push(`В прайсе нет гибридного инвертора (${phases === 1 ? "1 фаза" : "3 фазы"}) от ${round2(p.homeKw)} кВт с батареей — посчитано по рыночной ставке.`);
            }
        }

        // ---------- сетевые инверторы СЭС ----------
        if (p.hasPv && p.pvAcKw > 0 && !pvOnHybrid && !(homeBess && !out.hybInv)) {
            const pvChoice = !out.hybInv && chosenInv ? chosenInv : null;
            if (!out.hybInv) out.invOptions = inv.slice();
            if (pvChoice) {
                const n = Math.max(1, Math.ceil(p.pvAcKw * KW_TOL / pvChoice.kw - 1e-9));
                out.pvInv = { parts: [{ e: pvChoice, n }], kw: n * pvChoice.kw, units: n, cost: n * eqNet(pvChoice) };
            } else {
                // дому — один инвертор, если такой есть
                out.pvInv = p.seg === "home" ? (inverterCombo(inv, p.pvAcKw, 1) || inverterCombo(inv, p.pvAcKw, 3)) : inverterCombo(inv, p.pvAcKw, 999);
            }
            if (out.pvInv && !out.family) out.family = out.pvInv.parts[0].e.fam;
        }
        out.invOptions = uniq(out.invOptions);
        // выбранная модель не попала в расчёт — интерфейс сбросит выбор на «Авто»
        const used = (c, id) => !!c && c.parts.some(x => x.e.id === id);
        if (chosenInv && !used(out.hybInv, chosenInv.id) && !used(out.pvInv, chosenInv.id)) out.ignoredInv = true;
        if (chosenBat && !used(out.battery, chosenBat.id)) out.ignoredBat = true;
        return out;
    }

    function uniq(list) {
        const seen = new Set();
        return list.filter(e => !seen.has(e.id) && seen.add(e.id)).sort((a, b) => a.kw - b.kw || eqNet(a) - eqNet(b));
    }

    function generate(input) {
        const book = rb();
        const N = book.norms;
        // новые ставки волны 3 (quote) есть только в новой базе; со старой — расчёт как раньше
        const hasPrice = id => { const r = book.rates[id]; return !!(r && r.price != null && r.cur); };
        const seg = input.segment === "home" ? "home" : "biz";
        const product = input.product || "pv_bess";
        // значения, оставшиеся в полях от другого продукта, в расчёт не идут:
        // у СЭС без накопителя «BESS, кВт» (по умолчанию 500) раньше увеличивал проект и трансформатор СН
        const pvKwp = product === "bess" ? 0 : Math.max(0, Number(input.pvKwp) || 0);
        const requestedInverterKw = Math.max(0, Number(input.inverterKw) || 0);
        const bessKwh = product === "pv" ? 0 : Math.max(0, Number(input.bessKwh) || 0);
        const enteredBessKw = product === "pv" ? 0 : Math.max(0, Number(input.bessKw) || 0);
        const homeInverterSizes = [3, 5, 6, 8, 10, 12, 15, 20, 25, 30, 50];
        const homeAutoKw = Math.max(requestedInverterKw || bessKwh / 2, product !== "bess" && pvKwp > 0 ? (requestedInverterKw || pvKwp / 1.15) : 0);
        const bessKw = seg === "home" && product !== "pv"
            ? pickStd(homeInverterSizes, homeAutoKw)
            : enteredBessKw;
        const hasPv = product !== "bess" && pvKwp > 0;
        const defSec = hasPv ? "pv" : "bess";
        // лист BESS рядом со СЭС той же площадки (волна 3, сводка 2.3): линия СН, SCADA и сдача СН — на листе СЭС, здесь не повторяются
        const shared = !!input.sharedWithPv && !hasPv;
        const hasBess = product !== "pv" && bessKwh > 0 && bessKw > 0;
        let voltage = String(input.voltage || "0.4");
        if (seg === "home") voltage = "0.4";
        const mv = voltage !== "0.4";
        const distanceKm = Math.max(0, Number(input.distanceKm) || 0);
        const cableLvM = Math.max(0, Number(input.cableLvM) || 0);
        const cableMvM = mv ? Math.max(0, Number(input.cableMvM) || 0) : 0;
        const mount = input.mount === "ground" ? "ground" : "roof";

        const items = [];
        const warnings = [];
        const info = {};
        const phases = seg === "home" && String(input.phases) === "1" ? 1 : 3;

        // ---------- Подбор моделей из прайса ----------
        const pvAcNeed = hasPv ? (requestedInverterKw || pvKwp / 1.15) : 0;
        // типовые шкафы C&I (рыночная ставка 100 кВт / 215 кВт·ч, модели нет) — в цене долей шкафа, а не целыми
        // (решение пользователя 2026-11-25): 150 кВт / 500 кВт·ч = 2,33 шкафа, а не 3. Не меньше одного шкафа
        const cabShare = Math.max(bessKwh / N.cabinetKwh, bessKw / N.cabinetKw, 1);
        const importK = 1 + (Number(book.rates.import_pct && book.rates.import_pct.price) || 0) / 100;
        const sel = selectEquipment({
            seg, hasPv, hasBess, pvAcKw: pvAcNeed, homeKw: homeAutoKw, bessKw, bessKwh, phases,
            brand: input.eqBrand || "auto", invChoice: input.eqInverter || "", batChoice: input.eqBattery || "",
            smallBiz: seg === "biz" && bessKw <= 50 && bessKwh <= 215 && !(mv && bessKwh >= N.containerFromKwh),
            sigenBess: seg === "biz" && !(mv && bessKwh >= N.containerFromKwh), goal: input.goal || "",
            pvForBess: !!input.pvForBess, pvSigen: Array.isArray(input.pvSigen) ? input.pvSigen : null,
            // лист СЭС: варианты BESS рядом на том же бренде (Sigen / KSTAR) — их наборы и шкафы сядут на инверторы СЭС;
            // накопитель в контейнерах (СН от порога) — без бренда, не в счёт
            pvBess: hasPv && !hasBess && seg === "biz" && Array.isArray(input.pvBess)
                ? input.pvBess.map(b => ({ kwh: Math.max(0, Number(b.kwh) || 0), kw: Math.max(0, Number(b.kw) || 0), bat: String(b.bat || "") }))
                    .filter(b => b.kwh > 0 && !(mv && b.kwh >= N.containerFromKwh))
                : [],
            // лист BESS рядом с листом СЭС: бренд листа СЭС — для подсказки, если он другой
            shared, pvBrand: String(input.pvBrand || ""),
            cabinetCost: (cabShare * netMdl("ci_cabinet") + netMdl("ems_ci")) * importK
        });
        sel.warnings.forEach(w => warnings.push(w));
        // лист СЭС на «Авто» взял бренд варианта BESS рядом (Sigen / KSTAR): накопитель садится на эти инверторы
        if (input.pvBrandAuto && hasPv && (sel.family === "sigen" || sel.family === "kstar")) {
            warnings.push(`Бренд «Авто»: инверторы СЭС — ${sel.family === "sigen" ? "Sigenergy" : "KSTAR"}, как накопитель на листе BESS: его батареи садятся на эти инверторы, отдельных инверторов у накопителя нет.`);
        }

        function addEq(e, quantity, opts = {}) {
            const qty = Number(quantity);
            if (!(qty > 0)) return null;
            const level = (book.equipmentLevels || {})[book.equipmentLevel || "angro"] || "";
            const item = {
                category: "main-equipment",
                name: e.ro,
                nameRu: e.ru,
                unit: "buc",
                quantity: round2(qty),
                cost: round2(opts.unitCost != null ? opts.unitCost : eqNet(e)),
                coefficient: book.coefficients[seg]["main-equipment"] ?? 1.2,
                vatPct: book.vatPct,
                rateId: "eq:" + e.id,
                status: e.status || "opt",
                src: `${e.src} · ${level}`,
                date: e.date,
                auto: true,
                bessPart: !!opts.bessPart,
                section: opts.section || (opts.bessPart ? "bess" : defSec)
            };
            items.push(item);
            return item;
        }
        const addCombo = (combo, section) => combo.parts.forEach(x => addEq(x.e, x.n, { section }));
        const addBattery = bat => bat.parts.forEach(x => addEq(x.e, x.n, { unitCost: x.unitCost, bessPart: true }));

        function add(rateId, quantity, opts = {}) {
            const qty = Number(quantity);
            if (!(qty > 0)) return null;
            const rate = book.rates[rateId];
            const unitCost = opts.unitCost != null ? opts.unitCost : netMdl(rateId, opts.kw);
            const section = opts.section || (BESS_RATES.has(rateId) ? "bess" : defSec);
            const item = {
                category: rate.cat,
                name: opts.name || rate.ro,
                nameRu: opts.nameRu || rate.ru,
                unit: opts.unit || rate.unit,
                quantity: round2(qty),
                cost: round2(unitCost),
                coefficient: book.coefficients[seg][rate.cat] ?? 1.2,
                // работы станции — scutit, работы накопителя — 20% (workVat, 2026-10-30)
                vatPct: workVat(rate.cat, rateId, section, book.vatPct),
                rateId,
                status: opts.status || rate.status,
                src: opts.src || rate.src,
                date: opts.date || rate.date,
                auto: true,
                section
            };
            items.push(item);
            return item;
        }

        // ---------- Топология BESS ----------
        let topology = null;
        let units = 0;
        if (hasBess) {
            if (seg === "home") topology = "home";
            else if (sel.topology === "hv") topology = "hv";
            else if (mv && bessKwh >= N.containerFromKwh) topology = "container";
            else topology = "cabinet";

            const hours = bessKwh / bessKw;
            info.hours = round2(hours);
            if (hours < 0.5 || hours > 6) {
                warnings.push(`Ёмкость/мощность = ${round2(hours)} ч — обычно 1–4 ч. Проверь кВт и кВт·ч.`);
            }
            // текст — по фактическому порогу из норм (раньше писал «2 МВт·ч» при пороге 4 МВт·ч)
            if (seg === "biz" && !mv && bessKwh >= N.containerFromKwh) {
                warnings.push(`${fmtKwh(N.containerFromKwh)} и больше на 0,4 кВ — посчитано ${topology === "hv" ? "на инверторах Sigen" : "шкафами"}. Для такой ёмкости обычно нужно подключение на 10 кВ.`);
            }
        }
        if (seg === "home") {
            if (pvKwp > 10) warnings.push("Дому разрешено до 10 кВт выдачи в сеть (playbook §6). Больше — только без выдачи или на бизнес.");
            if (bessKw > 30 || bessKwh > 60 || pvKwp > 30) warnings.push("Для дома система крупная — проверь сегмент «Бизнес».");
        }
        if (seg === "biz" && !mv && Math.max(bessKw, pvKwp) >= 1000) {
            warnings.push("1 МВт и больше на 0,4 кВ — обычно нужно подключение на 10 кВ. Посчитай вариант на СН.");
        }

        // Станция MV skid из КП вместо строки «PCS за кВт» (2026-11-03, L-0010): в ней уже PCS, трансформатор и RMU,
        // у Sinexcel 2,5 МВт ещё шкаф собственных нужд (aux). Тогда у BESS нет своего трансформатора, КТП и КТП СН,
        // а импорт 7% на PCS заменяет пошлина на станцию. pcsSkid {rateId, units, kw, aux} — из main.js (замена строки PCS).
        const skid = topology === "container" && mv && input.pcsSkid && Number(input.pcsSkid.units) > 0 ? input.pcsSkid : null;
        const skidUnits = skid ? Number(skid.units) : 0;
        if (skid && Number(skid.kw) > 0 && skidUnits * Number(skid.kw) > bessKw * 1.25) {
            warnings.push(`Станция PCS ${fmtKw(skidUnits * Number(skid.kw))} больше мощности BESS ${fmtKw(bessKw)}: проверь вариант меньше — он дешевле.`);
        }
        // BESS на площадке СЭС на СН: одна КТП на площадку, BESS заходит в неё своей ячейкой и кабелем СН
        const bessFeeder = shared && mv && hasBess;
        // наборы SigenStack / шкафы KSTAR на инверторах листа СЭС, своих инверторов у BESS нет: ток идёт через инверторы
        // и трансформатор СЭС — своего трансформатора, ячейки и кабеля СН на листе BESS нет (решение пользователя 2026-12-17)
        const bessOnPvInv = bessFeeder && !!sel.battery && !sel.hybInv && (sel.sigenOnPv > 0 || sel.kstarOnPv > 0);

        // ---------- Проектирование ----------
        const kwMax = Math.max(bessKw, pvKwp);
        if (seg === "home") add("design_home", 1);
        else if (mv && bessFeeder) {
            // проект СН площадки — на листе СЭС; здесь только часть BESS (за кВт, без базовой суммы)
            add("design_mv", 1, {
                unitCost: netMdl("design_mv", bessKw) - netMdl("design_mv", 0),
                name: `Proiect de execuție — racordarea BESS (MT ${voltage} kV)`,
                nameRu: `Проект: подключение BESS (СН ${voltage} кВ)`
            });
        }
        else if (mv) add("design_mv", 1, { kw: kwMax });
        else add("design_biz_lv", 1, { kw: kwMax });

        const cells = voltage === "35" ? 2 : 0;
        // батареи на инверторах СЭС: испытания и наладка СН, РЗА и оперативный ток — на листе СЭС, здесь не повторяются
        // (решение пользователя 2026-12-21); учёт, монтаж цепей учёта и SCADA, ISEE и проект подключения BESS остаются
        const mvOnPvSheet = bessOnPvInv;
        if (cells && !mvOnPvSheet) add("design_rza_cell", cells);
        if (topology === "container") {
            // по числу оснований: контейнеры, трансформаторы, PCS (волна 3); станция MV skid — одно основание на PCS и трансформатор;
            // без цены за основание — договор целиком, как раньше
            const bases = Math.ceil(bessKwh / N.containerKwh - 1e-9) + (skid ? skidUnits : (mv ? Math.max(1, Math.ceil(bessKw / 5000 - 1e-9)) : 0) + 1);
            if (hasPrice("foundation_design_unit")) add("foundation_design_unit", bases);
            else add("foundation_design", 1);
        }
        if (topology === "cabinet") add("foundation_design_small", 1);

        // ---------- Оборудование СЭС ----------
        let pvAcKw = 0;
        let hybridAdded = false;
        if (hasPv) {
            // модель LONGi из шага ① (2026-12-03): её мощность и название; иначе — типовая панель из норм базы ставок.
            // Цена — та же ставка за Вт × мощность панели
            const pm = window.RATEBOOK.panels ? window.RATEBOOK.panels.get(input.panelModel) : null;
            const panelWp = pm ? pm.w : N.panelWp;
            const panels = Math.ceil(pvKwp * 1000 / panelWp - 1e-9);
            add("pv_module_wp", panels, {
                unitCost: netMdl("pv_module_wp") * panelWp,
                unit: "buc",
                name: pm ? pm.ro : `Panou fotovoltaic TOPCon ${panelWp} Wp (Tier 1)`,
                nameRu: pm ? pm.ru : `Панель PV TOPCon ${panelWp} Вт`
            });
            info.panels = panels;
            info.panelWp = panelWp;
            info.panelModel = pm ? pm.id : "";
            // выработка — осторожная база 1 100 кВт·ч на кВтп панелей (решение пользователя 2026-11-04,
            // было 1 350 из базы ставок): ожидания не завышаем, превышение клиенту приятно
            info.pvAnnualKwh = Math.round(pvKwp * YIELD_KWH_PER_KWP);
            pvAcKw = requestedInverterKw || pvKwp / 1.15;

            if (sel.hybInv && sel.pvOnHybrid) {
                addCombo(sel.hybInv);
                hybridAdded = true;
                info.inverterKw = sel.hybInv.kw;
            } else if (sel.pvInv) {
                addCombo(sel.pvInv);
                info.inverterKw = sel.pvInv.kw;
            } else if (seg === "home" && hasBess) {
                const invKw = pickStd([3, 5, 6, 8, 10, 12, 15, 20, 25, 30, 50], Math.max(bessKw, pvAcKw));
                add("inv_hybrid", 1, { kw: invKw, name: `Invertor hibrid ${invKw} kW`, nameRu: `Гибридный инвертор ${invKw} кВт` });
                hybridAdded = true;
                info.inverterKw = invKw;
            } else {
                // 75, 80, 90 — между 60 и 100 (решение пользователя 2026-12-28): иначе 240 кВтп получала 3 × 100 кВт
                // и трансформатор под 300 кВт вместо 225
                const sizes = [3, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 75, 80, 90, 100];
                const n = pvAcKw <= 100 ? 1 : Math.ceil(pvAcKw / 100);
                const unitKw = pickStd(sizes, pvAcKw / n);
                add("inv_ongrid", n, { kw: unitKw, name: `Invertor on-grid ${unitKw} kW`, nameRu: `Сетевой инвертор ${unitKw} кВт` });
                info.inverterKw = unitKw * n;
            }
            add(mount === "ground" ? "mount_ground_kwp" : "mount_roof_kwp", pvKwp);
        }

        // ---------- Оборудование BESS ----------
        let containers = 0;
        if (hasBess) {
            if ((topology === "home" || topology === "hv") && sel.battery) {
                // Sigen рядом с листом СЭС на Sigen: своих инверторов может не быть (наборы — на инверторы СЭС)
                if (!hybridAdded && sel.hybInv) {
                    addCombo(sel.hybInv, "bess");
                    if (topology === "home") info.inverterKw = sel.hybInv.kw;
                }
                addBattery(sel.battery);
                info.bessKwhInstalled = round2(sel.battery.kwh);
                // Sigen: мощность — только инверторы с набором SigenStack
                if (topology === "hv") info.bessKwInstalled = sel.battery.kw || sel.hybInv.kw;
            } else if (topology === "home") {
                if (!hybridAdded) {
                    const invKw = pickStd([3, 5, 6, 8, 10, 12, 15, 20, 25, 30, 50], bessKw);
                    add("inv_hybrid", 1, { kw: invKw, name: `Invertor hibrid ${invKw} kW`, nameRu: `Гибридный инвертор ${invKw} кВт`, section: "bess" });
                    info.inverterKw = invKw;
                }
                add("bat_lv_kwh", bessKwh);
                info.bessKwhInstalled = round2(bessKwh);
            } else if (topology === "cabinet" && sel.family === "kstar" && sel.battery) {
                // KSTAR: свои инверторы (если шкафы не на инверторах листа СЭС), шкафы, кабель к каждому шкафу,
                // счётчик в точке подключения, от двух инверторов KAC — EMS01D. Без цены счётчика — EMS по ставке
                if (!hybridAdded && sel.hybInv) addCombo(sel.hybInv, "bess");
                addBattery(sel.battery);
                const priced = id => { const e = eqGet(id); return e && eqNet(e) > 0 ? e : null; };
                const cable = priced("kstar-batcable"), meter = priced("kstar-meter"), ems = priced("kstar-ems");
                if (cable) addEq(cable, sel.battery.stacks, { bessPart: true });
                if (meter) addEq(meter, 1, { bessPart: true });
                if (ems && sel.kstarUnits >= 2) addEq(ems, 1, { bessPart: true });
                if (!meter) add("ems_ci", 1);
                units = sel.battery.stacks;
                info.bessKwhInstalled = round2(sel.battery.kwh);
                info.bessKwInstalled = round2(sel.battery.kw);
            } else if (topology === "cabinet") {
                // шкафов целыми — для монтажа, фундамента, заземления и рейсов (с запасом)
                units = Math.max(Math.ceil(bessKwh / N.cabinetKwh - 1e-9), Math.ceil(bessKw / N.cabinetKw - 1e-9));
                // Типовой шкаф — не модель, а рыночная ставка: в оффере кВт и кВт·ч как введены, батарея одной строкой за кВт·ч,
                // цена — доля шкафа (cabShare). Было: шкафы целыми, 150 кВт / 500 кВт·ч → «BESS 300 kW / 645 kWh»
                // в заголовке и цена трёх шкафов (решение пользователя 2026-11-25). Шкаф из КП — «Заменить из базы»:
                // количество станет штуками по ёмкости модели
                add("ci_cabinet", bessKwh, {
                    unit: "kWh",
                    unitCost: cabShare * netMdl("ci_cabinet") / bessKwh,
                    name: "Sistem de stocare BESS C&I (dulapuri LFP, PCS integrat)",
                    nameRu: "Система накопления BESS C&I (шкафы LFP, PCS встроен)"
                });
                add("ems_ci", 1);
                info.bessKwhInstalled = bessKwh;
                info.bessKwInstalled = bessKw;
            } else if (topology === "container") {
                containers = Math.ceil(bessKwh / N.containerKwh - 1e-9);
                // кратно контейнеру из норм, без округления до сотни: 5 015,9 давало 5 100 кВт·ч (2026-11-02)
                const kwhNorm = round2(containers * N.containerKwh);
                // контейнер из КП добавлен своей строкой — строки «контейнеры за кВт·ч» нет (иначе батарея дважды)
                if (!input.containerFromExtra) add("container_kwh", kwhNorm, {
                    name: `Containere BESS LFP (bloc DC), ${containers} buc., ${round2(kwhNorm / 1000)} MWh`,
                    nameRu: `Контейнеры BESS: ${containers} шт, ${round2(kwhNorm / 1000)} МВт·ч`
                });
                // станция MV skid добавлена своей строкой — строки «PCS за кВт» нет (иначе PCS дважды)
                if (!(skid && skid.extra)) add("pcs_kw", bessKw);
                add("ems_ci", 1, { name: "Sistem EMS (management energetic)", nameRu: "Система EMS" });
                // в оффере и в цене за кВт·ч: контейнер из КП (Gotion, REPT) — ёмкость модели × число (bessKwhModel, из main.js),
                // расчёт от Claude — введённая ёмкость как есть
                const kwhModel = Number(input.bessKwhModel) || 0;
                info.bessKwhInstalled = kwhModel > 0 ? round2(kwhModel) : input.manual ? bessKwh : kwhNorm;
            }
            info.usableKwh = Math.round((info.bessKwhInstalled || bessKwh) * N.usableShare);
            info.topology = topology;
            info.units = topology === "container" ? containers : units;
        }
        // Huawei: счётчик для ограничения выдачи; у LUNA с SmartGuard (EMMA) он уже есть
        const huaweiInv = [sel.pvInv, sel.hybInv].filter(Boolean).flatMap(c => c.parts).filter(x => x.e.brand === "Huawei");
        const huaweiKw = huaweiInv.reduce((s, x) => s + x.n * x.e.kw, 0);
        const emma = sel.family === "luna" && topology === "home" && !!sel.battery;
        // KSTAR без накопителя: счётчик KSTAR, от двух инверторов KAC — EMS01D (2026-12-10)
        const kstarMeter = sel.family === "kstar" ? eqGet("kstar-meter") : null;
        if (input.zeroExport && topology !== "cabinet" && topology !== "container" && !emma && kstarMeter && eqNet(kstarMeter) > 0) {
            addEq(kstarMeter, 1);
            const kUnits = [sel.pvInv, sel.hybInv].filter(Boolean).reduce((s, c) => s + c.units, 0);
            const ems = eqGet("kstar-ems");
            if (kUnits >= 2 && ems && eqNet(ems) > 0) addEq(ems, 1);
        } else if (input.zeroExport && topology !== "cabinet" && topology !== "container" && !emma) {
            const meter = huaweiKw > 0 && phases === 3 && !mv ? eqGet(huaweiKw > 170 ? "hw-meter-hw" : "hw-meter") : null;
            if (meter && eqNet(meter) > 0) addEq(meter, 1);
            else add("zero_export_kit", 1);
        }
        // SmartLogger — опция по запросу (решение пользователя 2026-11-04): сам не ставится,
        // добавляется через «+ Позиция» (модели Huawei). Один сетевой инвертор — SmartDongle, как раньше.
        if (seg === "biz" && huaweiInv.length) {
            const invUnits = huaweiInv.reduce((s, x) => s + x.n, 0);
            const dongle = eqGet("hw-dongle");
            if (invUnits === 1 && huaweiInv[0].e.fam === "grid" && dongle && eqNet(dongle) > 0) addEq(dongle, 1);
        }

        // метеостанция наземного парка на СН (волна 3)
        if (seg === "biz" && hasPv && mount === "ground" && mv && hasPrice("meteo_station")) add("meteo_station", 1);

        // ---------- Оборудование СН ----------
        let trafos = 0;
        let tsn = false;
        if (mv) {
            // трансформатор СЭС — не меньше AC выбранных инверторов: под батареи Sigen / KSTAR их бывает больше, чем кВтп ÷ 1,15
            // (решение пользователя 2026-12-21); правило только поднимает мощность, вниз не меняет
            const kvaNeed = Math.max(bessKw, pvAcKw, hasPv ? Number(info.inverterKw) || 0 : 0);
            const maxUnit = 5000;
            const groups = Math.max(1, Math.ceil(kvaNeed / maxUnit - 1e-9));
            const kva = pickStd(N.transformerSizes, kvaNeed / groups);
            const lv = topology === "container" ? "0,69" : "0,4";
            // трансформатор BESS уже внутри станции MV skid; у батарей на инверторах СЭС — трансформатор листа СЭС
            trafos = skid || bessOnPvInv ? 0 : groups;
            add("trafo_800", trafos, {
                unitCost: netMdl("trafo_800") * Math.pow(kva / 800, N.trafoScaleExp),
                name: `Transformator de putere ${kva} kVA ${voltage}/${lv} kV`,
                nameRu: `Трансформатор ${kva} кВА ${voltage}/${lv} кВ`
            });
            if (bessOnPvInv) {
                info.bessOnPvInv = true; // подключение СН — на листе СЭС
            } else if (bessFeeder && hasPrice("mv_feeder_cell")) {
                // КТП площадки — на листе СЭС; здесь ячейка отходящей линии на BESS в её РУ СН (одна на 10 МВт)
                add("mv_feeder_cell", Math.max(1, Math.ceil(bessKw / 10000 - 1e-9)));
                info.feederCell = true;
            } else {
                add("ktp_800", 1, {
                    unitCost: netMdl("ktp_800") * Math.pow((kva * groups) / 800, 0.5) * (voltage === "10" ? 0.75 : 1),
                    name: `Post de transformare / celule MT ${voltage} kV`,
                    nameRu: `КТП / ячейки СН ${voltage} кВ`
                });
            }
            info.kva = kva;
            info.trafos = trafos;
            // КТП собственных нужд — от 10 МВт·ч; меньше — питание с НН основного трансформатора (волна 3, проверить у проектанта).
            // У станции со шкафом собственных нужд (aux) — не нужна никогда
            if (topology === "container" && !(skid && skid.aux) && bessKwh > (N.tsnFromKwh ?? 10000)) {
                const tsnKva = pickStd(N.transformerSizes, bessKwh / 1000 * N.tsnKvaPerMwh);
                add("ktp_800", 1, {
                    unitCost: (netMdl("ktp_800") + netMdl("trafo_800")) * Math.pow(tsnKva / 800, 0.6),
                    name: `Post de transformare servicii proprii ${tsnKva} kVA`,
                    nameRu: `КТП собственных нужд ${tsnKva} кВА`,
                    section: "bess"
                });
                tsn = true;
            }
            // учёт по точкам (волна 3): СЭС — граница, выработка, собственные нужды; BESS — накопитель и его нужды
            // (+ граница, если лист BESS сам по себе); учёт собственных нужд в шкафу aux станции — точка BESS одна;
            // без цены в базе — ТТ учёта, как раньше
            if (hasPrice("metering_point")) add("metering_point", (hasPv ? 3 : 0) + (hasBess ? (skid && skid.aux ? 1 : 2) : 0) + (!hasPv && !shared ? 1 : 0));
            else add("ct_meter", 3);
            if (cells && !mvOnPvSheet) {
                add("rza_terminal", cells);
                add("shot", 1);
            }
            if (Math.max(bessKw, pvKwp) >= 1000 && !shared) add("scada_iec104", 1);
        }

        // ---------- Ограждение и видеонаблюдение (2026-10-29) ----------
        // Бизнес: наземная СЭС — забор по периметру парка (≈1,5 га на МВтп, участок 2:1),
        // BESS на площадке (шкафы, контейнеры) — по площадке с отступом. Крыша и дом — без забора.
        // Длина — из поля «Ограждение, м», пусто — авто. На каждые 100 м — точка видеонаблюдения
        // (столб, камера, прожектор), на объект — регистратор. noFence: BESS внутри наземного парка.
        const fenceSite = seg === "biz" && !input.noFence && ((hasPv && mount === "ground") || topology === "cabinet" || topology === "container");
        if (fenceSite) {
            let perimeter;
            if (hasPv && mount === "ground") {
                perimeter = 6 * Math.sqrt(pvKwp * (N.fenceM2PerKwp ?? 15) / 2);
            } else {
                const area = topology === "container" ? bessKwh / 1000 * N.siteM2PerMwh : units * (N.cabinetSiteM2 ?? 10);
                perimeter = 4 * (Math.sqrt(area) + 2 * (N.fenceMarginM ?? 3));
            }
            info.fenceAutoM = Math.ceil(perimeter / 10 - 1e-9) * 10;
            const own = input.fenceM;
            info.fenceM = own === null || own === undefined || own === "" ? info.fenceAutoM : Math.max(0, Number(own) || 0);
            if (info.fenceM > 0) {
                add("fence_m", info.fenceM);
                add("cctv_point", Math.max(1, Math.ceil(info.fenceM / (N.cctvSpacingM ?? 100) - 1e-9)));
                add("cctv_nvr", 1);
            }
        }

        // ---------- Материалы ----------
        if (seg === "home") {
            if (hasPv) add("ac_dc_home_kwp", pvKwp);
            if (hasBess) add("ac_dc_home_bess", 1);
        } else if (hasPv) {
            add("ac_dc_biz_kwp", pvKwp);
        }
        const runs = topology === "cabinet" ? Math.max(1, Math.ceil(bessKw / 150 - 1e-9)) : topology === "hv" ? 1 : 0;
        if (topology === "hv") {
            add("grounding_cab", 1, { name: "Buclă de împământare invertor și baterii", nameRu: "Контур заземления инвертора и батарей" });
            if (cableLvM > 0) {
                add("lv_cable_m", cableLvM, { nameRu: `Кабель НН (1 линия × ${cableLvM} м)` });
                add("corrugated_90", cableLvM);
            }
            add("fire_post", 1);
        }
        if (topology === "cabinet") {
            add("grounding_cab", units);
            if (cableLvM > 0) {
                add("lv_cable_m", cableLvM * runs, { nameRu: `Кабель НН Al 4×240 (${runs} линии × ${cableLvM} м)` });
                add("corrugated_90", cableLvM * runs);
            }
            add("fire_post", Math.max(1, Math.ceil(units / N.unitsPerFirePost - 1e-9)));
        }
        if (topology === "container") {
            const mwh = bessKwh / 1000;
            add("dc_cable_185", Math.ceil(mwh * N.dcCableMPerMwh / 10) * 10);
            add("lug_185", Math.max(12, Math.ceil(mwh * N.lugsPerMwh)));
            add("small_mat_mwh", mwh);
            add("fire_post", Math.max(1, Math.ceil((containers + trafos + skidUnits) / N.unitsPerFirePost - 1e-9)));
            add("lightning_set", Math.max(1, Math.ceil(mwh / N.mwhPerLightningSet - 1e-9)));
        }
        let joints = 0;
        if (mv && cableMvM > 0 && !shared) {
            add("mv_cable_m", cableMvM);
            add("mv_termination", 2);
            add("cable_slab", Math.ceil(cableMvM / 0.6));
            add("warning_tape", Math.ceil(cableMvM / 100));
            joints = cableMvM > 500 ? Math.ceil(cableMvM / 500) - 1 : 0;
        }
        // кабель СН от КТП площадки до BESS (ячейка → RMU станции или трансформатор BESS); длина — норма bessLinkMvM
        const linkMvM = bessFeeder && !bessOnPvInv ? Math.max(0, Number(N.bessLinkMvM ?? 50)) : 0;
        if (linkMvM > 0) {
            add("mv_cable_m", linkMvM, { name: `Cablu MT XLPE 3×1×95 mm² PT → BESS`, nameRu: `Кабель СН от КТП до BESS (${linkMvM} м)` });
            add("mv_termination", 2, { name: "Manșon terminal MT (PT → BESS)", nameRu: "Концевые муфты СН: КТП и BESS" });
            add("cable_slab", Math.ceil(linkMvM / 0.6), { name: "Placă de protecție cablu MT (PT → BESS)", nameRu: "Плиты защиты кабеля СН до BESS" });
            add("warning_tape", Math.ceil(linkMvM / 100), { name: "Bandă de avertizare (PT → BESS)", nameRu: "Сигнальная лента кабеля СН до BESS" });
            info.linkMvM = linkMvM;
        }

        // ---------- СМР ----------
        if (topology === "cabinet") {
            add("foundation_m3", units * N.concreteM3PerCabinet);
            if (cableLvM > 0) add("trench_m", cableLvM, { section: "bess" });
        }
        if (topology === "hv" && cableLvM > 0) add("trench_m", cableLvM, { section: "bess" });
        if (topology === "container") {
            const mwh = bessKwh / 1000;
            add("geodesy", 1);
            add("foundation_m3", Math.ceil(mwh * N.concreteM3PerMwh));
            const area = Math.ceil(mwh * N.siteM2PerMwh);
            add("site_m2", area);
            add("gravel_t", Math.ceil(area * N.gravelTPerM2));
            info.siteM2 = area;
        }
        if (mv && cableMvM > 0 && !shared) add("trench_m", cableMvM, { nameRu: "Траншея под кабель СН", section: defSec });
        if (linkMvM > 0) add("trench_m", linkMvM, { name: "Tranșee pentru cablul MT (PT → BESS)", nameRu: "Траншея под кабель СН до BESS", section: "bess" });
        // подготовка площадки наземной СЭС (волна 3)
        if (seg === "biz" && hasPv && mount === "ground" && hasPrice("site_prep_pv_kwp")) add("site_prep_pv_kwp", pvKwp);

        // ---------- Логистика ----------
        // импорт и таможня — отдельно по блокам СЭС и BESS
        // контейнеры с отдельной строкой доставки (КП) — без импорта 7% (волна 3); станция MV skid едет тем же
        // комплектом (доставка за кВт·ч по КП) — её PCS тоже без 7%, вместо них пошлина на станцию ниже
        const viaQuoteFreight = i => hasPrice("bess_freight_kwh") && (i.rateId === "container_kwh" || (skid && i.rateId === "pcs_kw"));
        ["pv", "bess"].forEach(section => {
            // контейнеры и PCS станции с отдельной строкой доставки (КП) — без импорта 7% (волна 3, viaQuoteFreight);
            // модели с пометкой imported (KSTAR, прайс EXW Роттердам) — тоже в импорт
            const importedEq = id => String(id || "").startsWith("eq:") && !!(eqGet(id.slice(3)) || {}).imported;
            const importedCost = items.filter(i => (IMPORTED.has(i.rateId) || importedEq(i.rateId)) && i.section === section && !viaQuoteFreight(i))
                .reduce((s, i) => s + i.quantity * i.cost, 0);
            if (seg === "biz" && importedCost > 0) {
                const pct = Number(book.rates.import_pct.price) || 0;
                // у блока BESS своё название: ручная правка позиции привязана к названию
                const bess = section === "bess" && hasPv;
                add("import_pct", 1, {
                    unitCost: importedCost * pct / 100, unit: "lot", section,
                    name: bess ? `${book.rates.import_pct.ro} (BESS)` : undefined,
                    nameRu: `Доставка импорта и таможня (${pct}% от оборудования${bess ? " BESS" : ""})`
                });
            }
        });
        if (topology === "cabinet") {
            add("manip_trip", Math.max(1, Math.ceil(units / N.cabinetsPerTrip - 1e-9)), { section: "bess" });
        } else if (topology === "hv") {
            add("manip_trip", 1, { section: "bess", name: "Transport cu manipulator: invertor și baterii (cursă)", nameRu: "Манипулятор: инвертор и батареи, рейс" });
            if (hasPv) add("manip_trip", Math.max(1, Math.ceil(pvKwp / 250 - 1e-9)), { section: "pv" });
        } else if (seg === "biz" && hasPv && topology !== "container") {
            add("manip_trip", Math.max(1, Math.ceil(pvKwp / 250 - 1e-9)));
        }
        if (topology === "container") {
            // доставка контейнеров (КП, волна 3) и налог на загрязнение среды — вместо импорта 7% на контейнеры
            const kwhInst = info.bessKwhInstalled || bessKwh;
            if (hasPrice("bess_freight_kwh")) add("bess_freight_kwh", kwhInst);
            // налог на загрязнение среды при ввозе (Закон 1540/1998, ст. 11, анекса 8, ред. 04.02.2025): аккумуляторы 8507,
            // кроме свинцовых и Ni-Cd (LFP — 8507 60), — % от фактурной стоимости (норма batteryEcoPct, 1,8%), а не за кг.
            // Стоимость — строки контейнеров с правками (batteryValueMdl из main.js), иначе своя строка генератора
            const ecoPct = Number(N.batteryEcoPct ?? 1.8);
            const contItem = items.find(i => i.rateId === "container_kwh");
            const batteryValue = Number(input.batteryValueMdl) > 0 ? Number(input.batteryValueMdl) : contItem ? contItem.quantity * contItem.cost : 0;
            if (ecoPct > 0 && batteryValue > 0) {
                add("bess_eco_kwh", 1, {
                    unitCost: batteryValue * ecoPct / 100, unit: "lot", section: "bess",
                    name: `Taxa pentru mărfurile care poluează mediul: acumulatoare LFP (${ecoPct}% din valoarea facturată)`,
                    nameRu: `Налог на загрязнение среды: аккумуляторы LFP (${ecoPct}% от фактурной стоимости)`,
                    status: "inv", src: "Закон 1540/1998, ст. 11 ч. (4), (5), анекса 8 (ред. 04.02.2025): 8507 — 1,8% от фактурной стоимости при ввозе", date: "02.2025"
                });
            }
            // утилизация батарей по массе: количество строки — масса, т (по норме containerTPerMwh, правится в строке), цена за тонну — ставка базы
            const massT = Math.round(kwhInst / 1000 * Number(N.containerTPerMwh ?? 8.37) * 10) / 10;
            if (massT > 0 && hasPrice("bess_eco_tax_t")) add("bess_eco_tax_t", massT, { section: "bess" });
            // пошлина на станцию MV skid (инвертор) — % от её цены, норма pcsDutyPct (по КП поставщика)
            const dutyPct = Number(N.pcsDutyPct ?? 8);
            if (skid && dutyPct > 0 && hasPrice(skid.rateId)) {
                add("import_pct", 1, {
                    unitCost: netMdl(skid.rateId) * skidUnits * dutyPct / 100, unit: "lot", section: "bess",
                    name: `Taxă vamală ${dutyPct}% pentru stația MV (PCS)`,
                    nameRu: `Пошлина ${dutyPct}% на станцию MV skid (PCS)`,
                    status: book.rates[skid.rateId].status, src: `Пошлина ${dutyPct}% от цены станции (норма pcsDutyPct, по КП поставщика)`, date: book.rates[skid.rateId].date
                });
            }
            const heavy = containers + trafos + skidUnits + (tsn ? 1 : 0);
            add("crane_h", Math.max(N.craneMinHours, Math.ceil(heavy * N.craneHoursPerUnit)));
            if (distanceKm > 0) add("crane_km", distanceKm * 2);
            add("crane_cw", 1);
            add("lowboy_km", (distanceKm + N.portKm) * heavy, { nameRu: `Трал: ${heavy} рейсов × ${distanceKm + N.portKm} км` });
        }

        // ---------- Электромонтаж ----------
        if (hasPv) add(seg === "home" ? "pv_install_home" : "pv_install_biz", pvKwp);
        if (topology === "home") add("home_bess_install", 1);
        if (topology === "hv" && sel.family === "sigen") {
            // по набору SigenStack; инверторы листа BESS не входят в монтаж СЭС — монтаж «инвертор + батарея» на каждый
            const own = sel.hybInv ? sel.hybInv.units : 0;
            const batOnly = hasPv || (sel.sigenOnPv > 0 && !own);
            const n = batOnly ? sel.battery.stacks : Math.max(own, sel.battery.stacks);
            add("cabinet_install", n, batOnly
                ? { name: "Montaj și conectare baterie SigenStack la invertor", nameRu: "Монтаж и подключение батареи SigenStack к инвертору" }
                : { name: "Montaj și conectare invertor hibrid Sigen și baterie SigenStack", nameRu: "Монтаж и подключение гибридного инвертора Sigen и батареи SigenStack" });
            if (cableLvM > 0) add("lv_cable_lay_m", cableLvM);
        } else if (topology === "hv") {
            add("cabinet_install", 1, sel.family === "lv"
                ? { name: "Montaj și conectare invertor hibrid și acumulator", nameRu: "Монтаж и подключение гибридного инвертора и аккумулятора" }
                : { name: "Montaj și conectare invertor hibrid și baterii HV", nameRu: "Монтаж и подключение гибридного инвертора и батарей HV" });
            if (cableLvM > 0) add("lv_cable_lay_m", cableLvM);
        }
        if (topology === "cabinet") {
            // KSTAR: шкаф только к инвертору листа СЭС — без монтажа инвертора (он в монтаже СЭС)
            const kOwn = sel.family === "kstar" && sel.hybInv ? sel.hybInv.units : 0;
            const kName = sel.family === "kstar" && sel.battery
                ? (hasPv || !kOwn
                    ? { name: "Montaj și conectare dulap de baterii KSTAR la invertor", nameRu: "Монтаж и подключение батарейного шкафа KSTAR к инвертору" }
                    : { name: "Montaj și conectare invertor hibrid KSTAR și dulap de baterii", nameRu: "Монтаж и подключение гибридного инвертора KSTAR и батарейного шкафа" })
                : {};
            add("cabinet_install", units, kName);
            if (cableLvM > 0) add("lv_cable_lay_m", cableLvM * runs);
        }
        if (topology === "container") add("bess_install_mwh", bessKwh / 1000);
        if (mv) {
            if (cableMvM > 0 && !shared) add("mv_cable_lay_m", cableMvM);
            if (linkMvM > 0) add("mv_cable_lay_m", linkMvM, { name: "Pozarea cablului MT în tranșee (PT → BESS)", nameRu: "Прокладка кабеля СН до BESS" });
            if (joints) add("mv_joint", joints);
            add("trafo_install", trafos + (tsn ? 1 : 0));
            if (cells) add("metering_scada_cell", cells);
        }

        // ---------- Пусконаладка ----------
        if (topology === "cabinet" || topology === "container" || topology === "hv") add("bess_comm_ci", 1, { kw: bessKw });
        if (mv) {
            if (!mvOnPvSheet) {
                add("mv_tests", 1);
                add("mv_connect", 1);
            }
            const pTot = Math.max(bessKw, pvKwp);
            add("isee_tests_15mw", 1, { unitCost: Math.max(30000, netMdl("isee_tests_15mw") * Math.sqrt(pTot / 15000)) });
            if (cells && !mvOnPvSheet) {
                add("rza_comm_cell", cells);
                add("shot_comm", 1);
            }
        }

        // ---------- Сдача ----------
        if (seg === "home") add("dare_home", 1);
        else if (mv) { if (!shared) add("dare_mv", 1); }
        else add("dare_biz", 1);
        if (topology === "container") add("ecology", 1);

        // ---------- Пометки о ставках ----------
        const total = items.reduce((s, i) => s + i.quantity * i.cost, 0) || 1;
        const est = items.filter(i => i.status === "est");
        const estShare = est.reduce((s, i) => s + i.quantity * i.cost, 0) / total * 100;
        if (est.length) {
            warnings.push(`${est.length} поз. по оценке (≈${Math.round(estShare)}% себестоимости) — заменить котировками.`);
        }
        const now = new Date();
        const stale = items.filter(i => {
            const d = parseRateDate(i.date);
            return d && (now - d) / 86400000 > book.staleDays;
        });
        if (stale.length) warnings.push(`Ставок старше ${book.staleDays} дней: ${stale.length} — обновить цены.`);

        // в заголовке и цене за кВт·ч — установленная ёмкость (модули, шкафы), а не запрошенная
        const kwhOffered = hasBess ? round2(info.bessKwhInstalled || bessKwh) : bessKwh;
        // и мощность — установленная (шкафы, гибрид HV), как ёмкость: 2 шкафа = 200 кВт, а не введённые 100 (ревизия 2026-10-29, E05)
        const kwOffered = topology === "home" ? (info.inverterKw || bessKw) : hasBess ? round2(info.bessKwInstalled || bessKw) : bessKw;
        info.title = systemTitle({ seg, product, hasPv, hasBess, pvKwp, bessKw: kwOffered, bessKwh: kwhOffered, voltage });
        info.voltage = voltage;
        info.segment = seg;
        info.product = product;
        info.pvKwp = pvKwp;
        info.bessKw = kwOffered;
        info.bessKwRequested = bessKw;
        info.bessKwh = kwhOffered;
        info.bessKwhRequested = bessKwh;
        info.estShare = Math.round(estShare);
        info.sharedWithPv = shared;
        info.skid = skid ? { rateId: skid.rateId, units: skidUnits, kw: Number(skid.kw) || 0, aux: !!skid.aux } : null;
        info.phases = phases;
        const opt = e => ({ id: e.id, label: `${eqLabel(e)} · ${e.kw} кВт · ${Math.round(eqNet(e)).toLocaleString("ru-RU")} MDL без TVA` });
        const usedInv = sel.hybInv || sel.pvInv;
        const lbl = parts => parts.map(x => `${x.n > 1 ? x.n + " × " : ""}${eqLabel(x.e)}`).join(" + ");
        info.equip = {
            family: sel.family,
            inverter: usedInv ? lbl(usedInv.parts) : "",
            pvInverter: sel.hybInv && sel.pvInv ? lbl(sel.pvInv.parts) : "",
            battery: sel.battery ? lbl(sel.battery.parts) + ` = ${String(round2(sel.battery.kwh)).replace(".", ",")} кВт·ч` : "",
            invOptions: sel.invOptions.map(opt),
            batOptions: sel.batOptions,
            // KSTAR — прайс производителя со своими уровнями: Angro = Installer 1, Instalators = Installer 2, Retail = Consumer
            level: sel.family === "kstar"
                ? ({ angro: "Installer 1", installer: "Installer 2", retail: "Consumer" })[book.equipmentLevel || "angro"] || ""
                : (book.equipmentLevels || {})[book.equipmentLevel || "angro"] || "",
            source: sel.family === "kstar" ? "прайс KSTAR (EUR без TVA, EXW Роттердам)" : book.equipmentSource || "прайс дистрибьютора",
            pricesLoaded: eqAll().some(e => eqNet(e) > 0),
            ignoredInv: !!sel.ignoredInv,
            ignoredBat: !!sel.ignoredBat,
            // инверторы Sigen / KSTAR листа СЭС — для листа BESS рядом (наборы SigenStack и шкафы KSTAR садятся на них)
            sigenPv: (sel.family === "sigen" || sel.family === "kstar") && sel.pvInv ? sel.pvInv.parts.map(x => ({ id: x.e.id, n: x.n })) : null
        };

        return { items, warnings, info };
    }

    function systemTitle(p) {
        const parts = [];
        if (p.hasPv) parts.push(`${fmtKw(p.pvKwp)}p`); // 100 kWp, 1 MWp
        if (p.hasBess) parts.push(`BESS ${fmtKw(p.bessKw)} / ${fmtKwh(p.bessKwh)}`);
        return parts.join(" + ") || "—";
    }

    window.EPC_GENERATOR = { generate, netMdl, fmtKw, fmtKwh, parseRateDate, eqNet, eqGet, eqAll, workVat };
})();
