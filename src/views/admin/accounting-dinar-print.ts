import { esc } from "@/components/booking-thermal-receipt";
import type { AccountingBooks } from "@/server/accounting-books";

type Overview = NonNullable<AccountingBooks["overview"]>;
type TrialTotals = NonNullable<AccountingBooks["trial"]>["totals"];

const IRAQI_MONTHS = ["كانون الثاني", "شباط", "آذار", "نيسان", "أيار", "حزيران", "تموز", "آب", "أيلول", "تشرين الأول", "تشرين الثاني", "كانون الأول"];

/** "2026-11" → "تشرين الثاني 2026". Anything else is returned as it came. */
export function monthLabel(key: string, withYear = true) {
  const match = /^(\d{4})-(\d{2})$/.exec(key);
  const name = match ? IRAQI_MONTHS[Number(match[2]) - 1] : undefined;
  if (!match || !name) return key;
  return withYear ? `${name} ${match[1]}` : name;
}

/** Groups the digits of a ledger amount string without passing it through a float. */
export function groupDigits(value: string) {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) return value;
  const [, sign, whole, fractional = ""] = match;
  const cents = fractional.replace(/0+$/, "");
  return `${sign ? "−" : ""}${BigInt(whole).toLocaleString("en-US")}${cents ? `.${fractional}` : ""}`;
}

export function isZeroAmount(value: string | null | undefined) {
  return value != null && /^-?0*(\.0*)?$/.test(value.trim());
}

export function isNegativeAmount(value: string | null | undefined) {
  return value != null && value.trim().startsWith("-") && !isZeroAmount(value);
}

/** Percent change against the previous period of the same length, or null when there is nothing to compare. */
export function periodChange(current: string, previous: string): number | null {
  const now = Number(current);
  const before = Number(previous);
  if (!Number.isFinite(now) || !Number.isFinite(before) || before === 0) return null;
  return ((now - before) / Math.abs(before)) * 100;
}

export function changeLabel(change: number | null) {
  if (change == null) return null;
  const rounded = Math.round(change * 10) / 10;
  if (rounded === 0) return "0%";
  return `${rounded > 0 ? "+" : "−"}${Math.abs(rounded).toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
}

const SEAL_PETALS = [0, 30, 60, 90, 120, 150]
  .map((angle) => `<ellipse cx="48" cy="48" rx="34" ry="13" transform="rotate(${angle} 48 48)"/>`).join("");

function sealSvg(balanced: boolean) {
  const color = balanced ? "#17555c" : "#7a3127";
  return `<svg width="78" height="78" viewBox="0 0 96 96" fill="none" stroke="${color}" aria-hidden="true">
    <circle cx="48" cy="48" r="44" stroke-width="1.2" transform="rotate(-90 48 48)"${balanced ? "" : ' stroke-dasharray="226 50.5"'}/>
    <circle cx="48" cy="48" r="38.5" stroke-width=".6" stroke-dasharray="1.4 2.2"/>
    <g stroke-width=".75"${balanced ? "" : ' stroke-dasharray="3 3"'}>${SEAL_PETALS}</g>
    ${balanced ? `<circle cx="48" cy="48" r="9" fill="${color}" stroke="none"/>` : '<circle cx="48" cy="48" r="9" stroke-width="1.1" stroke-dasharray="2.4 2.4"/>'}
  </svg>`;
}

function ropeSvg() {
  const strands: string[] = [];
  for (let strand = 0; strand < 6; strand += 1) {
    const phase = (strand / 6) * Math.PI * 2;
    const points: string[] = [];
    for (let x = 0; x <= 720; x += 6) {
      const amplitude = 5 + 3 * Math.cos((2 * Math.PI * x) / 360);
      points.push(`${x} ${(10 + amplitude * Math.sin((2 * Math.PI * x) / 60 + phase)).toFixed(1)}`);
    }
    strands.push(`<path d="M${points.join("L")}"/>`);
  }
  return `<svg class="rope" viewBox="0 0 720 20" preserveAspectRatio="none" fill="none" stroke="#17555c" stroke-width=".55" aria-hidden="true">${strands.join("")}</svg>`;
}

export type AccountingSummaryPrintInput = {
  overview: Overview;
  trial: TrialTotals | null;
  from: string;
  to: string;
  departmentLabel: string;
  companyName: string;
  logoUrl: string;
  printedBy: string;
};

/** The period summary on one A4 sheet, in the section's inks but light enough for a mono laser printer. */
export function buildAccountingSummaryHtml(input: AccountingSummaryPrintInput) {
  const { overview: data, trial } = input;
  const amount = (value: string | null | undefined) => value == null ? "—" : `<span class="num">${esc(groupDigits(value))}</span>`;
  const figure = (ink: string, label: string, value: string | null, note: string) => `<div class="fig" style="--ink:${ink}"><p>${esc(label)}</p><strong>${amount(value)}</strong><small>${note}</small></div>`;
  const change = (current: string, previous: string) => {
    const label = changeLabel(periodChange(current, previous));
    return label ? `<bdi class="num">${esc(label)}</bdi> عن الفترة السابقة` : "لا قيود في الفترة السابقة";
  };
  const balanced = trial ? isZeroAmount(trial.difference) : null;
  const classes: [string, string, string, string][] = [
    ["الأصول", data.assets, "#17555c", "حتى نهاية الفترة"],
    ["الالتزامات", data.liabilities, "#622a58", "حتى نهاية الفترة"],
    ["حقوق الملكية", data.equity, "#213c6e", "حتى نهاية الفترة"],
    ["الإيرادات", data.revenue, "#1f6871", "خلال الفترة"],
    ["المصاريف", data.expenses, "#7a3127", "خلال الفترة"],
  ];
  const classRows = classes.map(([label, value, ink, scope]) => `<tr><td><i class="dot" style="background:${ink}"></i>${esc(label)}</td><td class="amt" style="color:${ink}">${amount(value)}</td><td class="scope">${esc(scope)}</td></tr>`).join("");
  const monthRows = data.months.map((row) => `<tr><td>${esc(monthLabel(row.key))}</td><td class="amt">${amount(row.revenue)}</td><td class="amt">${amount(row.expenses)}</td><td class="amt"><b>${amount(row.result)}</b></td><td class="amt">${amount(row.cashMovement)}</td></tr>`).join("");
  const review: [string, number][] = [
    ["قيود غير متوازنة أو غير صالحة", data.unbalanced],
    ["حركات منفّذة بلا قيد", data.missingJournal],
    ["موافقات معلقة في الفترة", data.pending],
    ["حركات بلا مرجع مصدر", data.missingSource],
    ["مراجع متكررة للمراجعة", data.duplicateSource],
  ];
  const period = input.from === input.to ? input.from : `${input.from} — ${input.to}`;
  const printedAt = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Baghdad", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date()).replace(",", "");

  return `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ملخص الحسابات — ${esc(period)}</title><style>
    @import url('https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap');
    @page { size: A4 portrait; margin: 12mm; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    html, body { margin: 0; background: #fff; color: #1d2726; direction: rtl; font-family: Cairo, Tahoma, Arial, sans-serif; font-size: 11.5px; }
    .num { font-variant-numeric: tabular-nums; }
    header { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
    header img { height: 48px; width: auto; object-fit: contain; }
    .company { font-size: 16px; font-weight: 800; }
    h1 { margin: 2px 0 0; color: #17555c; font-size: 21px; font-weight: 800; }
    .meta { color: #4a5856; font-size: 11px; font-weight: 600; line-height: 1.75; text-align: left; }
    .rope { display: block; width: 100%; height: 14px; margin: 8px 0 12px; }
    .figs { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
    .fig { border: 1px solid #c9d6d1; border-top: 3px solid var(--ink); border-radius: 6px; padding: 7px 9px; break-inside: avoid; }
    .fig p { margin: 0; color: #4a5856; font-size: 10.5px; font-weight: 700; }
    .fig strong { display: block; margin-top: 2px; color: var(--ink); font-size: 16px; font-weight: 800; }
    .fig small { color: #4a5856; font-size: 9.5px; }
    h2 { margin: 14px 0 6px; color: #1d2726; font-size: 13px; font-weight: 800; break-after: avoid; }
    .pair { display: grid; grid-template-columns: 1.15fr .85fr; gap: 14px; align-items: start; }
    table { width: 100%; border-collapse: collapse; }
    th { border-bottom: 1.5px solid #17555c; padding: 5px 6px; color: #17555c; font-size: 10.5px; font-weight: 800; text-align: right; }
    td { border-bottom: 1px solid #d7e0dc; padding: 5px 6px; vertical-align: middle; }
    tr { break-inside: avoid; }
    td.amt { white-space: nowrap; font-variant-numeric: tabular-nums; font-weight: 700; text-align: left; }
    td.scope { color: #5d6b69; font-size: 10px; }
    .dot { display: inline-block; width: 7px; height: 7px; margin-inline-end: 6px; border-radius: 50%; vertical-align: middle; }
    .seal { display: flex; align-items: center; gap: 12px; border: 1px solid #c9d6d1; border-radius: 6px; padding: 8px 10px; }
    .seal b { display: block; font-size: 13px; }
    .seal .ok { color: #17555c; }
    .seal .off { color: #7a3127; }
    .seal dl { display: grid; grid-template-columns: auto 1fr; gap: 1px 10px; margin: 4px 0 0; font-size: 10.5px; }
    .seal dt { color: #4a5856; }
    .seal dd { margin: 0; font-weight: 700; text-align: left; }
    .facts { display: grid; grid-template-columns: auto 1fr; gap: 3px 10px; margin: 8px 0 0; font-size: 10.5px; }
    .facts dt { color: #4a5856; }
    .facts dd { margin: 0; font-weight: 700; text-align: left; }
    .note { margin-top: 12px; border-top: 1px solid #d7e0dc; padding-top: 6px; color: #4a5856; font-size: 9.5px; line-height: 1.7; }
    .signs { display: grid; grid-template-columns: repeat(2, 1fr); gap: 60px; margin-top: 34px; break-inside: avoid; }
    .signs div { border-top: 1px solid #1d2726; padding-top: 5px; text-align: center; font-size: 10.5px; font-weight: 700; }
    .empty { color: #5d6b69; }
  </style></head><body>
  <header>
    <div><div class="company">${esc(input.companyName)}</div><h1>ملخص الحسابات</h1></div>
    <div class="meta">الفترة <bdi class="num">${esc(period)}</bdi><br>القسم ${esc(input.departmentLabel)}<br>طُبع <bdi class="num">${esc(printedAt)}</bdi> · ${esc(input.printedBy)}</div>
    <img src="${esc(input.logoUrl)}" alt="">
  </header>
  ${ropeSvg()}
  <section class="figs">
    ${figure("#17555c", "الإيراد من القيود", data.revenue, change(data.revenue, data.previousRevenue))}
    ${figure("#7a3127", "المصاريف", data.expenses, change(data.expenses, data.previousExpenses))}
    ${figure("#213c6e", "صافي النتيجة", data.result, isNegativeAmount(data.result) ? "خسارة الفترة" : "ربح الفترة")}
    ${figure("#622a58", "رصيد الصندوق المسجل الآن", data.currentCash, `حركة الفترة ${data.cashMovement == null ? "—" : `<bdi class="num">${esc(groupDigits(data.cashMovement))}</bdi>`}`)}
  </section>
  <div class="pair">
    <section>
      <h2>أرصدة فئات الحسابات</h2>
      <table><thead><tr><th>الفئة</th><th style="text-align:left">الرصيد (د.ع)</th><th>النطاق</th></tr></thead><tbody>${classRows}</tbody></table>
      <dl class="facts">
        <dt>ذمم الزبائن في الدفتر</dt><dd>${amount(data.receivables)}</dd>
        <dt>السلف في الدفتر</dt><dd>${amount(data.advances)}</dd>
        <dt>باقي فواتير الموردين حالياً</dt><dd>${amount(data.purchaseInvoicePayables)}</dd>
      </dl>
    </section>
    <section>
      <h2>ميزان المراجعة</h2>
      ${trial ? `<div class="seal">${sealSvg(!!balanced)}<div><b class="${balanced ? "ok" : "off"}">${balanced ? "متوازن: المدين يساوي الدائن" : "غير متوازن"}</b><dl>
        <dt>مدين الفترة</dt><dd>${amount(trial.debit)}</dd><dt>دائن الفترة</dt><dd>${amount(trial.credit)}</dd>${balanced ? "" : `<dt>الفرق</dt><dd>${amount(trial.difference)}</dd>`}
      </dl></div></div>` : '<p class="empty">لم يُقرأ ميزان المراجعة لهذه الطباعة.</p>'}
      <h2>للمراجعة قبل الإقفال</h2>
      <dl class="facts">${review.map(([label, count]) => `<dt>${esc(label)}</dt><dd class="num">${count}</dd>`).join("")}</dl>
    </section>
  </div>
  <h2>الحركة الشهرية بحسب القيود</h2>
  ${monthRows ? `<table><thead><tr><th>الشهر</th><th style="text-align:left">الإيراد</th><th style="text-align:left">المصاريف</th><th style="text-align:left">النتيجة</th><th style="text-align:left">حركة الصندوق</th></tr></thead><tbody>${monthRows}</tbody></table>` : '<p class="empty">لا توجد قيود في الفترة المختارة.</p>'}
  <p class="note">من القيود المرحّلة فقط، بالدينار العراقي. تحتاج التغطية التاريخية والأرصدة الافتتاحية والاعتراف بالإيراد إلى مطابقة قبل اعتماد القوائم الرسمية.${data.firstPosted ? ` أقدم حركة منفّذة في الدفتر <bdi class="num">${esc(data.firstPosted)}</bdi>.` : ""}</p>
  <div class="signs"><div>المحاسب</div><div>المدير</div></div>
  </body></html>`;
}
