/**
 * Quên mật khẩu (/forgot-password): 2 bước – gửi mã OTP qua email, rồi nhập mã + mật khẩu mới.
 * Đặt mật khẩu mới bằng link Admin tạo (/reset-password#token=...): mã nằm sau dấu # nên trình duyệt
 * không gửi nó lên server khi tải trang.
 */
import { h, icon, btn } from '../core/dom.js';
import { api } from '../core/api.js';
import { store } from '../core/store.js';
import { field, applyFieldErrors, withLoading, skeleton } from '../core/ui.js';
import { fmtDateTime } from '../core/format.js';
import { authLayout } from './auth.js';

export function mount(container, { meta }) {
  if (meta.mode === 'reset') return mountReset(container);
  return mountForgot(container);
}

const backToLogin = () => h('p', { class: 'center muted mt-16' }, 'Đã nhớ mật khẩu? ', h('a', { href: '/login' }, 'Đăng nhập'));

function submitButton(label) {
  const button = btn(label, { variant: 'primary', size: 'lg', type: 'submit' });
  button.classList.add('w-full');
  return button;
}

// ---------------------------------------------------------------- Quên mật khẩu (mã OTP qua email)
// Bước 1: nhập email => server gửi mã OTP (nếu email có tài khoản). Bước 2: nhập mã + mật khẩu mới.
// Email và mã chỉ nằm trong bộ nhớ trang / body request – KHÔNG đưa lên URL.
const pad2 = (n) => String(n).padStart(2, '0');
const mmss = (sec) => `${Math.floor(sec / 60)}:${pad2(sec % 60)}`;

function mountForgot(container) {
  const box = h('div');
  let timer = null;
  const stopTimer = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };

  container.append(
    authLayout({
      title: 'Quên mật khẩu',
      subtitle: 'Nhập email tài khoản UniVerse, chúng tôi sẽ gửi mã OTP để bạn đặt mật khẩu mới.',
      content: box,
      footer: backToLogin(),
    })
  );
  showEmailStep();
  return stopTimer; // router gọi khi rời trang => dừng đồng hồ đếm ngược

  // ---- Bước 1: nhập email
  function showEmailStep({ email: initialEmail = '', notice = '' } = {}) {
    stopTimer();
    const err = h('div', { class: 'alert danger', hidden: true });
    const email = h('input', { class: 'input', name: 'email', type: 'email', autocomplete: 'email', required: true, placeholder: 'ban@truong.edu.vn', value: initialEmail, autofocus: true });
    const submit = submitButton('Gửi mã OTP');

    const form = h(
      'form',
      {
        novalidate: true,
        onsubmit: async (e) => {
          e.preventDefault();
          err.hidden = true;
          const value = email.value.trim();
          await withLoading(submit, async () => {
            try {
              const res = await api.send('POST', '/auth/forgot-password', { email: value });
              showOtpStep(value, res.data, res.message);
            } catch (ex) {
              // Vừa gửi mã cho chính email này => sang bước 2 luôn, đếm ngược phần thời gian còn lại
              if (ex.code === 'OTP_RESEND_WAIT' && ex.data) return showOtpStep(value, ex.data, 'Mã OTP vừa được gửi cho email này. Hãy kiểm tra hộp thư, hoặc chờ để gửi lại.');
              if (!applyFieldErrors(form, ex)) {
                err.textContent = ex.message;
                err.hidden = false;
              }
            }
          });
        },
      },
      notice ? h('div', { class: 'alert warning mb-16' }, icon('alert'), h('div', { class: 'small' }, notice)) : null,
      err,
      field('Email đã đăng ký', email),
      submit
    );
    box.replaceChildren(form);
  }

  // ---- Bước 2: nhập mã OTP + mật khẩu mới
  function showOtpStep(emailValue, timing, message) {
    stopTimer();
    let expiresAt = Date.now() + (timing?.expiresInSec ?? 300) * 1000;
    let resendAt = Date.now() + (timing?.resendAfterSec ?? 60) * 1000;

    const info = h('div', { class: 'small' }, message);
    const err = h('div', { class: 'alert danger', role: 'alert', hidden: true });
    const otp = h('input', {
      class: 'input otp-input',
      name: 'otp',
      type: 'text',
      inputmode: 'numeric',
      autocomplete: 'one-time-code',
      pattern: '[0-9]*',
      maxlength: 6,
      required: true,
      placeholder: '••••••',
      'aria-label': 'Mã OTP 6 chữ số',
      autofocus: true,
      // Chỉ giữ chữ số (người dùng có thể dán "123 456")
      oninput: () => (otp.value = otp.value.replace(/\D/g, '').slice(0, 6)),
    });
    const newPassword = h('input', { class: 'input', name: 'newPassword', type: 'password', autocomplete: 'new-password', required: true, placeholder: 'Tối thiểu 8 ký tự, có chữ và số' });
    const confirm = h('input', { class: 'input', name: 'confirm', type: 'password', autocomplete: 'new-password', required: true, placeholder: 'Nhập lại mật khẩu mới' });
    const toggle = h('button', { type: 'button', class: 'btn ghost sm', title: 'Hiện/ẩn mật khẩu', 'aria-label': 'Hiện/ẩn mật khẩu', style: { position: 'absolute', right: '4px', top: '4px' }, onclick: () => (newPassword.type = confirm.type = newPassword.type === 'password' ? 'text' : 'password') }, icon('eye'));
    const submit = submitButton('Đặt mật khẩu mới');
    const expiryText = h('span', { class: 'tiny muted' });
    const resend = btn('Gửi lại mã', { variant: 'ghost', size: 'sm', icon: 'send', onClick: resendCode });
    const changeEmail = h('a', { href: '#', class: 'small', onclick: (e) => (e.preventDefault(), showEmailStep({ email: emailValue })) }, 'Đổi email');

    const showError = (text) => {
      err.textContent = text;
      err.hidden = false;
    };

    function tick() {
      const now = Date.now();
      const left = Math.max(0, Math.ceil((expiresAt - now) / 1000));
      expiryText.textContent = left ? `Mã hết hạn sau ${mmss(left)}` : 'Mã đã hết hạn – hãy gửi lại mã.';
      expiryText.classList.toggle('danger-text', !left);
      const wait = Math.max(0, Math.ceil((resendAt - now) / 1000));
      resend.disabled = wait > 0;
      resend.lastChild.textContent = wait ? `Gửi lại mã (${wait}s)` : 'Gửi lại mã';
    }

    function startTimer() {
      stopTimer();
      tick();
      timer = setInterval(tick, 1000);
    }

    async function resendCode() {
      err.hidden = true;
      await withLoading(resend, async () => {
        try {
          const res = await api.send('POST', '/auth/forgot-password', { email: emailValue });
          expiresAt = Date.now() + res.data.expiresInSec * 1000;
          resendAt = Date.now() + res.data.resendAfterSec * 1000;
          info.textContent = `${res.message} Mã cũ (nếu có) không còn dùng được.`;
          otp.value = '';
          submit.disabled = false;
          otp.focus();
        } catch (ex) {
          if (ex.code === 'OTP_RESEND_WAIT' && ex.data) resendAt = Date.now() + ex.data.resendAfterSec * 1000;
          showError(ex.message);
        }
      });
      tick(); // withLoading bật lại nút => cập nhật lại trạng thái chờ ngay
    }

    const form = h(
      'form',
      {
        novalidate: true,
        onsubmit: async (e) => {
          e.preventDefault();
          err.hidden = true;
          applyFieldErrors(form, null);
          if (!/^\d{6}$/.test(otp.value)) {
            otp.focus();
            return showError('Mã OTP gồm đúng 6 chữ số.');
          }
          if (newPassword.value !== confirm.value) return showError('Hai mật khẩu không khớp.');
          await withLoading(submit, async () => {
            try {
              await api.post('/auth/forgot-password/reset', { otp: otp.value, newPassword: newPassword.value });
              stopTimer();
              store.set({ user: null }); // mọi phiên đăng nhập đã bị đăng xuất
              box.replaceChildren(
                h('div', { class: 'alert success mb-16' }, icon('check-circle'), h('div', { class: 'small' }, 'Đã đặt mật khẩu mới. Tài khoản đã được đăng xuất khỏi mọi thiết bị.')),
                h('a', { href: '/login', class: 'btn primary lg w-full' }, 'Đăng nhập ngay')
              );
            } catch (ex) {
              if (ex.code === 'OTP_SESSION_MISSING') return showEmailStep({ email: emailValue, notice: ex.message });
              if (ex.code === 'OTP_INVALID') {
                otp.select();
                return showError(ex.message);
              }
              if (ex.code === 'OTP_EXPIRED' || ex.code === 'OTP_LOCKED') {
                otp.value = '';
                resend.focus();
                return showError(ex.message);
              }
              if (!applyFieldErrors(form, ex)) showError(ex.message);
            }
          });
        },
      },
      h('div', { class: 'alert info mb-16' }, icon('send'), h('div', {}, info, h('div', { class: 'tiny muted', style: { marginTop: '4px' } }, 'Email: ', h('b', {}, emailValue), ' · Không thấy thư? Kiểm tra mục Spam / Quảng cáo.'))),
      err,
      field('Mã OTP', otp),
      h('div', { class: 'otp-meta mb-16' }, expiryText, resend),
      field('Mật khẩu mới', h('div', { style: { position: 'relative' } }, newPassword, toggle)),
      field('Nhập lại mật khẩu mới', confirm),
      submit,
      h('p', { class: 'center small mt-16' }, 'Nhập sai email? ', changeEmail)
    );
    box.replaceChildren(form);
    startTimer();
  }
}

// ---------------------------------------------------------------- Đặt mật khẩu mới
function mountReset(container) {
  const token = new URLSearchParams(location.hash.slice(1)).get('token') || '';
  // Xóa mã khỏi thanh địa chỉ để không bị lưu vào lịch sử trình duyệt
  if (location.hash) history.replaceState({}, '', location.pathname);

  const box = h('div', {}, skeleton(3));
  container.append(
    authLayout({
      title: 'Đặt mật khẩu mới',
      subtitle: 'Mật khẩu mới tối thiểu 8 ký tự, có chữ và số.',
      content: box,
      footer: backToLogin(),
    })
  );

  const invalid = (message) =>
    box.replaceChildren(
      h('div', { class: 'alert danger mb-16' }, icon('alert'), h('div', { class: 'small' }, message)),
      h('a', { href: '/forgot-password', class: 'btn primary w-full' }, 'Yêu cầu link mới')
    );

  if (!token) return invalid('Link đặt lại mật khẩu không đầy đủ. Hãy mở lại đúng link bạn nhận được.');

  api
    .post('/auth/reset-password/check', { token })
    .then((info) => showForm(info))
    .catch((ex) => invalid(ex.message));

  function showForm(info) {
    const err = h('div', { class: 'alert danger', hidden: true });
    const newPassword = h('input', { class: 'input', name: 'newPassword', type: 'password', autocomplete: 'new-password', required: true, placeholder: 'Tối thiểu 8 ký tự, có chữ và số', autofocus: true });
    const confirm = h('input', { class: 'input', name: 'confirm', type: 'password', autocomplete: 'new-password', required: true, placeholder: 'Nhập lại mật khẩu mới' });
    const toggle = h('button', { type: 'button', class: 'btn ghost sm', style: { position: 'absolute', right: '4px', top: '4px' }, onclick: () => (newPassword.type = confirm.type = newPassword.type === 'password' ? 'text' : 'password') }, icon('eye'));
    const submit = submitButton('Lưu mật khẩu mới');

    const form = h(
      'form',
      {
        novalidate: true,
        onsubmit: async (e) => {
          e.preventDefault();
          err.hidden = true;
          if (newPassword.value !== confirm.value) {
            err.textContent = 'Hai mật khẩu không khớp';
            err.hidden = false;
            return;
          }
          await withLoading(submit, async () => {
            try {
              await api.post('/auth/reset-password', { token, newPassword: newPassword.value });
              store.set({ user: null }); // mọi phiên đăng nhập đã bị đăng xuất
              box.replaceChildren(
                h('div', { class: 'alert success mb-16' }, icon('check-circle'), h('div', { class: 'small' }, 'Đã đặt mật khẩu mới. Tài khoản đã được đăng xuất khỏi mọi thiết bị.')),
                h('a', { href: `/login`, class: 'btn primary lg w-full' }, 'Đăng nhập ngay')
              );
            } catch (ex) {
              if (ex.code === 'RESET_LINK_INVALID') return invalid(ex.message);
              if (!applyFieldErrors(form, ex)) {
                err.textContent = ex.message;
                err.hidden = false;
              }
            }
          });
        },
      },
      h('div', { class: 'alert info mb-16' }, icon('user'), h('div', { class: 'small' }, 'Tài khoản: ', h('b', {}, info.email), h('div', { class: 'tiny muted' }, `Link hết hạn lúc ${fmtDateTime(info.expiresAt)}`))),
      err,
      field('Mật khẩu mới', h('div', { style: { position: 'relative' } }, newPassword, toggle)),
      field('Nhập lại mật khẩu mới', confirm),
      submit
    );
    box.replaceChildren(form);
  }
}
