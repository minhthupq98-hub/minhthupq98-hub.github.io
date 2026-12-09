// Ước tính thuế hộ kinh doanh (dịch vụ ăn uống) theo doanh thu cả năm.
// Hàm thuần, không gọi mạng. Mọi con số luật nằm ở TAX_RULES để sửa một chỗ khi luật đổi.
// Đây là số để dành tiền, KHÔNG thay tờ khai: kế toán/cơ quan thuế xác nhận số cuối.

export const TAX_RULES = {
  year: 2026,
  exemptThreshold: 1_000_000_000, // NĐ 141/2026 nâng từ 500 triệu lên 1 tỷ, áp dụng từ 01/01/2026
  midCap: 3_000_000_000, // trên ngưỡng tới mức này: được chọn cách tính TNCN
  highCap: 50_000_000_000,
  vatRate: 3, // % trên doanh thu, dịch vụ ăn uống
  pitRevenueRate: 1.5, // % trên phần doanh thu vượt ngưỡng
  pitIncomeRates: { mid: 15, high: 17, top: 20 }, // % trên thu nhập = doanh thu - chi phí
  // Hạn nộp tờ khai và tiền thuế theo quý: ngày cuối tháng đầu quý sau.
  quarterDue: {
    1: (y) => `30/04/${y}`, 2: (y) => `31/07/${y}`, 3: (y) => `31/10/${y}`, 4: (y) => `31/01/${y + 1}`,
  },
  notes: [
    'Thuế khoán và lệ phí môn bài đã bỏ từ 01/01/2026; quán tự kê khai doanh thu thật.',
    'Doanh thu cả năm tới 1 tỷ: chỉ khai báo doanh thu 6 tháng một lần (hạn 31/07 và 31/01 năm sau). Trên 1 tỷ: khai và nộp theo quý, phải dùng hóa đơn điện tử.',
    'Chọn cách tính theo lãi thì phải giữ ít nhất 2 năm liền và cần hóa đơn chi phí hợp lệ.',
    'Quyết toán thuế cả năm hạn 31/03 năm sau. Nếu cả năm không vượt 1 tỷ, phần Grab đã khấu trừ được xin hoàn.',
  ],
  sources: [
    { label: 'NQ 198/2025 (bỏ thuế khoán, môn bài)', url: 'https://thuviennhadat.vn/phap-luat/nghi-quyet-198-bo-thue-khoan-bo-le-phi-mon-bai-tu-01-01-2026-680780.html' },
    { label: 'NĐ 141/2026 (ngưỡng 1 tỷ)', url: 'https://www.vietnamplus.vn/chinh-thuc-nang-nguong-chiu-thue-voi-ho-kinh-doanh-len-1-ty-dongnam-post1107778.vnp' },
    { label: 'Luật Thuế TNCN 109/2025', url: 'https://english.luatvietnam.vn/law-on-personal-income-tax-no-109-2025-qh15-dated-december-10-2025-of-the-national-assembly-422733-doc1.html' },
    { label: 'Hướng dẫn khai thuế HKD', url: 'https://hatinh.gov.vn/vi/bai-viet/huong-dan-khai-thue-nop-thue-gtgt-thue-thu-nhap-ca-nhan-doi-voi-ho-kinh-doanh-ca-nhan-kinh-doanh' },
  ],
};

const r = (n) => Math.max(0, Math.round(n));

// Năm dương lịch đang xem: số ngày đã qua để quy ra cả năm.
export function yearProgress(year, today) {
  const start = Date.parse(`${year}-01-01T00:00:00Z`);
  const end = Date.parse(`${year + 1}-01-01T00:00:00Z`);
  const now = Math.min(Math.max(Date.parse(`${today}T00:00:00Z`) + 86400e3, start), end);
  return { daysPassed: Math.round((now - start) / 86400e3), daysInYear: Math.round((end - start) / 86400e3) };
}

// revenue: doanh thu bán hàng (gồm Grab theo giá bán). expenses: chi phí hợp lý đã nhập
// (giá vốn + chi phí vận hành + phí sàn). pitMethod: 'revenue' | 'income' (chỉ áp dụng ở bậc giữa).
export function estimateTax({ revenue, expenses = 0, pitMethod = 'revenue', withheld = 0 }, rules = TAX_RULES) {
  revenue = r(revenue); expenses = r(expenses);
  const income = revenue - expenses;
  const base = { revenue, expenses, income, withheld: r(withheld) };
  if (revenue <= rules.exemptThreshold) {
    return { ...base, tier: 'exempt', vat: 0, pit: 0, total: 0, method: null,
      headroom: rules.exemptThreshold - revenue };
  }
  const vat = r(revenue * rules.vatRate / 100);
  let tier, method, pit;
  if (revenue <= rules.midCap) {
    tier = 'mid';
    method = pitMethod === 'income' ? 'income' : 'revenue';
    pit = method === 'income'
      ? r(income * rules.pitIncomeRates.mid / 100)
      : r((revenue - rules.exemptThreshold) * rules.pitRevenueRate / 100);
  } else {
    tier = revenue <= rules.highCap ? 'high' : 'top';
    method = 'income';
    pit = r(income * rules.pitIncomeRates[tier] / 100);
  }
  const total = vat + pit;
  return { ...base, tier, method, vat, pit, total, due: r(total - withheld) };
}

// So sánh hai cách tính TNCN ở bậc giữa để gợi ý cách có lợi hơn.
export function compareMethods(input, rules = TAX_RULES) {
  const byRevenue = estimateTax({ ...input, pitMethod: 'revenue' }, rules);
  const byIncome = estimateTax({ ...input, pitMethod: 'income' }, rules);
  return { byRevenue, byIncome, cheaper: byIncome.pit < byRevenue.pit ? 'income' : 'revenue' };
}

// Ước tính cả năm từ số đã có: quy theo tốc độ bán bình quân ngày.
export function projectYear({ revenueYtd, expensesYtd }, { daysPassed, daysInYear }) {
  if (!daysPassed) return { revenue: 0, expenses: 0 };
  const f = daysInYear / daysPassed;
  return { revenue: r(revenueYtd * f), expenses: r(expensesYtd * f) };
}
