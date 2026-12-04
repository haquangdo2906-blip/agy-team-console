# AGY Team Console (v0.7.0)

Bảng điều phối đa tài khoản & đa mô hình (**Antigravity: Gemini · Claude** và **GPT · Codex**) chuẩn **Studio Command Deck** dành cho **Google Antigravity** `/swarm`: nối trực tiếp giao thức **Cockpit Tools** để **Kích hoạt** nick chính hoặc **Mở cửa sổ** song song, chế độ **Hàng đợi & Bảng việc linh hoạt**, thanh trượt **Ngưỡng hạn mức sẵn sàng (`0%–90%`)**, tự động lọc Model chuẩn theo gói đăng ký (`ULTRA` / `PRO` / `PLUS` / `FREE`), **đẩy thẳng prompt vào cả Chat mới lẫn Chat hiện có** qua Antigravity Daemon, kèm **Con trỏ Agent Live** và **Agent Office 3D** giảm lag GPU.

> Ứng dụng đóng vai trò **trung tâm giám sát hạn mức, chuyển đổi tài khoản, điều phối hàng đợi và bơm lệnh trực tiếp**. Toàn bộ quá trình thực thi tác vụ luôn diễn ra an toàn ngay trong khung chat của **Antigravity**.

---

## Tải ứng dụng (Windows x64 · v0.7.0)

- **Trang chủ sản phẩm & tải về:** <https://haquangdo2906-blip.github.io/agy-team-console/>
- **Link tải trực tiếp bản đóng gói (`.zip`, ~151.4 MB):** [**Tải AGY-Team-Console-win32-x64.zip**](https://github.com/haquangdo2906-blip/agy-team-console/releases/latest/download/AGY-Team-Console-win32-x64.zip)
- **SHA-256:** `7551fd6f2fc40d7a319247b89ebdd53ad81a7ca18cb1c95b40358d08115f9827`
- **Tất cả bản phát hành:** <https://github.com/haquangdo2906-blip/agy-team-console/releases/latest>

> Giải nén gói `.zip` và chạy `AGY Team Console.exe`. Ứng dụng tự động phát hiện tiến trình **Antigravity Daemon** đang chạy trên máy để bật trạng thái **`AG Trực tiếp`** và đẩy thẳng lệnh vào khung chat mà không cần cấu hình biến môi trường thủ công.

---

## Điểm mới ở bản v0.7.0

| Hạng mục | Chi tiết |
|---|---|
| **Command Deck Topbar & Đồng bộ Phản ứng 1 chiều** | Hiển thị trực tiếp **Nick Antigravity đang bật** (`lead.dev@example.com · ULTRA · 92%`), huy hiệu đếm số trực tiếp trên từng tab và trạng thái kết nối **`AG Trực tiếp`**; mọi thay đổi Nick/Hạn mức đồng bộ tức thì qua Bảng việc, Tài khoản và Hộp thoại. |
| **Chế độ Hàng đợi & Bảng việc linh hoạt** | Bấm vào tab hoặc tiêu đề cột **Hàng đợi** để bung rộng khoang điều phối toàn chiều ngang: đổi nhanh Nick sẵn sàng cho từng `@agent` ngay trên thẻ, cảnh báo đỏ nếu dính nick `0%` / `Cần xác minh`, chuyển đổi `Chia 3 cột` · `Lưới thẻ rộng` · `Danh sách điều phối`. |
| **Đẩy thẳng vào Chat AG (Mới & Hiện có)** | Tự động dò Antigravity Daemon cục bộ và đẩy trực tiếp prompt vào **cả cuộc trò chuyện mới lẫn phiên chat hiện có** (`SendUserCascadeMessage`), tự động kích hoạt nick Cockpit nếu cần trước khi chạy. |
| **Range Ngưỡng Sẵn sàng & Lọc Model theo Gói** | Tích hợp thanh trượt **Ngưỡng hạn mức sẵn sàng (`0%–90%`)** lọc tức thì các chip `[email · ULTRA · 94%]`; chọn Nick tự động nạp đúng danh sách Model thuộc gói `ULTRA` / `PRO` / `PLUS` / `FREE` của đúng tài khoản đó. |
| **Chuẩn hoá Cockpit Tools & Giảm lag Văn phòng 3D** | Gộp thống nhất **`GPT · Codex`**, xoá bỏ hoàn toàn cấu hình BYOM rườm rà; bổ sung cụm nút rõ chữ **`Kích hoạt` · `Mở cửa sổ` · `Giao việc`** trên từng thẻ tài khoản và chế độ **`Giảm lag: Bật`** (DPI 1x, ~45 FPS, tự tạm nghỉ GPU khi chuyển tab) cho Văn phòng 3D. |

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
