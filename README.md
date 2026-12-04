# AGY Team Console (v0.3.0)

Bảng giao việc đa nick & đa model (**GPT · Gemini · Claude · Codex**) cho **Google Antigravity** `/swarm`, hỗ trợ ghim từng agent theo đúng cặp **`(Nick + Model)`**, quản lý đăng nhập theo **IDE / Agent / CLI**, đọc lượt dùng trực tiếp, nhúng **Agent Office 3D**, và bộ chọn màu giao diện.

App chỉ **hiển thị, chọn nick & model, chia việc và theo dõi**. Mọi thực thi và phản hồi cuối vẫn nằm trong chat Antigravity.

---

## ⬇ Tải ứng dụng (Windows x64 · v0.3.0)

- **Trang tải riêng (dành cho người có link):** <https://haquangdo2906-blip.github.io/agy-team-console/>
- **Link tải trực tiếp bản đóng gói (`.zip` · 151.2 MB):** [**Tải AGY-Team-Console-win32-x64.zip**](https://github.com/haquangdo2906-blip/agy-team-console/releases/latest/download/AGY-Team-Console-win32-x64.zip)
- **SHA-256:** `784C6035E016CFCA35E9316936EDE5E32E4DC45842696F1F7C164B73CEF790B8`
- **Tất cả bản phát hành:** <https://github.com/haquangdo2906-blip/agy-team-console/releases/latest>

> Giải nén file `.zip` và chạy `AGY Team Console.exe`. Nếu muốn nút **Giao việc** tự mở thẳng cuộc trò chuyện mới trong Antigravity, chạy `powershell -File launch-from-antigravity.ps1` từ bên trong terminal của Antigravity.

---

## Tính năng chính

| Tab / Thành phần | Mô tả |
|---|---|
| **Hồ sơ Đa Nick (`(Nick + Model)`)** | Đăng nhập & lưu nhiều nick (*Antigravity*, *ChatGPT Pool*, *Codex độc lập qua `CODEX_HOME`*, *Google Cloud ADC*, *API Key riêng*); mỗi dòng agent chọn trực tiếp đúng **Nick + Model** còn lượt, cô lập quota & runtime và từ chối giao việc nếu không xác nhận ghim được đúng nick. |
| **Việc** | Bảng 3 cột *Chờ giao → Đang chạy → Xong*, sinh prompt `/swarm` kèm `AGY_EXECUTION_MANIFEST` cấu trúc theo từng cơ chế khởi chạy (`swarm_worker`, `codex_cli_isolated`, `agy_adc_isolated`). |
| **Văn phòng** | Tự bật và nhúng [Agent Office](https://github.com/AgentSystemLabs/agent-office) 3D ngay trong tab ứng dụng, xác thực phiên an toàn từ main process và kết nối sẵn GitHub CLI. |
| **Tài khoản (`IDE` · `Agent` · `CLI`)** | Nút đăng nhập / đồng bộ riêng cho từng bề mặt trên Antigravity, ChatGPT (`agy-byom`), Claude, Codex và GitHub. |
| **🎨 Màu sắc** | 4 chế độ nền (*Đêm xanh*, *Tối than*, *Rừng ngọc*, *Sáng*) kết hợp 6 bảng màu nhấn. |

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

## Bảo mật
- Ràng buộc `sender` + `senderFrame` + URL tài liệu ở toàn bộ kênh IPC; khoá điều hướng ngoài origin; `redirect: 'error'` trên RPC loopback.
- Che toàn bộ chuỗi nhạy cảm (`ghp_*`, `gho_*`, `github_pat_*`, `sk-*`, `AIza*`, `Bearer`, `GH_TOKEN`, `password`) trước khi ghi log hoặc trả qua IPC; không lưu API key hay OAuth token vào mã nguồn hoặc `nicks.json`.
- Dữ liệu cục bộ của người dùng nằm tại `~/.agy-team/` (`tasks.json`, `models.json`, `nicks.json`, `nicks/`).
