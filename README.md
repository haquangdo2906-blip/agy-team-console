# AGY Team Console (v0.8.0)

Bảng điều phối đa tài khoản & đa mô hình (**Antigravity: Gemini · Claude** và **GPT · Codex**) chuẩn **Studio Command Deck** dành cho **Google Antigravity** `/swarm`: khởi chạy 1 chạm **`AG Agent gốc` · `AG IDE` · `AG CLI`**, nối trực tiếp giao thức **Cockpit Tools** để **Kích hoạt** nick chính hoặc **Mở cửa sổ** song song, chế độ **Hàng đợi 2 tầng & cảnh báo đa cửa sổ Google**, mốc chọn nhanh **Ngưỡng hạn mức sẵn sàng (`>0%` · `>=30%` · `>=60%` · `>=80%`)**, tự động lọc Model chuẩn theo gói đăng ký (`ULTRA` / `PRO` / `PLUS` / `FREE`), và **đẩy thẳng prompt vào cả Chat mới lẫn Chat hiện có** qua Antigravity Daemon.

> Ứng dụng đóng vai trò **trung tâm giám sát hạn mức, chuyển đổi tài khoản, điều phối hàng đợi và bơm lệnh trực tiếp**. Toàn bộ quá trình thực thi tác vụ luôn diễn ra an toàn ngay trong khung chat của **Antigravity**.

---

## Tải ứng dụng (Windows x64 · v0.8.0)

- **Trang chủ sản phẩm & tải về:** <https://haquangdo2906-blip.github.io/agy-team-console/>
- **Link tải trực tiếp bản đóng gói (`.zip`, ~151.4 MB):** [**Tải AGY-Team-Console-win32-x64.zip**](https://github.com/haquangdo2906-blip/agy-team-console/releases/latest/download/AGY-Team-Console-win32-x64.zip)
- **SHA-256:** `b3d7b7c97b5b8911cdf503233201b5936c0aa9526a68032f57c5b75e2d569173`
- **Tất cả bản phát hành:** <https://github.com/haquangdo2906-blip/agy-team-console/releases/latest>

> Giải nén gói `.zip` và chạy `AGY Team Console.exe`. Ứng dụng tự động phát hiện tiến trình **Antigravity Daemon** đang chạy trên máy để bật trạng thái **`AG Trực tiếp`** và đẩy thẳng lệnh vào khung chat mà không cần cấu hình biến môi trường thủ công.

---

## Điểm mới ở bản v0.8.0

| Hạng mục | Chi tiết |
|---|---|
| **Cụm Khởi chạy nhanh `AG Agent gốc` · `AG IDE` · `AG CLI`** | Bổ sung cụm nút mở trực tiếp **AG Agent gốc** (`Antigravity 2.0 App`), **AG IDE** (`Antigravity IDE.exe` — tự mở đúng thư mục dự án nếu là folder code) và **AG CLI** (`agy.exe` trong console độc lập) ngay trên Topbar Command Deck và trong hộp thoại **Việc**. |
| **Thẻ Bề mặt gốc chuẩn Studio (`#acct-grid`)** | Thiết kế lại khu vực bề mặt thực thi trên trang **Tài khoản** thành các thẻ con rõ ràng cho **AG Agent gốc**, **AG IDE**, **AG CLI** (hiển thị phiên bản CLI thực tế), **Codex CLI / IDE Extension / MCP Review** và **GitHub CLI**. |
| **Hàng đợi 2 tầng & Luồng ghép 2 nick Google song song** | Thẻ Hàng đợi mở rộng hiển thị cân đối từng `@agent` đi kèm `Email Nick` + `Gói (ULTRA/PRO/PLUS/FREE)` + `% hạn mức thật`, nút **`Đẩy thẳng Chat AG`** và nút **`Copy riêng AG #2`** ngay trên thẻ; hộp thoại Việc có thanh hướng dẫn thông minh `.dual-ag-notice` kèm nút mở nhanh cửa sổ riêng cho `Acc #2`. |
| **Mốc chọn nhanh Ngưỡng Hạn mức Sẵn sàng** | Bổ sung cụm mốc chọn nhanh (`Mọi nick >0%` · `>= 30%` · `>= 60%` · `>= 80%`) đồng bộ tức thì với thanh kéo mượt trên cả trang Tài khoản và hộp thoại Việc. |
| **Đẩy thẳng Chat AG & Giảm lag Văn phòng 3D** | Tự động dò Antigravity Daemon cục bộ và đẩy trực tiếp prompt vào cả cuộc trò chuyện mới lẫn phiên chat hiện có (`SendUserCascadeMessage`), tự động kích hoạt nick Cockpit trước khi chạy và tối ưu GPU (`DPI 1x`, `~45 FPS`) cho Văn phòng 3D. |

## Năng lực cốt lõi

| Hạng mục | Chi tiết |
|---|---|
| **Quản lý tài khoản chuẩn Cockpit Tools** | Đọc trực tiếp dữ liệu xác thực & hạn mức để hiển thị email (`lead.dev@example.com`), gói `ULTRA` / `PRO` / `PLUS` / `FREE`, trạng thái **Đang kích hoạt** · **Sẵn sàng** · **Hết lượt 5h** · **Cần xác minh web**, và lưới hạn mức 2×2. |
| **Chia đội Agent ô vuông 1:1 & Cô lập đa hồ sơ** | Hộp thoại **Việc mới** kéo giãn tự do ngang/dọc; các ô chọn Agent tỉ lệ `1:1` tự co giãn (`200px–360px`) và cô lập từng hồ sơ song song qua `--user-data-dir`, `CODEX_HOME` hoặc `CLOUDSDK_CONFIG`. |
| **Con trỏ Agent Live & Văn phòng 3D** | Bật/tắt nhanh lớp phủ `Con trỏ Live` (`Ctrl+Shift+O`) theo dõi thời gian thực từng worker đang đọc/sửa file nào; nhúng **Agent Office 3D** ổn định chuột và tiết kiệm GPU. |

## Chạy từ mã nguồn & Kiểm thử

```powershell
npm.cmd install
npm.cmd test
node scripts/audit-release.mjs
npm.cmd run selftest
npm.cmd start
```

Đóng gói thành `.exe` cho Windows x64:

```powershell
npm.cmd run package
```

## Bảo mật & Quyền riêng tư

- Xác thực chặt `sender` + `senderFrame` + đường dẫn file tài liệu trên toàn bộ kênh IPC; Strict CSP (`style-src 'self'`); khoá điều hướng ngoài origin; chặn HTTP redirect trên RPC loopback.
- Tự động che mọi chuỗi nhạy cảm (`ghp_*`, `gho_*`, `github_pat_*`, `sk-*`, `AIza*`, `Bearer`, `GH_TOKEN`, `csrfToken`, `auth_token`, `password`) trước khi ghi log hoặc hiển thị; không lưu khoá xác thực vào mã nguồn.
- Mọi đường dẫn người dùng được lấy động qua `os.homedir()` tại runtime; dữ liệu cấu hình cục bộ lưu tại `~/.agy-team/`.
