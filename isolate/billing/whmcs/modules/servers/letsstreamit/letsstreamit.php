<?php
/**
 * LetsStreamIt — WHMCS server module.
 *
 * Sell LetsStreamIt radio hosting as a WHMCS product. WHMCS drives the whole
 * lifecycle through the functions below, and each one is a thin call to the
 * panel's provisioning API:
 *
 *   CreateAccount   → action: create   (idempotent: a retry never makes a second
 *                                       station for the same WHMCS service)
 *   SuspendAccount  → action: suspend  (stream stopped *and* locked; the customer
 *                                       cannot restart it from their dashboard)
 *   UnsuspendAccount→ action: unsuspend
 *   TerminateAccount→ action: terminate (station and media deleted)
 *   ChangePackage   → action: change    (listeners, bitrate, AutoDJ)
 *   UsageUpdate     → action: usage     (disk for usage billing)
 *   ClientArea      → action: info      (status + a one-time sign-in link)
 *
 * Install: copy the `letsstreamit` folder into `<whmcs>/modules/servers/`, then
 * create a product and choose **LetsStreamIt** as its module. See README.md.
 *
 * PHP 7.4+ / 8.x, no Composer, no dependencies.
 */

if (!defined('WHMCS')) {
    die('This file cannot be accessed directly');
}

require_once __DIR__ . '/LetsStreamItClient.php';

/** How the panel is described in the Module Settings dropdown. */
function letsstreamit_MetaData()
{
    return array(
        'DisplayName' => 'LetsStreamIt Radio Hosting',
        'APIVersion' => '1.1',
        'RequiresServer' => true,
        'DefaultNonSSLPort' => '443',
        'DefaultSSLPort' => '443',
    );
}

/**
 * Module settings, per product. `configoption1..7` arrive under those names in
 * every hook below.
 */
function letsstreamit_ConfigOptions()
{
    return array(
        'Panel URL' => array(
            'Type' => 'text',
            'Size' => '40',
            'Default' => 'https://radio.example.com',
            'Description' => 'This panel\'s address, with no trailing slash.',
        ),
        'Provisioning key' => array(
            'Type' => 'password',
            'Size' => '40',
            'Default' => '',
            'Description' => 'Admin → Server settings → Provisioning → generate key.',
        ),
        'Plan code' => array(
            'Type' => 'text',
            'Size' => '15',
            'Default' => 'growth',
            'Description' => 'A plan code from the panel\'s catalogue (starter, growth, pro, broadcast, enterprise).',
        ),
        'Engine' => array(
            'Type' => 'dropdown',
            'Options' => 'icecast,shoutcast',
            'Default' => 'icecast',
        ),
        'Station type' => array(
            'Type' => 'dropdown',
            'Options' => 'audio,video',
            'Default' => 'audio',
            'Description' => 'Video stations broadcast over RTMP (OBS) instead of Icecast.',
        ),
        'AutoDJ' => array(
            'Type' => 'yesno',
            'Default' => '1',
            'Description' => 'Let the station play its media library when nobody is live.',
        ),
        'Delete the client account on terminate' => array(
            'Type' => 'yesno',
            'Default' => '',
            'Description' => 'Only when the account owns no other station (never touches an admin account).',
        ),
    );
}

/* ---------------------------------------------------------------- helpers */

/** The client from this service's module settings, or a message saying why not. */
function letsstreamit_client($params)
{
    $client = new LetsStreamIt_Whmcs_Client(
        isset($params['configoption1']) ? $params['configoption1'] : '',
        isset($params['configoption2']) ? $params['configoption2'] : '',
        'whmcs'
    );
    $problem = $client->misconfigured();
    return $problem === null ? $client : $problem;
}

/**
 * The id this service is known by on the panel.
 *
 * The WHMCS service id is stable for the life of the order and unique across the
 * install, which is exactly what the API needs to be idempotent — a Create that
 * runs twice returns the same station rather than a second one.
 */
function letsstreamit_external_id($params)
{
    return 'whmcs-' . (int) (isset($params['serviceid']) ? $params['serviceid'] : 0);
}

/** A custom field by name, or '' — used for per-service overrides. */
function letsstreamit_field($params, $name)
{
    if (empty($params['customfields']) || !is_array($params['customfields'])) {
        return '';
    }
    foreach ($params['customfields'] as $key => $value) {
        if (strcasecmp((string) $key, $name) === 0) {
            return trim((string) $value);
        }
    }
    return '';
}

/** The station's display name: a custom field, the order's domain, else the client. */
function letsstreamit_station_name($params)
{
    $field = letsstreamit_field($params, 'Station Name');
    if ($field !== '') {
        return substr($field, 0, 60);
    }
    $domain = isset($params['domain']) ? trim((string) $params['domain']) : '';
    if ($domain !== '') {
        return substr($domain, 0, 60);
    }
    $details = isset($params['clientsdetails']) && is_array($params['clientsdetails'])
        ? $params['clientsdetails']
        : array();
    $name = trim(
        (isset($details['firstname']) ? $details['firstname'] : '') . ' ' .
        (isset($details['lastname']) ? $details['lastname'] : '')
    );
    if ($name === '') {
        $email = isset($details['email']) ? (string) $details['email'] : '';
        $name = $email !== '' ? strstr($email, '@', true) : '';
    }
    return $name !== '' ? substr($name . ' Radio', 0, 60) : 'Radio Station';
}

function letsstreamit_client_email($params)
{
    $details = isset($params['clientsdetails']) && is_array($params['clientsdetails'])
        ? $params['clientsdetails']
        : array();
    return isset($details['email']) ? trim((string) $details['email']) : '';
}

/** The plan: a per-service custom field wins over the product setting. */
function letsstreamit_plan($params)
{
    $field = letsstreamit_field($params, 'Plan');
    if ($field !== '') {
        return $field;
    }
    return isset($params['configoption3']) ? trim((string) $params['configoption3']) : '';
}

/** The create payload for one WHMCS service. */
function letsstreamit_create_payload($params)
{
    $payload = array(
        'externalId' => letsstreamit_external_id($params),
        'clientEmail' => letsstreamit_client_email($params),
        'clientName' => letsstreamit_station_name($params),
        'stationName' => letsstreamit_station_name($params),
        'package' => letsstreamit_plan($params),
        'engine' => (isset($params['configoption4']) && $params['configoption4'] === 'shoutcast') ? 'shoutcast' : 'icecast',
        'kind' => (isset($params['configoption5']) && $params['configoption5'] === 'video') ? 'video' : 'audio',
        'autodj' => !empty($params['configoption6']),
    );
    if (isset($params['domain']) && trim((string) $params['domain']) !== '') {
        $payload['domain'] = trim((string) $params['domain']);
    }
    if (isset($params['password']) && trim((string) $params['password']) !== '') {
        $payload['password'] = (string) $params['password'];
    }
    return $payload;
}

/** One line for the WHMCS module log, with the key kept out of it. */
function letsstreamit_log($action, $request, $response)
{
    if (!function_exists('logModuleCall')) {
        return;
    }
    $safe = is_array($request) ? $request : array();
    unset($safe['password']);
    logModuleCall(
        'letsstreamit',
        $action,
        (string) json_encode($safe),
        (string) json_encode($response),
        isset($response['message']) ? (string) $response['message'] : '',
        array()
    );
}

/** 'success' for WHMCS, or the sentence that explains the refusal. */
function letsstreamit_result($action, $request, $response)
{
    letsstreamit_log($action, $request, $response);
    if (!empty($response['ok'])) {
        return 'success';
    }
    $message = isset($response['error']) ? (string) $response['error'] : 'The panel refused the request.';
    return 'LetsStreamIt: ' . $message;
}

/** Fetch a service snapshot, or null when the panel cannot be reached. */
function letsstreamit_service($client, $externalId)
{
    $res = $client->info($externalId);
    return !empty($res['ok']) && isset($res['service']) ? $res['service'] : null;
}

/* -------------------------------------------------------------- lifecycle */

function letsstreamit_CreateAccount($params)
{
    $client = letsstreamit_client($params);
    if (is_string($client)) {
        return 'LetsStreamIt: ' . $client;
    }
    $payload = letsstreamit_create_payload($params);
    return letsstreamit_result('CreateAccount', $payload, $client->create($payload));
}

function letsstreamit_SuspendAccount($params)
{
    $client = letsstreamit_client($params);
    if (is_string($client)) {
        return 'LetsStreamIt: ' . $client;
    }
    $id = letsstreamit_external_id($params);
    $res = $client->suspend($id);
    // Already suspended (WHMCS sometimes suspends twice) is not a failure.
    if (empty($res['ok']) && isset($res['code']) && $res['code'] === 'not_found') {
        return 'LetsStreamIt: this service is not on the panel — nothing to suspend.';
    }
    return letsstreamit_result('SuspendAccount', array('externalId' => $id), $res);
}

function letsstreamit_UnsuspendAccount($params)
{
    $client = letsstreamit_client($params);
    if (is_string($client)) {
        return 'LetsStreamIt: ' . $client;
    }
    $id = letsstreamit_external_id($params);
    return letsstreamit_result('UnsuspendAccount', array('externalId' => $id), $client->unsuspend($id));
}

function letsstreamit_TerminateAccount($params)
{
    $client = letsstreamit_client($params);
    if (is_string($client)) {
        return 'LetsStreamIt: ' . $client;
    }
    $id = letsstreamit_external_id($params);
    $delete = !empty($params['configoption7']);
    $res = $client->terminate($id, $delete);
    // A service that is already gone is a successful termination.
    if (empty($res['ok']) && isset($res['code']) && $res['code'] === 'not_found') {
        return 'success';
    }
    return letsstreamit_result('TerminateAccount', array('externalId' => $id, 'deleteClientAccount' => $delete), $res);
}

function letsstreamit_ChangePackage($params)
{
    $client = letsstreamit_client($params);
    if (is_string($client)) {
        return 'LetsStreamIt: ' . $client;
    }
    $id = letsstreamit_external_id($params);
    $payload = array('package' => letsstreamit_plan($params));
    return letsstreamit_result('ChangePackage', array_merge($payload, array('externalId' => $id)), $client->change($id, $payload));
}

/**
 * Usage for WHMCS's usage-based billing: media disk in MB.
 *
 * Returning null leaves WHMCS's stored figures alone — a panel that is briefly
 * unreachable must not be reported as "0 MB used".
 */
function letsstreamit_UsageUpdate($params)
{
    $client = letsstreamit_client($params);
    if (is_string($client)) {
        return null;
    }
    $res = $client->usage(letsstreamit_external_id($params));
    if (empty($res['ok']) || !isset($res['usage']['diskMb'])) {
        letsstreamit_log('UsageUpdate', array(), $res);
        return null;
    }
    letsstreamit_log('UsageUpdate', array(), $res);
    return array(
        'diskusage' => (int) round((float) $res['usage']['diskMb']),
        'bwusage' => 0, // the panel bills disk; streams are unmetered by design
    );
}

/* ------------------------------------------------------------ client area */

/**
 * The product page the customer sees under Services → their station. Shows what
 * is on air and hands them a one-time sign-in link, so they never keep a second
 * password for the radio panel.
 */
function letsstreamit_ClientArea($params)
{
    $client = letsstreamit_client($params);
    $vars = array(
        'stationName' => letsstreamit_station_name($params),
        'panelUrl' => is_string($client) ? '' : $client->baseUrl(),
        'loginUrl' => '',
        'status' => 'unknown',
        'listeners' => '',
        'nowPlaying' => '',
        'streamUrl' => '',
        'message' => is_string($client) ? $client : '',
    );
    if (is_string($client)) {
        return array('templatefile' => 'clientarea', 'vars' => $vars);
    }

    $res = $client->info(letsstreamit_external_id($params));
    if (empty($res['ok'])) {
        $vars['message'] = isset($res['error']) ? (string) $res['error'] : 'The panel could not be reached.';
        return array('templatefile' => 'clientarea', 'vars' => $vars);
    }

    if (isset($res['service']['station'])) {
        $station = $res['service']['station'];
        $vars['stationName'] = isset($station['name']) ? (string) $station['name'] : $vars['stationName'];
        $vars['status'] = isset($station['status']) ? (string) $station['status'] : 'unknown';
        $vars['streamUrl'] = isset($station['streamUrl']) ? (string) $station['streamUrl'] : '';
    }
    if (isset($res['service']['status'])) {
        $vars['status'] = $res['service']['status'];
    }
    if (isset($res['nowplaying'])) {
        $np = $res['nowplaying'];
        $vars['nowPlaying'] = isset($np['title']) && $np['title'] !== null ? (string) $np['title'] : '';
        $vars['listeners'] = isset($np['listeners']) && $np['listeners'] !== null ? (string) $np['listeners'] : '';
    }

    // A login link is only worth showing while the service is usable.
    if (!isset($res['service']['status']) || $res['service']['status'] === 'active') {
        $sso = $client->sso(letsstreamit_external_id($params));
        if (!empty($sso['ok']) && isset($sso['sso']['url'])) {
            $vars['loginUrl'] = (string) $sso['sso']['url'];
        }
    }

    return array('templatefile' => 'clientarea', 'vars' => $vars);
}

/** The "Login to Panel" button on the WHMCS service page. */
function letsstreamit_LoginLink($params)
{
    $client = letsstreamit_client($params);
    if (is_string($client)) {
        return '';
    }
    $sso = $client->sso(letsstreamit_external_id($params));
    return !empty($sso['ok']) && isset($sso['sso']['url']) ? (string) $sso['sso']['url'] : '';
}

/* ------------------------------------------------------------ admin area */

/** The read-only facts on the admin service tab. */
function letsstreamit_AdminServicesTabFields($params)
{
    $client = letsstreamit_client($params);
    if (is_string($client)) {
        return array('LetsStreamIt' => htmlspecialchars($client, ENT_QUOTES, 'UTF-8'));
    }
    $res = $client->info(letsstreamit_external_id($params));
    if (empty($res['ok'])) {
        $message = isset($res['error']) ? (string) $res['error'] : 'Unavailable.';
        return array('LetsStreamIt' => htmlspecialchars($message, ENT_QUOTES, 'UTF-8'));
    }

    $station = isset($res['service']['station']) ? $res['service']['station'] : array();
    $usage = $client->usage(letsstreamit_external_id($params));
    $disk = !empty($usage['ok']) && isset($usage['usage']['diskMb']) ? $usage['usage']['diskMb'] . ' MB' : '—';

    $rows = array(
        'Panel' => isset($client) ? $client->baseUrl() : '',
        'Station' => isset($station['name']) ? $station['name'] : '',
        'Panel status' => isset($res['service']['status']) ? $res['service']['status'] : '',
        'Stream status' => isset($station['status']) ? $station['status'] : '',
        'Plan' => isset($res['service']['package']) ? $res['service']['package'] : '',
        'Listeners allowed' => isset($station['maxListeners']) ? (string) $station['maxListeners'] : '',
        'Bitrate' => isset($station['bitrate']) ? $station['bitrate'] . ' kbps' : '',
        'Source' => isset($station['source'])
            ? $station['source']['host'] . ':' . $station['source']['port'] . $station['source']['mount']
            : '',
        'Listen from' => isset($station['streamUrl']) ? $station['streamUrl'] : '',
        'Media used' => $disk,
    );

    $html = '';
    foreach ($rows as $label => $value) {
        $html .= '<tr><td>' . htmlspecialchars((string) $label, ENT_QUOTES, 'UTF-8') . '</td><td>' .
            htmlspecialchars((string) $value, ENT_QUOTES, 'UTF-8') . '</td></tr>';
    }
    return array('LetsStreamIt this service' => '<table class="table table-striped">' . $html . '</table>');
}

/** Buttons that appear on the admin service page. */
function letsstreamit_AdminCustomButtonArray()
{
    return array(
        'Test Connection' => 'TestConnection',
        'Sign-in link' => 'GenerateLoginLink',
        'Suspend Stream' => 'SuspendStream',
        'Unsuspend Stream' => 'UnsuspendStream',
    );
}

function letsstreamit_TestConnection($params)
{
    $client = letsstreamit_client($params);
    if (is_string($client)) {
        return 'LetsStreamIt: ' . $client;
    }
    $res = $client->ping();
    letsstreamit_log('TestConnection', array(), $res);
    if (!empty($res['ok'])) {
        return 'success';
    }
    return 'LetsStreamIt: ' . (isset($res['error']) ? $res['error'] : 'The panel refused the request.');
}

/** Mint a sign-in link and hand it to the admin as a clickable message. */
function letsstreamit_GenerateLoginLink($params)
{
    $client = letsstreamit_client($params);
    if (is_string($client)) {
        return 'LetsStreamIt: ' . $client;
    }
    $res = $client->sso(letsstreamit_external_id($params));
    letsstreamit_log('GenerateLoginLink', array(), $res);
    if (empty($res['ok']) || !isset($res['sso']['url'])) {
        return 'LetsStreamIt: ' . (isset($res['error']) ? $res['error'] : 'No link was returned.');
    }
    return '<a href="' . htmlspecialchars((string) $res['sso']['url'], ENT_QUOTES, 'UTF-8') .
        '" target="_blank" rel="noopener">Open the customer\'s panel (single use, 30 minutes)</a>';
}

function letsstreamit_SuspendStream($params)
{
    return letsstreamit_SuspendAccount($params);
}

function letsstreamit_UnsuspendStream($params)
{
    return letsstreamit_UnsuspendAccount($params);
}
