// Đọc ảnh "Tóm tắt" thu nhập tháng của GrabMerchant (chữ đã OCR) thành số liệu,
// kiểm chéo, rồi chuyển thành một dòng tổng kỳ cho sổ đối soát (CSV nội bộ).
// Hàm thuần: không gọi mạng, chạy được ở Node lẫn trình duyệt.
import { GRAB_COLUMNS } from './grab-csv.js?v=grab-anh-20261209';

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd').toLowerCase();
// Số tiền: có dấu nghìn (OCR đôi khi làm rơi một dấu chấm: "-1137.509").
const MONEY = /[+-]?\s?\d{1,3}(?:[.,\s]?\d{3})+(?!\d)/g;
const toInt = (s) => Math.abs(Number(String(s).replace(/[^\d]/g, '')));

// label -> khóa. Thứ tự quan trọng: "thu nhap rong" trước "thu nhap".
const LABELS = [
  ['doanh thu rong', 'revenue'],
  ['phi quang cao', 'ads'],
  ['khau tru', 'fee'],
  ['thue gtgt', 'vat'],
  ['thue tncn', 'pit'],
  ['thu nhap rong', 'netBeforeAds'],
  ['thu nhap', 'income'],
];

export function parseGrabStatementText(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const found = {};
  for (let i = 0; i < lines.length; i++) {
    const n = norm(lines[i]);
    const hit = LABELS.find(([label]) => n.includes(label));
    if (!hit) continue;
    const key = hit[1];
    if (found[key] != null) continue; // lần đầu thắng: "Khấu trừ" đầu tiên là phí món, lần sau là phí quảng cáo
    const after = lines[i].slice(n.indexOf(hit[0]) + hit[0].length);
    const same = after.match(MONEY);
    const next = !same && lines[i + 1] && !LABELS.some(([l]) => norm(lines[i + 1]).includes(l)) ? lines[i + 1].match(MONEY) : null;
    const m = same || next;
    if (m) found[key] = toInt(m[0]);
  }
  // Khấu trừ đầu tiên trùng phí quảng cáo nghĩa là mục ăn uống không có dòng khấu trừ riêng.
  return completeStatement(found);
}

// Điền số còn thiếu từ các số kia, rồi kiểm: doanh thu - khấu trừ - thuế - quảng cáo = thu nhập.
export function completeStatement(s) {
  const v = { revenue: null, fee: null, vat: null, pit: null, ads: 0, income: null, netBeforeAds: null, ...s };
  for (const k of ['revenue', 'fee', 'vat', 'pit', 'ads', 'income']) if (v[k] != null) v[k] = Math.abs(Math.round(Number(v[k]) || 0));
  if (v.income == null && v.netBeforeAds != null) v.income = v.netBeforeAds - (v.ads || 0);
  if (v.fee == null && [v.revenue, v.vat, v.pit, v.income].every((x) => x != null)) v.fee = v.revenue - v.vat - v.pit - (v.ads || 0) - v.income;
  return { ...v, check: checkStatement(v) };
}

export function checkStatement(v) {
  const missing = ['revenue', 'fee', 'vat', 'pit', 'income'].filter((k) => v[k] == null || Number.isNaN(v[k]));
  if (missing.length) return { ok: false, missing, diff: null };
  const expected = v.revenue - v.fee - v.vat - v.pit - (v.ads || 0);
  return { ok: expected === v.income, missing: [], expected, diff: v.income - expected };
}

// Một dòng period_total cho sổ đối soát. Cùng tháng luôn cùng mã dòng, nên tải lại ảnh
// có số khác sẽ thành bản sửa chờ xác nhận, không cộng hai lần.
export function statementToCsv(v, period) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new Error('Tháng không hợp lệ');
  const c = checkStatement(v);
  if (!c.ok) throw new Error(c.missing.length ? `Thiếu số: ${c.missing.join(', ')}` : 'Các số chưa khớp nhau');
  const row = {
    line_type: 'period_total', source_line_id: `grab-tom-tat-${period}`, order_id: '', period,
    payout_id: `grab-${period}`, received_date: '',
    platform_fee: v.fee + (v.ads || 0), platform_funded_support: 0, tax_withheld: v.vat + v.pit, amount_paid: v.income,
  };
  return `${GRAB_COLUMNS.join(',')}\n${GRAB_COLUMNS.map((k) => row[k]).join(',')}\n`;
}
