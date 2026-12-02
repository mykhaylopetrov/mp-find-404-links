<?php
// Admin-only доступ (повне очищення кешу).
// Токен власника: env MP404_ADMIN_TOKEN > admin_token.php > автогенерація.
// admin_token.php лежить у корені проєкту, виконується як PHP (при прямому
// запиті через веб повертає порожню сторінку), у репозиторій не комітиться.

function mp404_get_admin_token() {
    static $token = null;
    if ($token !== null) return $token;

    // 1) Змінна оточення (зручно для хостингу / Docker).
    $env = getenv('MP404_ADMIN_TOKEN');
    if (is_string($env) && strlen(trim($env)) >= 8) {
        $token = trim($env);
        return $token;
    }

    $file = __DIR__ . '/admin_token.php';

    // 2) Файл-токен, створений вручну або автогенерацією.
    if (is_file($file)) {
        $v = @include $file;
        if (is_string($v) && strlen(trim($v)) >= 8) {
            $token = trim($v);
            return $token;
        }
    }

    // 3) Перший запуск: генеруємо випадковий токен і зберігаємо.
    try {
        $gen = bin2hex(random_bytes(16));
    } catch (Throwable $e) {
        $gen = sha1(uniqid((string)mt_rand(), true) . microtime(true));
    }
    @file_put_contents(
        $file,
        "<?php\n// Токен власника для повного очищення кешу. Не комітити, не публікувати.\n// Використання: відкрийте /?admin=" . $gen . " — з'явиться кнопка «Весь кеш».\nreturn '" . $gen . "';\n",
        LOCK_EX
    );
    $token = $gen;
    return $token;
}

function mp404_is_admin() {
    $provided = '';
    if (isset($_GET['admin'])) $provided = (string)$_GET['admin'];
    elseif (isset($_POST['admin_token'])) $provided = (string)$_POST['admin_token'];
    if ($provided === '') return false;
    $token = mp404_get_admin_token();
    if ($token === '' || strlen($provided) < 8) return false;
    return hash_equals($token, $provided);
}
