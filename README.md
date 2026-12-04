# AGY Team Console (v0.4.0)

Bảng chia việc đa nick & đa model (**GPT · Gemini · Claude · Codex**) dành cho **Google Antigravity** `/swarm`: giao diện Việt hoá phong cách GenZ gọn gàng (ít icon/emote), bảng việc chia ô đều nhau phóng to khi bấm, hỗ trợ đăng nhập & chạy song song **2 tài khoản Antigravity (Gemini)** hoặc **2 tài khoản Codex**, trỏ thẳng thư mục `conversations` của Antigravity để chọn chat sẵn có hoặc tạo chat mới, và nhúng **Agent Office 3D** kèm bộ chống quay/trượt chuột.

> App chỉ đóng vai trò **hiển thị, chọn nick & model, chia việc và theo dõi**. Toàn bộ thực thi và phản hồi cuối cùng luôn diễn ra trong khung chat của **Antigravity**.

---

## Tải ứng dụng (Windows x64 · v0.4.0)

- **Trang tải riêng (dành cho người có link):** <https://haquangdo2906-blip.github.io/agy-team-console/>
- **Link tải trực tiếp bản đóng gói (`.zip`):** [**Tải AGY-Team-Console-win32-x64.zip**](https://github.com/haquangdo2906-blip/agy-team-console/releases/latest/download/AGY-Team-Console-win32-x64.zip)
- **SHA-256:** `PENDING_BUILD_SHA256`
- **Tất cả bản phát hành:** <https://github.com/haquangdo2906-blip/agy-team-console/releases/latest>

> Giải nén file `.zip` và chạy `AGY Team Console.exe`. Nếu muốn nút **Chốt giao việc** tự mở thẳng cuộc trò chuyện mới trong Antigravity qua loopback LS, chạy `powershell -File launch-from-antigravity.ps1` từ bên trong terminal của Antigravity.

---

## Điểm mới ở bản v0.4.0

| Hạng mục | Chi tiết |
|---|---|
| **Việt hoá phong cách GenZ** | Giao diện tiếng Việt phong cách GenZ gãy gọn, hạn chế tối đa icon/emote rườm rà; có nút chuyển nhanh `Vibe: GenZ` / `Vibe: Chuẩn` ngay trên thanh đầu trang. |
| **Bảng Việc ngăn vách & Ô đều nhau** | Ngăn tách rõ 3 cột (*Hàng đợi · Đang cày · Đã chốt*) bằng đường kẻ rõ nét; tất cả các ô có kích thước bằng nhau, mặc định thu gọn và **chỉ phóng to hiện chi tiết khi bấm vào ô**. |
| **Song song 2 Acc Antigravity (Gemini) / 2 Acc Codex** | Trang **Tài khoản** dựng sẵn cặp đôi 2 slot độc lập cho cả **Antigravity (Gemini)** (*Acc #1 chính + Acc #2 qua Cửa sổ AG riêng `--user-data-dir`, API Key Gemini #2 hoặc Google ADC*) và **Codex** (*Acc #1 `~/.codex` + Acc #2 cô lập `CODEX_HOME`*), cho phép đăng nhập và chạy song song 2 nick cùng lúc. |
| **Trỏ thẳng folder `conversations` của AG** | Đường dẫn mặc định dẫn thẳng tới `~/.gemini/antigravity/conversations`, cho phép **chọn cuộc hội thoại hiện có trong Antigravity** (kèm xem trước nội dung chat) hoặc **tạo chat mới**. |
| **Sửa nút Copy Prompt & Chuột 3D** | Nút **Copy prompt** tự động điền giá trị mặc định hợp lệ, khôi phục liên kết nick cho các việc cũ và luôn copy tin cậy vào clipboard; tích hợp `office-preload.js` khóa dứt điểm lỗi chuột bị quay vòng hoặc trượt trong **Agent Office 3D**. |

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
