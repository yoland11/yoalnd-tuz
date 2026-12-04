import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const baseUrl = (process.argv[2] || "https://ajn.local").replace(/\/$/, "");
const output = path.resolve(process.argv[3] || "output/pdf/AJN-ERP-Portal-Links.html");
const sources = [
  "src/views/admin/_layout.tsx",
  "src/views/staff/index.tsx",
  "src/views/staff/photography/index.tsx",
  "src/views/staff/photography/shoots.tsx",
];
const links = [];
for (const sourceFile of sources) {
  const source = await readFile(sourceFile, "utf8");
  const pattern = /\{[^{}]{0,600}?href:\s*"([^"]+)"[^{}]{0,600}?label:\s*"([^"]+)"[^{}]{0,600}?\}/gs;
  for (const match of source.matchAll(pattern)) {
    const href = match[1]; const label = match[2];
    if (href.startsWith("/") && !href.includes("${")) links.push({ href, label });
  }
}
const unique = [...new Map(links.map((item) => [item.href, item])).values()].sort((a, b) => a.href.localeCompare(b.href));
const groups = new Map();
for (const item of unique) {
  const group = classify(item.href);
  if (!groups.has(group)) groups.set(group, []);
  groups.get(group).push(item);
}
const sections = [...groups.entries()].map(([group, items]) => `
  <section><h2>${escapeHtml(group)} <span>${items.length}</span></h2>
  <div class="links">${items.map((item) => `<a href="${escapeHtml(baseUrl + item.href)}"><strong>${escapeHtml(item.label)}</strong><small dir="ltr">${escapeHtml(item.href)}</small></a>`).join("")}</div></section>`).join("");
const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>روابط بوابات AJN ERP</title><style>
@page{size:A4;margin:15mm 12mm 16mm}*{box-sizing:border-box}body{font-family:Tahoma,Arial,sans-serif;color:#17151f;margin:0;background:#fff;font-size:10pt}header{padding:18px 20px;border:1px solid #ddc787;border-radius:14px;background:linear-gradient(135deg,#17131f,#2b2136);color:#fff;margin-bottom:14px}h1{margin:0;color:#e4c66d;font-size:22pt}header p{margin:7px 0 0;color:#e9e5ee;line-height:1.7}.meta{display:flex;gap:8px;margin-top:12px;flex-wrap:wrap}.meta b{background:#ffffff17;border:1px solid #ffffff24;padding:5px 9px;border-radius:99px;font-size:8.5pt}section{break-inside:avoid;margin:0 0 12px}h2{font-size:13pt;margin:0 0 6px;padding:8px 10px;border-right:4px solid #c6a64e;background:#f6f3ea;color:#302637}h2 span{float:left;background:#302637;color:white;border-radius:20px;padding:2px 8px;font-size:8pt}.links{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:5px}a{min-width:0;display:flex;direction:ltr;flex-direction:column;gap:2px;text-decoration:none;color:#201927;border:1px solid #e8e3ea;border-radius:7px;padding:7px 9px;break-inside:avoid;background:#fff;overflow:hidden}a strong{direction:rtl;text-align:right;font-size:9.5pt;overflow-wrap:anywhere}a small{display:block;align-self:stretch;width:100%;min-width:0;max-width:100%;direction:ltr;unicode-bidi:isolate;font-family:Consolas,monospace;color:#755f22;font-size:7.1pt;white-space:normal;overflow-wrap:anywhere;word-break:break-all;text-align:left}.note{border:1px solid #eadba8;background:#fffaf0;padding:9px 12px;border-radius:9px;line-height:1.7;margin-bottom:12px}@media print{a{color:#201927}.links{gap:4px}}</style></head><body>
<header><h1>AJN ERP - دليل الروابط المباشرة</h1><p>بوابات الإدارة والموظفين على السيرفر المحلي داخل شبكة المحل. ظهور الصفحة يعتمد على صلاحيات الحساب.</p><div class="meta"><b>العنوان الأساسي: ${escapeHtml(baseUrl)}</b><b>${unique.length} رابطاً</b><b>24-11-2026</b></div></header>
<div class="note">اضغط على أي بطاقة لفتح الرابط مباشرة. هذه الروابط تعمل عندما يكون الجهاز متصلاً بشبكة المحل ويثق بشهادة AJN المحلية. لا تفتح السيرفر للإنترنت العام.</div>
${sections}</body></html>`;
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, html, "utf8");
console.log(JSON.stringify({ ok: true, output, links: unique.length, groups: groups.size }));

function classify(href) {
  if (href.startsWith("/staff/photography")) return "بوابة موظفي التصوير";
  if (href.startsWith("/staff")) return "بوابة الموظفين والحضور";
  if (href.startsWith("/representative")) return "بوابة المندوبين";
  if (href.startsWith("/admin/graduation")) return "التخرج والتجهيز والإنتاج";
  if (href.startsWith("/admin/research")) return "مركز الأبحاث العلمية";
  if (/^\/admin\/(finance|accounting|expenses|sales|purchases|reports|installments|suppliers|employee-advances)/.test(href)) return "المالية والحسابات";
  if (/^\/admin\/(kosha|koshas|bookings|preparation|sound-center|vehicles)/.test(href)) return "الحجوزات والكوشات";
  if (/^\/admin\/(products|categories|barcodes|inventory|warehouse|production|reserved-stock|pos|wholesale)/.test(href)) return "المتجر والمخزون والإنتاج";
  if (/^\/admin\/(staff|crews|attendance|tasks|approvals|hr|employee-performance)/.test(href)) return "الموظفون والموارد البشرية";
  if (/^\/admin\/(assets|asset-|maintenance|purchase-comparison)/.test(href)) return "الأصول والصيانة";
  if (/^\/admin\/(local-server|system-health|backup|disaster-recovery|sync-center|settings|print|invoice-designer|report-designer|activity-log|recycle-bin)/.test(href)) return "النظام والطباعة والنسخ";
  if (href.startsWith("/admin")) return "الإدارة والعمليات العامة";
  return "البوابات العامة";
}
function escapeHtml(value) { return String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]); }
