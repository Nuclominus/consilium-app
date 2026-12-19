// Consilium site: theme toggle, release download links, entrance animation.
// Public repo with the website and release downloads (the source repo is private).
const REPO = 'Nuclominus/consilium-app';

// Theme: same localStorage key as the app, so the choice feels shared.
const root = document.documentElement;
document.getElementById('theme').addEventListener('click', () => {
  const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
  root.dataset.theme = next;
  try { localStorage.setItem('consilium-theme', next); } catch { /* private mode */ }
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
  let saved = null;
  try { saved = localStorage.getItem('consilium-theme'); } catch { /* ignore */ }
  if (!saved) root.dataset.theme = e.matches ? 'dark' : 'light';
});

// Latest release. Until the app is signed by Apple there is no public release:
// the page then keeps its "coming soon" state from the HTML. Once a release with a
// .dmg exists, the buttons turn into direct downloads with version and size.
const mb = (bytes) => `${Math.round(bytes / 1048576)} МБ`;
const date = (iso) => new Date(iso).toLocaleDateString('uk-UA', { day: 'numeric', month: 'long', year: 'numeric' });

fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } })
  .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
  .then((rel) => {
    const dmg = rel.assets.find((a) => a.name.endsWith('.dmg'));
    if (!dmg) return;
    const version = rel.tag_name.replace(/^v/, '');
    document.querySelectorAll('[data-dl="dmg"]').forEach((a) => {
      a.href = dmg.browser_download_url;
      a.title = `${dmg.name} · ${mb(dmg.size)}`;
      a.textContent = a.hasAttribute('data-soon') ? 'Завантажити .dmg' : a.classList.contains('small') ? 'Завантажити' : 'Завантажити для macOS';
    });
    document.querySelectorAll('[data-release-version]').forEach((el) => {
      el.textContent = `Версія ${version} · ${date(rel.published_at)} · ${mb(dmg.size)} · Apple Silicon`;
    });
    document.querySelectorAll('[data-release-meta]').forEach((el) => {
      el.textContent = `${version} · Apple Silicon · ваші підписки або API-ключі`;
    });
  })
  .catch(() => { /* no release yet: keep the coming-soon state */ });

// Gentle entrance for sections below the fold.
if ('IntersectionObserver' in window) {
  const els = document.querySelectorAll('.row-media, .row-text, .band');
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
  }, { rootMargin: '0px 0px -8% 0px' });
  els.forEach((el) => { el.classList.add('reveal'); io.observe(el); });
}
