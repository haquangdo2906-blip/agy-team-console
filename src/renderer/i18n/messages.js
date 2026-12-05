(function (root) {
  'use strict';

  const AGY = (root.AGY = root.AGY || {});

  const DRAWER_PRESETS = {
    compact: { width: 680, height: 580 },
    medium: { width: 840, height: 680 },
    wide: { width: 1160, height: 750 },
  };

  const NICK_PROVIDER_LABEL = {
    antigravity: 'Antigravity',
    gemini: 'Antigravity',
    claude: 'Antigravity',
    gpt: 'GPT · Codex',
    codex: 'GPT · Codex',
    chatgpt: 'GPT · Codex',
    openai: 'GPT · Codex',
    other: 'Khác',
  };

  const DEFAULT_VERIFY_URL = 'https://accounts.google.com/AccountChooser';

  const READY_THRESHOLD_PRESETS = [
    [0, 'Mọi nick >0%'],
    [30, '>= 30%'],
    [60, '>= 60%'],
    [80, '>= 80%'],
  ];

  const THEME_MODES = [
    ['midnight', 'Đêm xanh'],
    ['dark', 'Tối than'],
    ['forest', 'Rừng trầm'],
    ['light', 'Sáng'],
  ];

  const THEME_ACCENTS = [
    ['blue', 'Xanh biển'],
    ['violet', 'Tím neon'],
    ['teal', 'Ngọc lục'],
    ['orange', 'Cam hổ phách'],
    ['pink', 'Hồng đào'],
    ['gold', 'Vàng kim'],
  ];

  function tx(lang, genz, std) {
    return lang === 'genz' ? genz : std;
  }

  function nickModeDesc(mode, lang = 'genz') {
    switch (mode) {
      case 'ag-profile':
        return tx(
          lang,
          'Mở một cửa sổ Antigravity độc lập (--user-data-dir riêng) để đăng nhập Google Acc #2 và chạy song song với nick chính.',
          'Tạo cửa sổ Antigravity độc lập với thư mục dữ liệu riêng để đăng nhập tài khoản Google phụ.'
        );
      case 'codex-home':
        return tx(
          lang,
          'Tạo thêm hồ sơ GPT · Codex cô lập qua CODEX_HOME riêng, đổi auth nhanh hoặc chạy song song không đụng phiên.',
          'Tạo hồ sơ GPT · Codex độc lập cô lập qua CODEX_HOME riêng để chạy song song.'
        );
      case 'ag-adc':
        return tx(
          lang,
          'Cô lập xác thực Google Cloud ADC và hạn mức theo GCP Project riêng (cần cài sẵn gcloud CLI).',
          'Cô lập xác thực Google Cloud ADC theo GCP Project riêng.'
        );
      default:
        return '';
    }
  }

  function statusLabel(st, lang = 'genz') {
    if (st === 'running') return tx(lang, 'Đang cày', 'Đang chạy');
    if (st === 'done') return tx(lang, 'Đã chốt', 'Hoàn thành');
    return tx(lang, 'Hàng đợi', 'Hàng đợi');
  }

  function pinModeShort(nick) {
    if (!nick) return '';
    switch (nick.authMode) {
      case 'codex-default':
        return 'GPT · Codex #1 (~/.codex)';
      case 'codex-home':
        return 'CODEX_HOME cô lập';
      case 'ag-profile':
        return nick.cockpitAccountId && !nick.loggedIn ? 'Cockpit Tools' : 'Cửa sổ AG riêng';
      case 'ag-adc':
        return 'Google Cloud ADC';
      case 'ag-default':
        return 'AG Chính (Cockpit)';
      default:
        return nick.cockpitAccountId ? 'Cockpit Tools' : nick.authMode || 'Mặc định';
    }
  }

  function authModeReadable(mode, nick = null) {
    if (nick && nick.cockpitAccountId && mode === 'ag-profile' && !nick.loggedIn) {
      return 'Hồ sơ Cockpit';
    }
    switch (mode) {
      case 'ag-default':
        return 'AG Chính';
      case 'ag-profile':
        return 'Cửa sổ AG riêng';
      case 'ag-adc':
        return 'Google Cloud ADC';
      case 'codex-default':
        return 'GPT · Codex Chính';
      case 'codex-home':
        return 'GPT · Codex Cô lập';
      default:
        return mode || 'Mặc định';
    }
  }

  function fmtReset(iso, lang = 'genz') {
    if (!iso) return tx(lang, 'chưa báo giờ hồi', 'không rõ giờ reset');
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const mins = Math.round((d - Date.now()) / 60000);
    const hm = d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
    if (mins <= 0) return `reset ${hm}`;
    const left = mins >= 60 ? `${Math.floor(mins / 60)}h${String(mins % 60).padStart(2, '0')}` : `${mins}p`;
    return `reset ${hm} (${left})`;
  }

  function fmtTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime())
      ? iso
      : d.toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
  }

  function fmtDateTimeCockpit(val) {
    if (!val) return '';
    const num = typeof val === 'number' ? (val < 1e12 ? val * 1000 : val) : val;
    const d = new Date(num);
    if (Number.isNaN(d.getTime())) return String(val);
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${dd}/${mm}/${yyyy} ${hh}:${mi}`;
  }

  function fmtCockpitCountdown(resetAt, note, blockedByWeekly, lang = 'genz') {
    if (blockedByWeekly && note) return note;
    if (resetAt) {
      const raw = typeof resetAt === 'number' ? (resetAt < 1e12 ? resetAt * 1000 : resetAt) : resetAt;
      const d = new Date(raw);
      if (!Number.isNaN(d.getTime())) {
        const diffMs = d.getTime() - Date.now();
        if (diffMs <= 0) return note || tx(lang, 'Sắp hồi lượt', 'Đang hồi lượt');
        const totalMins = Math.max(1, Math.round(diffMs / 60000));
        if (totalMins >= 1440) {
          const days = Math.floor(totalMins / 1440);
          const hrs = Math.floor((totalMins % 1440) / 60);
          return hrs > 0 ? `${days}d ${hrs}h` : `${days}d`;
        }
        if (totalMins >= 60) {
          const hrs = Math.floor(totalMins / 60);
          const mins = totalMins % 60;
          return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
        }
        return `${totalMins}m`;
      }
    }
    if (note) return note;
    return '—';
  }

  function formatReadyMinLabel(pct) {
    const n = Number(pct) || 0;
    return n <= 0 ? '> 0%' : `>= ${n}%`;
  }

  function applyStaticLangTexts({ $, setBtnContent, lang }) {
    const t = (g, s) => tx(lang, g, s);
    const setTxt = (sel, genz, std) => {
      const el = $(sel);
      if (el) el.textContent = t(genz, std);
    };

    setBtnContent('#btn-lang', 'sliders', t('Vibe: GenZ', 'Vibe: Chuẩn'));
    setBtnContent('#btn-theme', 'palette', t('Đổi màu', 'Giao diện'));
    setTxt('#lbl-theme-bg', 'Tông nền', 'Chế độ nền');
    setTxt('#lbl-theme-accent', 'Màu nhấn', 'Màu chủ đạo');
    setBtnContent('#btn-new', 'plus', t('Lên kèo mới', 'Việc mới'));
    setBtnContent('#top-open-ag-agent', 'bolt', 'AG Agent');
    setBtnContent('#top-open-ag-ide', 'code', 'AG IDE');
    setBtnContent('#top-open-ag-cli', 'terminal', 'AG CLI');

    setBtnContent('#layout-pill-columns', 'columns', t('Chia 3 cột', 'Chia 3 cột'));
    setBtnContent('#layout-pill-grid', 'grid', t('Lưới thẻ rộng', 'Lưới thẻ rộng'));
    setBtnContent('#layout-pill-list', 'list', t('Danh sách điều phối', 'Danh sách điều phối'));

    const boardSearchEl = $('#board-search');
    if (boardSearchEl) {
      boardSearchEl.placeholder = t(
        'Lọc nhanh việc, mục tiêu, email nick...',
        'Tìm công việc theo tiêu đề, mục tiêu hoặc email...'
      );
    }

    setTxt('[data-col-title="todo"]', 'Hàng đợi', 'Hàng đợi');
    setTxt('[data-col-title="running"]', 'Đang cày', 'Đang chạy');
    setTxt('[data-col-title="done"]', 'Đã chốt', 'Hoàn thành');

    setBtnContent('#office-floor-btn', 'folder', t('Đổi floor', 'Đổi thư mục'));
    setBtnContent('#office-reload', 'refresh', t('Tải lại', 'Tải lại'));
    setBtnContent('#office-pw', 'copy', t('Copy pass', 'Copy mật khẩu'));
    setBtnContent('#office-ext', 'external', t('Mở trình duyệt', 'Mở ngoài'));
    setTxt('#office-empty-title', 'Văn phòng 3D đang nghỉ', 'Agent Office đang tắt');
    setTxt(
      '#office-empty-desc',
      'Bấm "Bật văn phòng" để lên đèn. Đã tích hợp chế độ Giảm lag GPU thông minh và chống trượt chuột cho khung 3D.',
      'Bấm "Bật văn phòng" để khởi chạy. Đã tích hợp chế độ Giảm lag GPU và bộ ổn định chuột.'
    );

    setTxt('#acct-main-title', 'Quản lý tài khoản · Chuẩn Cockpit Tools', 'Quản lý tài khoản · Chuẩn Cockpit Tools');
    setTxt(
      '#acct-main-sub',
      'Theo dõi trực tiếp email xác thực, gói ULTRA / PRO / PLUS / FREE và lưới hạn mức 5h · tuần. Tự động đồng bộ Cockpit Tools hoặc mở cửa sổ chạy song song.',
      'Theo dõi email xác thực, gói dịch vụ và hạn mức 5h · tuần chuẩn Cockpit Tools. Tự động kích hoạt hoặc mở cửa sổ độc lập.'
    );
    setTxt('#ck-plat-all', 'Tất cả', 'Tất cả');
    setTxt('#ck-plat-ag', 'Antigravity (Gemini · Claude)', 'Antigravity (Gemini · Claude)');
    setTxt('#ck-plat-gpt', 'GPT · Codex', 'GPT · Codex');

    setBtnContent('#ck-btn-add-nick', 'plus', t('Thêm hồ sơ', 'Thêm hồ sơ'));
    setBtnContent('#btn-refresh-models', 'refresh', t('Làm mới', 'Làm mới'));
    setBtnContent('#ck-btn-open-cockpit', 'external', 'Cockpit Tools');
    setTxt('#opt-sort-quota', 'Theo tổng hạn mức', 'Theo tổng hạn mức');
    setTxt('#opt-sort-ready', 'Ưu tiên nick Sẵn sàng', 'Ưu tiên nick Sẵn sàng');
    setTxt('#opt-sort-recent', 'Mới chuyển gần đây', 'Mới chuyển gần đây');

    setTxt(
      '#dual-title',
      'Chạy Song Song 2 Hồ Sơ (Antigravity #1 + #2 · GPT · Codex #1 + #2)',
      'Đăng Nhập Song Song 2 Hồ Sơ Độc Lập'
    );
    setTxt(
      '#dual-sub',
      'Khởi tạo nhanh cửa sổ Antigravity độc lập thứ 2 (--user-data-dir), hồ sơ GPT · Codex cô lập thứ 2 (CODEX_HOME) hoặc Google Cloud ADC.',
      'Khởi tạo cửa sổ Antigravity phụ, hồ sơ GPT · Codex cô lập thứ 2 hoặc Google Cloud ADC.'
    );
    setTxt('#nick-create-title', '+ Thêm hồ sơ chạy song song (Cô lập 100%)', '+ Thêm hồ sơ chạy song song');
    setTxt('#nf-tab-agprofile', 'Cửa sổ Antigravity #2', 'Cửa sổ Antigravity #2');
    setTxt('#nf-tab-codex', 'Hồ sơ GPT · Codex #2', 'Hồ sơ GPT · Codex #2');
    setTxt('#nf-tab-adc', 'Google Cloud ADC', 'Google Cloud ADC');
    setTxt('#surface-title', 'Bề Mặt Thực Thi Gốc (AG Agent gốc · AG IDE · AG CLI · Codex & GitHub)', 'Bề Mặt Thực Thi Gốc (AG Agent gốc · AG IDE · AG CLI · Codex & GitHub)');
    setTxt(
      '#surface-sub',
      'Kiểm tra trạng thái đăng nhập thực tế và mở trực tiếp từng môi trường gốc chỉ với 1 cú nhấp chuột.',
      'Kiểm tra trạng thái đăng nhập thực tế và khởi chạy nhanh từng bề mặt hệ thống.'
    );

    setTxt('#lbl-sec-goal', 'Mục tiêu chốt hạ', 'Mục tiêu công việc');
    setTxt('#lbl-sec-conv', 'Folder Conversations của Antigravity & Chọn Phiên Chat', 'Thư mục Conversations AG & Chọn Chat');
    setTxt('#lbl-proj-path', 'Đường dẫn (mặc định trỏ thẳng folder conversations hiện tại của Antigravity)', 'Đường dẫn thư mục conversations của Antigravity');
    setTxt('#d-mode-new', 'Tạo chat mới trong AG', 'Tạo cuộc trò chuyện mới');
    setTxt('#d-mode-existing', 'Chọn chat hiện có trong AG', 'Chọn cuộc trò chuyện sẵn có');
    setBtnContent('#d-refresh-convs', 'refresh', t('Làm mới list chat', 'Làm mới danh sách'));
    setBtnContent('#d-open-ag', 'bolt', t('AG Agent gốc', 'AG Agent gốc'));
    setBtnContent('#d-open-ide', 'code', 'AG IDE');
    setBtnContent('#d-open-cli', 'terminal', 'AG CLI');
    setBtnContent('#d-reset-ag-dir', 'folder', 'Folder AG');
    setBtnContent('#d-pick', 'folder', t('Chọn folder', 'Chọn thư mục'));
    setBtnContent('#d-pick-conv-file', 'chat', t('Chọn file chat', 'Chọn file chat'));
    setBtnContent('#d-add-agent', 'plus', t('Thêm Agent', 'Thêm Agent'));
    setBtnContent('#d-close', 'close', t('Đóng', 'Đóng'));
    setBtnContent('#d-copy', 'copy', 'Copy prompt');
    setBtnContent('#d-delete', 'trash', t('Xoá kèo', 'Xoá'));
    setTxt('#lbl-sec-agents', 'Chia đội Agent theo Nick & Gói đăng ký (Ô vuông 1:1)', 'Phân công Agent theo Nick & Gói đăng ký');
    setTxt('#lbl-tile-scale', 'Cỡ ô vuông', 'Cỡ ô vuông');
    setTxt('#lbl-codex-check', 'Ghép nhánh xong nhờ GPT · Codex soi lại code', 'GPT · Codex review sau khi ghép nhánh');
    setTxt('#lbl-auto-dual-ag', 'Tự bật & đẩy cả 2 cửa sổ AG', 'Tự bật & đẩy cả 2 cửa sổ AG');
    setTxt('#lbl-sec-chat', 'Diễn biến trong phiên Chat / Swarm đã gắn', 'Nội dung hội thoại / Swarm');
    setTxt('#d-save', 'Lưu nháp', 'Lưu');

    const searchEl = $('#ck-search');
    if (searchEl) {
      searchEl.placeholder = t(
        'Tìm kiếm tài khoản (email, tên nick, ULTRA / PRO / PLUS / FREE)...',
        'Tìm kiếm tài khoản (email, tên hồ sơ, ULTRA / PRO / PLUS / FREE)...'
      );
    }
  }

  const api = {
    DRAWER_PRESETS,
    NICK_PROVIDER_LABEL,
    DEFAULT_VERIFY_URL,
    READY_THRESHOLD_PRESETS,
    THEME_MODES,
    THEME_ACCENTS,
    tx,
    nickModeDesc,
    statusLabel,
    pinModeShort,
    authModeReadable,
    fmtReset,
    fmtTime,
    fmtDateTimeCockpit,
    fmtCockpitCountdown,
    formatReadyMinLabel,
    applyStaticLangTexts,
  };

  AGY.i18n = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
