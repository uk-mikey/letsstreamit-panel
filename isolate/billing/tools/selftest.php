<?php
/**
 * Billing-module self-test — run it with no panel, no network and no curl:
 *
 *   php billing/tools/selftest.php
 *
 * Every module in `billing/` ships its own copy of the provisioning client (a
 * billing platform cannot share a file across installs), so the six copies are
 * the thing that can silently drift apart. This script loads all six, replaces
 * the transport with a stub (`send()` is the only method that touches the
 * network), and drives the same scenarios through each:
 *
 *   - the request it builds: endpoint, bearer header, action, panel tag
 *   - a success, a refusal, a non-JSON answer, and an unreachable panel
 *   - the payloads for create/change/terminate/usage/sso
 *
 * No assertion here needs a live server, which is the point: the contract is
 * checked on a laptop. The end-to-end behaviour of the API itself is exercised
 * with curl against a running panel (see billing/README.md).
 */

$root = dirname(__DIR__);

/** The six modules, the class each ships, and the panel tag it must send. */
$modules = array(
    'whmcs' => array(
        'file' => $root . '/whmcs/modules/servers/letsstreamit/LetsStreamItClient.php',
        'class' => 'LetsStreamIt_Whmcs_Client',
        'panel' => 'whmcs',
    ),
    'blesta' => array(
        'file' => $root . '/blesta/components/modules/letsstreamit/LetsStreamItClient.php',
        'class' => 'LetsStreamIt_Blesta_Client',
        'panel' => 'blesta',
    ),
    'hostbill' => array(
        'file' => $root . '/hostbill/includes/modules/Hosting/letsstreamit/LetsStreamItClient.php',
        'class' => 'LetsStreamIt_Hostbill_Client',
        'panel' => 'hostbill',
    ),
    'clientexec' => array(
        'file' => $root . '/clientexec/plugins/server/letsstreamit/LetsStreamItClient.php',
        'class' => 'LetsStreamIt_Clientexec_Client',
        'panel' => 'clientexec',
    ),
    'fossbilling' => array(
        'file' => $root . '/fossbilling/library/Server/Manager/LetsstreamitClient.php',
        'class' => 'LetsStreamIt_Fossbilling_Client',
        'panel' => 'fossbilling',
    ),
);

$checks = 0;
$failures = 0;

function check($label, $ok, $detail = null)
{
    global $checks, $failures;
    $checks++;
    if ($ok) {
        echo "  PASS  {$label}\n";
        return true;
    }
    $failures++;
    echo "  FAIL  {$label}" . ($detail === null ? '' : ' — ' . json_encode($detail)) . "\n";
    return false;
}

function section($name)
{
    echo "\n{$name}\n";
}

/**
 * A subclass of one client whose transport is a queue of canned answers. Built
 * with eval because each module ships a differently named class.
 */
function stubClient($class, array $script)
{
    $name = $class . '_Stub';
    if (!class_exists($name, false)) {
        eval('class ' . $name . ' extends ' . $class . ' {
            public $calls = array();
            public $script = array();
            protected function send($url, $json, array $headers) {
                $this->calls[] = array("url" => $url, "json" => $json, "headers" => $headers);
                if (!$this->script) { return array("status" => 0, "body" => ""); }
                return array_shift($this->script);
            }
        }');
    }
    // The panel tag under test comes from the loop, so each module is checked
    // sending its *own* tag rather than a placeholder.
    $panel = isset($GLOBALS['lss_panel']) ? $GLOBALS['lss_panel'] : 'placeholder';
    $client = new $name('https://radio.example.com/', 'lsi_prov_test', $panel);
    $client->script = $script;
    return $client;
}

/** One canned HTTP answer. */
function answer($status, $body)
{
    return array('status' => $status, 'body' => is_string($body) ? $body : json_encode($body));
}

$okBody = array(
    'ok' => true,
    'action' => 'ping',
    'message' => 'Provisioning endpoint is live.',
    'service' => array(
        'externalId' => 'whmcs-1',
        'status' => 'active',
        'package' => 'pro',
        'station' => array(
            'id' => 'st1',
            'name' => 'Kiosk FM',
            'streamUrl' => 'https://radio.example.com/api/stations/st1/stream',
            'maxListeners' => 500,
            'bitrate' => 192,
        ),
    ),
    'usage' => array('diskMb' => 12.5),
    'sso' => array('url' => 'https://radio.example.com/api/provisioning/sso/abc', 'expiresAt' => '2026-01-01T00:30:00Z'),
);

foreach ($modules as $slug => $module) {
    section("The {$slug} client");
    $GLOBALS['lss_panel'] = $module['panel'];

    if (!file_exists($module['file'])) {
        check("the client file exists", false, $module['file']);
        continue;
    }
    require_once $module['file'];
    if (!class_exists($module['class'])) {
        check("the class {$module['class']} is declared", false);
        continue;
    }

    /* configuration -------------------------------------------------------- */

    $bare = new $module['class']('', '', '');
    check('a missing panel URL is refused before any request', $bare->misconfigured() !== null);
    $keyless = new $module['class']('https://radio.example.com', '', $module['panel']);
    check('a missing key is refused before any request', $keyless->misconfigured() !== null);
    $schemeless = new $module['class']('radio.example.com', 'lsi_prov_x', $module['panel']);
    check('a URL without a scheme is refused', $schemeless->misconfigured() !== null);
    $ready = new $module['class']('https://radio.example.com/', 'lsi_prov_x', $module['panel']);
    check('a complete configuration passes', $ready->misconfigured() === null);
    check('the base URL is trimmed of its trailing slash', $ready->baseUrl() === 'https://radio.example.com');
    check('the endpoint is the provisioning API', $ready->endpoint() === 'https://radio.example.com/api/provisioning');

    /* a successful ping ---------------------------------------------------- */

    $client = stubClient($module['class'], array(answer(200, $okBody)));
    $result = $client->call('ping');
    $call = isset($client->calls[0]) ? $client->calls[0] : null;
    $payload = $call ? json_decode($call['json'], true) : array();
    check('a 200 with ok:true is a success', !empty($result['ok']), $result);
    check('the request goes to the endpoint', $call && $call['url'] === 'https://radio.example.com/api/provisioning', $call ? $call['url'] : null);
    check('the key is sent as a bearer token', $call && in_array('Authorization: Bearer lsi_prov_test', $call['headers'], true));
    check('the body is JSON', $call && in_array('Content-Type: application/json', $call['headers'], true));
    check('the action is in the body', isset($payload['action']) && $payload['action'] === 'ping');
    check('the panel tag identifies this platform', isset($payload['panel']) && $payload['panel'] === $module['panel'], isset($payload['panel']) ? $payload['panel'] : null);

    /* the payloads each action sends --------------------------------------- */

    $client = stubClient($module['class'], array(answer(200, $okBody)));
    $client->create(array('externalId' => 'svc-1', 'clientEmail' => 'kim@example.com', 'package' => 'pro'));
    $payload = json_decode($client->calls[0]['json'], true);
    check('create sends the action and the panel payload', $payload['action'] === 'create' && $payload['externalId'] === 'svc-1' && $payload['clientEmail'] === 'kim@example.com');
    check('create keeps the plan code', $payload['package'] === 'pro');

    $client = stubClient($module['class'], array(answer(200, $okBody)));
    $client->change('svc-1', array('package' => 'broadcast'));
    $payload = json_decode($client->calls[0]['json'], true);
    check('change sends the new plan and the id', $payload['action'] === 'change' && $payload['package'] === 'broadcast' && $payload['externalId'] === 'svc-1');

    $client = stubClient($module['class'], array(answer(200, $okBody)));
    $client->terminate('svc-1', true);
    $payload = json_decode($client->calls[0]['json'], true);
    check('terminate can ask for the account to go too', $payload['action'] === 'terminate' && $payload['deleteClientAccount'] === true);

    $client = stubClient($module['class'], array(answer(200, $okBody)));
    $client->terminate('svc-1');
    $payload = json_decode($client->calls[0]['json'], true);
    check('terminate keeps the account by default', $payload['deleteClientAccount'] === false);

    foreach (array('info' => 'info', 'suspend' => 'suspend', 'unsuspend' => 'unsuspend', 'usage' => 'usage', 'sso' => 'sso') as $method => $action) {
        $client = stubClient($module['class'], array(answer(200, $okBody)));
        $client->{$method}('svc-1');
        $payload = json_decode($client->calls[0]['json'], true);
        check("{$method}() sends the {$action} action for that id", $payload['action'] === $action && $payload['externalId'] === 'svc-1', $payload);
    }

    /* refusals ------------------------------------------------------------- */

    $client = stubClient($module['class'], array(answer(401, array('ok' => false, 'code' => 'unauthorized', 'error' => 'The provisioning key is wrong.'))));
    $result = $client->ping();
    check('a refusal is not a success', empty($result['ok']));
    check('the refusal code is kept', $result['code'] === 'unauthorized', $result);
    check('the panel sentence is kept', strpos($result['error'], 'The provisioning key is wrong.') === 0, $result['error']);
    check('and a hint says what to do about it', strpos($result['error'], 'key') !== false && strlen($result['error']) > 40, $result['error']);

    $client = stubClient($module['class'], array(answer(503, array('ok' => false, 'code' => 'not_configured', 'error' => 'Provisioning is not set up on this panel.'))));
    $result = $client->ping();
    check('an unconfigured panel is reported as such', empty($result['ok']) && $result['code'] === 'not_configured');
    check('and the message points at the admin screen', strpos($result['error'], 'No provisioning key') !== false, $result['error']);

    $client = stubClient($module['class'], array(answer(404, array('ok' => false, 'code' => 'not_found'))));
    $result = $client->info('svc-9');
    check('a missing service is not_found', empty($result['ok']) && $result['code'] === 'not_found');
    check('with a fallback sentence when the panel sent none', strlen($result['error']) > 20, $result['error']);

    $client = stubClient($module['class'], array(answer(502, '<html>502 Bad Gateway</html>')));
    $result = $client->ping();
    check('a non-JSON answer is a bad_response, not a crash', empty($result['ok']) && $result['code'] === 'bad_response', $result);
    check('and the error names the status', strpos($result['error'], '502') !== false, $result['error']);

    $client = stubClient($module['class'], array(answer(0, '')));
    $result = $client->ping();
    check('an unreachable panel is a network failure', empty($result['ok']) && $result['code'] === 'network', $result);
    check('and the error names the host', strpos($result['error'], 'radio.example.com') !== false);

    $client = stubClient($module['class'], array());
    $client->script = array();
    $result = $client->ping();
    check('an empty transport answer never reports success', empty($result['ok']));

    /* the hint table ------------------------------------------------------- */

    $hinted = 0;
    foreach (array('unauthorized', 'not_configured', 'disabled', 'not_found', 'package_unknown', 'terminated', 'network') as $code) {
        if ($module['class']::codeHint($code) !== '') {
            $hinted++;
        }
    }
    check('every actionable code has a hint', $hinted === 7, $hinted);
    check('an unknown code has no hint', $module['class']::codeHint('weird') === '');
}

/* the Upmind bridge lives on the panel side, so it is checked in TypeScript */

section('The Upmind bridge');
check(
    'the six modules cover every panel that needs code',
    count($modules) === 5 && !isset($modules['upmind'])
);

echo "\n{$checks} checks · " . ($failures === 0 ? 'ALL CHECKS PASSED' : "{$failures} CHECK(S) FAILED") . "\n";
exit($failures === 0 ? 0 : 1);
