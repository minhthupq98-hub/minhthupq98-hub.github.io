# Trang Món & cost gọn hơn (09/12/2026)

`assets/menu-compact-v1.js` + `assets/menu-compact-v1.css`, nạp trong `index.html` cạnh các phần bổ sung khác. Không sửa bundle gốc, không đổi dữ liệu.

- Khối "Menu công khai & QR thanh toán" thu gọn; bấm tiêu đề để mở/đóng.
- Thanh tìm món (gõ không dấu được), lọc theo nhóm có số món, "Ẩn món đang tắt". Lựa chọn giữ trong phiên. Thanh dính trên đầu khi cuộn.
- Hàng thấp hơn: ảnh nhỏ, mô tả một dòng (bấm vào mới mở rộng). Cột "Áp dụng cho nhóm món" chỉ hiện khi lọc nhóm Topping/Extra. Máy tính thấy đủ cột Lãi, Biên.
- Điện thoại: mỗi món là thẻ 3 cột (nhóm, giá quán, giá Grab / cost, lãi, biên).

Quay lại: bỏ hai khối `menuStylesheet`, `menuCompact` trong `index.html`.

# Tab Tài chính (09/12/2026)

`assets/finance-tab-v1.js` + `.css`: thêm nút "₫ Tài chính" vào thanh menu app Order, mở `/ops/?embed=1` trong lớp phủ dưới thanh trên cùng. Bấm tab khác thì đóng. Quay lại: bỏ khối `finStylesheet`, `finTab` trong `index.html`.
