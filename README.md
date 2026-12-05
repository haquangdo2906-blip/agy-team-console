# AGY Team Console (v1.1.1)

Bảng điều phối đa tài khoản & đa mô hình (**Antigravity: Gemini · Claude** và **GPT · Codex**) chuẩn **Studio Command Deck** gọn nhẹ & tối ưu hiệu năng: khởi động 1 nhịp `app:snapshot`, TTL cache trạng thái thông minh, bảng Việc & Hộp thoại tinh giản đưa ô vuông `1:1` lên ngay đầu khung, tự động bơm OAuth + đẩy song song đa cửa sổ Antigravity (Option 1), và Cockpit Tools WebSocket realtime.

> Ứng dụng đóng vai trò **trung tâm giám sát hạn mức, tự động bơm xác thực cô lập, chuyển đổi tài khoản, điều phối hàng đợi và bơm lệnh trực tiếp**. Toàn bộ quá trình thực thi tác vụ diễn ra an toàn ngay trong các cửa sổ chat của **Antigravity** và **Codex**.

---

## Tải ứng dụng (Windows x64 · v1.1.1)

- **Trang chủ sản phẩm & tải về:** <https://haquangdo2906-blip.github.io/agy-team-console/>
- **Link tải trực tiếp bản đóng gói (`.zip`, ~151.5 MB):** [**Tải AGY-Team-Console-win32-x64.zip**](https://github.com/haquangdo2906-blip/agy-team-console/releases/download/v1.1.1/AGY-Team-Console-win32-x64.zip)
- **SHA-256:** `7f17c80f6e732bd9ae797e209b47ae6c0ca6214d9cda87bb6c01cdcd7e44772b`
- **Release v1.1.1:** <https://github.com/haquangdo2906-blip/agy-team-console/releases/tag/v1.1.1>

> Giải nén gói `.zip` và chạy `AGY Team Console.exe`. Ứng dụng tự động phát hiện tất cả tiến trình **Antigravity Daemon** đang chạy theo từng email (`ls-daemon-registry`) và giữ kết nối **Cockpit Tools WebSocket** thường trực để tự động bơm lệnh vào cả cửa sổ chính lẫn cửa sổ phụ.

---

## Kiến trúc 5 tầng (v1.0.0)

| Tầng | Module chính | Vai trò |
|---|---|---|
| **1. Core** | `src/core/{redact,schema,atomic-store,event-bus}.js` | Che bí mật tập trung, chuẩn hoá dữ liệu/nhãn agent, đọc-ghi JSON nguyên tử kèm mutex chống `EPERM` Windows, và Event Bus nội bộ. |
| **2. Providers** | `src/providers/{cockpit-ws-client,vscdb-injector,codex-manager,quota-aggregator,ls-daemon-registry,surface-launcher}.js` | Kết nối Cockpit WebSocket thường trực + `request.automation`, bơm OAuth Protobuf vào `state.vscdb` bằng `node:sqlite`, kho lưu trữ bảo vệ `refresh_token` Codex, gộp hạn mức live, dò đa daemon theo email và khởi chạy bề mặt cô lập. |
| **3. Orchestrator** | `src/orchestrator/{execution-planner,prompt-builder,multi-dispatch,session-watcher}.js` | Phân luồng cửa sổ chính/phụ (`canUsePrimarySwarmWindow`), dựng prompt đội `/swarm`, đẩy song song 1 chạm đa cửa sổ AG (`secondarySessions`) và tự động chuyển trạng thái `RUNNING -> IDLE` sang `done`. |
| **4. IPC & Lifecycle** | `src/ipc/register-ipc.js`, `src/main.js`, `src/preload.js` | Xác thực chặt `sender` + schema đầu vào, phát luồng `state:event` real-time qua `window.team.onStateEvent`, đóng client/watcher sạch sẽ khi thoát. |
| **5. Renderer UI** | `src/renderer/{state,i18n,components,views,styles}/*` | Mô-đun hoá giao diện CSP `script-src 'self'` (Store reactive, Topbar, AccountCard, AgentTile 1:1, Board/Drawer/Accounts/Office views & 5 file CSS token hoá). |

---

## Điểm mới ở bản v1.1.1

| Hạng mục | Chi tiết |
|---|---|
| **Đồng bộ Agent thật vào Văn phòng 3D (`office-bridge.js`)** | Tự động thu thập toàn bộ `/swarm` workers đang chạy, `running` tasks, `secondarySessions` (AG cửa sổ phụ) và các tác vụ vừa chốt (`45s`) để ngồi đúng bàn (`desk-1..16`, `beanbag-1..12`) bên trong Agent Office 3D kèm nhãn tên, model, thẻ trạng thái (`working/done`) và nội dung màn hình laptop trực tiếp. |
| **Tự động vào phòng 3D & góc nhìn toàn cảnh (`office-preload.js`)** | Tự khởi tạo hồ sơ `agent-office.profile` (bỏ qua màn hình chọn nhân vật cản trở lần đầu), đặt góc camera bao quát khu bàn làm việc ngay khi vào tầng, giữ nguyên chế độ Giảm lag + ổn định chuột, tránh đè bàn worker gốc và xử lý cục bộ `worker.attach` / `worker.kill` cho các agent `agy-*`. |
| **Cập nhật chỉ số Real-time trên Topbar & Tab Văn phòng** | Hiển thị trực tiếp số lượng agent đang hoạt động trên huy hiệu tab (`3D · N`) và thanh trạng thái `#office-state`, đồng bộ tức thì qua `tasks:save`, `tasks:delete`, `ag:dispatchChat` và `sessionWatcher`. |

## Điểm mới ở bản v1.1.0

| Hạng mục | Chi tiết |
|---|---|
| **Khởi động & Đồng bộ tối ưu (`app:snapshot` + TTL Cache)** | Gộp `statusAll`, `agInfo`, `loadModels`, `nickCatalog`, `tasks` và `agConversations` vào 1 kênh `app:snapshot` song song khi mở app; cache TTL 20s trong `status.js` (tự làm mới khi đổi/kích hoạt nick), debounce `220ms` các sự kiện WebSocket và tạm nghỉ quét nền khi cửa sổ bị ẩn. |
| **Giao diện Việc & Topbar gọn hơn 50%** | Gọn nhóm nút cài đặt (`Con trỏ`, `GenZ`, `Màu`), ẩn banner hướng dẫn tĩnh, thêm nút đẩy nhanh **Đẩy AG** ngay trên thẻ hàng đợi. |
| **Hộp thoại Việc mới đưa ô vuông `1:1` lên ngay đầu khung** | Thu gọn phần chọn thư mục/`AG Agent · IDE · CLI` vào thanh gộp `<details>` và bỏ thanh ngưỡng lặp lại trên đầu ô Agent. |
| **Tab Tài khoản sạch & dễ nhìn** | Gộp nút `+ Thêm hồ sơ / Làm mới / Cockpit Tools` lên header, bỏ badge debug nội bộ `ck:ag:...`, thu gọn form thêm hồ sơ song song vào nút bật/tắt, và dải 6 bề mặt thực thi gọn nhẹ ở cuối trang. |

## Điểm trước đó (v1.0.0)

| Hạng mục | Chi tiết |
|---|---|
| **Tự động bơm OAuth + Đẩy song song đa cửa sổ AG (Option 1)** | Khi ghép 2+ tài khoản Google Cockpit sẵn sàng (`canAutoSeedWindow: true`), nhấn **Đẩy thẳng Chat AG** sẽ tự lấy token nội bộ trong Main process, ghi Protobuf chuẩn vào `state.vscdb` (`node:sqlite`) của hồ sơ phụ, bật cửa sổ AG cô lập, chờ daemon theo email và **bơm thẳng prompt vào cả cửa sổ chính lẫn cửa sổ phụ** (`secondarySessions`) — vẫn giữ `Mở cửa sổ riêng` & `Copy riêng AG #2` làm phương án phụ. |
| **Cockpit WebSocket Realtime & Automation** | `PersistentCockpitWsClient` duy trì heartbeat 30s + reconnect `.unref()`, lắng nghe `event.data_changed` / `event.account_switched` đẩy thẳng xuống Store UI theo thời gian thực, hỗ trợ `request.automation` (`quota` refresh thật với nút **Làm mới hạn mức thật**) và `request.get_accounts_with_tokens` chỉ dùng nội bộ Main. |
| **Bảo vệ xoay vòng `refresh_token` Codex** | Trước khi chuyển tài khoản `~/.codex/auth.json`, `codex-manager` sao lưu bản mới nhất vào `~/.agy-team/codex-vault/<sha256>.json` (`0o600`) dưới mutex tuần tự và đồng bộ an toàn `AGENTS.md`, `rules/`, `skills/` sang `CODEX_HOME` cô lập. |
| **Session Watcher & Trạng thái Live** | Tự động theo dõi tiến độ `conversationId` + `secondarySessions` qua `GetConversation` và bảng `/swarm`, phát sự kiện `task:progress` lên UI và tự chuyển task sang `done` khi hoàn tất. |
| **Giao diện Mô-đun & Bề mặt Studio tách bạch** | Tách module UI/CSS sạch chuẩn `impeccable`, tách rõ `GitHub CLI (gh)` với `Git trên IDE`, cụm `AG Agent gốc · AG IDE · AG CLI`, mốc chọn nhanh ngưỡng sẵn sàng (`>0%` · `>=30%` · `>=60%` · `>=80%`) và ô Agent vuông `1:1`. |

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

- Xác thực chặt `sender` + `senderFrame` + schema đầu vào + đường dẫn file tài liệu trên toàn bộ kênh IPC; Strict CSP (`script-src 'self'`, `style-src 'self'`); khoá điều hướng ngoài origin; chặn HTTP redirect trên RPC loopback.
- Token OAuth lấy từ `request.get_accounts_with_tokens` chỉ dùng nội bộ Main để ghi `state.vscdb`, **không bao giờ** ghi log hay gửi qua IPC xuống Renderer.
- Tự động che mọi chuỗi nhạy cảm (`ghp_*`, `gho_*`, `github_pat_*`, `sk-*`, `AIza*`, `Bearer`, `GH_TOKEN`, `csrfToken`, `auth_token`, `access_token`, `refresh_token`, `password`) qua `src/core/redact.js`; không lưu khoá xác thực vào mã nguồn.
- Mọi đường dẫn người dùng được lấy động qua `os.homedir()` tại runtime; dữ liệu cấu hình cục bộ lưu tại `~/.agy-team/`.
