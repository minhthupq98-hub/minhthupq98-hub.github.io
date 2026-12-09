import { mountReceiptAssistant } from './receipt-assistant.js?v=grab-anh-20261209';
import { SUPABASE_URL, SUPABASE_KEY, ADMIN_SESSION_KEY } from './config.js?v=grab-anh-20261209';
import { SupabaseClient, SupabaseOrderReader, readSupabaseOrders, readExpenses, readSettings } from './lib/supabase-order-source.js?v=grab-anh-20261209';
import { buildOwnerDashboard, monthRange, rangeToIso, rankMenuItems } from './lib/owner-dashboard.js?v=grab-anh-20261209';
import { SupabaseSettlementStore, ordersForReconcile, previewGrabFile } from './lib/settlement-store.js?v=grab-anh-20261209';
import { parseGrabStatementText, completeStatement, statementToCsv } from './lib/grab-statement.js?v=grab-anh-20261209';
import { buildReconcileReport } from './lib/reconcile-report.js?v=grab-anh-20261209';
import { SupabaseShiftStore, shiftPreview, applyStartDate, parseVndInput, MOVE_KIND } from './lib/shift-store.js?v=grab-anh-20261209';
import { initAssistant, refreshAssistant } from './assistant.js?v=grab-anh-20261209';
import { TAX_RULES, estimateTax, compareMethods, projectYear, yearProgress } from './lib/tax.js?v=grab-anh-20261209';
import { readSpendingEntries, summarizeSpending, spendingMethodLabel } from './lib/spending.js?v=grab-anh-20261209';
import { mountFinanceAgent } from './finance-agent.js?v=grab-anh-20261209';
import { SupabaseInventoryStore, PURCHASE_UNITS, MEASURES, measureSize, MOVE_LABEL, parseQtyInput, recipeAt, recipeCost, menuCostTable, stockStatus, cogsSummary, missingRecipes } from './lib/inventory.js?v=grab-anh-20261209';

const OWN_KEY = 'the-khe-ops-session';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const vnd = (n) => `${new Intl.NumberFormat('vi-VN').format(Number(n) || 0)}đ`; // Number(-0)||0 = 0, hết "-0đ"
const percent = (n) => n == null ? 'Chưa đủ dữ liệu' : `${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 }).format(n)}%`;
const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);
const fmtDate = (iso) => new Date(Date.parse(iso) + 7 * 3600e3).toISOString().slice(0, 10);
// "09:05 17/11" trong năm nay, thêm năm nếu khác năm (giờ Việt Nam).
const fmtTime = (iso) => {
  if (!iso) return 'chưa có';
  const t = new Date(Date.parse(iso) + 7 * 3600e3).toISOString();
  return `${t.slice(11, 16)} ${t.slice(8, 10)}/${t.slice(5, 7)}${t.slice(0, 4) === today().slice(0, 4) ? '' : `/${t.slice(0, 4)}`}`;
};
const dm = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const spanText = (from, toExcl) => { const to = addDays(toExcl, -1); return from === to ? `${dm(from)}/${from.slice(0, 4)}` : `${dm(from)} - ${dm(to)}/${to.slice(0, 4)}`; };

const client = new SupabaseClient({ url: SUPABASE_URL, key: SUPABASE_KEY });
const store = new SupabaseSettlementStore(client);
const shifts = new SupabaseShiftStore(client);
const inventory = new SupabaseInventoryStore(client);
let inv = null;
let shiftState = { startDate: null, open: null, moves: [], recent: [] };
let quick = 'month';
let currentGrabFeeRate = 0;

// Phiên: ưu tiên phiên riêng của màn này; nếu chưa có thì mượn access token còn hạn của
// admin cùng tên miền. KHÔNG dùng refresh token của admin (làm xoay vòng sẽ đăng xuất admin).
function findSession() {
  for (const [store, key] of [[sessionStorage, OWN_KEY], [localStorage, ADMIN_SESSION_KEY]]) {
    try {
      const s = JSON.parse(store.getItem(key) || 'null');
      if (s?.access_token && s.expires_at * 1000 > Date.now() + 60e3) return s.access_token;
    } catch { /* bỏ qua phiên hỏng */ }
  }
  return null;
}

function showLogin(msg = '') {
  savedReceipts?.clear(); savedReceipts = null;
  $('app').hidden = true;
  $('navToggle').hidden = true;
  $('logout').hidden = true;
  $('login').hidden = false;
  $('loginErr').textContent = msg;
}

$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  $('loginErr').textContent = '';
  try {
    const s = await client.signIn(f.get('email'), f.get('password'));
    sessionStorage.setItem(OWN_KEY, JSON.stringify({ access_token: s.access_token, expires_at: s.expires_at }));
    start();
  } catch (err) {
    $('loginErr').textContent = err.message;
  }
});
$('logout').addEventListener('click', () => { sessionStorage.removeItem(OWN_KEY); client.useSession(null); showLogin(); });

function currentRange() {
  const t = today();
  if (quick === 'today') return { from: t, to: addDays(t, 1) };
  if (quick === '7d') return { from: addDays(t, -6), to: addDays(t, 1) };
  return monthRange($('month').value || t.slice(0, 7));
}

document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => {
  quick = b.dataset.q;
  markSeg();
  load();
}));
function markSeg() {
  document.querySelectorAll('.seg button').forEach((x) => { x.classList.toggle('on', x.dataset.q === quick); x.setAttribute('aria-pressed', String(x.dataset.q === quick)); });
}
function fillMonths() {
  const [y, m] = today().split('-').map(Number);
  $('month').innerHTML = Array.from({ length: 24 }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    const v = d.toISOString().slice(0, 7);
    return `<option value="${v}">Tháng ${d.getUTCMonth() + 1}/${d.getUTCFullYear()}</option>`;
  }).join('');
}
$('month').addEventListener('change', () => { quick = 'month'; markSeg(); load(); });
$('reload').addEventListener('click', load);
const typing = (t) => ['INPUT', 'SELECT', 'TEXTAREA'].includes(t.tagName) || t.isContentEditable;
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('sidenav').classList.contains('open')) { setNav(false); $('navToggle').focus(); return; }
  if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target) || $('app').hidden) return;
  if (e.key === 'r') load();
  const n = Number(e.key);
  if (n >= 1 && n <= VIEWS.length) location.hash = VIEWS[n - 1];
});

// ---------- Ticket 7: danh mục bên trái, mỗi mục một địa chỉ #... (nút Back dùng được) ----------
const VIEWS = [...document.querySelectorAll('.view')].map((v) => v.dataset.view);
const PERIOD_VIEWS = new Set(['tong-quan', 'kho', 'chi-phi', 'doi-soat', 'tro-ly']);
const currentView = () => (VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : VIEWS[0]);

function showView(moveFocus) {
  const v = currentView();
  for (const s of document.querySelectorAll('.view')) s.hidden = s.dataset.view !== v;
  for (const a of document.querySelectorAll('[data-nav]')) {
    if (a.dataset.nav === v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  document.title = `${$(`h-${v}`).textContent} · THE KHE`;
  // Thanh chọn kỳ chỉ hiện ở mục có số theo kỳ.
  $('filters').hidden = !PERIOD_VIEWS.has(v);
  $('invMsg').innerHTML = '';
  setNav(false);
  if (moveFocus) { window.scrollTo(0, 0); $(`h-${v}`).focus({ preventScroll: true }); }
}

function setNav(open) {
  const nav = $('sidenav');
  if (nav.classList.contains('open') === open) return;
  nav.classList.toggle('open', open);
  $('scrim').hidden = !open;
  $('navToggle').setAttribute('aria-expanded', String(open));
  $('navToggle').setAttribute('aria-label', open ? 'Đóng danh mục' : 'Mở danh mục');
  if (open) nav.querySelector('[aria-current=page]')?.focus();
}

window.addEventListener('hashchange', () => { if (VIEWS.includes(location.hash.slice(1))) showView(true); });
$('navToggle').addEventListener('click', () => setNav(!$('sidenav').classList.contains('open')));
$('scrim').addEventListener('click', () => setNav(false));
// Bấm lại đúng mục đang mở (hash không đổi) vẫn đóng ngăn kéo và đưa về đầu mục.
$('sidenav').addEventListener('click', (e) => { const a = e.target.closest('[data-nav]'); if (a && a.dataset.nav === currentView()) { e.preventDefault(); showView(true); } });
const badge = (view, text) => { $(`nb-${view}`).textContent = text ? String(text) : ''; };
showView(false);

async function load() {
  const fresh = findSession();
  if (fresh && fresh !== client.accessToken) client.useSession(fresh);
  const range = currentRange();
  // Đọc cả kỳ so sánh (tối đa 31 ngày trước) trong một lượt.
  const span = { from: addDays(range.from, -31), to: range.to };
  $('status').textContent = 'Đang đọc số từ app Order...';
  try {
    const [settings, src, expenses] = await Promise.all([
      readSettings(client),
      readSupabaseOrders(new SupabaseOrderReader(client, rangeToIso(span))),
      readExpenses(client, { fromDate: span.from, toDate: span.to }),
    ]);
    if (src.status !== 'ok' && /đăng nhập/i.test(src.error)) return showLogin(src.error);
    // Tháng đã tải báo cáo Grab: dùng tỷ lệ phí thật (phí / doanh thu Grab báo) thay cho tỷ lệ cài đặt.
    let grabFeeRate = Number(settings?.grab_fee_rate ?? 0), grabActual = false;
    if (quick === 'month') {
      const st = await client.select('ops_settlement_lines', `select=platform_fee,tax_withheld,amount_paid,platform_funded_support&line_type=eq.period_total&period=eq.${range.from.slice(0, 7)}`).catch(() => []);
      const fee = st.reduce((a, l) => a + l.platform_fee, 0), gross = st.reduce((a, l) => a + l.platform_fee + l.tax_withheld + l.amount_paid - l.platform_funded_support, 0);
      if (gross > 0) { grabFeeRate = (fee / gross) * 100; grabActual = true; }
    }
    const d = buildOwnerDashboard({
      orders: src.orders, expenses, range, now: new Date().toISOString(), syncedAt: src.syncedAt,
      grabFeeRate, sourceStatus: src.status, sourceError: src.error,
    });
    if (grabActual) d.warnings = d.warnings.filter((w) => !w.startsWith('Phí Grab là ước tính'));
    render(d, settings);
    $('status').textContent = '';
    await loadShift();
    loadInventory();
    loadLedger();
    loadSpending();
    currentGrabFeeRate = Number(settings?.grab_fee_rate ?? 0);
    loadTax(currentGrabFeeRate);
  } catch (err) {
    if (/đăng nhập/i.test(err.message)) return showLogin(err.message);
    $('status').textContent = `Không đọc được số: ${err.message}. Bấm Tải lại để thử lại.`;
  }
}

let savedReceipts = null;
async function loadSpending() {
  if (!savedReceipts) { const receiptSessionToken = client.accessToken; savedReceipts = mountReceiptAssistant($('savedReceipts'), { client, historyOnly: true, isCurrentSession: () => client.accessToken === receiptSessionToken && !!receiptSessionToken, afterWrite: load }); }
  else savedReceipts.refreshHistory();
  try {
    const entries = await readSpendingEntries(client, currentRange());
    const summary = summarizeSpending(entries);
    $('spendingSummary').innerHTML = `<div class="kpis"><div class="kpi"><div class="l">Tổng tiền đã chi</div><div class="v">${vnd(summary.total)}</div></div><div class="kpi"><div class="l">Mua hàng vào kho</div><div class="v">${vnd(summary.stock)}</div></div><div class="kpi"><div class="l">Chi vận hành đã trả</div><div class="v">${vnd(summary.expense)}</div></div></div><div class="kpis">${[['Tiền mặt đã chi', summary.byMethod.cash], ['Chuyển khoản đã chi', summary.byMethod.transfer], ['Chưa xác định phương thức', summary.byMethod.unknown]].map(([label, amount]) => `<div class="kpi"><div class="l">${label}</div><div class="v">${vnd(amount)}</div></div>`).join('')}</div>`;
    $('spendingGroups').innerHTML = table([['Nhóm chi'], ['Tiền đã chi', 1]], summary.byCategory.map((x) => [esc(x.category), vnd(x.amount)]));
    $('spendingEntries').innerHTML = table([['Ngày chi'], ['Nội dung'], ['Nhóm'], ['Cách ghi'], ['Thanh toán'], ['Số tiền', 1]], entries.slice(0, 200).map((x) => [esc(x.paid_date), esc(x.name), esc(x.category), x.kind === 'stock' ? 'Mua hàng vào kho' : 'Chi vận hành', esc(spendingMethodLabel(x)), vnd(x.amount)]));
  } catch (e) { $('spendingSummary').innerHTML = `<p class="err">Chưa đọc được báo cáo tiền chi: ${esc(e.message)}</p>`; }
}

let rankingItems = [];
function renderRanking() {
  const metric = $('rankingMetric').value;
  const ranked = rankMenuItems(rankingItems, metric);
  const selectedLabel = $('rankingMetric').selectedOptions[0].textContent;
  $('rankingStatus').textContent = ranked.length ? `${ranked.length} món · ${selectedLabel} từ cao xuống thấp` : 'Chưa có món đủ dữ liệu để xếp hạng theo tiêu chí này.';
  $('topItems').innerHTML = ranked.length ? table([['Hạng · Món'], ['SL', 1], ['Doanh thu', 1], ['Lãi gộp', 1], ['Biên %', 1]], ranked.map((i) => [
    `<b>${i.rank}.</b> ${esc(i.name)}`, i.qty, vnd(i.listRevenue), i.missingCost ? 'Chưa đủ giá vốn' : vnd(i.margin), percent(i.marginPct),
  ])) : '<p class="muted">Chọn tiêu chí khác hoặc bổ sung giá vốn cho món.</p>';
}
$('rankingMetric').addEventListener('change', renderRanking);

function delta(v, label) {
  if (v === null || v === undefined) return `<span class="muted small">chưa có ${label}</span>`;
  const cls = v >= 0 ? 'up' : 'down';
  return `<span class="${cls} small">${v >= 0 ? '▲' : '▼'} ${Math.abs(v)}% ${label}</span>`;
}

const table = (head, rows) => rows.length
  ? `<table class="${head.length >= 5 ? 'stack' : ''}"><thead><tr>${head.map(([h, n]) => `<th class="${n ? 'n' : ''}">${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td class="${head[i][1] ? 'n' : ''}" data-label="${esc(String(head[i][0]).replace(/<[^>]*>/g, ''))}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`
  : '<p class="muted">Không có dữ liệu.</p>';

const KIND = { data: 'Dữ liệu lệch', refund: 'Kiểm hoàn tiền', unpaid: 'Chưa thu', stale: 'Đơn treo', no_cost: 'Thiếu giá vốn' };

// Biểu đồ cột doanh thu theo ngày: có trục, vạch lưới, nhãn ngày, chạm/di chuột để xem số.
const short = (n) => (n >= 1e6 ? `${(n / 1e6).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}tr` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
function niceMax(v) {
  if (v <= 0) return 100000;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((x) => x >= v);
}
let dayData = [];
function renderDays(days) {
  dayData = days;
  if (!days.length) { $('days').innerHTML = '<p class="muted">Chưa có ngày nào.</p>'; $('dayReadout').textContent = ''; return; }
  const top = niceMax(Math.max(...days.map((x) => x.revenue)));
  const t = today();
  const every = days.length > 16 ? Math.ceil(days.length / 8) : 1;
  const grid = [1, 0.5, 0].map((f) => `<div class="g" style="bottom:${f * 100}%"><span>${f ? short(top * f) : '0'}</span></div>`).join('');
  const bars = days.map((x, i) => `<button type="button" class="bar${x.date === t ? ' today' : ''}${x.revenue ? '' : ' zero'}" data-i="${i}"
    aria-label="${dm(x.date)}: ${vnd(x.revenue)}, ${x.orders} đơn"><i style="height:${(x.revenue / top) * 100}%"></i>
    <span class="x">${x.date === t || (i % every === 0 && days[i + 1]?.date !== t) ? Number(x.date.slice(8)) : ''}</span></button>`).join('');
  $('days').innerHTML = `<div class="plot">${grid}<div class="cols">${bars}</div></div>`;
  const best = days.reduce((a, x, i) => (x.revenue > days[a].revenue ? i : a), 0);
  showDay(best, true);
}
function showDay(i, isBest = false) {
  const x = dayData[i]; if (!x) return;
  for (const b of $('days').querySelectorAll('.bar')) b.classList.toggle('sel', Number(b.dataset.i) === i);
  const total = dayData.reduce((s, y) => s + y.revenue, 0);
  $('dayReadout').innerHTML = `<b>${dm(x.date)}${x.date === today() ? ' (hôm nay)' : ''}</b> · ${vnd(x.revenue)} · ${x.orders} đơn${isBest ? ' <span class="muted">(ngày cao nhất)</span>' : ''}<span class="muted"> · cả kỳ ${vnd(total)}, TB ${vnd(Math.round(total / dayData.length))}/ngày</span>`;
}
$('days').addEventListener('click', (e) => { const b = e.target.closest('.bar'); if (b) showDay(Number(b.dataset.i)); });
$('days').addEventListener('mouseover', (e) => { const b = e.target.closest('.bar'); if (b) showDay(Number(b.dataset.i)); });
$('days').addEventListener('focusin', (e) => { const b = e.target.closest('.bar'); if (b) showDay(Number(b.dataset.i)); });

// Một câu tiếng Việt thường đọc là hiểu kỳ này lời hay lỗ.
function plainSentence(d) {
  const k = d.kpi, label = quick === 'today' ? 'Hôm nay' : quick === '7d' ? '7 ngày qua' : `Tháng ${$('month').value.slice(5, 7)}/${$('month').value.slice(0, 4)}`;
  if (!k.orders) return `${label}: chưa có đơn hoàn tất.`;
  const parts = ['nguyên liệu'];
  if (k.grabFeeEstimate) parts.push('phí Grab');
  if (k.expenses) parts.push(`${vnd(k.expenses)} chi phí`);
  const verdict = k.netProfit >= 0 ? `quán <b class="up">lãi ${vnd(k.netProfit)}</b>` : `quán <b class="down">đang lỗ ${vnd(-k.netProfit)}</b>`;
  const tail = k.expenses ? '' : ' Chưa nhập chi phí (mặt bằng, lương, điện nước) nên số lãi còn cao hơn thực tế.';
  return `${label}: bán được <b>${vnd(k.revenue)}</b> từ ${k.orders} đơn. Trừ ${parts.join(', ')}, ${verdict}.${tail}`;
}

function render(d, settings) {
  $('login').hidden = true;
  $('app').hidden = false;
  $('navToggle').hidden = false;
  $('logout').hidden = false;
  const cmp = d.previousRange.partial ? `cùng ${d.days.length} ngày kỳ trước` : 'kỳ trước';
  $('meta').textContent = `${spanText(d.range.from, d.range.to)} · so với ${spanText(d.previousRange.from, d.previousRange.to)} · đọc lúc ${fmtTime(d.syncedAt)} · đơn mới nhất ${fmtTime(d.lastOrderAt)}`;
  $('meta').title = settings?.shop_name || 'THE KHE';
  const bad = d.warnings.filter((w) => d.sourceStatus !== 'ok' && w.startsWith('Nguồn'));
  const notes = d.warnings.filter((w) => !bad.includes(w));
  $('warnBad').innerHTML = bad.map((w) => `<div class="warn bad">${esc(w)}</div>`).join('');
  $('warnBox').hidden = !notes.length;
  $('warnSummary').textContent = `${notes.length} lưu ý về độ chính xác của số`;
  $('warnings').innerHTML = notes.map((w) => `<div class="warn">${esc(w)}</div>`).join('');
  const k = d.kpi;
  const est = (on) => (on ? '<span class="tag">ước tính</span>' : '');
  $('plainSentence').innerHTML = plainSentence(d);
  const hero = [
    ['Bán được', vnd(k.revenue), `<span class="muted small">${k.orders} đơn</span> ${delta(d.change.revenue, cmp)}`],
    [`Lãi sau nguyên liệu${k.grabRevenue > 0 ? ' & phí Grab' : ''}${est(k.grabRevenue > 0)}`, vnd(k.contribution), '<span class="muted small">chưa trừ mặt bằng, lương, điện nước</span>'],
    [`Còn lãi thật${est(!d.complete || d.estimated)}`, `<span class="${k.netProfit < 0 ? 'down' : ''}">${vnd(k.netProfit)}</span>`, d.complete ? `<span class="muted small">sau ${vnd(k.expenses)} chi phí</span>` : '<span class="muted small">chưa nhập chi phí kỳ này</span>'],
    ['Thuế nên để dành', `<span id="taxHeroValue">…</span>`, '<a href="#thue" class="small">Xem chi tiết thuế →</a>'],
  ];
  const minor = [
    ['Số đơn hoàn tất', k.orders, delta(d.change.orders, cmp)],
    ['Lãi gộp (sau giá vốn)', vnd(k.grossProfit), delta(d.change.grossProfit, cmp)],
    ['Giá trị TB/đơn', vnd(k.avgTicket), delta(d.change.avgTicket, cmp)],
    ['Chi phí đã nhập', vnd(k.expenses), ''],
    ['Tiền về tại quầy', vnd(k.cashIn.cash + k.cashIn.transfer), `<span class="muted small">TM ${vnd(k.cashIn.cash)} · CK ${vnd(k.cashIn.transfer)}</span>`],
    [`Grab còn phải trả${est(k.grabRevenue > 0)}`, vnd(k.grabReceivableEstimate), ''],
    ['Giảm giá đã cho', vnd(k.discounts), ''],
  ];
  const kpiHtml = (cards) => cards.map(([l, v, s]) => `<div class="kpi"><div class="l">${l}</div><div class="v">${v}</div>${s}</div>`).join('');
  $('kpis').innerHTML = kpiHtml(hero);
  $('kpis2').innerHTML = kpiHtml(minor);
  $('fnbKpis').innerHTML = kpiHtml([
    ['Biên lãi gộp', percent(k.grossMarginPct), '<span class="muted small">Lãi gộp / doanh thu sau giảm giá</span>'],
    ['Tỷ lệ giá vốn', percent(k.foodCostPct), '<span class="muted small">Theo giá vốn lưu trong đơn</span>'],
    ['Biên lãi ròng · tạm tính', percent(k.netMarginPct), '<span class="muted small">Theo chi phí đã nhập, chưa xác nhận đủ</span>'],
    ['Tỷ lệ chi phí đã nhập', percent(k.expensePct), '<span class="muted small">Chưa bao gồm giá vốn và phí Grab</span>'],
    ['Tỷ lệ giảm giá', percent(k.discountPct), '<span class="muted small">Giảm giá / doanh thu trước giảm</span>'],
    ['Tỷ lệ hủy đơn', percent(k.cancelPct), `<span class="muted small">${k.cancelledOrders} / ${k.totalOrders} đơn tạo trong kỳ</span>`],
  ]);

  renderDays(d.days);

  $('channels').innerHTML = table([['Kênh'], ['Đơn', 1], ['Doanh thu', 1], ['Lãi sau phí sàn', 1], ['Biên %', 1]],
    d.channels.map((c) => [esc(c.label), c.orders, vnd(c.revenue), vnd(c.contribution), percent(c.marginPct)]));

  $('issueCount').textContent = d.issues.length;
  badge('tong-quan', d.issues.length);
  const issueRows = d.issues.map((i) => [`#${esc(i.orderNumber)}`, esc(i.businessDate), esc(i.channel), `<b>${KIND[i.kind]}</b> ${esc(i.label)}`, vnd(i.amount)]);
  $('issues').innerHTML = d.issues.length ? table([['Đơn'], ['Ngày'], ['Kênh'], ['Vấn đề'], ['Tiền', 1]], issueRows) : '<p class="muted">Không có đơn lệch trong kỳ.</p>';

  const itemRows = (xs) => xs.map((i) => [esc(i.name), i.qty, vnd(i.listRevenue), vnd(i.margin), i.missingCost ? '<span class="tag">Thiếu giá vốn</span>' : `<span class="${i.marginPct < 0 ? 'down' : ''}">${percent(i.marginPct)}</span>`]);
  const head = [['Món'], ['SL', 1], ['Doanh thu', 1], ['Lãi gộp', 1], ['Biên %', 1]];
  rankingItems = d.items;
  renderRanking();
  const low = d.items.filter((i) => !i.missingCost).sort((a, b) => a.margin - b.margin).slice(0, 5);
  $('lowItems').innerHTML = low.length ? table(head, itemRows(low)) : '<p class="muted">Chưa có món đủ giá vốn để so sánh.</p>';
  $('menuMetrics').innerHTML = table([['Món'], ['SL', 1], ['Lãi / phần', 1], ['Giá vốn %', 1], ['Biên lãi %', 1]],
    d.items.map((i) => [esc(i.name), i.qty, vnd(i.profitPerItem), percent(i.costPct), percent(i.marginPct)]));

  $('expenses').innerHTML = d.expenseByCategory.length
    ? table([['Nhóm'], ['Số khoản', 1], ['Tổng', 1]], d.expenseByCategory.map((e) => [esc(e.category), e.count, vnd(e.amount)]))
    : '<p class="muted">Chưa có khoản chi nào trong kỳ. Nhập chi phí ở app tài chính để lãi ròng đầy đủ.</p>';
}

// ===== Thuế hộ kinh doanh: ước tính theo doanh thu cả năm =====
const TAX_PREF = 'the-khe-ops-tax';
const taxPref = () => { try { return JSON.parse(localStorage.getItem(TAX_PREF)) || {}; } catch { return {}; } };
let taxData = null;
const TIER_LABEL = { exempt: 'Chưa phải nộp', mid: 'Bậc trên 1 tỷ - 3 tỷ', high: 'Bậc 3 - 50 tỷ', top: 'Trên 50 tỷ' };
const million = (n) => { const f = (x) => new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 }).format(x); return Math.abs(n) >= 1e9 ? `${f(n / 1e9)} tỷ` : `${f(n / 1e6)} triệu`; };

async function loadTax(grabFeeRate) {
  const t = today(), year = Number(t.slice(0, 4));
  const range = { from: `${year}-01-01`, to: addDays(t, 1) };
  $('taxStatus').textContent = 'Đang cộng doanh thu từ đầu năm...';
  try {
    const [src, expenses, lines] = await Promise.all([
      readSupabaseOrders(new SupabaseOrderReader(client, rangeToIso(range))),
      readExpenses(client, { fromDate: range.from, toDate: range.to }),
      client.select('ops_settlement_lines', `select=period,tax_withheld&period=gte.${year}-01&period=lte.${year}-12`).catch(() => []),
    ]);
    const done = src.orders.filter((o) => o.status === 'completed' && o.businessDate >= range.from);
    const quarters = [1, 2, 3, 4].map((q) => ({ q, revenue: 0, cost: 0, grabFee: 0, expenses: 0 }));
    for (const o of done) {
      const Q = quarters[Math.floor((Number(o.businessDate.slice(5, 7)) - 1) / 3)];
      Q.revenue += o.netRevenue; Q.cost += o.costOfGoods;
      if (o.channel === 'grab') Q.grabFee += Math.round(o.netRevenue * grabFeeRate / 100);
    }
    for (const e of expenses) quarters[Math.floor((Number(e.expense_date.slice(5, 7)) - 1) / 3)].expenses += Number(e.amount) || 0;
    taxData = { year, today: t, quarters, complete: src.status === 'ok',
      withheld: (lines || []).reduce((s, l) => s + (Number(l.tax_withheld) || 0), 0) };
    $('taxStatus').textContent = src.status === 'ok' ? '' : `Nguồn đơn lỗi (${src.error}), số thuế chưa đủ.`;
    renderTax();
  } catch (err) {
    $('taxStatus').textContent = `Chưa tính được thuế: ${err.message}`;
    if ($('taxHeroValue')) $('taxHeroValue').textContent = 'Chưa tính được';
  }
}

function renderTax() {
  if (!taxData) return;
  const pref = taxPref();
  $('taxMethod').value = pref.method || 'revenue';
  $('taxBasis').value = pref.basis || 'projected';
  const { year, quarters, withheld } = taxData;
  const sumQ = (f) => quarters.reduce((s, q) => s + f(q), 0);
  const ytd = { revenue: sumQ((q) => q.revenue), expenses: sumQ((q) => q.cost + q.grabFee + q.expenses) };
  const prog = yearProgress(year, taxData.today);
  const projected = projectYear({ revenueYtd: ytd.revenue, expensesYtd: ytd.expenses }, prog);
  const basis = $('taxBasis').value === 'ytd' ? ytd : projected;
  const tax = estimateTax({ revenue: basis.revenue, expenses: basis.expenses, pitMethod: $('taxMethod').value, withheld });
  const cmpM = compareMethods({ revenue: basis.revenue, expenses: basis.expenses });
  // Phần thuế ứng với số đã bán tới hôm nay: để dành ngay bây giờ.
  const share = basis.revenue ? ytd.revenue / basis.revenue : 0;
  const reserveNow = Math.max(0, Math.round(tax.total * share) - withheld);

  $('taxYear').textContent = year;
  $('taxTier').textContent = TIER_LABEL[tax.tier];
  $('taxMethod').closest('label').hidden = tax.tier !== 'mid';
  const basisText = $('taxBasis').value === 'ytd' ? `Tới hôm nay quán bán được ${million(ytd.revenue)}` : `Tới hôm nay quán bán được ${million(ytd.revenue)}; giữ tốc độ này thì cả năm khoảng ${million(projected.revenue)}`;
  $('taxSentence').innerHTML = tax.tier === 'exempt'
    ? `${esc(basisText)}. Dưới ${million(TAX_RULES.exemptThreshold)}/năm nên <b class="up">chưa phải nộp thuế GTGT và thuế thu nhập</b>. Còn cách ngưỡng ${million(tax.headroom)}.`
    : `${esc(basisText)}, vượt ${million(TAX_RULES.exemptThreshold)} nên phải nộp thuế. Cả năm khoảng <b>${vnd(tax.total)}</b>; phần ứng với số đã bán, chị nên để dành <b>${vnd(reserveNow)}</b> ngay.`;
  const card = (l, v, s = '') => `<div class="kpi"><div class="l">${l}</div><div class="v">${v}</div>${s ? `<span class="muted small">${s}</span>` : ''}</div>`;
  $('taxBig').innerHTML = [
    card('Nên để dành tới hôm nay', vnd(reserveNow), withheld ? `đã trừ ${vnd(withheld)} Grab nộp thay` : 'cho số đã bán từ đầu năm'),
    card('Thuế GTGT cả năm', vnd(tax.vat), tax.vat ? `${TAX_RULES.vatRate}% × doanh thu` : 'chưa phải nộp'),
    card('Thuế thu nhập cá nhân cả năm', vnd(tax.pit), !tax.pit ? (tax.tier === 'exempt' ? 'chưa phải nộp' : 'lãi âm, chưa phát sinh') : tax.method === 'revenue' ? `${TAX_RULES.pitRevenueRate}% × phần vượt ${million(TAX_RULES.exemptThreshold)}` : `${TAX_RULES.pitIncomeRates[tax.tier]}% × lãi`),
    card('Doanh thu tính thuế', vnd(basis.revenue), $('taxBasis').value === 'ytd' ? 'đã bán tới hôm nay' : 'ước cả năm'),
  ].join('');
  $('taxMethodHint').textContent = tax.tier !== 'mid' ? '' : cmpM.cheaper === $('taxMethod').value
    ? 'Cách đang chọn đang có lợi hơn với số hiện tại.'
    : `Cách "${cmpM.cheaper === 'income' ? 'theo lãi' : 'theo % doanh thu'}" thấp hơn ${vnd(Math.abs(cmpM.byIncome.pit - cmpM.byRevenue.pit))} nhưng cần sổ sách và hóa đơn chi phí đầy đủ; hỏi kế toán trước khi đổi.`;

  $('taxQuarters').innerHTML = table([['Quý'], ['Doanh thu', 1], ['Thuế tạm tính', 1], ['Hạn nộp', 1]], quarters.map((q) => [
    `Q${q.q}`, vnd(q.revenue), vnd(basis.revenue ? Math.round(tax.total * q.revenue / basis.revenue) : 0), tax.tier === 'exempt' ? (q.q <= 2 ? `Báo doanh thu 31/07/${year}` : `Báo doanh thu 31/01/${year + 1}`) : QUARTER_DUE[q.q](year)]));
  $('taxRules').innerHTML = `<ol class="tax-steps">
    <li>Doanh thu cả năm từ ${million(TAX_RULES.exemptThreshold)} trở xuống: không nộp thuế GTGT và thuế thu nhập cá nhân.</li>
    <li>Trên ${million(TAX_RULES.exemptThreshold)} đến ${million(TAX_RULES.midCap)}: GTGT ${TAX_RULES.vatRate}% trên toàn bộ doanh thu; thuế thu nhập chọn ${TAX_RULES.pitRevenueRate}% × (doanh thu - ${million(TAX_RULES.exemptThreshold)}) hoặc ${TAX_RULES.pitIncomeRates.mid}% × (doanh thu - chi phí).</li>
    <li>Trên ${million(TAX_RULES.midCap)}: thuế thu nhập ${TAX_RULES.pitIncomeRates.high}% × (doanh thu - chi phí), trên 50 tỷ là ${TAX_RULES.pitIncomeRates.top}%.</li>
    <li>Đơn GrabFood: Grab đã khấu trừ, nộp thay thuế trên từng đơn; phần này được trừ khi quyết toán. Nhập file đối soát Grab ở mục Đối soát để trừ ra (hiện đã ghi nhận ${vnd(withheld)}).</li>
    ${TAX_RULES.notes.map((n) => `<li>${n}</li>`).join('')}
  </ol>${TAX_RULES.sources.length ? `<p class="muted small">Nguồn: ${TAX_RULES.sources.map((x) => `<a href="${x.url}" target="_blank" rel="noopener">${esc(x.label)}</a>`).join(' · ')}</p>` : ''}`;
  if ($('taxHeroValue')) $('taxHeroValue').textContent = tax.tier === 'exempt' ? 'Chưa phải nộp' : vnd(reserveNow);
}
const QUARTER_DUE = TAX_RULES.quarterDue;
for (const id of ['taxMethod', 'taxBasis']) $(id).addEventListener('change', () => {
  localStorage.setItem(TAX_PREF, JSON.stringify({ method: $('taxMethod').value, basis: $('taxBasis').value }));
  renderTax();
});

// ===== Ticket 3: sổ đối soát Grab và chốt kỳ (ghi qua RPC ops_*) =====
const FIELD = {
  line_type: 'Loại dòng', order_ref: 'Mã đơn', period: 'Kỳ', payout_id: 'Đợt trả', received_date: 'Ngày tiền về',
  platform_fee: 'Phí sàn', platform_funded_support: 'Trợ giá sàn chịu', tax_withheld: 'Thuế nộp thay', amount_paid: 'Tiền trả',
};
const ACTION = {
  import: 'Nhập file', import_duplicate_file: 'Nhập trùng file (bỏ qua)', import_blocked_locked: 'Nhập vào kỳ đã khóa (bị chặn)',
  apply_revisions: 'Áp dụng bản sửa', discard_revisions: 'Bỏ bản sửa', lock_period: 'Chốt kỳ', reopen_period: 'Mở lại kỳ',
};
const fmtVal = (f, v) => (v == null ? '-' : typeof v === 'number' && f !== 'period' ? vnd(v) : esc(v));
let ledgerReport = null;
let pendingFile = null;

const period = () => $('month').value || today().slice(0, 7);

async function loadLedger() {
  const p = period();
  $('ledgerPeriod').textContent = p;
  $('ledgerStatus').innerHTML = '<p class="muted small">Đang đọc sổ đối soát...</p>';
  try {
    const end = monthRange(p).to;
    const [ledger, src] = await Promise.all([
      store.load(),
      readSupabaseOrders(new SupabaseOrderReader(client, rangeToIso({ from: '2024-01-01', to: end }))),
    ]);
    const close = ledger.closes.find((c) => c.period === p);
    const start = shiftState.startDate;
    const kept = applyStartDate({ orders: ordersForReconcile(src.orders), lines: ledger.lines }, start);
    const openMonth = shiftState.open ? fmtDate(shiftState.open.opened_at).slice(0, 7) : null;
    const live = buildReconcileReport({
      period: p,
      orderSync: { ...src, orders: kept.orders, source: 'supabase:orders' },
      lines: kept.lines,
      pendingRevisionCount: ledger.pending.length,
      locked: close?.status === 'locked',
      openShift: openMonth != null && openMonth <= p,
      beforeStart: start != null && p < start.slice(0, 7),
    });
    if (start) live.startDate = start;
    ledgerReport = live;
    renderLedger(live, close, ledger);
  } catch (err) {
    if (/đăng nhập/i.test(err.message)) return showLogin(err.message);
    $('ledgerStatus').innerHTML = `<div class="warn bad">Không đọc được sổ đối soát: ${esc(err.message)}. Bấm Tải lại để thử lại.</div>`;
  }
}

function renderLedger(live, close, ledger) {
  const locked = close?.status === 'locked';
  // Kỳ đã khóa hiện đúng số lúc chốt, không đổi dù dữ liệu nguồn thay đổi sau đó.
  const r = locked ? close.snapshot : live;
  const notes = [];
  if (locked) notes.push(`<div class="ok">Đã chốt lúc ${fmtTime(close.locked_at)}. Số bên dưới là số lúc chốt.</div>`);
  else if (close?.status === 'reopened') notes.push(`<div class="warn">Kỳ đã mở lại lúc ${fmtTime(close.reopened_at)}. Lý do: ${esc(close.reopen_reason)}</div>`);
  if (!locked) {
    for (const b of live.blockers) notes.push(`<div class="warn bad">Chưa chốt được: ${esc(b)}</div>`);
    for (const w of live.warnings) notes.push(`<div class="warn">${esc(w)}</div>`);
    if (live.closeable) notes.push('<div class="ok">Đủ điều kiện chốt kỳ.</div>');
  }
  if (!locked && live.startDate) notes.unshift(`<div class="muted small">Sổ tính từ ${esc(live.startDate)}; dữ liệu trước ngày này bị bỏ qua.</div>`);
  $('ledgerStatus').innerHTML = notes.join('');
  const est = (on) => (on ? '<span class="tag">ước tính</span>' : '');
  $('ledgerKpis').innerHTML = [
    ['Doanh thu quản trị', vnd(r.revenue)],
    [`Lãi đóng góp${est(r.contributionEstimated)}`, vnd(r.contribution)],
    ['Tiền nhận trong kỳ', `${vnd(r.cashReceived.total)}<div class="muted small">quầy ${vnd(r.cashReceived.counter)} · Grab ${vnd(r.cashReceived.platformPayout)}</div>`],
    [`Grab còn phải trả${est(r.receivableEstimated)}`, vnd(r.platformReceivable)],
    ['Phí sàn (theo file)', vnd(r.platformFee)],
    ['Thuế sàn nộp thay', `${vnd(r.taxWithheld)}<div class="muted small">hiện riêng, không trừ doanh thu</div>`],
  ].map(([l, v]) => `<div class="kpi"><div class="l">${l}</div><div class="v">${v}</div></div>`).join('');
  $('lockBtn').hidden = locked;
  $('lockBtn').disabled = !live.closeable;
  $('reopenBtn').hidden = !locked;

  $('revisions').innerHTML = ledger.pending.length
    ? `<h3>Bản sửa chờ xác nhận</h3>${[...new Set(ledger.pending.map((x) => x.batch_id))].map((bid) => {
        const rows = ledger.pending.filter((x) => x.batch_id === bid).flatMap((x) => x.changes.map((c) => [esc(x.source_line_id), FIELD[c.field] ?? esc(c.field), fmtVal(c.field, c.before), fmtVal(c.field, c.after)]));
        return `${table([['Mã dòng'], ['Trường'], ['Trước'], ['Sau']], rows)}<div class="row"><button data-apply="${esc(bid)}">Xác nhận áp dụng</button><button class="ghost" data-discard="${esc(bid)}">Bỏ bản sửa</button></div>`;
      }).join('')}`
    : '';

  const res = locked ? [] : live.resolution;
  $('resolution').innerHTML = res.length
    ? table([['Loại'], ['Mã dòng/đơn'], ['Chi tiết']], res.map((x) => [esc(x.type), esc(x.sourceLineId ?? `#${x.orderId}`), esc(x.message)]))
    : '<p class="muted">Không có mục nào.</p>';
  $('batches').innerHTML = ledger.batches.length
    ? table([['Lúc'], ['File'], ['Kỳ'], ['Thêm', 1], ['Trùng', 1], ['Sửa', 1], ['Loại', 1]], ledger.batches.map((b) => [fmtTime(b.created_at), esc(b.file_name), esc(b.periods.join(', ')), b.added, b.duplicates, b.revisions, b.rejected]))
    : '<p class="muted">Chưa nhập file nào.</p>';
  $('audit').innerHTML = ledger.audit.length
    ? `<h3>Nhật ký</h3>${table([['Lúc'], ['Việc'], ['Chi tiết']], ledger.audit.map((a) => [fmtTime(a.created_at), ACTION[a.action] ?? esc(a.action), esc(a.detail.file_name ?? a.detail.period ?? '') + (a.detail.reason ? ` · ${esc(a.detail.reason)}` : '')]))}`
    : '';
}

async function ledgerAction(fn, okMsg) {
  try {
    await fn();
    $('grabPreview').innerHTML = okMsg ? `<div class="ok">${okMsg}</div>` : '';
  } catch (err) {
    $('grabPreview').innerHTML = `<div class="warn bad">${esc(err.message)}</div>`;
  }
  loadLedger();
}

$('grabFile').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const text = await f.text();
  const pv = previewGrabFile(text);
  if (pv.fileError) { pendingFile = null; $('grabPreview').innerHTML = `<div class="warn bad">${esc(f.name)}: ${esc(pv.fileError)}</div>`; return; }
  pendingFile = { fileName: f.name, text };
  const rows = pv.lines.map((l) => [esc(l.sourceLineId), l.lineType === 'order' ? `#${esc(l.orderId)}` : 'Tổng kỳ', esc(l.period), esc(l.receivedDate ?? '-'), vnd(l.platformFee), vnd(l.taxWithheld), vnd(l.amountPaid)]);
  $('grabPreview').innerHTML = `<h3>Xem trước: ${esc(f.name)}</h3>
    <p class="small">${pv.lines.length} dòng hợp lệ, tổng tiền trả ${vnd(pv.total)}, kỳ ${esc(pv.periods.join(', ') || '-')}. ${pv.rejected.length} dòng bị loại.</p>
    ${table([['Mã dòng'], ['Đơn'], ['Kỳ'], ['Tiền về'], ['Phí', 1], ['Thuế', 1], ['Tiền trả', 1]], rows)}
    ${pv.rejected.length ? table([['Dòng'], ['Lý do bị loại']], pv.rejected.map((x) => [x.row, esc(x.errors.join('; '))])) : ''}
    <div class="row"><button id="confirmImport" ${pv.lines.length ? '' : 'disabled'}>Ghi vào sổ</button><button id="cancelImport" class="ghost">Hủy</button></div>`;
});

const IMPORT_MSG = {
  imported: (r) => `Đã ghi ${r.added} dòng mới, bỏ qua ${r.duplicates} dòng trùng.`,
  needs_review: (r) => `Đã ghi ${r.added} dòng mới. ${r.revisions} dòng có số khác bản cũ đang chờ xác nhận${r.rejected.length ? `, ${r.rejected.length} dòng bị loại` : ''}.`,
  duplicate_file: () => 'File này đã nhập trước đó, không ghi thêm gì.',
  period_locked: (r) => `Kỳ ${r.locked_periods.join(', ')} đã khóa, không ghi gì. Mở lại kỳ nếu cần sửa.`,
  file_error: (r) => `File lỗi: ${r.error}`,
};

$('grabPreview').addEventListener('click', (e) => {
  if (e.target.id === 'cancelImport') { pendingFile = null; $('grabPreview').innerHTML = ''; }
  if (e.target.id === 'confirmImport' && pendingFile) {
    e.target.disabled = true;
    const file = pendingFile;
    pendingFile = null;
    let msg = '';
    ledgerAction(async () => { const r = await store.importFile(file); msg = IMPORT_MSG[r.status]?.(r) ?? r.status; }, '')
      .then(() => { if (msg) $('grabPreview').innerHTML = `<div class="ok">${esc(msg)}</div>`; });
  }
});

// ===== Báo cáo Grab hằng tháng dạng ảnh: OCR trên máy -> dòng tổng kỳ trong sổ đối soát =====
const TESSERACT = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.esm.min.js';
const GRAB_FIELDS = ['revenue', 'fee', 'ads', 'vat', 'pit', 'income'];
const grabForm = $('grabImgForm');
const fmtNum = (n) => (n == null ? '' : new Intl.NumberFormat('vi-VN').format(n));
const readNum = (v) => { const d = String(v || '').replace(/[^\d]/g, ''); return d ? Number(d) : null; };
$('grabImgMonth').value = (() => { const t = today(); const m = Number(t.slice(5, 7)); return m === 1 ? `${Number(t.slice(0, 4)) - 1}-12` : `${t.slice(0, 4)}-${String(m - 1).padStart(2, '0')}`; })();
let grabAppRevenue = null;

async function appGrabRevenue(p) {
  const r = monthRange(p);
  const src = await readSupabaseOrders(new SupabaseOrderReader(client, rangeToIso(r)));
  return src.orders.filter((o) => o.status === 'completed' && o.channel === 'grab' && o.businessDate >= r.from && o.businessDate < r.to).reduce((s, o) => s + o.netRevenue, 0);
}

function grabValues() { return completeStatement(Object.fromEntries(GRAB_FIELDS.map((k) => [k, readNum(grabForm.elements[k].value)]))); }
function renderGrabCheck() {
  const v = grabValues(), c = v.check, notes = [];
  if (c.missing.length) notes.push(`<div class="warn">Còn thiếu số, chị điền nốt giúp em.</div>`);
  else if (c.ok) notes.push(`<div class="ok">Các số khớp nhau: ${vnd(v.revenue)} - khấu trừ - thuế - quảng cáo = ${vnd(v.income)}.</div>`);
  else notes.push(`<div class="warn bad">Các số chưa khớp: tính ra ${vnd(c.expected)}, ảnh ghi ${vnd(v.income)} (lệch ${vnd(Math.abs(c.diff))}). Chị so lại với ảnh.</div>`);
  if (grabAppRevenue != null && v.revenue != null) {
    const d = v.revenue - grabAppRevenue;
    notes.push(d === 0 ? `<div class="ok">Doanh thu Grab khớp với đơn Grab trong app Order.</div>`
      : `<div class="warn">Đơn Grab trong app Order tháng này là ${vnd(grabAppRevenue)}, Grab báo ${vnd(v.revenue)} (${d > 0 ? 'Grab cao hơn' : 'app cao hơn'} ${vnd(Math.abs(d))}). Có thể do đơn quên nhập hoặc giá Grab trong app khác thực tế. Vẫn lưu được.</div>`);
  }
  $('grabImgCheck').innerHTML = notes.join('');
  grabForm.querySelector('[type=submit]').disabled = !c.ok;
}
grabForm.addEventListener('input', renderGrabCheck);
grabForm.addEventListener('focusout', (e) => { if (e.target.name) e.target.value = fmtNum(readNum(e.target.value)); });
$('grabImgCancel').addEventListener('click', () => { grabForm.hidden = true; $('grabImgStatus').textContent = ''; });
$('grabImgMonth').addEventListener('change', async () => { if (!grabForm.hidden) { grabAppRevenue = await appGrabRevenue($('grabImgMonth').value).catch(() => null); renderGrabCheck(); } });

$('grabImg').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  const p = $('grabImgMonth').value;
  $('grabImgStatus').textContent = 'Đang đọc ảnh (lần đầu mất khoảng 10-20 giây để tải bộ đọc chữ)...';
  grabForm.hidden = true;
  let found = {};
  try {
    const [{ default: Tesseract }, appRev] = await Promise.all([import(TESSERACT), appGrabRevenue(p).catch(() => null)]);
    grabAppRevenue = appRev;
    const { data } = await Tesseract.recognize(f, 'vie');
    found = parseGrabStatementText(data.text);
    $('grabImgStatus').textContent = found.check.ok ? 'Đã đọc xong. Chị xem lại số rồi bấm Lưu.' : 'Đã đọc ảnh nhưng chưa chắc hết các số, chị xem lại và sửa cho đúng ảnh.';
  } catch (err) {
    $('grabImgStatus').textContent = `Không đọc được ảnh (${err.message}). Chị gõ số theo ảnh vào ô dưới cũng được.`;
  }
  for (const k of GRAB_FIELDS) grabForm.elements[k].value = fmtNum(found[k] ?? null);
  grabForm.hidden = false;
  renderGrabCheck();
});

grabForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const p = $('grabImgMonth').value;
  let text;
  try { text = statementToCsv(grabValues(), p); } catch (err) { $('grabImgStatus').textContent = err.message; return; }
  grabForm.querySelector('[type=submit]').disabled = true;
  let msg = '';
  ledgerAction(async () => { const r = await store.importFile({ fileName: `anh-grab-${p}`, text }); msg = IMPORT_MSG[r.status]?.(r) ?? r.status; }, '')
    .then(() => {
      if (msg) { $('grabImgStatus').textContent = `Tháng ${p}: ${msg} Thuế Grab nộp thay đã tính vào mục Thuế.`; grabForm.hidden = true; }
      loadTax(currentGrabFeeRate);
    });
});

$('revisions').addEventListener('click', (e) => {
  const apply = e.target.dataset.apply;
  const discard = e.target.dataset.discard;
  if (apply) ledgerAction(() => store.resolveRevisions(apply, true), 'Đã áp dụng bản sửa.');
  if (discard && confirm('Bỏ bản sửa này, giữ số cũ?')) ledgerAction(() => store.resolveRevisions(discard, false), 'Đã bỏ bản sửa, giữ số cũ.');
});

$('lockBtn').addEventListener('click', () => {
  if (!ledgerReport?.closeable) return;
  if (!confirm(`Chốt kỳ ${ledgerReport.period}? Sau khi chốt, số kỳ này giữ nguyên và không nhập thêm file vào kỳ được nữa.`)) return;
  ledgerAction(() => store.lockPeriod(ledgerReport.period, ledgerReport), `Đã chốt kỳ ${esc(ledgerReport.period)}.`);
});

$('reopenBtn').addEventListener('click', () => {
  const reason = prompt(`Lý do mở lại kỳ ${period()} (bắt buộc):`);
  if (reason == null) return;
  ledgerAction(() => store.reopenPeriod(period(), reason), `Đã mở lại kỳ ${esc(period())}.`);
});

// ===== Ticket 4: ca và tiền mặt tại két (ghi qua RPC ops_*) =====
async function loadShift() {
  try {
    shiftState = await shifts.load();
    let orders = [];
    if (shiftState.open) {
      const from = fmtDate(shiftState.open.opened_at);
      const src = await readSupabaseOrders(new SupabaseOrderReader(client, rangeToIso({ from, to: addDays(today(), 1) })));
      orders = src.orders;
    }
    renderShift(orders);
  } catch (err) {
    if (/đăng nhập/i.test(err.message)) return showLogin(err.message);
    $('shiftStatus').innerHTML = `<div class="warn bad">Không đọc được ca: ${esc(err.message)}</div>`;
  }
}

function renderShift(orders) {
  const { open, moves, recent, startDate } = shiftState;
  $('startDate').value = startDate ?? '';
  $('shiftState').textContent = open ? 'đang mở' : 'chưa mở ca';
  badge('ca', open ? 'mở' : '');
  $('openShiftForm').hidden = !!open;
  $('shiftOpen').hidden = !open;
  $('shiftStatus').innerHTML = startDate ? '' : '<div class="warn">Chưa đặt ngày bắt đầu sổ. Đặt ở phần Đối soát bên dưới để bỏ qua dữ liệu cũ.</div>';
  if (open) {
    const p = shiftPreview({ shift: open, orders, moves });
    $('shiftStatus').innerHTML += `<p class="muted small">Mở lúc ${fmtTime(open.opened_at)}${open.open_note ? ` · ${esc(open.open_note)}` : ''}. Số dự kiến là tạm tính; số chính thức do hệ thống tính lúc chốt ca.</p>`;
    $('shiftKpis').innerHTML = [
      ['Tiền đầu ca', vnd(p.openingCash)],
      ['Bán tiền mặt', `${vnd(p.cashSales)}<div class="muted small">${p.cashSalesCount} đơn</div>`],
      ['Nộp thêm', vnd(p.cashIn)],
      ['Chi và rút', vnd(p.cashOut)],
      ['Két dự kiến', `<b>${vnd(p.expectedCash)}</b>`],
      ['Đơn chưa thu', p.unpaidCount ? `<span class="down">${p.unpaidCount}</span>` : '0'],
    ].map(([l, v]) => `<div class="kpi"><div class="l">${l}</div><div class="v">${v}</div></div>`).join('');
    $('moves').innerHTML = moves.length
      ? table([['Lúc'], ['Loại'], ['Nội dung'], ['Nhóm'], ['Tiền', 1]], moves.map((m) => [fmtTime(m.created_at), MOVE_KIND[m.kind], esc(m.note), esc(m.category), (m.kind === 'deposit' ? '+' : '-') + vnd(m.amount)]))
      : '<p class="muted small">Chưa có khoản chi, rút hay nộp nào trong ca.</p>';
    $('closeShiftForm').dataset.expected = p.expectedCash;
  }
  $('shiftHistory').innerHTML = recent.length
    ? table([['Mở'], ['Chốt'], ['Đầu ca', 1], ['Bán TM', 1], ['Dự kiến', 1], ['Đếm được', 1], ['Lệch', 1], ['Ghi chú']],
      recent.map((x) => [fmtTime(x.opened_at), fmtTime(x.closed_at), vnd(x.opening_cash), vnd(x.cash_sales), vnd(x.expected_cash), vnd(x.counted_cash),
        `<span class="${x.variance ? 'down' : ''}">${vnd(x.variance)}</span>`, esc(x.close_note)]))
    : '<p class="muted">Chưa có ca nào đã chốt.</p>';
}

async function shiftAction(fn, okMsg) {
  try {
    const msg = await fn();
    $('shiftMsg').innerHTML = `<div class="ok">${esc(okMsg ?? msg)}</div>`;
  } catch (err) {
    $('shiftMsg').innerHTML = `<div class="warn bad">${esc(err.message)}</div>`;
  }
  await loadShift();
  loadInventory();
  loadLedger();
}

$('openShiftForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const cash = parseVndInput(f.get('cash'));
  if (cash == null) { $('shiftMsg').innerHTML = '<div class="warn bad">Tiền đầu ca phải là số, vd 500000.</div>'; return; }
  shiftAction(() => shifts.openShift(cash, f.get('note')), `Đã mở ca với ${vnd(cash)} đầu ca.`).then(() => e.target.reset());
});

$('moveForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const amount = parseVndInput(f.get('amount'));
  if (!amount) { $('shiftMsg').innerHTML = '<div class="warn bad">Số tiền phải lớn hơn 0.</div>'; return; }
  const kind = f.get('kind');
  const move = { kind, amount, note: f.get('note'), category: f.get('category') || 'Khác' };
  const extra = kind === 'expense' ? ', đã ghi vào chi phí của quán' : '';
  shiftAction(() => shifts.addMove(shiftState.open.id, move), `Đã ghi ${MOVE_KIND[kind].toLowerCase()} ${vnd(amount)}${extra}.`).then(() => e.target.reset());
});

$('closeShiftForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const counted = parseVndInput(f.get('counted'));
  if (counted == null) { $('shiftMsg').innerHTML = '<div class="warn bad">Tiền đếm được phải là số.</div>'; return; }
  const diff = counted - Number(e.target.dataset.expected);
  const warnDiff = diff ? ` Đang lệch khoảng ${vnd(diff)} so với tạm tính.` : '';
  if (!confirm(`Chốt ca với ${vnd(counted)} trong két?${warnDiff} Sau khi chốt không ghi thêm vào ca này được.`)) return;
  shiftAction(async () => {
    const r = await shifts.closeShift(shiftState.open.id, counted, f.get('note'));
    return `Đã chốt ca. Dự kiến ${vnd(r.expected_cash)}, đếm được ${vnd(r.counted_cash)}, lệch ${vnd(r.variance)}.`;
  }).then(() => e.target.reset());
});

$('saveStartDate').addEventListener('click', () => {
  const d = $('startDate').value;
  if (!d) { $('grabPreview').innerHTML = '<div class="warn bad">Chọn ngày bắt đầu sổ trước.</div>'; return; }
  shiftAction(() => shifts.setStartDate(d), `Đã đặt ngày bắt đầu sổ ${d}.`);
});

// ===== Ticket 5: kho, công thức món và giá vốn (ghi qua RPC ops_*) =====
const qtyFmt = (n, unit) => `${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 3 }).format(Number(n))} ${unit}`;
const invMsg = (html) => { $('invMsg').innerHTML = html; };
const options = (items, sel = '') => items.map((i) => `<option value="${esc(i.value)}"${i.value === sel ? ' selected' : ''}>${esc(i.label)}</option>`).join('');

async function loadInventory() {
  try {
    await inventory.sync();
    inv = await inventory.load(currentRange());
    renderInventory();
    refreshAssistant();
  } catch (err) {
    $('invWarn').innerHTML = `<div class="warn bad">Không đọc được kho: ${esc(err.message)}</div>`;
  }
}

function renderInventory() {
  const { levels, recipes, products, moves, postings } = inv;
  const stock = stockStatus(levels);
  const active = levels.filter((l) => l.active);
  const byId = new Map(levels.map((l) => [l.ingredient_id, l]));
  const c = cogsSummary(moves);
  const missing = missingRecipes(postings);
  const low = stock.filter((x) => x.low || x.negative);
  $('invState').textContent = levels.length ? `${active.length} nguyên liệu` : 'chưa có nguyên liệu';
  badge('kho', low.length);
  badge('cong-thuc', missing.length);
  const warns = [];
  if (!levels.length) warns.push('<div class="warn">Chưa có nguyên liệu. Mở "Nguyên liệu" để thêm, sau đó nhập công thức món và nhập hàng đầu kỳ.</div>');
  if (missing.length) warns.push(`<div class="warn">Món đã bán chưa có công thức nên chưa trừ kho: ${missing.slice(0, 8).map((m) => `${esc(m.name)} (${m.orders} đơn)`).join(', ')}${missing.length > 8 ? ', ...' : ''}. Nhập công thức trước lần kiểm kê tới thì các đơn này sẽ được trừ bù.</div>`);
  if (stock.some((x) => x.negative)) warns.push('<div class="warn bad">Có nguyên liệu tồn âm: bán nhiều hơn số đã nhập. Kiểm tra nhập hàng hoặc kiểm kê lại.</div>');
  $('invWarn').innerHTML = warns.join('');
  $('invKpis').innerHTML = [
    ['Giá vốn theo kho', vnd(c.sold)], ['Hủy/hao hụt', vnd(c.waste)], ['Lệch kiểm kê', vnd(c.countLoss)],
    ['Nhập hàng trong kỳ', vnd(c.purchases)], ['Giá trị tồn hiện tại', vnd(stock.reduce((s, x) => s + Math.max(x.value, 0), 0))],
    ['Cần nhập thêm', String(low.length)],
  ].map(([l, v]) => `<div class="kpi"><div class="l">${l}</div><div class="v">${v}</div></div>`).join('');
  $('invStock').innerHTML = table([['Nguyên liệu'], ['Tồn', 1], ['Giá bình quân', 1], ['Giá trị', 1], ['Kiểm kê gần nhất']],
    stock.map((x) => [
      `${esc(x.name)}${x.negative ? '<span class="tag">âm</span>' : x.low ? '<span class="tag">sắp hết</span>' : ''}`,
      qtyFmt(x.onHand, x.unit), `${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 }).format(Number(x.avg_cost))}đ/${esc(x.unit)}`,
      vnd(x.value), x.last_count_at ? fmtTime(x.last_count_at) : '<span class="muted">chưa</span>',
    ]));

  const ingOpts = options(active.map((l) => ({ value: l.ingredient_id, label: `${l.name} (${l.unit})` })));
  for (const f of ['purchaseForm', 'wasteForm']) {
    const sel = $(f).elements.ingredient; const keep = sel.value;
    sel.innerHTML = ingOpts; if (keep && active.some((l) => l.ingredient_id === keep)) sel.value = keep;
  }
  syncPurchaseUnits();
  $('countRows').innerHTML = active.length ? table([['Nguyên liệu'], ['Sổ', 1], ['Đếm được', 1]], active.map((l) => [
    esc(l.name), qtyFmt(l.on_hand, l.unit), `<input name="c_${esc(l.ingredient_id)}" inputmode="decimal" aria-label="Đếm ${esc(l.name)}" style="max-width:120px;margin-left:auto">`,
  ])) : '<p class="muted">Chưa có nguyên liệu.</p>';
  const ingSel = $('ingForm').elements.id; const keepIng = ingSel.value;
  ingSel.innerHTML = '<option value="">+ Nguyên liệu mới</option>' + options(levels.map((l) => ({ value: l.ingredient_id, label: `${l.name}${l.active ? '' : ' (ngừng)'}` })), keepIng);
  renderIngredients();

  // Cả món đang ẩn (vd món theo mùa) để sửa được công thức đã nhập từ sổ.
  const prodSel = $('recipeForm').elements.product; const keepProd = prodSel.value;
  const listed = [...products].sort((a, b) => Number(b.active) - Number(a.active));
  prodSel.innerHTML = options(listed.map((p) => ({ value: p.id, label: `${p.category} · ${p.name}${p.active ? '' : ' (đang ẩn)'}${recipeAt(recipes, p.id, today()) ? '' : ' (chưa có)'}` })), keepProd);
  if (!$('recipeForm').elements.from.value) $('recipeForm').elements.from.value = today();
  fillRecipe();

  const rows = menuCostTable({ products, recipes, ingredients: levels, date: today() });
  $('menuCost').innerHTML = table([['Món'], ['Giá bán', 1], ['Giá vốn app', 1], ['Theo công thức', 1], ['Chênh', 1], ['Lãi gộp', 1]],
    rows.map((r) => [
      `<button type="button" class="linkish" data-pid="${esc(r.id)}">${esc(r.name)}</button> <span class="muted small">${esc(r.category)}</span>${r.unpriced ? '<span class="tag">NL chưa có giá</span>' : ''}`,
      vnd(r.price), vnd(r.appCost), r.hasRecipe ? vnd(r.recipeCost) : '<span class="muted">chưa có</span>',
      r.diff == null ? '-' : `<span class="${r.diff > 0 ? 'down' : ''}">${r.diff > 0 ? '+' : ''}${vnd(r.diff)}</span>`,
      r.marginPct == null ? '-' : `${r.marginPct}%`,
    ]));
  const shown = moves.filter((m) => m.kind !== 'sale').slice(0, 200);
  const sales = moves.filter((m) => m.kind === 'sale').length;
  $('invMoves').innerHTML = `<p class="muted small">${sales} dòng trừ kho do bán (không liệt kê).</p>` + table([['Lúc'], ['Loại'], ['Nguyên liệu'], ['Số lượng', 1], ['Giá trị', 1], ['Ghi chú']],
    shown.map((m) => { const l = byId.get(m.ingredient_id); return [
      fmtTime(m.created_at), MOVE_LABEL[m.kind] ?? m.kind, esc(l?.name ?? '?'), qtyFmt(m.qty, l?.unit ?? ''), vnd(m.value), esc([m.supplier, m.note].filter(Boolean).join(' · ')),
    ]; }));
}

function syncPurchaseUnits() {
  const f = $('purchaseForm').elements; const l = inv?.levels.find((x) => x.ingredient_id === f.ingredient.value);
  const units = Object.keys(PURCHASE_UNITS[l?.unit] ?? {});
  if ([...f.unit.options].map((o) => o.value).join() !== units.join()) f.unit.innerHTML = options(units.map((u) => ({ value: u, label: u })));
}

const numText = (n) => (n == null ? '' : String(Number(n)).replace('.', ','));

function recipeLine(line = {}) {
  const active = inv.levels.filter((l) => l.active || l.ingredient_id === line.ingredientId);
  const how = [{ value: '', label: 'theo cân/đong' }, ...Object.entries(MEASURES).map(([value, label]) => ({ value, label }))];
  return `<div class="rline"><select name="ing" aria-label="Nguyên liệu"><option value="">Chọn nguyên liệu</option>${options(active.map((l) => ({ value: l.ingredient_id, label: `${l.name} (${l.unit})` })), line.ingredientId)}</select>`
    + `<input name="qty" inputmode="decimal" placeholder="Lượng" aria-label="Lượng" value="${numText(line.measure ? line.measureCount : line.qty)}">`
    + `<span class="howc"><select name="how" aria-label="Đong bằng">${options(how, line.measure ?? '')}</select><span class="conv" aria-live="polite"></span></span>`
    + '<button type="button" class="icon rm" aria-label="Bỏ dòng" title="Bỏ dòng"><svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>';
}

// Đơn vị hiện cạnh ô số và lượng quy đổi khi đong bằng muỗng/vợt.
function syncRecipeRows() {
  for (const row of $('recipeRows').querySelectorAll('.rline')) {
    const l = inv.levels.find((x) => x.ingredient_id === row.querySelector('[name=ing]').value);
    const how = row.querySelector('[name=how]').value;
    row.querySelector('[name=how] option[value=""]').textContent = l ? `${l.unit} (cân/đong)` : 'theo cân/đong';
    const n = parseQtyInput(row.querySelector('[name=qty]').value);
    row.querySelector('.conv').textContent = how && l && n ? `= ${qtyFmt(Math.round(n * measureSize(l, how) * 1000) / 1000, l.unit)}` : '';
  }
}

function fillRecipe() {
  const f = $('recipeForm').elements;
  const lines = recipeAt(inv.recipes, f.product.value, f.from.value || today()) ?? [];
  $('recipeRows').innerHTML = (lines.length ? lines : [{}]).map(recipeLine).join('');
  syncRecipeRows();
  updateRecipeCost();
}

function readRecipeLines() {
  const out = [];
  for (const row of $('recipeRows').querySelectorAll('.rline')) {
    const id = row.querySelector('[name=ing]').value; const raw = row.querySelector('[name=qty]').value.trim();
    const how = row.querySelector('[name=how]').value;
    if (!id && !raw) continue;
    const n = parseQtyInput(raw);
    if (!id || !n) throw new Error('Mỗi dòng công thức cần nguyên liệu và định lượng lớn hơn 0.');
    const l = inv.levels.find((x) => x.ingredient_id === id);
    out.push(how ? { ingredientId: id, measure: how, measureCount: n, qty: Math.round(n * measureSize(l, how) * 1000) / 1000 } : { ingredientId: id, qty: n });
  }
  return out;
}

function updateRecipeCost() {
  try {
    const cost = recipeCost(readRecipeLines(), new Map(inv.levels.map((l) => [l.ingredient_id, l])));
    const p = inv.products.find((x) => x.id === $('recipeForm').elements.product.value);
    $('recipeCost').textContent = `Giá vốn theo giá bình quân hiện tại: ${vnd(cost)}${p ? ` · giá app ${vnd(Number(p.cost ?? 0))}` : ''}`;
  } catch { $('recipeCost').textContent = ''; }
}

async function invAction(fn) {
  try {
    const msg = await fn();
    invMsg(`<div class="ok">${esc(msg)}</div>`);
    inv = await inventory.load(currentRange());
    renderInventory();
    return true;
  } catch (err) {
    invMsg(`<div class="warn bad">${esc(err.message)}</div>`);
    return false;
  }
}

$('purchaseForm').elements.ingredient.addEventListener('change', syncPurchaseUnits);
$('purchaseForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target, f = form.elements, button = form.querySelector('[type=submit]');
  if (button.disabled) return;
  const l = inv.levels.find((x) => x.ingredient_id === f.ingredient.value);
  const qty = parseQtyInput(f.qty.value, f.unit.value, l?.unit), total = parseVndInput(f.total.value);
  if (!l || !qty || total == null || !f.paymentSource.value) return invMsg('<div class="warn bad">Kiểm tra số lượng, tiền và nguồn thanh toán.</div>');
  const signature = JSON.stringify([l.ingredient_id, qty, total, f.supplier.value, f.category.value, f.paymentSource.value]);
  if (form.dataset.attempted && form.dataset.attempted !== signature) return invMsg('<div class="warn bad">Kiểm tra lịch sử chứng từ trước khi đổi nội dung lần gửi trước.</div>');
  form.dataset.request ||= crypto.randomUUID(); form.dataset.attempted = signature; button.disabled = true;
  try {
    const r = await inventory.purchase({ ingredientId: l.ingredient_id, qty, total, supplier: f.supplier.value, unit: l.unit, name: l.name, category: f.category.value, paymentSource: f.paymentSource.value, requestId: form.dataset.request });
    if (!r?.receipt_id) throw new Error('Chưa nhận xác nhận ghi chứng từ.');
    const savedCategory = f.category.value;
    form.reset(); delete form.dataset.request; delete form.dataset.attempted;
    await load();
    invMsg(`<div class="ok">Đã nhập ${qtyFmt(qty, l.unit)} ${esc(l.name)}; tiền đã chi ${vnd(r.paid_total)} vào nhóm ${esc(savedCategory)}.</div>`);
  } catch (error) { if (error.status >= 400 && error.status < 500) delete form.dataset.attempted; invMsg(`<div class="warn bad">${esc(error.message)}</div>`); }
  finally { button.disabled = false; }
});

$('wasteForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target.elements; const l = inv.levels.find((x) => x.ingredient_id === f.ingredient.value);
  const qty = parseQtyInput(f.qty.value);
  if (!l || !qty) return invMsg('<div class="warn bad">Số lượng hủy phải lớn hơn 0.</div>');
  invAction(async () => { await inventory.waste(l.ingredient_id, qty, f.reason.value); return `Đã ghi hủy ${qtyFmt(qty, l.unit)} ${l.name}.`; })
    .then((ok) => ok && e.target.reset());
});

$('countForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const lines = [];
  for (const l of inv.levels.filter((x) => x.active)) {
    const raw = e.target.elements[`c_${l.ingredient_id}`]?.value.trim();
    if (!raw) continue;
    const counted = parseQtyInput(raw);
    if (counted == null) return invMsg(`<div class="warn bad">Số đếm của ${esc(l.name)} không hợp lệ.</div>`);
    lines.push({ ingredientId: l.ingredient_id, counted });
  }
  if (!lines.length) return invMsg('<div class="warn bad">Chưa nhập số đếm nào.</div>');
  invAction(async () => {
    const r = await inventory.count(lines, e.target.elements.note.value) ?? [];
    const diff = r.filter((x) => Number(x.diff) !== 0);
    return diff.length ? `Đã ghi kiểm kê ${r.length} nguyên liệu, lệch: ${diff.map((x) => `${x.ingredient} ${Number(x.diff) > 0 ? '+' : ''}${qtyFmt(x.diff, x.unit)} (${vnd(Number(x.value))})`).join('; ')}.`
      : `Đã ghi kiểm kê ${r.length} nguyên liệu, khớp sổ.`;
  }).then((ok) => ok && e.target.reset());
});

// Nguyên liệu dùng trong công thức hiện hành, và dụng cụ đong đang dùng.
function ingredientUse() {
  const use = new Map();
  for (const p of inv.products) for (const l of recipeAt(inv.recipes, p.id, today()) ?? []) {
    const u = use.get(l.ingredientId) ?? { products: 0, measures: new Set() };
    u.products += 1; if (l.measure) u.measures.add(l.measure);
    use.set(l.ingredientId, u);
  }
  return use;
}

function measureText(l, only = null) {
  return Object.keys(MEASURES).filter((m) => !only || only.has(m))
    .map((m) => `${MEASURES[m]} ${qtyFmt(measureSize(l, m), l.unit)}${Number(l.measures?.[m]) > 0 ? '' : ' (mặc định)'}`).join(' · ');
}

function renderIngredients() {
  const use = ingredientUse();
  const q = normText($('ingSearch').value);
  const rows = inv.levels.filter((l) => !q || normText(l.name).includes(q));
  const guess = inv.levels.filter((l) => [...(use.get(l.ingredient_id)?.measures ?? [])].some((m) => !(Number(l.measures?.[m]) > 0)));
  badge('nguyen-lieu', guess.length);
  $('ingCount').textContent = `${inv.levels.length}`;
  $('ingList').innerHTML = (guess.length ? `<div class="warn">${guess.length} nguyên liệu đang đong bằng muỗng/vợt theo cỡ mặc định (ước lượng khi nhập sổ). Cân thử một lần rồi nhập cỡ thật để giá vốn sát hơn.</div>` : '')
    + table([['Nguyên liệu'], ['Đơn vị'], ['Tồn', 1], ['Dùng trong'], ['Đong bằng dụng cụ'], ['']], rows.map((l) => {
      const u = use.get(l.ingredient_id);
      const needs = [...(u?.measures ?? [])].some((m) => !(Number(l.measures?.[m]) > 0));
      return [
        `${esc(l.name)}${l.active ? '' : '<span class="tag">ngừng</span>'}`, esc(l.unit), qtyFmt(l.on_hand, l.unit),
        u ? `${u.products} món` : '<span class="muted">chưa dùng</span>',
        u?.measures.size ? `${needs ? '<span class="tag">cần chỉnh cỡ</span>' : ''}<span class="small">${esc(measureText(l, u.measures))}</span>` : '<span class="muted">-</span>',
        `<button type="button" class="ghost" data-edit="${esc(l.ingredient_id)}" aria-label="Sửa ${esc(l.name)}">Sửa</button>`,
      ];
    }));
}
const normText = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().trim();

function fillIngForm(id) {
  const f = $('ingForm').elements; const l = inv.levels.find((x) => x.ingredient_id === id);
  f.id.value = l ? id : '';
  f.name.value = l?.name ?? ''; f.unit.value = l?.unit ?? 'g'; f.low.value = l ? Number(l.low_stock) || '' : ''; f.active.checked = l ? l.active : true;
  for (const m of Object.keys(MEASURES)) f[`m_${m}`].value = l && Number(l.measures?.[m]) > 0 ? numText(l.measures[m]) : '';
  syncIngUnit();
  $('ingFormTitle').textContent = l ? `Sửa ${l.name}` : 'Thêm nguyên liệu mới';
}
function syncIngUnit() {
  const f = $('ingForm').elements;
  for (const el of $('ingForm').querySelectorAll('.mu, .mu2')) el.textContent = f.unit.value;
  const fake = { unit: f.unit.value, measures: {} };
  for (const m of Object.keys(MEASURES)) f[`m_${m}`].placeholder = numText(measureSize(fake, m));
}
$('ingForm').elements.id.addEventListener('change', (e) => fillIngForm(e.target.value));
$('ingForm').elements.unit.addEventListener('change', syncIngUnit);
$('ingForm').addEventListener('reset', () => setTimeout(() => fillIngForm(''), 0));
$('ingSearch').addEventListener('input', renderIngredients);
$('ingList').addEventListener('click', (e) => {
  const b = e.target.closest('[data-edit]');
  if (!b) return;
  fillIngForm(b.dataset.edit);
  $('ingForm').scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  $('ingForm').elements.name.focus({ preventScroll: true });
});
$('ingForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target.elements; const low = f.low.value.trim() ? parseQtyInput(f.low.value) : 0;
  if (low == null) return invMsg('<div class="warn bad">Mức cảnh báo phải là số.</div>');
  const measures = {};
  for (const m of Object.keys(MEASURES)) {
    const raw = f[`m_${m}`].value.trim();
    if (!raw) continue;
    const n = parseQtyInput(raw);
    if (!n) return invMsg(`<div class="warn bad">Cỡ ${MEASURES[m]} phải là số lớn hơn 0, vd 12 hoặc 7,5.</div>`);
    measures[m] = n;
  }
  const old = inv.levels.find((x) => x.ingredient_id === f.id.value);
  const same = (a = {}, b = {}) => Object.keys(MEASURES).every((m) => (Number(a[m]) || 0) === (Number(b[m]) || 0));
  invAction(async () => {
    const id = await inventory.saveIngredient({ id: f.id.value || null, name: f.name.value.trim(), unit: f.unit.value, lowStock: low, active: f.active.checked });
    let extra = '';
    if (!same(old?.measures, measures) || (old && old.unit !== f.unit.value)) {
      const n = await inventory.setMeasures(id ?? f.id.value, measures);
      if (n) extra = ` Đã tính lại ${n} dòng công thức theo cỡ dụng cụ mới.`;
    }
    return `Đã lưu nguyên liệu ${f.name.value.trim()}.${extra}`;
  }).then((ok) => ok && fillIngForm(''));
});

$('recipeForm').elements.product.addEventListener('change', fillRecipe);
$('recipeForm').elements.from.addEventListener('change', fillRecipe);
$('recipeRows').addEventListener('input', () => { syncRecipeRows(); updateRecipeCost(); });
$('recipeRows').addEventListener('change', () => { syncRecipeRows(); updateRecipeCost(); });
$('recipeRows').addEventListener('click', (e) => { if (e.target.closest('.rm')) { e.target.closest('.rline').remove(); updateRecipeCost(); } });
$('addLine').addEventListener('click', () => {
  $('recipeRows').insertAdjacentHTML('beforeend', recipeLine());
  $('recipeRows').lastElementChild.querySelector('select').focus();
});
$('menuCost').addEventListener('click', (e) => {
  const b = e.target.closest('[data-pid]');
  if (!b) return;
  $('recipeForm').elements.product.value = b.dataset.pid;
  $('recipeForm').elements.from.value = today();
  fillRecipe();
  $('recipeForm').scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  $('recipeForm').elements.product.focus({ preventScroll: true });
});
$('recipeForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target.elements; const p = inv.products.find((x) => x.id === f.product.value);
  let lines;
  try { lines = readRecipeLines(); } catch (err) { return invMsg(`<div class="warn bad">${esc(err.message)}</div>`); }
  invAction(async () => {
    await inventory.setRecipe(f.product.value, f.from.value, lines);
    const r = await inventory.sync();
    const extra = r?.completed ? ` Đã trừ bù kho cho ${r.completed} đơn bán trước đó.` : '';
    return (lines.length ? `Đã lưu công thức ${p?.name} từ ${f.from.value}, ${lines.length} nguyên liệu.` : `Đã đặt ${p?.name} không trừ kho từ ${f.from.value}.`) + extra;
  });
});

initAssistant({
  inventory,
  getInv: () => inv,
  afterWrite: async () => { await load(); },
});

function start() {
  const token = findSession();
  if (!token) return showLogin();
  client.useSession(token);
  load();
}

const financeAgent = mountFinanceAgent({ client, getRange: currentRange, afterWrite: load });
$('openFinanceAgent').addEventListener('click', () => financeAgent.open());

// Mở bên trong app Order (tab Tài chính): bỏ nút về admin/đăng xuất, dùng phiên của app Order.
if (new URLSearchParams(location.search).has('embed')) document.documentElement.classList.add('embed');
// Phiên app Order được làm mới trong localStorage: cập nhật ngay để không bị đòi đăng nhập lại.
window.addEventListener('storage', (e) => { if (e.key === ADMIN_SESSION_KEY) { const t = findSession(); if (t) { client.useSession(t); if (!$('login').hidden) start(); } } });

fillMonths();
$('month').value = today().slice(0, 7);
start();
