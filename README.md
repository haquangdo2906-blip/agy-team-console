# AGY Team Console (v0.5.0)

Bảng chia việc đa nick & đa model (**GPT · Gemini · Claude · Codex**) dành cho **Google Antigravity** `/swarm`: trang **Tổng quan tài khoản kiểu Cockpit Tools** (ghi rõ Gmail, gói `ULTRA`/`PRO`/`PLUS`/`FREE`, các nick **Sẵn sàng** và lưới hạn mức 2x2), chọn Agent theo Nick trong **lưới ô vuông tự giãn nở** theo bảng **Việc mới kéo giãn**, lớp phủ **Con trỏ Agent Live xuyên thấu màn hình**, trỏ thẳng thư mục `conversations` của Antigravity và nhúng **Agent Office 3D** chống quay/trượt chuột.

> App chỉ đóng vai trò **hiển thị, chọn nick & model, chia việc và theo dõi**. Toàn bộ thực thi và phản hồi cuối cùng luôn diễn ra trong khung chat của **Antigravity**.

---

## Tải ứng dụng (Windows x64 · v0.5.0)

- **Trang tải riêng (dành cho người có link):** <https://haquangdo2906-blip.github.io/agy-team-console/>
- **Link tải trực tiếp bản đóng gói (`.zip`, 151.4 MB):** [**Tải AGY-Team-Console-win32-x64.zip**](https://github.com/haquangdo2906-blip/agy-team-console/releases/latest/download/AGY-Team-Console-win32-x64.zip)
- **SHA-256:** `21bfed0855fada43d23d061b79397eb85607851bc80e633873bbcc004b19c442`
- **Tất cả bản phát hành:** <https://github.com/haquangdo2906-blip/agy-team-console/releases/latest>

> Giải nén file `.zip` và chạy `AGY Team Console.exe`. Nếu muốn nút **Chốt giao việc** tự mở thẳng cuộc trò chuyện mới trong Antigravity qua loopback LS, chạy `powershell -File launch-from-antigravity.ps1` từ bên trong terminal của Antigravity.

---

## Điểm mới ở bản v0.5.0

| Hạng mục | Chi tiết |
|---|---|
| **Tổng quan tài khoản kiểu Cockpit Tools** | Hiển thị rõ tên **Gmail / email**, gói `ULTRA` / `PRO` / `PLUS` / `FREE`, huy hiệu **Hiện tại** · **Sẵn sàng** · **Cần xác minh web**, thanh lọc nền tảng/tìm kiếm/sắp xếp theo tổng hạn mức và lưới hạn mức 2x2 (`Gemini · 5h`, `Gemini · Weekly`, `Claude · 5h`, `Claude · Weekly`). |
| **Chọn Agent theo Nick & Ô vuông kéo giãn** | Bảng **Việc mới** có tay nắm kéo giãn tự do ngang/dọc; các ô chọn Agent thiết kế **hình vuông** (`aspect-ratio: 1/1`) tự động giãn nở và sắp cột theo kích thước bảng Việc mới, cho phép chọn nhanh Agent trực tiếp từ các Nick đang **Sẵn sàng**. |
| **Con trỏ Agent Live & Live Reload (`--dev`)** | Nút **Con trỏ Live** trên thanh đầu trang (`Ctrl+Shift+O` ẩn/hiện) bật lớp phủ con trỏ đa sắc xuyên thấu màn hình báo thời gian thực từng agent đang sửa file nào; hỗ trợ `npm.cmd run dev` tự reload giao diện khi sửa mã. |
| **Bảng Việc ngăn vách & Folder `conversations`** | Ngăn tách rõ 3 cột bằng đường kẻ, các ô bằng nhau chỉ phóng to khi bấm; trỏ thẳng `~/.gemini/antigravity/conversations` để chọn chat hiện có hoặc tạo chat mới, kèm nút **Copy prompt** tin cậy và chống quay/trượt chuột 3D. |

## Chạy từ mã nguồn & Kiểm thử

```powershell
npm.cmd install
npm.cmd test
node scripts/audit-release.mjs
npm.cmd run selftest
npm.cmd start
```

Đóng gói thành `.exe`:

```powershell
npm.cmd run package
```

## Bảo mật & Quyền riêng tư
- Xác thực chặt `sender` + `senderFrame` + đường dẫn file tài liệu trên toàn bộ kênh IPC; khoá điều hướng ngoài origin; chặn HTTP redirect trên RPC loopback.
- Tự động che mọi chuỗi nhạy cảm (`ghp_*`, `gho_*`, `github_pat_*`, `sk-*`, `AIza*`, `Bearer`, `GH_TOKEN`, `password`) trước khi ghi log hoặc hiển thị; không lưu API key hay OAuth token vào mã nguồn hoặc `nicks.json`.
- Mọi đường dẫn người dùng được lấy động qua `os.homedir()` tại runtime; dữ liệu cục bộ lưu tại `~/.agy-team/`.
