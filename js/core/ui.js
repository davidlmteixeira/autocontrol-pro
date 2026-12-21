import { escHtml } from './format.js';

export function showToast(message, type = 'success') {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const colors = {
    success: 'bg-emerald-600 text-white',
    error: 'bg-rose-600 text-white',
    warning: 'bg-amber-500 text-white',
    info: 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
  };
  const el = document.createElement('div');
  el.className = `pointer-events-auto px-4 py-3 rounded-xl shadow-lg text-xs sm:text-sm font-semibold transition-all duration-200 ${colors[type] || colors.info}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(-6px)';
    setTimeout(() => el.remove(), 220);
  }, 3000);
}

export function openModal(title, bodyHtml) {
  const titleEl = document.getElementById('modalTitle');
  const bodyEl = document.getElementById('modalBody');
  const backdrop = document.getElementById('modalBackdrop');
  if (!titleEl || !bodyEl || !backdrop) return;
  titleEl.textContent = title;
  bodyEl.innerHTML = bodyHtml;
  backdrop.classList.remove('hidden');
  if (window.lucide) window.lucide.createIcons();
}

export function closeModal() {
  const backdrop = document.getElementById('modalBackdrop');
  const bodyEl = document.getElementById('modalBody');
  if (backdrop) backdrop.classList.add('hidden');
  if (bodyEl) bodyEl.innerHTML = '';
}

export function openConfirmModal(title, message, confirmText, onConfirm) {
  openModal(title, `
    <p class="text-sm text-slate-600 dark:text-slate-300 leading-relaxed mb-5">${escHtml(message)}</p>
    <div class="flex gap-2 justify-end">
      <button type="button" data-action="close-modal" class="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs sm:text-sm font-semibold">Cancelar</button>
      <button type="button" id="confirmModalActionBtn" class="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs sm:text-sm font-semibold">${escHtml(confirmText)}</button>
    </div>
  `);
  const btn = document.getElementById('confirmModalActionBtn');
  if (btn) {
    btn.addEventListener('click', async () => {
      await onConfirm();
      closeModal();
    });
  }
}

export function applyTheme(theme) {
  if (theme === 'dark') document.documentElement.classList.add('dark');
  else document.documentElement.classList.remove('dark');
}
