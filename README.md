# AGY Team Console

Bảng giao việc đa model (**GPT · Gemini · Claude · Codex**) cho **Google Antigravity** `/swarm`, kèm quản lý đăng nhập theo **IDE / Agent / CLI**, đọc lượt dùng trực tiếp, nhúng **Agent Office 3D**, và bộ chọn màu giao diện.

App chỉ **hiển thị, chọn model, chia việc và theo dõi**. Mọi thực thi và phản hồi cuối vẫn nằm trong chat Antigravity.

---

## ⬇ Tải ứng dụng (Windows x64)

- **Trang tải riêng (dành cho người có link):** <https://haquangdo2906-blip.github.io/agy-team-console/>
- **Link tải trực tiếp bản đóng gói (`.zip` chứa `.exe`):** [**Tải AGY-Team-Console-win32-x64.zip**](https://github.com/haquangdo2906-blip/agy-team-console/releases/latest/download/AGY-Team-Console-win32-x64.zip)
- **Tất cả bản phát hành:** <https://github.com/haquangdo2906-blip/agy-team-console/releases/latest>

> Giải nén file `.zip` và chạy `AGY Team Console.exe`. Nếu muốn nút **Giao việc** tự mở thẳng cuộc trò chuyện mới trong Antigravity, chạy `powershell -File launch-from-antigravity.ps1` từ bên trong terminal của Antigravity.

---

## Tính năng chính

| Tab / Thành phần | Mô tả |
|---|---|
| **Việc** | Bảng 3 cột *Chờ giao → Đang chạy → Xong*. Giao mỗi việc cho nhiều agent chạy song song, tự lọc chỉ hiện các model còn lượt kèm % 5h, % tuần và giờ reset. |
| **Văn phòng** | Tự bật và nhúng [Agent Office](https://github.com/AgentSystemLabs/agent-office) 3D ngay trong tab ứng dụng, tự đăng nhập floor và kết nối sẵn GitHub CLI. |
| **Tài khoản (`IDE` · `Agent` · `CLI`)** | Nút đăng nhập / đồng bộ riêng cho từng môi trường trên Antigravity, ChatGPT (`agy-byom`), Claude, Codex và GitHub. Nơi nào đã đăng nhập tự chuyển thành `✓ Đã đăng nhập`. |
| **🎨 Màu sắc** | 4 chế độ nền (*Đêm xanh*, *Tối than*, *Rừng ngọc*, *Sáng*) kết hợp 6 bảng màu nhấn. |

## Chạy từ mã nguồn

```powershell
npm.cmd install
npm.cmd test
npm.cmd start
```

Đóng gói thành `.exe`:

```powershell
npm.cmd run package
```

## Bảo mật
- Không lưu hay ghi API key / OAuth token ra log hoặc mã nguồn.
- Dữ liệu cục bộ của người dùng nằm tại `~/.agy-team/` (`tasks.json`, `models.json`).
