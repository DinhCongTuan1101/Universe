/**
 * Trang Quản trị (chỉ Admin), gồm 4 tab:
 *   - Tổng quan:      số liệu người dùng, nội dung, việc cần xử lý
 *   - Người dùng:     tìm/lọc, đổi vai trò, khóa tài khoản, tạo link đặt lại mật khẩu
 *   - Quên mật khẩu:  yêu cầu hỗ trợ từ người dùng và các link đã tạo
 *   - Hệ thống:       kết nối AI, cấu hình tiết học
 */
import { h, icon, btn, debounce } from '../core/dom.js';
import { api } from '../core/api.js';
import { store } from '../core/store.js';
import { query, setQuery, navigate } from '../core/router.js';
import { toast, showError, modal, confirmDialog, errorState, emptyState, skeleton, select, withLoading } from '../core/ui.js';
import { fmtDateTime, relativeTime, fileSize } from '../core/format.js';

const TABS = [
  { id: 'overview', label: 'Tổng quan', icon: 'dashboard', render: renderOverview },
  { id: 'users', label: 'Người dùng', icon: 'users', render: renderUsers },
  { id: 'resets', label: 'Quên mật khẩu', icon: 'key', render: renderResets },
  { id: 'system', label: 'Hệ thống', icon: 'settings', render: renderSystem },
];

const ROLE_OPTIONS = [
  { value: 'STUDENT', label: 'Student' },
  { value: 'MODERATOR', label: 'Moderator' },
  { value: 'ADMIN', label: 'Admin' },
];

const PAGE_SIZE = 20;

export function mount(container) {
  const body = h('div');
  const resetBadge = h('span', { class: 'badge danger', hidden: true, style: { marginLeft: '6px' } });

  const tabButtons = TABS.map((tab) =>
    h('button', { class: 'tab', 'data-tab': tab.id, onclick: () => openTab(tab.id) }, icon(tab.icon), tab.label, tab.id === 'resets' ? resetBadge : null)
  );

  container.append(
    h(
      'div',
      { class: 'page-header' },
      h('div', { class: 'titles' }, h('h1', {}, 'Quản trị hệ thống'), h('p', {}, 'Theo dõi số liệu, quản lý người dùng và hỗ trợ người dùng quên mật khẩu.'))
    ),
    h('div', { class: 'tabs mb-16' }, tabButtons),
    body
  );

  // Dữ liệu dùng chung giữa các tab
  const ctx = {
    stats: null,
    openTab,
    async refreshStats() {
      ctx.stats = await api.get('/admin/stats');
      const pending = ctx.stats.pendingResets;
      resetBadge.textContent = String(pending);
      resetBadge.hidden = pending === 0;
      return ctx.stats;
    },
  };

  function openTab(id) {
    const tab = TABS.find((t) => t.id === id) || TABS[0];
    setQuery({ tab: tab.id === 'overview' ? undefined : tab.id });
    tabButtons.forEach((b) => b.classList.toggle('active', b.dataset.tab === tab.id));
    const box = h('div');
    body.replaceChildren(box);
    tab.render(box, ctx);
  }

  ctx
    .refreshStats()
    .catch(() => {}) // tab Tổng quan sẽ tự báo lỗi
    .finally(() => openTab(query().tab));
}

// ================================================================ Tiện ích giao diện

function card(title, ic, content, extra) {
  return h(
    'section',
    { class: 'card mb-16' },
    h('div', { class: 'card-header' }, h('div', { class: 'icon-box sm' }, icon(ic)), h('h3', {}, title), extra || null),
    h('div', { class: 'card-body' }, content)
  );
}

function statCard({ ic, value, label, color, onClick }) {
  return h(
    onClick ? 'button' : 'div',
    { class: `card stat ${onClick ? 'hoverable' : ''}`, onclick: onClick, style: { textAlign: 'left', width: '100%' } },
    h('div', { class: 'icon-box', style: { background: `${color}1a`, color } }, icon(ic)),
    h('div', {}, h('div', { class: 'value' }, value), h('div', { class: 'label' }, label))
  );
}

/** Thanh phân trang: « Trước | Trang 2/5 | Sau » */
function pager({ page, pageSize, total }, goTo) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return h(
    'div',
    { class: 'row mt-16' },
    h('span', { class: 'tiny muted grow' }, `${total} kết quả`),
    btn('Trước', { size: 'sm', disabled: page <= 1, onClick: () => goTo(page - 1) }),
    h('span', { class: 'small' }, `Trang ${page}/${pages}`),
    btn('Sau', { size: 'sm', disabled: page >= pages, onClick: () => goTo(page + 1) })
  );
}

function userCell(user, ...badges) {
  return h('td', {}, h('div', { class: 'bold small' }, user.fullName, ...badges), h('div', { class: 'tiny muted' }, user.email));
}

const smallBadge = (tone, text) => h('span', { class: `badge ${tone}`, style: { marginLeft: '6px' } }, text);

// ================================================================ Tab: Tổng quan

async function renderOverview(box, ctx) {
  box.replaceChildren(skeleton(6));
  let s;
  try {
    s = await ctx.refreshStats();
  } catch (e) {
    return box.replaceChildren(errorState(e, () => renderOverview(box, ctx)));
  }

  const u = s.users;
  const todo = [];
  if (s.pendingResets) {
    todo.push(
      h('div', { class: 'alert warning mb-8' }, icon('key'), h('div', { class: 'small grow' }, h('b', {}, `${s.pendingResets} người dùng`), ' đang chờ hỗ trợ quên mật khẩu.'), btn('Xử lý', { size: 'xs', variant: 'primary', onClick: () => ctx.openTab('resets') }))
    );
  }
  if (s.openReports) {
    todo.push(
      h('div', { class: 'alert warning mb-8' }, icon('flag'), h('div', { class: 'small grow' }, h('b', {}, `${s.openReports} báo cáo vi phạm`), ' trên UniShare chưa xử lý.'), btn('Kiểm duyệt', { size: 'xs', variant: 'primary', onClick: () => navigate('/share/moderation') }))
    );
  }
  if (!todo.length) todo.push(h('div', { class: 'alert success' }, icon('check-circle'), h('div', { class: 'small' }, 'Không có việc nào cần xử lý.')));

  const mailInfo = s.mail.configured
    ? h('div', { class: 'alert success' }, icon('send'), h('div', { class: 'small' }, h('b', {}, 'Đã bật gửi email. '), 'Người dùng quên mật khẩu sẽ tự nhận mã OTP qua email. Nếu gửi lỗi, yêu cầu được chuyển sang tab "Quên mật khẩu".'))
    : h('div', { class: 'alert info' }, icon('info'), h('div', { class: 'small' }, h('b', {}, 'Chưa bật gửi email. '), 'Yêu cầu quên mật khẩu sẽ chờ Admin tạo link và gửi cho người dùng. Muốn tự động gửi mã OTP qua email: điền SMTP_HOST, MAIL_FROM... trong file .env rồi khởi động lại server.'));

  box.replaceChildren(
    h(
      'div',
      { class: 'grid cols-4 mb-16' },
      statCard({ ic: 'users', value: u.total, label: `Người dùng (${u.active} hoạt động)`, color: '#2563eb', onClick: () => ctx.openTab('users') }),
      statCard({ ic: 'plus', value: u.newLast7Days, label: 'Đăng ký 7 ngày qua', color: '#10b981' }),
      statCard({ ic: 'clock', value: u.activeLast24h, label: 'Đăng nhập 24 giờ qua', color: '#0ea5e9' }),
      statCard({ ic: 'lock', value: u.locked, label: 'Tài khoản bị khóa', color: '#ef4444', onClick: () => ctx.openTab('users') })
    ),
    h(
      'div',
      { class: 'grid cols-4 mb-16' },
      statCard({ ic: 'folder', value: s.content.files, label: `File (${fileSize(s.content.storageUsed)})`, color: '#f59e0b' }),
      statCard({ ic: 'note', value: s.content.notes, label: 'Ghi chú', color: '#8b5cf6' }),
      statCard({ ic: 'task', value: s.content.tasks, label: 'Công việc', color: '#14b8a6' }),
      statCard({ ic: 'share', value: s.content.posts, label: 'Bài viết UniShare', color: '#ec4899' })
    ),
    h(
      'div',
      { class: 'grid cols-2' },
      card('Việc cần xử lý', 'inbox', todo),
      card(
        'Vai trò & gửi email',
        'shield',
        h(
          'div',
          {},
          h(
            'div',
            { class: 'row wrap mb-16' },
            h('span', { class: 'badge' }, `${u.byRole.STUDENT} Student`),
            h('span', { class: 'badge info' }, `${u.byRole.MODERATOR} Moderator`),
            h('span', { class: 'badge violet' }, `${u.byRole.ADMIN} Admin`)
          ),
          mailInfo
        )
      )
    )
  );
}

// ================================================================ Tab: Người dùng

function renderUsers(box, ctx) {
  const me = store.get().user;
  const filters = { q: '', role: '', status: '', page: 1 };
  const listBox = h('div', {}, skeleton(5));

  const search = h('input', { class: 'input sm', placeholder: 'Tìm email hoặc tên...', style: { width: '240px' } });
  search.addEventListener(
    'input',
    debounce(() => {
      filters.q = search.value.trim();
      filters.page = 1;
      load();
    }, 300)
  );
  const roleSelect = select([{ value: '', label: 'Mọi vai trò' }, ...ROLE_OPTIONS], '', {
    size: 'sm',
    onchange: (e) => {
      filters.role = e.target.value;
      filters.page = 1;
      load();
    },
  });
  const statusSelect = select(
    [
      { value: '', label: 'Mọi trạng thái' },
      { value: 'active', label: 'Đang hoạt động' },
      { value: 'locked', label: 'Đã khóa' },
    ],
    '',
    {
      size: 'sm',
      onchange: (e) => {
        filters.status = e.target.value;
        filters.page = 1;
        load();
      },
    }
  );

  box.replaceChildren(card('Người dùng', 'users', [h('div', { class: 'toolbar mb-16' }, h('div', { class: 'input-icon' }, icon('search'), search), roleSelect, statusSelect), listBox]));

  async function load() {
    try {
      const result = await api.get('/users', {
        q: filters.q || undefined,
        role: filters.role || undefined,
        status: filters.status || undefined,
        page: filters.page,
        pageSize: PAGE_SIZE,
      });
      if (!result.items.length) return listBox.replaceChildren(emptyState({ icon: 'users', title: 'Không có người dùng phù hợp', compact: true }));
      listBox.replaceChildren(
        h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            { class: 'table' },
            h('thead', {}, h('tr', {}, h('th', {}, 'Người dùng'), h('th', {}, 'Vai trò'), h('th', { class: 'hide-sm' }, 'Đăng nhập gần nhất'), h('th', {}, 'Trạng thái'), h('th', {}, ''))),
            h('tbody', {}, result.items.map(userRow))
          )
        ),
        pager(result, (page) => {
          filters.page = page;
          load();
        })
      );
    } catch (e) {
      listBox.replaceChildren(errorState(e, load));
    }
  }

  function userRow(u) {
    const isMe = u.id === me.id;
    const roleSelectCell = select(ROLE_OPTIONS, u.role, {
      size: 'sm',
      disabled: isMe,
      style: { width: '130px' },
      onchange: (e) => update(u, { role: e.target.value }),
    });

    const statusCell = isMe
      ? h('span', { class: 'badge success' }, 'Bạn')
      : h(
          'label',
          { class: 'switch' },
          h('input', {
            type: 'checkbox',
            checked: u.isActive,
            onchange: async (e) => {
              if (!e.target.checked) {
                const ok = await confirmDialog({ title: `Khóa tài khoản ${u.email}?`, message: 'Người dùng sẽ bị đăng xuất khỏi mọi thiết bị.', danger: true, confirmText: 'Khóa' });
                if (!ok) return (e.target.checked = true);
              }
              update(u, { isActive: e.target.checked });
            },
          }),
          h('span', { class: 'small' }, u.isActive ? 'Hoạt động' : 'Đã khóa')
        );

    const resetButton = btn('', {
      icon: 'key',
      size: 'sm',
      variant: u.pendingPasswordReset ? 'primary' : 'ghost',
      title: u.isActive ? 'Tạo link đặt lại mật khẩu' : 'Mở khóa tài khoản trước khi đặt lại mật khẩu',
      disabled: !u.isActive,
      onClick: () => issueResetLink(u, ctx).then(load),
    });

    return h(
      'tr',
      {},
      userCell(u, u.isDemo ? smallBadge('warning', 'Demo') : null, u.pendingPasswordReset ? smallBadge('danger', 'Quên mật khẩu') : null),
      h('td', {}, roleSelectCell),
      h('td', { class: 'small muted hide-sm' }, u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : '—'),
      h('td', {}, statusCell),
      h('td', { style: { textAlign: 'right' } }, resetButton)
    );
  }

  async function update(u, data) {
    try {
      await api.patch(`/users/${u.id}`, data);
      toast('Đã cập nhật người dùng');
    } catch (e) {
      showError(e);
    }
    load();
  }

  load();
}

// ================================================================ Tạo link đặt lại mật khẩu

/** Hỏi xác nhận, tạo link, rồi hiện link để Admin sao chép. Trả về Promise khi đóng hộp thoại. */
async function issueResetLink(user, ctx) {
  const mail = ctx.stats?.mail || { configured: false, resetTtlMinutes: 60 };
  const sendEmail = h('input', { type: 'checkbox', checked: mail.configured });

  const confirmed = await modal({
    title: 'Tạo link đặt lại mật khẩu',
    icon: 'key',
    body: [
      h('p', { class: 'small mb-8' }, 'Người dùng: ', h('b', {}, user.fullName), ` (${user.email})`),
      h(
        'ul',
        { class: 'small muted', style: { paddingLeft: '18px', lineHeight: '1.7' } },
        h('li', {}, `Link có hiệu lực ${mail.resetTtlMinutes} phút và chỉ dùng được 1 lần.`),
        h('li', {}, 'Link cũ chưa dùng (nếu có) sẽ bị hủy.'),
        h('li', {}, 'Hãy xác minh đúng chủ tài khoản trước khi gửi link (hỏi mã sinh viên, lớp...).')
      ),
      mail.configured ? h('label', { class: 'checkbox mt-8' }, sendEmail, h('span', { class: 'small' }, `Gửi link tới ${user.email}`)) : null,
    ],
    footer: (close) => [btn('Hủy', { onClick: () => close(false) }), btn('Tạo link', { variant: 'primary', icon: 'key', onClick: () => close(true) })],
  }).promise;
  if (confirmed !== true) return;

  let result;
  try {
    result = await api.post(`/admin/users/${user.id}/password-reset`, { sendEmail: mail.configured && sendEmail.checked });
  } catch (e) {
    return showError(e);
  }
  ctx.refreshStats().catch(() => {});

  const linkInput = h('input', { class: 'input mono', value: result.link, readOnly: true, onfocus: (e) => e.target.select() });
  const copy = () => navigator.clipboard.writeText(result.link).then(() => toast('Đã sao chép link', 'info'));

  let notice;
  if (result.emailed) notice = h('div', { class: 'alert success mb-16' }, icon('send'), h('div', { class: 'small' }, `Đã gửi link tới ${result.user.email}.`));
  else if (result.emailError) notice = h('div', { class: 'alert warning mb-16' }, icon('alert'), h('div', { class: 'small' }, result.emailError));
  else notice = h('div', { class: 'alert info mb-16' }, icon('info'), h('div', { class: 'small' }, 'Sao chép link và gửi cho người dùng qua kênh bạn tin cậy (Zalo, Messenger, gặp trực tiếp...).'));

  await modal({
    title: 'Link đặt lại mật khẩu',
    icon: 'link',
    body: [
      notice,
      h('div', { class: 'row' }, h('div', { class: 'grow' }, linkInput), btn('Sao chép', { icon: 'copy', onClick: copy })),
      h('p', { class: 'tiny muted mt-8' }, `Hết hạn lúc ${fmtDateTime(result.expiresAt)}. Link chỉ hiển thị MỘT lần – đóng hộp thoại này sẽ không xem lại được (có thể tạo link mới).`),
    ],
    footer: (close) => [btn('Xong', { variant: 'primary', onClick: () => close(true) })],
  }).promise;
}

// ================================================================ Tab: Quên mật khẩu

const RESET_STATUS = {
  PENDING: ['Chờ xử lý', 'warning'],
  ISSUED: ['Đã tạo link', 'info'],
  USED: ['Đã đặt lại', 'success'],
  CANCELLED: ['Đã hủy', ''],
};

function renderResets(box, ctx) {
  const filters = { status: ctx.stats?.pendingResets ? 'PENDING' : '', page: 1 };
  const listBox = h('div', {}, skeleton(4));
  const statusSelect = select(
    [{ value: '', label: 'Tất cả' }, ...Object.entries(RESET_STATUS).map(([value, [label]]) => ({ value, label }))],
    filters.status,
    {
      size: 'sm',
      onchange: (e) => {
        filters.status = e.target.value;
        filters.page = 1;
        load();
      },
    }
  );

  box.replaceChildren(
    card('Yêu cầu quên mật khẩu', 'key', [
      h('div', { class: 'alert info mb-16' }, icon('info'), h('div', { class: 'small' }, 'Người dùng gửi yêu cầu ở trang "Quên mật khẩu". Bấm ', h('b', {}, 'Tạo link'), ', xác minh đúng chủ tài khoản rồi gửi link cho họ. Muốn tạo link cho người chưa gửi yêu cầu: dùng nút chìa khóa ở tab Người dùng.')),
      listBox,
    ], h('div', { class: 'row' }, statusSelect))
  );

  async function load() {
    try {
      const result = await api.get('/admin/password-resets', { status: filters.status || undefined, page: filters.page, pageSize: PAGE_SIZE });
      if (!result.items.length) {
        const title = filters.status === 'PENDING' ? 'Không có yêu cầu nào đang chờ' : 'Chưa có yêu cầu nào';
        return listBox.replaceChildren(emptyState({ icon: 'check-circle', title, compact: true }));
      }
      listBox.replaceChildren(
        h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            { class: 'table' },
            h('thead', {}, h('tr', {}, h('th', {}, 'Người dùng'), h('th', {}, 'Trạng thái'), h('th', { class: 'hide-sm' }, 'Yêu cầu lúc'), h('th', { class: 'hide-sm' }, 'Xử lý'), h('th', {}, ''))),
            h('tbody', {}, result.items.map(resetRow))
          )
        ),
        pager(result, (page) => {
          filters.page = page;
          load();
        })
      );
    } catch (e) {
      listBox.replaceChildren(errorState(e, load));
    }
  }

  function resetRow(r) {
    let [label, tone] = r.expired ? ['Hết hạn', 'danger'] : RESET_STATUS[r.status];
    if (r.method === 'OTP' && r.status === 'ISSUED' && !r.expired) label = 'Đã gửi mã OTP';
    const isOpen = r.status === 'PENDING' || r.status === 'ISSUED';

    let handled = '—';
    if (r.issuedAt) {
      const who = r.issuedBy ? r.issuedBy.fullName : 'Email tự động';
      handled = h('div', {}, h('div', { class: 'small' }, who, r.emailed ? ' · đã gửi email' : ''), h('div', { class: 'tiny muted' }, fmtDateTime(r.issuedAt)));
    }

    const actions = [];
    if (isOpen && r.user.isActive) {
      actions.push(btn(r.status === 'PENDING' ? 'Tạo link' : 'Tạo link mới', { icon: 'key', size: 'xs', variant: r.status === 'PENDING' ? 'primary' : '', onClick: () => issueResetLink(r.user, ctx).then(load) }));
    }
    if (isOpen && !r.expired) {
      actions.push(btn('', { icon: 'x', size: 'xs', variant: 'ghost', title: 'Hủy yêu cầu / vô hiệu hóa link', onClick: () => cancel(r) }));
    }

    return h(
      'tr',
      {},
      userCell(r.user, r.user.isActive ? null : smallBadge('danger', 'Đã khóa')),
      h('td', {}, h('span', { class: `badge ${tone}` }, label)),
      h('td', { class: 'small muted hide-sm', title: fmtDateTime(r.createdAt) }, relativeTime(r.createdAt)),
      h('td', { class: 'hide-sm' }, handled),
      h('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' } }, actions)
    );
  }

  async function cancel(r) {
    const ok = await confirmDialog({
      title: 'Hủy yêu cầu này?',
      message: r.status === 'ISSUED' ? 'Link đã gửi cho người dùng sẽ không dùng được nữa.' : 'Người dùng sẽ cần gửi lại yêu cầu nếu vẫn quên mật khẩu.',
      danger: true,
      confirmText: 'Hủy yêu cầu',
      cancelText: 'Đóng',
    });
    if (!ok) return;
    try {
      await api.del(`/admin/password-resets/${r.id}`);
      toast('Đã hủy yêu cầu');
      ctx.refreshStats().catch(() => {});
    } catch (e) {
      showError(e);
    }
    load();
  }

  load();
}

// ================================================================ Tab: Hệ thống

function renderSystem(box) {
  const aiBox = h('div', {}, skeleton(2));
  const periodsBox = h('div', {}, skeleton(5));
  box.replaceChildren(card('Kết nối AI (UniAI)', 'sparkles', aiBox), card('Cấu hình tiết học (Class Periods)', 'clock', periodsBox));
  loadAi(aiBox);
  loadPeriods(periodsBox);
}

async function loadAi(aiBox) {
  try {
    const s = await api.get('/system/ai-status');
    const out = h('div', { class: 'mt-16' });
    const testBtn = btn('Kiểm tra kết nối AI', {
      icon: 'zap',
      variant: 'primary',
      size: 'sm',
      disabled: !s.configured,
      onClick: async (e) =>
        withLoading(e.currentTarget, async () => {
          try {
            const r = await api.post('/system/ai-test');
            out.replaceChildren(
              h('div', { class: `alert ${r.ok ? 'success' : 'danger'} mb-8` }, icon(r.ok ? 'check-circle' : 'alert'), h('div', { class: 'small bold' }, r.ok ? 'AI hoạt động bình thường' : 'Kết nối AI còn lỗi – xem chi tiết bên dưới')),
              ...r.steps.map(aiStepCard)
            );
          } catch (err) {
            showError(err);
          }
        }),
    });
    aiBox.replaceChildren(
      s.configured
        ? h('div', { class: 'small' }, h('div', {}, h('b', {}, 'Provider: '), s.provider), h('div', {}, h('b', {}, 'Model chat: '), s.chatModel), h('div', {}, h('b', {}, 'Embedding: '), s.embeddings ? 'bật' : 'tắt'), h('div', {}, h('b', {}, 'Hạn mức: '), `${s.dailyLimit} lượt/người/ngày`))
        : h('div', { class: 'alert warning' }, icon('alert'), h('div', { class: 'small' }, h('b', {}, 'AI chưa được cấu hình: '), s.problem || 'thiếu cấu hình', '. Điền AI_PROVIDER và API key trong file .env rồi khởi động lại server.')),
      h('div', { class: 'row mt-16' }, testBtn, h('span', { class: 'tiny muted' }, 'Gửi 1 câu hỏi ngắn + 1 embedding thử tới provider (tính vào chi phí rất nhỏ).')),
      out
    );
  } catch (e) {
    aiBox.replaceChildren(errorState(e, () => loadAi(aiBox)));
  }
}

function aiStepCard(st) {
  let detail;
  if (!st.ok) {
    detail = h('div', { class: 'small mt-8' }, st.message, st.providerMessage ? h('div', { class: 'tiny muted mt-8' }, `Provider (HTTP ${st.providerStatus ?? '-'}): ${st.providerMessage}`) : null);
  } else if (st.detail?.sample) {
    const warning = st.detail.chatModelListed ? '' : ' – model chat hiện tại KHÔNG có trong danh sách';
    detail = h('div', { class: 'tiny muted mt-8', style: { wordBreak: 'break-word' } }, `${st.detail.count} model khả dụng${warning}: ${st.detail.sample.slice(0, 40).join(', ')}`);
  } else {
    detail = h('div', { class: 'tiny muted mt-8', style: { wordBreak: 'break-word' } }, JSON.stringify(st.detail));
  }
  return h(
    'div',
    { class: 'card card-pad mb-8' },
    h('div', { class: 'row' }, h('span', { class: `badge ${st.ok ? 'success' : 'danger'}` }, st.ok ? 'OK' : 'Lỗi'), h('span', { class: 'small bold grow' }, st.name), h('span', { class: 'tiny muted' }, `${st.ms} ms`)),
    detail
  );
}

async function loadPeriods(periodsBox) {
  try {
    const periods = await api.get('/system/class-periods');
    const rows = periods.map((p) => ({ ...p }));
    const tbody = h('tbody');

    const shiftOptions = [
      { value: 'MORNING', label: 'Sáng' },
      { value: 'AFTERNOON', label: 'Chiều' },
      { value: 'EVENING', label: 'Tối' },
    ];
    const render = () =>
      tbody.replaceChildren(
        ...rows.map((p, i) => {
          const isLast = i === rows.length - 1 && rows.length > 1;
          return h(
            'tr',
            {},
            h('td', { class: 'bold' }, `Tiết ${p.periodNumber}`),
            h('td', {}, select(shiftOptions, p.shift, { size: 'sm', onchange: (e) => (p.shift = e.target.value) })),
            h('td', {}, h('input', { class: 'input sm', type: 'time', value: p.startTime || '', onchange: (e) => (p.startTime = e.target.value || null) })),
            h('td', {}, h('input', { class: 'input sm', type: 'time', value: p.endTime || '', onchange: (e) => (p.endTime = e.target.value || null) })),
            h('td', {}, isLast ? btn('', { icon: 'x', size: 'xs', variant: 'ghost', title: 'Bỏ tiết cuối', onClick: () => (rows.pop(), render()) }) : null)
          );
        })
      );
    render();

    const addPeriod = () => {
      const last = rows.at(-1);
      rows.push({ periodNumber: (last?.periodNumber || 0) + 1, shift: last?.shift || 'EVENING', startTime: null, endTime: null });
      render();
    };
    const save = (e) =>
      withLoading(e.currentTarget, async () => {
        try {
          const payload = rows.map(({ periodNumber, shift, startTime, endTime }) => ({ periodNumber, shift, startTime: startTime || null, endTime: endTime || null }));
          await api.put('/system/class-periods', { periods: payload });
          toast('Đã lưu cấu hình tiết học');
          loadPeriods(periodsBox);
        } catch (err) {
          showError(err);
        }
      });

    periodsBox.replaceChildren(
      h('div', { class: 'alert info mb-16' }, icon('info'), h('div', { class: 'small' }, 'Chỉ nhập giờ khi đã có bảng giờ chính thức của trường. Để trống => lịch học chỉ hiển thị theo số tiết (UniVerse không tự suy đoán giờ học).')),
      h('div', { class: 'table-wrap' }, h('table', { class: 'table' }, h('thead', {}, h('tr', {}, h('th', {}, 'Tiết'), h('th', {}, 'Buổi'), h('th', {}, 'Bắt đầu'), h('th', {}, 'Kết thúc'), h('th', {}, ''))), tbody)),
      h('div', { class: 'row mt-16' }, btn('Thêm tiết', { icon: 'plus', size: 'sm', disabled: rows.length >= 20, onClick: addPeriod }), h('div', { class: 'spacer' }), btn('Lưu cấu hình', { icon: 'check', variant: 'primary', onClick: save }))
    );
  } catch (e) {
    periodsBox.replaceChildren(errorState(e, () => loadPeriods(periodsBox)));
  }
}
