<?php
// Спільний шаблон головної. Очікує: $t (масив мови), $lang ('uk'|'en').
// Використовується і коренем проєкту, і /en/. Функціонал один: api.php + assets/js/app.js + assets/css/style.css (шляхи через $base).
if (!isset($t) || !isset($lang)) { http_response_code(500); exit('lang missing'); }
$e = function($s){ return htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8'); };
// Базовий URL-шлях проєкту: працює і в корені домену (/), і в підпапці (/mp-find-404-links/).
// UK entry: SCRIPT_NAME=.../index.php → dirname; EN entry: .../en/index.php → dirname(dirname).
// Повне очищення кешу — лише для власника: кнопка «Весь кеш» рендериться
// тільки при валідному ?admin=ТОКЕН (див. admin_auth.php / admin_token.php).
require_once dirname(__DIR__) . '/admin_auth.php';
$isAdmin = mp404_is_admin();
$adminToken = $isAdmin ? mp404_get_admin_token() : '';
$scriptDir = str_replace('\\', '/', dirname($_SERVER['SCRIPT_NAME'] ?? '/'));
$base = ($lang === 'en') ? dirname($scriptDir) : $scriptDir;
if ($base === '/' || $base === '.' || $base === '\\') $base = '';
$base = rtrim($base, '/');
$homeUrl = $base . '/';
$enUrl = $base . '/en/';
$otherLang = ($lang === 'uk') ? 'en' : 'uk';
$otherUrl = ($lang === 'uk') ? $enUrl : $homeUrl;
if ($isAdmin) $otherUrl .= '?admin=' . urlencode($adminToken);
$selfUrl = ($lang === 'uk') ? $homeUrl : $enUrl;
$brandUrl = ($lang === 'en') ? 'https://thepetrov.com/en/' : 'https://thepetrov.com';
$year = date('Y');
$footer = str_replace('{year}', $year, $t['footer']);
// Перехід між мовами не губить сайт: ?site= підставляється в поле вводу.
// Працює разом з localStorage mp404_last_url (див. app.js) — кеш спільний для UK/EN.
$prefillSite = '';
if (!empty($_GET['site'])) {
  $s = trim((string)$_GET['site']);
  if (strlen($s) <= 253 && preg_match('{^[A-Za-z0-9._~:/?#\[\]@!$&\'()*+,;=%-]+$}', $s)) $prefillSite = $s;
}
?>
<!doctype html>
<html lang="<?= $e($t['code']) ?>">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title><?= $e($t['title']) ?></title>
<meta name="description" content="<?= $e($t['desc']) ?>">
<link rel="alternate" hreflang="uk" href="<?= $e($homeUrl) ?>">
<link rel="alternate" hreflang="en" href="<?= $e($enUrl) ?>">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&display=swap" rel="stylesheet">
<link rel="stylesheet" href="<?= $e($base) ?>/assets/css/style.css">
<link rel="icon" href="<?= $e($base) ?>/assets/img/logo-512x512.png">
<style>.hp-field{position:absolute!important;left:-9999px!important;top:auto!important;width:1px!important;height:1px!important;opacity:0!important;pointer-events:none!important}</style>
<script src="https://cdn.jsdelivr.net/npm/xlsx-js-style@1.2.0/dist/xlsx.bundle.js"></script>
</head>
<body>
<header class="header">
  <div class="container">
    <div class="header-inner">
      <div class="logo">
        <div class="logo-mark"><img src="<?= $e($base) ?>/assets/img/logo-512x512.png" alt="<?= $e($t['logo_alt']) ?>"></div>
        <div>
          <div style="line-height:1">MP Find 404 Links | <a href="<?= $e($brandUrl) ?>" target="_blank" rel="noopener">thePetrov.com</a></div>
          <small><?= $e($t['logo_sub']) ?></small>
        </div>
      </div>
      <nav class="nav">
        <span class="badge"><?= $e($t['nav_badge']) ?></span>
        <a href="#how"><?= $e($t['nav_how']) ?></a>
        <span class="lang-switch">
          <?php if ($lang === 'uk'): ?>
            <span class="lang-active">UA</span> | <a id="langLink" href="<?= $e($enUrl) ?>" hreflang="en">EN</a>
          <?php else: ?>
            <a id="langLink" href="<?= $e($homeUrl) ?>" hreflang="uk">UA</a> | <span class="lang-active">EN</span>
          <?php endif; ?>
        </span>
      </nav>
    </div>
  </div>
</header>

<main class="container">
  <section class="hero">
    <div class="hero-grid">
      <div>
        <h1 class="h1"><?= $e($t['h1_a']) ?> <span style="background:linear-gradient(90deg,#2563eb,#06b6d4);-webkit-background-clip:text;-webkit-text-fill-color:transparent">404</span> <?= $e($t['h1_b']) ?></h1>
        <p class="lead"><?= $t['lead'] ?></p>

        <div class="card card-pad">
          <form id="scanForm" autocomplete="off" novalidate>
            <label class="form-label" for="siteUrl"><?= $e($t['form_label']) ?></label>
            <div class="input-row">
              <div class="input-wrap">
                <span class="input-icon" aria-hidden="true">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/><path d="M8 11h6"/><path d="M11 8v6"/></svg>
                </span>
                <input id="siteUrl" class="input" type="text" placeholder="<?= $e($t['site_placeholder']) ?>" value="<?= $e($prefillSite) ?>" required spellcheck="false" inputmode="url" maxlength="253" autocomplete="url">
              </div>
              <!-- Anti-spam honeypot: люди не бачать і не заповнюють, боти заповнюють. Перевірка в api.php (hp) + time-trap (form_ts). -->
              <input type="text" id="website" name="website" class="hp-field" tabindex="-1" autocomplete="off" aria-hidden="true" spellcheck="false">
              <input type="hidden" id="formTs" name="form_ts" value="">
              <button id="scanBtn" class="btn btn-primary" type="submit">
                <span id="scanBtnText"><?= $e($t['submit']) ?></span>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>
              </button>
            </div>

            <div class="controls">
              <label class="control" title="<?= $e($t['delay_tip']) ?>">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                <?= $e($t['delay_label']) ?>
                <select id="delay">
                  <option value="200"><?= $e($t['delay_02']) ?></option>
                  <option value="350" selected><?= $e($t['delay_035']) ?></option>
                  <option value="600"><?= $e($t['delay_06']) ?></option>
                  <option value="1000"><?= $e($t['delay_10']) ?></option>
                </select>
              </label>
              <label class="control has-info" title="<?= $e($t['limit_tip']) ?>">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7 8h10M7 12h10M7 16h10"/></svg>
                <?= $e($t['limit_label']) ?>
                <select id="pageLimit">
                  <option value="500" selected><?= $e($t['limit_500']) ?></option>
                  <option value="1000"><?= $e($t['limit_1000']) ?></option>
                  <option value="2000"><?= $e($t['limit_2000']) ?></option>
                  <option value="5000"><?= $e($t['limit_5000']) ?></option>
                  <option value="10000"><?= $e($t['limit_10000']) ?></option>
                  <option value="0"><?= $e($t['limit_none']) ?></option>
                </select>
                <span class="info-tip" tabindex="0" role="img" aria-label="<?= $e($t['limit_why']) ?>" data-tip="<?= $e($t['limit_why_tip']) ?>">?</span>
              </label>
              <label class="control has-info">
                <input type="checkbox" id="skipExternal">
                <?= $e($t['only_internal']) ?>
                <span class="info-tip" tabindex="0" role="img" aria-label="<?= $e($t['only_internal_tip_label']) ?>" data-tip="<?= $e($t['only_internal_tip']) ?>">?</span>
              </label>
              <button type="button" id="btnClear" class="btn btn-ghost btn-sm"><?= $e($t['btn_clear']) ?></button>
              <button type="button" id="btnClearCache" class="btn btn-ghost btn-sm" title="<?= $e($t['btn_clear_cache_title']) ?>" style="display:none"><?= $e($t['btn_clear_cache']) ?></button>
              <?php if ($isAdmin): ?>
              <button type="button" id="btnClearAllCache" class="btn btn-ghost btn-sm" title="<?= $e($t['btn_clear_all_title']) ?>" style="display:none"><?= $e($t['btn_clear_all']) ?></button>
              <?php endif; ?>
            </div>
            <div id="cacheInfo" style="display:none"></div>
            <div class="option-info" id="internalInfo">
              <strong><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#2563eb" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg> <?= $e($t['internal_title']) ?></strong>
              <div><?= $t['internal_when_off'] ?></div>
              <ul>
                <li><?= $t['internal_in'] ?></li>
                <li><?= $t['internal_out'] ?></li>
              </ul>
              <div style="margin-top:6px;color:#475569"><?= $t['internal_when'] ?></div>
            </div>

            <div class="hint">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#64748b" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>
              <span><?= $e($t['hint_l']) ?> <b id="delayHint"><?= $e($t['delay_hint_init']) ?></b><?= $e($t['hint_r']) ?> <a href="#" data-demo="https://example.com">example.com</a>, <a href="#" data-demo="https://www.wikipedia.org">wikipedia.org</a></span>
            </div>
            <div id="sitemapInfo"></div>
          </form>
        </div>

        <div class="progress-wrap" id="progressWrap">
          <div class="card progress-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px;flex-wrap:wrap">
              <div class="progress-title" style="font-weight:800;display:flex;align-items:center;gap:8px"><span class="pulse" aria-hidden="true"></span> <span id="stepText"><?= $e($t['waiting']) ?></span></div>
              <button type="button" id="btnStop" class="btn btn-danger btn-sm" style="display:none"><?= $e($t['stop_btn']) ?></button>
            </div>
            <div class="progress-head">
              <div style="font-size:12px;font-weight:700;color:#64748b;letter-spacing:.04em;text-transform:uppercase"><?= $e($t['phase_pages']) ?></div>
              <div class="progress-pct" id="pctPages">0%</div>
            </div>
            <div style="font-size:12px;font-weight:700;color:#64748b;margin-bottom:6px;letter-spacing:.04em;text-transform:uppercase"><?= $e($t['phase_pages']) ?></div>
            <div class="bar"><i id="barPages"></i></div>

            <div class="progress-head" style="margin-top:14px">
              <div style="font-size:12px;font-weight:700;color:#64748b;letter-spacing:.04em;text-transform:uppercase"><?= $e($t['phase_links']) ?></div>
              <div class="progress-pct" id="pctLinks">0%</div>
            </div>
            <div class="bar"><i id="barLinks"></i></div>

            <div class="status-grid">
              <div class="stat"><div class="n" id="statPages">0</div><div class="l"><?= $e($t['stat_pages']) ?></div></div>
              <div class="stat"><div class="n" id="statLinks">0</div><div class="l"><?= $e($t['stat_links']) ?></div></div>
              <div class="stat"><div class="n" id="statChecked">0</div><div class="l"><?= $e($t['stat_checked']) ?></div></div>
              <div class="stat"><div class="n" id="statBroken">0</div><div class="l"><?= $e($t['stat_broken']) ?></div></div>
            </div>

            <div id="log" class="log"></div>
          </div>
        </div>

        <div class="results card" id="results">
          <div style="padding:18px 18px 0;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
            <h2 style="margin:0;font-size:18px;letter-spacing:-.02em"><?= $e($t['results_title']) ?></h2>
            <div class="exports">
              <button id="btnExcel" class="btn btn-primary btn-sm" style="background:#107c41;box-shadow:none"><?= $e($t['btn_excel']) ?></button>
              <button id="btnCsv" class="btn btn-ghost btn-sm"><?= $e($t['btn_csv']) ?></button>
            </div>
          </div>
          <div style="padding:14px 18px 18px">
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th style="min-width:280px"><?= $e($t['th_broken']) ?></th>
                    <th><?= $e($t['th_code']) ?></th>
                    <th style="min-width:260px"><?= $e($t['th_source']) ?></th>
                  </tr>
                </thead>
                <tbody id="resultsBody"></tbody>
              </table>
              <div id="emptyOk" class="empty" style="display:none">
                <strong><?= $e($t['empty_ok_t']) ?></strong>
                <?= $e($t['empty_ok_d']) ?>
              </div>
              <div id="emptyNone" class="empty" style="display:none">
                <strong><?= $e($t['empty_none_t']) ?></strong>
                <?= $e($t['empty_none_d']) ?>
              </div>
            </div>
          </div>
        </div>
      </div>

      <aside>
        <div class="sitemap-demo">
          <div style="font-weight:900;letter-spacing:-.02em;margin-bottom:6px"><?= $e($t['how_title']) ?></div>
          <ol style="margin:0;padding-left:18px;color:#334155;font-size:14px;line-height:1.7">
            <li><?= $t['how_s1'] ?></li>
            <li><?= $t['how_s2'] ?></li>
            <li><?= $t['how_s3'] ?></li>
            <li><?= $t['how_s4'] ?></li>
            <li><?= $t['how_s5'] ?></li>
          </ol>
          <div class="kpis">
            <div class="kpi"><strong id="kpiLimit">500</strong><span><?= $e($t['kpi_pages']) ?></span></div>
            <div class="kpi"><strong>1</strong><span><?= $e($t['kpi_thread']) ?></span></div>
            <div class="kpi"><strong>HEAD</strong><span><?= $e($t['kpi_head']) ?></span></div>
          </div>
          <div style="margin-top:14px;background:#eff6ff;border:1px solid #dbeafe;border-radius:12px;padding:12px;font-size:13px;color:#1e3a8a">
            <?= $t['anti_block'] ?>
          </div>
        </div>

        <div id="how" class="card" style="margin-top:16px;padding:18px">
          <div style="font-weight:800;margin-bottom:8px"><?= $e($t['what_title']) ?></div>
          <ul style="margin:0;padding-left:18px;color:#475569;font-size:14px;line-height:1.7">
            <li><?= $t['what_i1'] ?></li>
            <li><?= $t['what_i2'] ?></li>
            <li><?= $t['what_i3'] ?></li>
            <li><?= $t['what_i4'] ?></li>
          </ul>
          <div style="margin-top:14px;background:#fff7ed;border:1px solid #fed7aa;border-radius:12px;padding:12px">
            <div style="font-weight:800;font-size:13px;color:#9a3412;display:flex;align-items:center;gap:6px"><?= $e($t['opt_title']) ?></div>
            <div style="font-size:13px;color:#7c2d12;line-height:1.6;margin-top:6px">
              <?= $t['opt_off'] ?>
            </div>
            <div style="font-size:12px;color:#9a3412;margin-top:6px;background:#fffbeb;border:1px dashed #fcd34d;border-radius:8px;padding:6px 8px"><?= $t['opt_note'] ?></div>
          </div>
        </div>

        <div class="card" style="margin-top:16px;padding:16px;display:flex;gap:12px;align-items:center">
          <div style="width:38px;height:38px;border-radius:10px;background:#f1f5f9;display:grid;place-items:center">🛡️</div>
          <div style="font-size:13px;line-height:1.4"><b><?= $e($t['delicate_t']) ?></b><br><span style="color:#64748b"><?= $e($t['delicate_d']) ?></span></div>
        </div>
      </aside>
    </div>
  </section>

  <section class="faq" aria-label="<?= $e($t['faq_title']) ?>">
    <h2 style="margin:26px 0 4px;font-size:22px;letter-spacing:-.02em"><?= $e($t['faq_title']) ?></h2>
    <?php foreach ($t['faq'] as $item): ?>
    <details>
      <summary><?= $e($item['q']) ?></summary>
      <p><?= $e($item['a']) ?></p>
    </details>
    <?php endforeach; ?>
  </section>
</main>

<script type="application/ld+json">
<?= json_encode(['@context' => 'https://schema.org', '@type' => 'FAQPage', 'mainEntity' => array_map(function($item){
  return ['@type' => 'Question', 'name' => $item['q'], 'acceptedAnswer' => ['@type' => 'Answer', 'text' => $item['a']]];
}, $t['faq'])], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT) ?>
</script>

<footer class="footer">
  <div class="container">
    <div class="footer-grid">
      <div><?= $e($footer) ?></div>
      <div><a href="<?= $e($brandUrl) ?>" target="_blank" rel="noopener">thePetrov.com</a></div>
    </div>
  </div>
</footer>

<script>
  window.APP_LANG = <?= json_encode($lang) ?>;
  window.API_URL = <?= json_encode($base . '/api.php', JSON_UNESCAPED_SLASHES) ?>;
  window.LANG_URL = <?= json_encode($otherUrl, JSON_UNESCAPED_SLASHES) ?>;
  window.DELAY_UNIT = <?= json_encode($t['delay_unit']) ?>;
  window.I18N = <?= json_encode($t['js'], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) ?>;
  window.ADMIN_TOKEN = <?= json_encode($isAdmin ? $adminToken : '', JSON_UNESCAPED_SLASHES) ?>;
  window.IS_ADMIN = <?= $isAdmin ? 'true' : 'false' ?>;
</script>
<script src="<?= $e($base) ?>/assets/js/app.js"></script>
<script>
  // sync hint
  const d=document.getElementById('delay'), h=document.getElementById('delayHint');
  if(d&&h){ const u=(window.DELAY_UNIT||'с'); d.addEventListener('change',()=> h.textContent = (parseInt(d.value)/1000).toFixed(2)+' '+u); }
</script>
</body>
</html>
