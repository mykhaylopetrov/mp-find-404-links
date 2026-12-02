<?php
header('Content-Type: application/json; charset=utf-8');
// Anti-spam: same-origin only (було '*' — дозволяв будь-якому сайту спамити API з браузера жертви).
$origin = $_SERVER['HTTP_ORIGIN'] ?? '';
$hostHdr = $_SERVER['HTTP_HOST'] ?? '';
if ($origin !== '') {
    $o = @parse_url($origin);
    if (!empty($o['host']) && strtolower($o['host']) === strtolower(preg_replace('/:\d+$/', '', (string)$hostHdr))) {
        header('Access-Control-Allow-Origin: ' . $origin);
        header('Vary: Origin');
    }
}
header('Access-Control-Allow-Methods: POST, GET, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(200);
    exit;
}

// Disable time limit for long operations
set_time_limit(30);
ini_set('display_errors', 0);
error_reporting(0);

define('CACHE_DIR', __DIR__ . '/cache');
define('CACHE_TTL', 86400 * 7); // 7 днів для кешу сайту
if (!is_dir(CACHE_DIR)) @mkdir(CACHE_DIR, 0775, true);

require_once __DIR__ . '/admin_auth.php';

function cacheKey($host) {
    return preg_replace('/[^a-z0-9\-\.]/i', '_', strtolower($host));
}
function cacheFile($host) {
    return CACHE_DIR . '/site_' . cacheKey($host) . '.json';
}
function cacheGet($host) {
    $file = cacheFile($host);
    if (!is_file($file)) return null;
    $raw = @file_get_contents($file);
    if (!$raw) return null;
    $data = @json_decode($raw, true);
    if (!$data) return null;
    // TTL check
    if (!empty($data['timestamp']) && (time() - $data['timestamp'] > CACHE_TTL)) {
        // expired but keep for reference, mark as stale
        $data['_stale'] = true;
    }
    return $data;
}
function cacheSet($host, $data) {
    $file = cacheFile($host);
    $data['timestamp'] = time();
    $data['host'] = $host;
    @file_put_contents($file, json_encode($data, JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES|JSON_PRETTY_PRINT), LOCK_EX);
    return $data;
}
function cacheClear($host) {
    $file = cacheFile($host);
    if (is_file($file)) @unlink($file);
}
function cacheClearAll() {
    $files = @glob(CACHE_DIR . '/site_*.json');
    $n = 0;
    if ($files) foreach ($files as $f) { @unlink($f); $n++; }
    return $n;
}

// ================= Anti-spam / anti-abuse =================
// Мета: форма публічна без логіну, тому захист легкий, але багатошаровий:
// 1) honeypot + time-trap (бот шле миттєво / заповнює приховане поле),
// 2) rate-limit per IP (не дає спамити/DoS-ити сервер і використовувати його як SSRF-проксі),
// 3) SSRF-guard (блок приватних мереж, localhost, метаданих хмари, нестандартних портів),
// 4) ліміти розміру кешу (не дає забити диск через save_cache).

function getClientIp() {
    // За проксі беремо перший IP з X-Forwarded-For, але валідуємо як IP.
    $xff = $_SERVER['HTTP_X_FORWARDED_FOR'] ?? '';
    if ($xff !== '') {
        $first = trim(explode(',', $xff)[0]);
        if (filter_var($first, FILTER_VALIDATE_IP)) return $first;
    }
    $r = $_SERVER['REMOTE_ADDR'] ?? '0.0.0.0';
    return filter_var($r, FILTER_VALIDATE_IP) ? $r : '0.0.0.0';
}

function rateLimitCheck($action) {
    // Ліміти: [за хвилину, за годину] на один IP.
    // scan_page/check_link мають високі ліміти, бо легітимний скан 500 сторінок = сотні запитів за хвилини.
    static $LIMITS = [
        // parse — точка входу спамерів: строго. scan/check — високі, бо легітимний скан
        // 500 сторінок × 200мс ≈ до ~250 запитів/хв, тому хвилинний ліміт з запасом.
        'parse_sitemap'   => [5, 30],
        'scan_page'       => [300, 5000],
        'check_link'      => [300, 10000],
        'get_cache'       => [60, 1000],
        'save_cache'      => [300, 5000],
        'clear_cache'     => [10, 30],
        'clear_all_cache' => [3, 10],
    ];
    $lim = $LIMITS[$action] ?? [60, 1000];
    $ip = getClientIp();
    $file = CACHE_DIR . '/rl_' . md5($ip) . '.json';
    $now = time();
    $data = [];
    if (is_file($file)) {
        $raw = @file_get_contents($file);
        $d = @json_decode($raw, true);
        if (is_array($d)) $data = $d;
    }
    $hits = isset($data[$action]) && is_array($data[$action]) ? $data[$action] : [];
    // лишаємо лише останню годину
    $hits = array_values(array_filter($hits, function($t) use ($now) { return is_int($t) && ($now - $t) < 3600; }));
    $lastMin = 0;
    $lastHour = count($hits);
    foreach ($hits as $t) { if (($now - $t) < 60) $lastMin++; }
    if ($lastMin >= $lim[0] || $lastHour >= $lim[1]) {
        $retry = 60;
        // приблизний Retry-After: коли вийде найстаріший хіт хвилинного вікна
        if ($lastMin >= $lim[0] && !empty($hits)) {
            $oldestInMin = $now;
            foreach ($hits as $t) { if (($now - $t) < 60 && $t < $oldestInMin) $oldestInMin = $t; }
            $retry = max(5, 60 - ($now - $oldestInMin));
        }
        header('Retry-After: ' . $retry);
        jsonResponse(['success' => false, 'error' => msg('rate_limited'), 'retry_after' => $retry], 429);
    }
    $hits[] = $now;
    $data[$action] = $hits;
    // не роздуваємо файл: максимум 6000 міток на дію
    if (count($data[$action]) > 6000) $data[$action] = array_slice($data[$action], -6000);
    @file_put_contents($file, json_encode($data), LOCK_EX);
}

function isBlockedUrl($url, &$reason = '') {
    if (strlen($url) > 2048) { $reason = 'url too long'; return true; }
    $p = @parse_url($url);
    if (!$p || empty($p['host'])) { $reason = 'no host'; return true; }
    $scheme = strtolower($p['scheme'] ?? '');
    if ($scheme !== 'http' && $scheme !== 'https') { $reason = 'scheme not allowed'; return true; }
    if (!empty($p['user']) || !empty($p['pass'])) { $reason = 'userinfo not allowed'; return true; }
    if (!empty($p['port']) && (int)$p['port'] !== 80 && (int)$p['port'] !== 443) { $reason = 'port not allowed'; return true; }
    $host = strtolower(trim($p['host'], '.'));
    if ($host === '' || strlen($host) > 253) { $reason = 'bad host'; return true; }
    // Локальні / службові імена — завжди блок.
    $blockedNames = ['localhost', 'metadata.google.internal'];
    if (in_array($host, $blockedNames, true)) { $reason = 'local host'; return true; }
    if (preg_match('/\.(local|localhost|internal|lan|home|invalid|test)$/', $host)) { $reason = 'local tld'; return true; }
    if ($host === '169.254.169.254') { $reason = 'cloud metadata'; return true; }
    // Літеральний IP: забороняємо приватні/зарезервовані діапазони.
    if (filter_var($host, FILTER_VALIDATE_IP)) {
        if (!filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE)) {
            $reason = 'private/reserved ip';
            return true;
        }
        return false;
    }
    // Символьне ім'я: резолвимо IPv4 і перевіряємо, куди воно веде (захист від DNS на 127.0.0.1 / 192.168.x).
    // Якщо DNS не резолвиться — не блокуємо тут (fetch і так поверне помилку), щоб не давати false-positive.
    $ip = @gethostbyname($host);
    if ($ip !== $host && filter_var($ip, FILTER_VALIDATE_IP)) {
        if (!filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE)) {
            $reason = 'resolves to private ip';
            return true;
        }
    }
    return false;
}

function validCacheHost($h) {
    // host для ключів кешу: літери/цифри/дефіс/крапка, до 253 символів, без пробілів.
    return (bool)preg_match('/^(?=.{1,253}$)([a-z0-9]([a-z0-9\-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9\-]{0,61}[a-z0-9])?$/i', (string)$h);
}

$input = json_decode(file_get_contents('php://input'), true);
if (!$input) $input = $_POST;
$action = $input['action'] ?? $_GET['action'] ?? '';

// Одна логіка для UK (/) та EN (/en/): мова лише змінює тексти помилок.
$lang = strtolower($input['lang'] ?? $_GET['lang'] ?? 'uk');
if (!in_array($lang, ['uk', 'en'], true)) $lang = 'uk';
$MSG = [
    'need_host' => ['uk' => 'Не вказано host', 'en' => 'Host is required'],
    'need_host_data' => ['uk' => 'Не вказано host або data', 'en' => 'Host or data is required'],
    'need_url' => ['uk' => 'Вкажіть URL сайту', 'en' => 'Enter a site URL'],
    'bad_url' => ['uk' => 'Невірний формат URL', 'en' => 'Invalid URL format'],
    'no_sitemap' => ['uk' => 'Sitemap не знайдено. Перевірте наявність файлу /sitemap.xml на сайті. Спроби: ', 'en' => 'Sitemap not found. Check for /sitemap.xml on the site. Tried: '],
    'need_page' => ['uk' => 'Не вказано URL сторінки', 'en' => 'Page URL is required'],
    'page_fail' => ['uk' => 'Не вдалося завантажити сторінку. Код: ', 'en' => 'Failed to load the page. Code: '],
    'not_html' => ['uk' => 'Не HTML сторінка (', 'en' => 'Not an HTML page ('],
    'need_link' => ['uk' => 'Не вказано URL посилання', 'en' => 'Link URL is required'],
    'unknown' => ['uk' => 'Невідома дія: ', 'en' => 'Unknown action: '],
    'rate_limited' => ['uk' => 'Забагато запитів. Зачекайте трохи і спробуйте знову.', 'en' => 'Too many requests. Please wait a bit and try again.'],
    'blocked_url' => ['uk' => 'Цей URL заборонено перевіряти (локальна/службова адреса).', 'en' => 'This URL is not allowed (local/internal address).'],
    'spam_detected' => ['uk' => 'Виявлено спам. Запит відхилено.', 'en' => 'Spam detected. Request rejected.'],
    'too_fast' => ['uk' => 'Форма надіслана занадто швидко. Спробуйте ще раз.', 'en' => 'Form submitted too fast. Please try again.'],
    'too_large' => ['uk' => 'Дані кешу завеликі. Запит відхилено.', 'en' => 'Cache data is too large. Request rejected.'],
    'bad_host' => ['uk' => 'Невірний host', 'en' => 'Invalid host'],
    'forbidden' => ['uk' => 'Доступ заборонено.', 'en' => 'Forbidden.'],
];
function msg($key) {
    global $MSG, $lang;
    return $MSG[$key][$lang] ?? $MSG[$key]['uk'] ?? $key;
}

function jsonResponse($data, $code = 200) {
    http_response_code($code);
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function normalizeUrl($url) {
    $url = trim($url);
    if (!preg_match('#^https?://#i', $url)) {
        $url = 'https://' . $url;
    }
    $url = rtrim($url, '/');
    return $url;
}

function fetchUrl($url, $useHead = false, $timeout = 10) {
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_MAXREDIRS => 5,
        CURLOPT_TIMEOUT => $timeout,
        CURLOPT_CONNECTTIMEOUT => 8,
        CURLOPT_SSL_VERIFYPEER => false,
        CURLOPT_SSL_VERIFYHOST => false,
        CURLOPT_USERAGENT => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 MP-Find-404-Bot/1.0',
        CURLOPT_HTTPHEADER => [
            'Accept: text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
            'Accept-Language: uk,en;q=0.9,ru;q=0.8',
        ],
        CURLOPT_ENCODING => '',
        CURLOPT_NOBODY => $useHead,
        CURLOPT_HEADER => $useHead,
    ]);
    $body = curl_exec($ch);
    $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $contentType = curl_getinfo($ch, CURLINFO_CONTENT_TYPE);
    $effectiveUrl = curl_getinfo($ch, CURLINFO_EFFECTIVE_URL);
    $error = curl_error($ch);
    curl_close($ch);
    return [
        'code' => $httpCode,
        'body' => $body,
        'content_type' => $contentType,
        'effective_url' => $effectiveUrl,
        'error' => $error
    ];
}

function tryFetchSitemap($sitemapUrl) {
    $res = fetchUrl($sitemapUrl, false, 10);
    if ($res['code'] !== 200 || empty($res['body'])) return false;
    $body = $res['body'];
    // gzip (напр. /sitemap.xml.gz): магічні байти 1F 8B
    if (strlen($body) > 2 && $body[0] === "\x1f" && $body[1] === "\x8b") {
        $decoded = @gzdecode($body);
        if ($decoded) $body = $decoded;
        else return false;
    }
    if ((stripos($body, '<url') !== false || stripos($body, '<sitemap') !== false)) {
        return $body;
    }
    // also try to detect gzip? but simple
    if (strlen($body) > 100) {
        // check if xml
        if (stripos($body, '<?xml') !== false || stripos($body, '<urlset') !== false || stripos($body, '<sitemapindex') !== false) {
            return $body;
        }
    }
    return false;
}

function parseSitemapUrls($xmlContent, &$collected = [], $depth = 0) {
    if ($depth > 3) return; // prevent infinite recursion
    libxml_use_internal_errors(true);
    $xml = simplexml_load_string($xmlContent);
    if (!$xml) return;
    $xml->registerXPathNamespace('ns', 'http://www.sitemaps.org/schemas/sitemap/0.9');
    // Try sitemapindex
    $sitemaps = $xml->xpath('//ns:sitemap | //sitemap');
    if (!empty($sitemaps)) {
        foreach ($sitemaps as $s) {
            $loc = (string)($s->loc ?? $s->children()->loc ?? '');
            if (!$loc) {
                // fallback: try xpath
                $locNodes = $s->xpath('ns:loc | loc');
                if (!empty($locNodes)) $loc = (string)$locNodes[0];
            }
            if ($loc) {
                // fetch nested sitemap with throttling delay server-side? No, fetch quickly
                $nested = tryFetchSitemap($loc);
                if ($nested) {
                    parseSitemapUrls($nested, $collected, $depth + 1);
                }
            }
        }
        return;
    }
    // Regular urlset
    $urls = $xml->xpath('//ns:url | //url');
    if (!empty($urls)) {
        foreach ($urls as $u) {
            $loc = (string)($u->loc ?? '');
            if (!$loc) {
                $locNodes = $u->xpath('ns:loc | loc');
                if (!empty($locNodes)) $loc = (string)$locNodes[0];
            }
            if ($loc) $collected[] = trim($loc);
        }
    } else {
        // Fallback simple: search <loc>
        if (isset($xml->url)) {
            foreach ($xml->url as $u) {
                $collected[] = trim((string)$u->loc);
            }
        }
    }
}

function isShareLink($url, $text = '') {
    $urlL = mb_strtolower($url, 'UTF-8');
    $textL = mb_strtolower($text, 'UTF-8');
    // Прямі share-схеми та підрядки viber/whatsapp/tg всередині URL (в т.ч. зламані https://site/viber://...)
    $shareUrlPatterns = [
        '#viber://#i',
        '#whatsapp://#i',
        '#tg://#i',
        '#skype:#i',
        '#fb-messenger://#i',
        '#intent/tweet#i',
        '#twitter\.com/intent#i',
        '#x\.com/intent#i',
        '#facebook\.com/(sharer|share|dialog/share)#i',
        '#fb\.com/sharer#i',
        '#t\.me/share#i',
        '#telegram\.me/share#i',
        '#api\.whatsapp\.com#i',
        '#wa\.me/#i',
        '#pinterest\.(com|ru)/pin/create#i',
        '#linkedin\.com/(shareArticle|sharing)#i',
        '#reddit\.com/submit#i',
    ];
    foreach ($shareUrlPatterns as $pat) {
        if (preg_match($pat, $urlL)) return true;
    }
    // Текст "Поширити через ..." + share-URL — гарантовано шаринг
    // Пропускаємо лише якщо і текст, і URL вказують на шаринг (щоб не відсікати внутрішні сторінки з подібним текстом)
    if (preg_match('#поширити|поділитися|поделиться|share\s*via|share\s*on#iu', $textL)) {
        if (preg_match('#(intent|sharer|share|forward|send|pin/create|submit|viber|whatsapp|tg://|t\.me)#i', $urlL)) return true;
    }
    // Додатково: якщо URL містить одночасно share-домен та параметри url=... — це шаринг
    if (preg_match('#(twitter|x|facebook|linkedin|pinterest|reddit|whatsapp|telegram|viber)\.#i', $urlL) && strpos($urlL, 'url=') !== false) {
        return true;
    }
    return false;
}

function resolveUrl($href, $baseUrl) {
    $href = trim($href);
    if (empty($href) || $href === '#') return null;
    // Пропускаємо не-http схеми: mailto, tel, javascript, data, blob, ftp, viber, whatsapp, tg, skype тощо.
    // Будь-яка схема виду "scheme:" крім http/https — пропускаємо
    if (preg_match('#^[a-z][a-z0-9+\-.]*:#i', $href) && !preg_match('#^https?://#i', $href)) {
        return null;
    }
    if (strpos($href, '#') === 0) return null;

    // Remove fragment
    $href = explode('#', $href)[0];

    if (preg_match('#^https?://#i', $href)) {
        return $href;
    }
    if (substr($href, 0, 2) === '//') {
        $scheme = parse_url($baseUrl, PHP_URL_SCHEME) ?: 'https';
        return $scheme . ':' . $href;
    }
    $parsedBase = parse_url($baseUrl);
    $scheme = $parsedBase['scheme'] ?? 'https';
    $host = $parsedBase['host'] ?? '';
    $basePath = $parsedBase['path'] ?? '/';
    if (substr($href, 0, 1) === '/') {
        return $scheme . '://' . $host . $href;
    }
    // relative path
    $dir = rtrim(dirname($basePath), '/');
    if ($dir === '.' || $dir === '\\') $dir = '';
    return $scheme . '://' . $host . $dir . '/' . $href;
}

function extractLinks($html, $baseUrl, &$skippedShare = 0) {
    $links = [];
    $skippedShare = 0;
    if (empty($html)) return $links;
    libxml_use_internal_errors(true);
    $doc = new DOMDocument();
    // Ensure UTF-8
    $html = mb_convert_encoding($html, 'HTML-ENTITIES', 'UTF-8');
    @$doc->loadHTML($html, LIBXML_NOERROR | LIBXML_NOWARNING | LIBXML_NOCDATA);
    $xpath = new DOMXPath($doc);
    $nodes = $xpath->query('//a[@href]');
    $baseHost = parse_url($baseUrl, PHP_URL_HOST);
    foreach ($nodes as $node) {
        $href = trim($node->getAttribute('href'));
        $text = trim(preg_replace('/\s+/', ' ', $node->textContent));
        if (mb_strlen($text) > 80) $text = mb_substr($text, 0, 80) . '...';
        $abs = resolveUrl($href, $baseUrl);
        if (!$abs) continue;
        // Validate URL
        if (!filter_var($abs, FILTER_VALIDATE_URL)) continue;
        // Skip anchors, empty, etc
        // Keep http(s) only
        if (!preg_match('#^https?://#i', $abs)) continue;
        // Пропускаємо шаринги "Поширити через ..." — вони дають хибні 404 для бота
        // Причини: viber://, whatsapp://, tg://, twitter.com/intent/tweet тощо повертають 404 при HEAD/GET з сервера,
        // хоча в браузері працюють (потребують кукі/JS/авторизацію або це кастомні схеми)
        if (isShareLink($abs, $text) || isShareLink($href, $text)) {
            $skippedShare++;
            continue;
        }
        // Skip same-page anchor loops? already filtered
        // Deduplicate later
        $links[] = [
            'url' => $abs,
            'text' => $text ?: $abs,
            'raw' => $href
        ];
    }
    return $links;
}

// === ACTIONS ===

// === CACHE ACTIONS ===
if ($action === 'get_cache') {
    rateLimitCheck('get_cache');
    $host = trim($input['host'] ?? $input['site_url'] ?? '');
    if (!$host) jsonResponse(['success'=>false,'error'=>msg('need_host')],400);
    // normalize host
    $p = parse_url(normalizeUrl($host));
    $h = $p['host'] ?? $host;
    if (!validCacheHost($h)) jsonResponse(['success'=>false,'error'=>msg('bad_host')],400);
    $data = cacheGet($h);
    if (!$data) jsonResponse(['success'=>true,'cached'=>false,'host'=>$h]);
    jsonResponse(['success'=>true,'cached'=>true,'data'=>$data]);
}
if ($action === 'save_cache') {
    rateLimitCheck('save_cache');
    $host = trim($input['host'] ?? '');
    $cacheData = $input['data'] ?? null;
    if (!$host || !$cacheData) jsonResponse(['success'=>false,'error'=>msg('need_host_data')],400);
    $p = parse_url(normalizeUrl($host));
    $h = $p['host'] ?? $host;
    if (!validCacheHost($h)) jsonResponse(['success'=>false,'error'=>msg('bad_host')],400);
    // Anti-spam: не даємо забити диск гігантським JSON (бот може слати сміття в save_cache).
    $rawLen = strlen(json_encode($cacheData));
    if ($rawLen > 5 * 1024 * 1024) jsonResponse(['success'=>false,'error'=>msg('too_large')],413);
    if (isset($cacheData['pages']) && is_array($cacheData['pages']) && count($cacheData['pages']) > 20000) jsonResponse(['success'=>false,'error'=>msg('too_large')],413);
    if (isset($cacheData['linksMap']) && is_array($cacheData['linksMap']) && count($cacheData['linksMap']) > 100000) jsonResponse(['success'=>false,'error'=>msg('too_large')],413);
    // Ліміт кількості файлів кешу (захист від спаму тисячами хостів).
    $files = @glob(CACHE_DIR . '/site_*.json');
    if ($files && count($files) > 500 && !is_file(cacheFile($h))) jsonResponse(['success'=>false,'error'=>msg('rate_limited')],429);
    cacheSet($h, $cacheData);
    jsonResponse(['success'=>true,'host'=>$h]);
}
if ($action === 'clear_cache') {
    rateLimitCheck('clear_cache');
    $host = trim($input['host'] ?? $input['site_url'] ?? '');
    if ($host) {
        $p = parse_url(normalizeUrl($host));
        $h = $p['host'] ?? $host;
        if (!validCacheHost($h)) jsonResponse(['success'=>false,'error'=>msg('bad_host')],400);
        cacheClear($h);
        jsonResponse(['success'=>true,'cleared'=>$h]);
    } else {
        jsonResponse(['success'=>false,'error'=>'Не вказано host'],400);
    }
}
if ($action === 'clear_all_cache') {
    // Лише власник сервісу: потрібен секретний admin-токен.
    // Публічної кнопки в інтерфейсі немає; токен передається як admin_token.
    rateLimitCheck('clear_all_cache');
    $provided = (string)($input['admin_token'] ?? $input['admin'] ?? $_GET['admin'] ?? '');
    $expected = mp404_get_admin_token();
    if ($provided === '' || $expected === '' || !hash_equals($expected, $provided)) {
        jsonResponse(['success' => false, 'error' => msg('forbidden')], 403);
    }
    $n = cacheClearAll();
    jsonResponse(['success'=>true,'cleared'=>$n]);
}

if ($action === 'parse_sitemap') {
    rateLimitCheck('parse_sitemap');
    // Honeypot: легітимний JS шле hp='' (приховане поле), бот заповнить — відхиляємо.
    $hp = trim((string)($input['hp'] ?? $input['website'] ?? ''));
    if ($hp !== '') jsonResponse(['success' => false, 'error' => msg('spam_detected')], 400);
    // Time-trap: форма має "пожити" ≥2с перед сабмітом. JS шле ts (ms). Відсутній ts = старий клієнт → пропускаємо.
    if (isset($input['ts']) && is_numeric($input['ts'])) {
        $ageSec = microtime(true) - ((float)$input['ts'] / 1000);
        if ($ageSec >= 0 && $ageSec < 2) jsonResponse(['success' => false, 'error' => msg('too_fast')], 429);
    }
    $siteUrl = trim($input['url'] ?? '');
    if (empty($siteUrl)) jsonResponse(['success' => false, 'error' => msg('need_url')], 400);
    if (strlen($siteUrl) > 512) jsonResponse(['success' => false, 'error' => msg('bad_url')], 400);
    $siteUrl = normalizeUrl($siteUrl);
    $parsed = parse_url($siteUrl);
    if (empty($parsed['host'])) jsonResponse(['success' => false, 'error' => msg('bad_url')], 400);
    // SSRF-guard: не даємо використовувати сервер як проксі для скану внутрішньої мережі.
    $blockReason = '';
    if (isBlockedUrl($siteUrl, $blockReason)) jsonResponse(['success' => false, 'error' => msg('blocked_url')], 403);

    $base = $parsed['scheme'] . '://' . $parsed['host'];
    // also keep port if exists
    if (!empty($parsed['port'])) $base .= ':' . $parsed['port'];

    $candidates = [];
    // Try robots.txt to find sitemap
    $robots = fetchUrl($base . '/robots.txt', false, 8);
    if ($robots['code'] === 200 && $robots['body']) {
        if (preg_match_all('#Sitemap:\s*(\S+)#i', $robots['body'], $m)) {
            foreach ($m[1] as $s) $candidates[] = trim($s);
        }
    }
    // Standard locations (sitemap лишається основним джерелом; краулер — лише fallback на клієнті)
    $candidates[] = $base . '/sitemap.xml';
    $candidates[] = $base . '/sitemap.xml.gz';
    $candidates[] = $base . '/sitemap_index.xml';
    $candidates[] = $base . '/sitemap-index.xml';
    $candidates[] = $base . '/wp-sitemap.xml';
    $candidates[] = $base . '/page-sitemap.xml';
    $candidates[] = $base . '/post-sitemap.xml';
    $candidates[] = $base . '/sitemap1.xml';

    $candidates = array_unique($candidates);
    $foundXml = null;
    $usedSitemapUrl = null;
    foreach ($candidates as $cand) {
        $xml = tryFetchSitemap($cand);
        if ($xml) {
            $foundXml = $xml;
            $usedSitemapUrl = $cand;
            break;
        }
    }

    if (!$foundXml) {
        jsonResponse([
            'success' => false,
            'code' => 'no_sitemap',
            'error' => msg('no_sitemap') . implode(', ', $candidates)
        ], 404);
    }

    $urls = [];
    parseSitemapUrls($foundXml, $urls);
    // If sitemap was index and we parsed nested, ok. If not, try to detect nested even if first was index but parseSitemap already does recursion
    $urls = array_unique(array_filter($urls));
    // Filter only urls from same host? Keep all but prioritize same host
    // Sort
    $urls = array_values($urls);

    // Limit to avoid abuse / hosting block — тепер налаштовується, 500 за замовчуванням
    $totalFound = count($urls);
    $requestedLimit = isset($input['limit']) ? intval($input['limit']) : 500;
    // 0 = без ліміту, інакше clamp 1..20000 для захисту від зловживань
    if ($requestedLimit === 0) {
        $limit = $totalFound; // без ліміту
        $isLimited = false;
    } else {
        $limit = max(1, min(20000, $requestedLimit));
        $isLimited = $totalFound > $limit;
        if ($isLimited) {
            $urls = array_slice($urls, 0, $limit);
        }
    }

    jsonResponse([
        'success' => true,
        'sitemap_url' => $usedSitemapUrl,
        'pages' => $urls,
        'total' => $totalFound,
        'limited' => $totalFound > $limit,
        'limit' => $limit
    ]);
}

if ($action === 'scan_page') {
    rateLimitCheck('scan_page');
    $pageUrl = trim($input['page_url'] ?? $input['url'] ?? '');
    if (empty($pageUrl)) jsonResponse(['success' => false, 'error' => msg('need_page')], 400);
    if (strlen($pageUrl) > 2048) jsonResponse(['success' => false, 'error' => msg('bad_url')], 400);
    $blockReason = '';
    if (isBlockedUrl($pageUrl, $blockReason)) jsonResponse(['success' => false, 'error' => msg('blocked_url')], 403);
    // Small delay server-side to be polite
    usleep(100000); // 100ms
    $res = fetchUrl($pageUrl, false, 12);
    if ($res['code'] >= 400 || $res['error']) {
        // Try again with GET if HEAD was? Actually we did GET. So return error but still provide info
        jsonResponse([
            'success' => false,
            'error' => msg('page_fail') . $res['code'],
            'code' => $res['code']
        ], 200);
    }
    // Check content type is html
    if ($res['content_type'] && stripos($res['content_type'], 'text/html') === false && stripos($res['content_type'], 'application/xhtml') === false) {
        jsonResponse(['success' => true, 'links' => [], 'page_url' => $pageUrl, 'note' => msg('not_html') . $res['content_type'] . ')']);
    }
    $skippedShare = 0;
    $links = extractLinks($res['body'], $pageUrl, $skippedShare);
    // Deduplicate by url
    $uniq = [];
    $seen = [];
    foreach ($links as $l) {
        if (!isset($seen[$l['url']])) {
            $seen[$l['url']] = true;
            $uniq[] = $l;
        }
    }
    jsonResponse([
        'success' => true,
        'page_url' => $pageUrl,
        'links' => $uniq,
        'count' => count($uniq),
        'skipped_share' => $skippedShare
    ]);
}

if ($action === 'check_link') {
    rateLimitCheck('check_link');
    $linkUrl = trim($input['link_url'] ?? $input['url'] ?? '');
    if (empty($linkUrl)) jsonResponse(['success' => false, 'error' => msg('need_link')], 400);
    if (strlen($linkUrl) > 2048) jsonResponse(['success' => false, 'error' => msg('bad_url')], 400);
    $blockReason = '';
    if (isBlockedUrl($linkUrl, $blockReason)) jsonResponse(['success' => false, 'error' => msg('blocked_url')], 403);
    // Шаринги не перевіряємо — вони дають хибні 404
    if (isShareLink($linkUrl)) {
        jsonResponse([
            'success' => true,
            'url' => $linkUrl,
            'code' => 0,
            'is_broken' => false,
            'is_error' => false,
            'skipped' => true,
            'reason' => 'share link skipped',
            'effective_url' => $linkUrl
        ]);
    }
    // Polite delay
    usleep(rand(150000, 350000)); // 150-350ms

    // First try HEAD
    $res = fetchUrl($linkUrl, true, 10);
    $code = $res['code'];
    // Some servers don't support HEAD correctly (напр. marketplace.visualstudio.com віддає 404 на HEAD і 200 на GET), fallback to GET
    if ($code === 405 || $code === 404 || $code === 403 || $code === 429 || $code === 0 || $code === 500 || $code === 502 || $code === 503) {
        $res2 = fetchUrl($linkUrl, false, 10);
        $code = $res2['code'];
        $res = $res2;
    }
    // Also if HEAD returns 200 but we want to be sure, keep it
    $isBroken = ($code === 404);
    // For reporting, also consider 410 Gone as broken? But spec says only 404. We'll report 404 as broken, other 4xx as "problem" but not counted as 404
    jsonResponse([
        'success' => true,
        'url' => $linkUrl,
        'code' => $code,
        'is_broken' => $isBroken,
        'is_error' => $code >= 400,
        'effective_url' => $res['effective_url'] ?? $linkUrl
    ]);
}

jsonResponse(['success' => false, 'error' => msg('unknown') . $action], 400);
