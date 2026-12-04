# AGY Team Console (v0.6.0)

Bảng điều phối đa tài khoản & đa mô hình (**GPT · Gemini · Claude · Codex**) chuẩn **Studio Precision** dành cho **Google Antigravity** `/swarm`: trang **Tổng quan tài khoản kiểu Cockpit Tools** (hiển thị rõ email như `lead.dev@example.com`, gói `ULTRA` / `PRO` / `PLUS` / `FREE`, trạng thái **Sẵn sàng** và lưới hạn mức 2×2), ghép đội Agent trong **ô vuông 1:1 tự co giãn**, lớp phủ **Con trỏ Agent Live xuyên thấu màn hình**, nối thẳng thư mục `conversations` của Antigravity và tích hợp **Agent Office 3D** chống trượt chuột.

> Ứng dụng chỉ đóng vai trò **hiển thị hạn mức, chọn tài khoản & mô hình, chia việc và giám sát trực quan**. Toàn bộ quá trình thực thi và phản hồi cuối cùng luôn diễn ra an toàn ngay trong khung chat của **Antigravity**.

---

## Tải ứng dụng (Windows x64 · v0.6.0)

- **Trang chủ sản phẩm & tải về:** <https://haquangdo2906-blip.github.io/agy-team-console/>
- **Link tải trực tiếp bản đóng gói (`.zip`, ~151.4 MB):** [**Tải AGY-Team-Console-win32-x64.zip**](https://github.com/haquangdo2906-blip/agy-team-console/releases/latest/download/AGY-Team-Console-win32-x64.zip)
- **SHA-256:** `73432c95530a937655122f6d9e8566a09a81098dee30dc9302d87016649757d5`
- **Tất cả bản phát hành:** <https://github.com/haquangdo2906-blip/agy-team-console/releases/latest>

> Giải nén gói `.zip` và mở `AGY Team Console.exe`. Nếu muốn nút **Chốt giao việc** tự mở thẳng cuộc trò chuyện mới trong Antigravity qua loopback LS, chạy `powershell -File launch-from-antigravity.ps1` ngay trong terminal của Antigravity.

---

## Điểm mới ở bản v0.6.0

| Hạng mục | Chi tiết |
|---|---|
| **Hệ thống giao diện Studio Precision (4 × 6)** | Tinh chỉnh toàn diện 4 chế độ nền (`Dark`, `Light`, `Midnight`, `Forest`) kết hợp 6 màu nhấn, đảm bảo độ tương phản đạt chuẩn **WCAG AA** và số liệu `tabular-nums` thẳng hàng trên mọi bảng hạn mức. |
| **Icon SVG hình học & Quản lý bàn phím** | Đồng bộ hệ thống biểu tượng vector sắc nét toàn ứng dụng; bổ sung **Focus Trap** cho hộp thoại, phím tắt `Esc` / `Tab` mạch lạc và vòng tiêu điểm `:focus-visible` chuẩn xác. |
| **HUD Live Agent Cursors kính mờ Obsidian** | Nâng cấp thẻ `.cursor-card` và thanh `.hud` xuyên thấu (`pointer-events: none`), nhãn tương phản cao `>= 7:1`, tự động thích ứng `prefers-reduced-motion` và `prefers-reduced-transparency`. |
| **Trang chủ Studio Developer Product mới** | Thiết kế lại hoàn toàn `docs/index.html` với bản dựng kiến trúc trực quan của thẻ Cockpit (`lead.dev@example.com`, `ops.team@example.com`), ô vuông Agent 1:1 và thanh sao chép nhanh mã kiểm chứng `SHA-256`. |

## Năng lực cốt lõi

| Hạng mục | Chi tiết |
|---|---|
| **Tổng quan tài khoản kiểu Cockpit Tools** | Đọc chỉ-đọc cơ sở dữ liệu cục bộ để hiển thị email (`lead.dev@example.com`), gói `ULTRA` / `PRO` / `PLUS` / `FREE`, huy hiệu **Hiện tại** · **Sẵn sàng** · **Cần xác minh web**, lọc/sắp xếp theo tổng hạn mức và lưới 2×2 (`Gemini · 5h`, `Gemini · Weekly`, `Claude · 5h`, `Claude · Weekly`). |
| **Chọn Agent theo Nick & Ô vuông 1:1** | Khung **Việc mới** có tay nắm kéo giãn tự do ngang/dọc; các ô chọn Agent tỉ lệ `1:1` tự sắp cột và cho phép ghim độc lập từng cặp `(Nick + Model)` qua `--user-data-dir`, `CODEX_HOME` hoặc `CLOUDSDK_CONFIG`. |
| **Con trỏ Agent Live & Folder `conversations`** | Bật/tắt nhanh lớp phủ `Con trỏ Live` (`Ctrl+Shift+O`) theo dõi thời gian thực từng worker đang đọc/sửa file nào; trỏ thẳng `~/.gemini/antigravity/conversations` và nhúng **Agent Office 3D** chống quay/trượt chuột. |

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

- Xác thực chặt `sender` + `senderFrame` + đường dẫn file tài liệu trên toàn bộ kênh IPC; khoá điều hướng ngoài origin; chặn HTTP redirect trên RPC loopback.
- Tự động che mọi chuỗi nhạy cảm (`ghp_*`, `gho_*`, `github_pat_*`, `sk-*`, `AIza*`, `Bearer`, `GH_TOKEN`, `password`) trước khi ghi log hoặc hiển thị; không lưu API key hay OAuth token vào mã nguồn hoặc `nicks.json`.
- Mọi đường dẫn người dùng được lấy động qua `os.homedir()` tại runtime; dữ liệu cấu hình cục bộ lưu tại `~/.agy-team/`.
