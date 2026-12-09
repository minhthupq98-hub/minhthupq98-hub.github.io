// Gọn trang "Món & cost" của màn nhân viên, không sửa bundle gốc:
// - khối cài đặt order online thu gọn, bấm tiêu đề để mở;
// - ô tìm món + lọc theo nhóm, nhớ lựa chọn trong phiên;
// - hàng thấp hơn (CSS menu-compact-v1.css).
// Chỉ đọc/ẩn DOM; mọi thao tác sửa giá vẫn đi qua app gốc.
(() => {
  const KEY = 'tk-menu-filter';
  const state = (() => { try { return JSON.parse(sessionStorage.getItem(KEY)) || {}; } catch { return {}; } })();
  state.q ??= ''; state.group ??= ''; state.hideOff ??= false;
  const save = () => sessionStorage.setItem(KEY, JSON.stringify(state));
  const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().trim();

  const rowInfo = (tr) => ({
    name: tr.querySelector('.product-name-input')?.value || '',
    group: tr.cells[2]?.querySelector('select')?.value || '',
    off: tr.classList.contains('product-hidden'),
  });

  function buildBar(page) {
    const bar = document.createElement('div');
    bar.className = 'tk-menu-bar';
    bar.innerHTML = `<label class="tk-menu-search"><span aria-hidden="true">⌕</span><input type="search" placeholder="Tìm món (gõ không dấu cũng được)" aria-label="Tìm món"></label>
      <div class="tk-menu-chips" role="group" aria-label="Lọc theo nhóm"></div>
      <label class="tk-menu-off"><input type="checkbox"> Ẩn món đang tắt</label>
      <span class="tk-menu-count" aria-live="polite"></span>`;
    const input = bar.querySelector('input[type=search]');
    input.value = state.q;
    input.addEventListener('input', () => { state.q = input.value; save(); apply(page); });
    const off = bar.querySelector('.tk-menu-off input');
    off.checked = state.hideOff;
    off.addEventListener('change', () => { state.hideOff = off.checked; save(); apply(page); });
    bar.querySelector('.tk-menu-chips').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-group]'); if (!b) return;
      state.group = b.dataset.group; save(); apply(page);
    });
    return bar;
  }

  function apply(page) {
    const rows = [...page.querySelectorAll('.product-manager-table tbody tr')];
    const bar = page.querySelector('.tk-menu-bar'); if (!bar) return;
    const infos = rows.map(rowInfo);
    const counts = new Map();
    for (const i of infos) counts.set(i.group, (counts.get(i.group) || 0) + 1);
    if (state.group && !counts.has(state.group)) state.group = '';
    const chips = bar.querySelector('.tk-menu-chips');
    const sig = [...counts].map(([g, n]) => `${g}:${n}`).join('|') + '#' + state.group;
    if (chips.dataset.sig !== sig) {
      chips.dataset.sig = sig;
      const chip = (g, label, n) => `<button type="button" data-group="${g.replace(/"/g, '&quot;')}" aria-pressed="${state.group === g}">${label} <small>${n}</small></button>`;
      chips.innerHTML = chip('', 'Tất cả', rows.length) + [...counts].map(([g, n]) => chip(g, g.replace(/</g, '&lt;') || 'Chưa nhóm', n)).join('');
    }
    page.classList.toggle('tk-show-apply', /topping|extra/i.test(state.group));
    const q = norm(state.q);
    let shown = 0;
    rows.forEach((tr, i) => {
      const it = infos[i];
      const ok = (!q || norm(it.name).includes(q)) && (!state.group || it.group === state.group) && !(state.hideOff && it.off);
      if (tr.hidden === ok) tr.hidden = !ok;
      if (ok) shown++;
    });
    bar.querySelector('.tk-menu-count').textContent = shown === rows.length ? `${rows.length} món` : `Đang xem ${shown}/${rows.length} món`;
  }

  function setup() {
    const page = document.querySelector('.products-page');
    if (!page) return;
    page.classList.add('tk-compact');
    const card = page.querySelector('.online-settings-card');
    if (card && !card.dataset.tkCollapse) {
      card.dataset.tkCollapse = '1';
      card.classList.add('tk-collapsed');
      const head = card.querySelector('.online-settings-head > div:first-child');
      if (head) {
        head.setAttribute('role', 'button'); head.tabIndex = 0;
        head.setAttribute('aria-expanded', 'false');
        const toggle = () => { const c = card.classList.toggle('tk-collapsed'); head.setAttribute('aria-expanded', String(!c)); };
        head.addEventListener('click', toggle);
        head.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
      }
    }
    const tableCard = page.querySelector('.products-table-card');
    if (tableCard && !page.querySelector('.tk-menu-bar')) tableCard.before(buildBar(page));
    for (const t of page.querySelectorAll('.product-description-input')) if (t.placeholder !== 'Mô tả (khách thấy khi order online)') t.placeholder = 'Mô tả (khách thấy khi order online)';
    apply(page);
  }

  let queued = false;
  const schedule = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; setup(); }); };
  const start = () => {
    new MutationObserver(schedule).observe(document.getElementById('root') || document.body, { childList: true, subtree: true });
    // Đổi nhóm/đổi tên trong bảng: lọc lại để món không "biến mất" sai nhóm.
    document.addEventListener('change', (e) => { if (e.target.closest?.('.product-manager-table')) schedule(); }, true);
    schedule();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true }); else start();
})();
