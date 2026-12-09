// Tab "Tài chính" trong app Order: mở màn chủ quán (/ops/) ngay trong app, cùng phiên đăng nhập.
// Không sửa bundle gốc: chỉ thêm một nút vào thanh menu và một lớp phủ chứa iframe cùng tên miền.
(() => {
  const SRC = '/ops/?embed=1';
  let overlay = null, frame = null, btn = null;

  function place() {
    if (!overlay) return;
    const bar = document.querySelector('.topbar');
    overlay.style.top = `${bar ? Math.max(0, bar.getBoundingClientRect().bottom) : 0}px`;
  }
  function open(view) {
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.className = 'tk-fin-overlay';
      frame = document.createElement('iframe');
      frame.title = 'Tài chính';
      frame.src = `${SRC}#${view || 'tong-quan'}`;
      overlay.append(frame);
      document.body.append(overlay);
    } else if (view && frame.contentWindow) frame.contentWindow.location.hash = view;
    overlay.hidden = false;
    document.documentElement.classList.add('tk-fin-open');
    btn?.classList.add('active'); btn?.setAttribute('aria-current', 'page');
    place();
    sessionStorage.setItem('tk-fin-open', '1');
  }
  function close() {
    if (!overlay || overlay.hidden) return;
    overlay.hidden = true;
    document.documentElement.classList.remove('tk-fin-open');
    btn?.classList.remove('active'); btn?.removeAttribute('aria-current');
    sessionStorage.removeItem('tk-fin-open');
  }

  function ensureButton() {
    const nav = document.querySelector('.topbar .main-nav');
    if (!nav) { close(); return; }
    if (btn && nav.contains(btn)) return;
    btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tk-fin-tab';
    btn.textContent = '₫ Tài chính';
    btn.title = 'Lợi nhuận, chi phí, kho, thuế, đối soát Grab';
    btn.addEventListener('click', () => open());
    nav.append(btn);
    // Bấm tab khác của app Order thì đóng Tài chính.
    nav.addEventListener('click', (e) => { if (e.target.closest('button') && !e.target.closest('.tk-fin-tab')) close(); });
    if (sessionStorage.getItem('tk-fin-open')) open();
  }

  let queued = false;
  const schedule = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; ensureButton(); place(); }); };
  const start = () => {
    new MutationObserver(schedule).observe(document.getElementById('root') || document.body, { childList: true, subtree: true });
    window.addEventListener('resize', place);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.activeElement === document.body) close(); });
    schedule();
  };
  window.tkOpenFinance = open;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true }); else start();
})();
