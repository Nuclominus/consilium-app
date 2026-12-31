// Consilium site: theme toggle, release download links, entrance animation.
// Public repo with the website and release downloads (the source repo is private).
const REPO = 'Nuclominus/consilium-app';

// Theme: same localStorage key as the app, so the choice feels shared.
// syncImages is a hoisted function declared below; it reads `lang`, set before any click.
const root = document.documentElement;
document.getElementById('theme').addEventListener('click', () => {
  const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
  root.dataset.theme = next;
  try { localStorage.setItem('consilium-theme', next); } catch { /* private mode */ }
  syncImages();
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
  let saved = null;
  try { saved = localStorage.getItem('consilium-theme'); } catch { /* ignore */ }
  if (!saved) root.dataset.theme = e.matches ? 'dark' : 'light';
  syncImages();
});

// Screenshots: one folder per language, a "-dark" twin of each file for the dark theme.
function syncImages() {
  const dark = root.dataset.theme === 'dark' ? '-dark' : '';
  document.querySelectorAll('img[src*="img/uk/"], img[src*="img/en/"]').forEach((img) => {
    const src = img.getAttribute('src').replace(/img\/(uk|en)\/([a-z-]+?)(-dark)?\.webp$/, (_, _l, name) => `img/${lang}/${name}${dark}.webp`);
    if (src !== img.getAttribute('src')) img.setAttribute('src', src);
  });
}

// Language. Ukrainian texts live in index.html and features.html; English ones are here, by data-i18n key.
// Images have one folder per language (img/uk, img/en) with the same file names.
const EN = {
  'title-home': 'Consilium: a round table for Claude, Gemini and GPT',
  'title-features': 'What Consilium can do',
  'brand-to-home': 'Consilium, home page',
  'nav-features': 'Features',
  'all-features': 'All features',
  'news-title': 'New in\u00a00.9.2',
  'n92-numbers-t': 'See which numbers of a report do not add up or have no\u00a0source',
  'n92-lineup-t': 'Change the participants and go on from the round you\u00a0choose',
  'n92-voice-k': 'Live dictation',
  'n92-voice-t': 'The text appears in the box while you\u00a0speak',
  'n92-more': 'Also: the 35\u00a0MB TinyASR model has replaced Whisper, and your AI agents can choose the participants of a consilium but cannot open your own chats. If you dictated with Whisper, download a new model in\u00a0Settings.',
  'nu-kicker': 'Number check',
  'nu-title': 'Check the numbers of a\u00a0report',
  'nu-text': 'Consilium redoes the moderator\u2019s calculations and shows where each key number comes from. If one does not add up, you can correct it right in the\u00a0report.',
  'alt-numbers': 'The Numbers tab beside a report: one number does not match its calculation, one has no source',
  'bl-kicker': 'Branch line-up',
  'bl-title': 'Go on with other participants',
  'bl-text': 'In a \u201cWhat if\u201d branch you can replace, add or remove participants, or take them from a panel. Those who stay keep their answers, and a new one answers on their own\u00a0first.',
  'alt-lineup': 'The \u201cLine-up of the branch\u201d menu: two participants keep their answers, and the new skeptic answers from scratch',
  'vo-kicker': 'Dictation',
  'vo-title': 'Say the question out\u00a0loud',
  'vo-text': 'Hold the right ⌥ key and speak, or click the microphone: the text appears right away. Speech is recognized by a model on your Mac, which you download once in Settings. The recording is not sent\u00a0anywhere.',
  'alt-voice': 'Dictating a question: pale tentative text in the box, and under it the word Listening, the sound level and the time',
  'g-ask': 'Ask the question',
  'g-discuss': 'Discuss it',
  'g-report': 'Read the report',
  'g-later': 'Come back later',
  'pn-kicker': 'Your own panels',
  'pn-title': 'Put the team together once',
  'pn-text': 'Save a line-up as a panel and choose it for new questions and series. You can change and copy panels or add one from a YAML file.',
  'alt-panels': 'The panels page: your own \u201cPayments board\u201d panel, its participants and models',
  'mc-kicker': 'Model replacement',
  'mc-title': 'A model is unavailable, the consilium goes\u00a0on',
  'mc-text': 'If a participant\u2019s or the moderator\u2019s model is unavailable, for example because the credits ran out, the chat gives the reason and lets you choose another one. The discussion goes on from the same point.',
  'alt-model-choice': 'The engineer\u2019s model is unavailable: the chat gives the reason and offers another one',
  'dc-kicker': 'Decision journal',
  'dc-title': 'Check whether the decision came\u00a0true',
  'dc-text': 'Write down what you decided after a consilium and what you expect. On the day of the check Consilium reminds you, and you mark how it turned out.',
  'alt-decisions': 'The decision journal: a decision that is due for a check and the list of all decisions',
  'se-kicker': 'Search in reports',
  'se-title': 'Find what you have already discussed',
  'se-text': 'Search finds a word or phrase in the reports of all sessions: in questions, conclusions, positions, disputes and sources. The report opens right at that place.',
  'alt-search': 'A search for \u201clatency\u201d: the sessions found and a report preview with the matches marked',
  'brand': 'Consilium',
  'brand-home': 'Consilium, back to top',
  'lang-switch': 'Українська версія',
  'theme': 'Switch theme',
  'lb-label': 'Enlarged screenshot',
  'lb-close': 'Close',
  'top-dl': 'Download',
  'hero-title': 'Let AI agents argue it out for\u00a0you',
  'hero-lead': 'Claude, Gemini and GPT research your question in different roles and critique each other. You get the summary.',
  'hero-dl': 'Download for macOS',
  'hero-meta': 'Apple Silicon · your subscriptions or API keys',
  'alt-home': 'Consilium home screen with a question in the input',
  'spaces-kicker': 'Spaces and @',
  'spaces-title': 'Mention a project right in\u00a0the question',
  'spaces-text': 'Every project folder becomes a space. Type @ and pick a space: it turns into a chip in the text, and the agents get its files as context.',
  'alt-mention': 'Mentioning the payments-service space with @ in the question',
  'lib-kicker': 'Librarian',
  'lib-title': 'Context gathered before\u00a0the start',
  'lib-text': 'The librarian looks through the space and picks only the files that matter, within a limit. Every participant gets the same pack, and you see the list and approve it.',
  'alt-librarian': 'The librarian gathered context; the file list waits for approval',
  'sc-kicker': 'Scenarios and line-up',
  'sc-title': 'Choose who argues and how',
  'sc-text': 'A ready panel or your own line-up: a role and a model for each participant. Next to it: the scenario, the depth, critique rounds and who researches the question in advance.',
  'alt-panel': 'Participants and models menu',
  'alt-scenario': 'Scenario menu with depth, Deep Research and critique rounds',
  'new': 'New',
  'dr-kicker': 'Deep Research',
  'dr-title': 'Research first, then argue',
  'dr-text': 'Before the first round the chosen participants search and read sources on their own. Each writes a dossier with links, so the discussion rests on facts, not on the model\u2019s memory.',
  'alt-research': 'Three participants run Deep Research in parallel',
  'db-kicker': 'Debate',
  'db-title': 'See who searches and writes what',
  'db-text': 'Rounds run live. Between them you can add a clarification, and everyone takes it into account.',
  'alt-debate': 'Participants take positions live in the first round',
  'rp-kicker': 'Report',
  'rp-title': 'The answer first, details after',
  'rp-text': 'The moderator checks the arguments and writes a short answer. Next to it you see how confident each participant is and who changed their mind. One button checks whether the source links open.',
  'alt-answer': 'The consilium\u2019s short answer and the participants\u2019 positions',
  'alt-confidence': 'How the participants\u2019 confidence changed',
  'ask-kicker': 'Ask a participant',
  'ask-title': 'The report is ready, the conversation goes on',
  'ask-text': 'Put a follow-up question to any participant or the moderator. The same agent answers in the same role and remembers the whole discussion. The report itself stays the same.',
  'alt-ask': 'A follow-up question to the economist after the report, with the answer',
  'br-kicker': 'What if',
  'br-title': 'Change a condition, don\u2019t start\u00a0over',
  'br-text': 'Go back to any round, add a new condition, and the participants carry on from there. The original stays as it was, and the new report opens with what differs from it.',
  'alt-branch': 'A branch report with the new condition and a table of differences from the main branch',
  'rep-kicker': 'Recurring consilium',
  'rep-title': 'One question every week, and you see what\u00a0changed',
  'rep-text': 'Set a question to repeat daily, weekly or monthly. The same participants answer it again, and the series page shows what is new, what is gone and how confidence moved since the previous report.',
  'alt-series': 'A series page: weekly runs, the short answer and the list of changes since the previous report',
  'ch-kicker': 'Charts and tables',
  'ch-title': 'The numbers at a glance',
  'ch-text': 'Reports and dossiers draw charts and tables from the data the participants found. Each dossier opens in its own window with contents, sources and research steps.',
  'alt-dossier': 'A participant\u2019s dossier with a chart, sources and research steps',
  'mcp-kicker': 'Calls from other agents',
  'mcp-title': 'Your agent can call a consilium',
  'mcp-text': 'Claude Code, Codex or Antigravity CLI connect over MCP: they start a consilium with the scenario and line-up they need, send clarifications, get the report back and can question the participants afterwards. You turn the permission on, and the session shows up in the app.',
  'alt-mcp': 'Settings for calls from other agents with the Claude Code command',
  'ex-kicker': 'Export',
  'ex-title': 'Take the report with\u00a0you',
  'ex-text': 'Save the report as Markdown or PDF with its charts, or take the whole session as a .zip: the report, the dossiers and the discussion.',
  'alt-export': 'Report export menu: Markdown, PDF and .zip',
  'band-title': 'Try it on your own question',
  'band-text': 'The latest version for Macs with Apple Silicon. After that, Consilium keeps itself up to date.',
  'band-btn': 'Download .dmg',
  'footer': 'Runs locally on your Mac. Claude, Gemini and GPT are trademarks of their respective owners.',
};
const UK = {};
const ATTRS = ['alt', 'aria-label'];
let lang = root.lang === 'en' ? 'en' : 'uk';
const tr = (key) => (lang === 'en' ? EN[key] : UK[key]);

function applyLang() {
  root.lang = lang;
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n;
    if (!(key in UK)) UK[key] = el.textContent;
    const text = tr(key);
    if (text != null) el.textContent = text;
  });
  for (const attr of ATTRS) {
    document.querySelectorAll(`[data-i18n-${attr}]`).forEach((el) => {
      const key = `${attr}:${el.getAttribute(`data-i18n-${attr}`)}`;
      if (!(key in UK)) UK[key] = el.getAttribute(attr);
      const text = lang === 'en' ? EN[el.getAttribute(`data-i18n-${attr}`)] : UK[key];
      if (text != null) el.setAttribute(attr, text);
    });
  }
  syncImages();
  document.getElementById('lang').textContent = lang === 'en' ? 'UA' : 'EN';
  if (release) showRelease(release);
  root.classList.remove('i18n-pending');
}
document.getElementById('lang').addEventListener('click', () => {
  lang = lang === 'en' ? 'uk' : 'en';
  try { localStorage.setItem('consilium-lang', lang); } catch { /* private mode */ }
  applyLang();
});

// Latest release: adds its version, date and size to the page. The buttons work without it,
// through GitHub's permanent link to the latest .dmg.
const mb = (bytes) => `${Math.round(bytes / 1048576)} ${lang === 'en' ? 'MB' : 'МБ'}`;
const date = (iso) => new Date(iso).toLocaleDateString(lang === 'en' ? 'en-US' : 'uk-UA', { day: 'numeric', month: 'long', year: 'numeric' });
let release = null;

function showRelease({ rel, dmg }) {
  const en = lang === 'en';
  const version = rel.tag_name.replace(/^v/, '');
  document.querySelectorAll('[data-dl="dmg"]').forEach((a) => {
    a.href = dmg.browser_download_url;
    a.title = `${dmg.name} · ${mb(dmg.size)}`;
  });
  document.querySelectorAll('[data-release-version]').forEach((el) => {
    el.textContent = `${en ? 'Version' : 'Версія'} ${version} · ${date(rel.published_at)} · ${mb(dmg.size)} · Apple Silicon. ${en ? 'After that, Consilium keeps itself up to date.' : 'Далі Consilium оновлюється сам.'}`;
  });
  document.querySelectorAll('[data-release-meta]').forEach((el) => {
    el.textContent = `${version} · Apple Silicon · ${en ? 'your subscriptions or API keys' : 'ваші підписки або API-ключі'}`;
  });
}

fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } })
  .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
  .then((rel) => {
    const dmg = rel.assets.find((a) => a.name.endsWith('.dmg'));
    if (!dmg) return;
    release = { rel, dmg };
    showRelease(release);
  })
  .catch(() => { /* GitHub did not answer: the page keeps its own texts and links */ });

applyLang();

// Gentle entrance for sections below the fold.
if ('IntersectionObserver' in window) {
  const els = document.querySelectorAll('.row-media, .row-text, .news-card, .band');
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
  }, { rootMargin: '0px 0px -8% 0px' });
  els.forEach((el) => { el.classList.add('reveal'); io.observe(el); });
}

// Screenshot preview: a click on a shot (a button) opens it enlarged over the dimmed page,
// growing out of the shot itself; a click anywhere, the close button or Esc closes it.
{
  const lb = document.getElementById('lightbox');
  const big = lb.querySelector('img');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let from = null;

  // The transform that puts the enlarged image exactly over the small one.
  const fromShot = (shot) => {
    const a = shot.getBoundingClientRect();
    const b = big.getBoundingClientRect();
    const dx = a.left + a.width / 2 - (b.left + b.width / 2);
    const dy = a.top + a.height / 2 - (b.top + b.height / 2);
    return `translate(${dx}px, ${dy}px) scale(${a.width / b.width})`;
  };

  // Everything behind the preview, so that focus and screen readers stay inside it.
  const behind = [...document.body.children].filter((el) => el !== lb);

  const open = async (shot) => {
    from = shot;
    big.src = shot.currentSrc || shot.src;
    big.alt = shot.alt;
    lb.hidden = false;
    behind.forEach((el) => { el.inert = true; });
    document.documentElement.style.overflow = 'hidden';
    try { await big.decode(); } catch (e) { /* show it anyway */ }
    if (!still.matches) {
      big.style.transition = 'none';
      big.style.transform = fromShot(shot);
      big.getBoundingClientRect();
      big.style.transition = '';
    }
    requestAnimationFrame(() => { lb.classList.add('open'); big.style.transform = ''; });
    lb.querySelector('.lb-close').focus({ preventScroll: true });
  };

  const close = () => {
    if (lb.hidden || !lb.classList.contains('open')) return;
    lb.classList.remove('open');
    if (!still.matches && from) big.style.transform = fromShot(from);
    const done = () => {
      lb.hidden = true;
      big.style.transform = '';
      document.documentElement.style.overflow = '';
      behind.forEach((el) => { el.inert = false; });
      if (from) from.closest('button').focus({ preventScroll: true });
    };
    if (still.matches) done(); else setTimeout(done, 320);
  };

  document.querySelectorAll('.hero-shot img, .row-media img, .feat-media img').forEach((shot) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `zoom ${shot.className}`.trim();
    button.setAttribute('aria-haspopup', 'dialog');
    shot.removeAttribute('class');
    shot.replaceWith(button);
    button.append(shot);
    button.addEventListener('click', () => open(shot));
  });
  lb.addEventListener('click', close);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
}
