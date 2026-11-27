<?php
/**
 * LetsStreamIt provisioning client — Blesta copy.
 *
 * One small class, no dependencies, no Composer. It speaks the panel's
 * provisioning API (one JSON endpoint, one key) and nothing else:
 *
 *   POST https://<panel>/api/provisioning
 *   Authorization: Bearer lsi_prov_…
 *   {"action":"create","panel":"blesta","externalId":"blesta-42", …}
 *
 * Every call returns an array:
 *   ['ok' => true,  'message' => '…', 'service' => [...], 'usage' => [...]]
 *   ['ok' => false, 'code' => 'unauthorized', 'error' => 'a sentence to show']
 *
 * `send()` is the only method that touches the network and it is `protected`, so
 * a test can subclass the client and drive every branch without curl or a live
 * panel (see billing/tools/selftest.php).
 *
 * PHP 7.4+ / 8.x.
 */
class LetsStreamIt_Blesta_Client
{
    /** The contract this client was written against. */
    const API_VERSION = 1;

    /** @var string Panel origin, without a trailing slash. */
    private $baseUrl;

    /** @var string Provisioning key (`lsi_prov_…`). */
    private $key;

    /** @var string Tag recorded against every service. */
    private $panel;

    /** @var int Seconds before a call gives up. */
    private $timeout;

    /** @var string|null Last error, for a module log line. */
    private $lastError = null;

    /** @var int Last HTTP status (0 when the request never went out). */
    private $lastHttp = 0;

    public function __construct($baseUrl, $key, $panel = 'blesta', $timeout = 20)
    {
        $this->baseUrl = rtrim(trim((string) $baseUrl), '/');
        $this->key = trim((string) $key);
        $this->panel = trim((string) $panel) !== '' ? trim((string) $panel) : 'blesta';
        $this->timeout = (int) $timeout > 0 ? (int) $timeout : 20;
    }

    public function baseUrl()
    {
        return $this->baseUrl;
    }

    public function panel()
    {
        return $this->panel;
    }

    public function lastError()
    {
        return $this->lastError;
    }

    public function lastHttp()
    {
        return $this->lastHttp;
    }

    public function endpoint()
    {
        return $this->baseUrl . '/api/provisioning';
    }

    /** A missing URL or key — worth catching before an order is placed. */
    public function misconfigured()
    {
        if ($this->baseUrl === '') {
            return 'The panel URL is not set on this module row.';
        }
        if (!preg_match('#^https?://#i', $this->baseUrl)) {
            return 'The panel URL must start with http:// or https://.';
        }
        if ($this->key === '') {
            return 'The provisioning key is not set on this module row.';
        }
        return null;
    }

    public function ping()
    {
        return $this->call('ping');
    }

    public function create(array $params)
    {
        return $this->call('create', $params);
    }

    public function info($externalId)
    {
        return $this->call('info', array('externalId' => $externalId));
    }

    public function suspend($externalId)
    {
        return $this->call('suspend', array('externalId' => $externalId));
    }

    public function unsuspend($externalId)
    {
        return $this->call('unsuspend', array('externalId' => $externalId));
    }

    public function terminate($externalId, $deleteAccount = false)
    {
        return $this->call('terminate', array(
            'externalId' => $externalId,
            'deleteClientAccount' => (bool) $deleteAccount,
        ));
    }

    public function change($externalId, array $params)
    {
        return $this->call('change', array_merge($params, array('externalId' => $externalId)));
    }

    public function usage($externalId)
    {
        return $this->call('usage', array('externalId' => $externalId));
    }

    public function sso($externalId)
    {
        return $this->call('sso', array('externalId' => $externalId));
    }

    /**
     * Perform one action. Never throws — a billing cron that dies on a network
     * blip is worse than one that logs a sentence and tries again.
     */
    public function call($action, array $params = array())
    {
        $this->lastError = null;
        $this->lastHttp = 0;

        $payload = array_merge($params, array('action' => $action, 'panel' => $this->panel));
        $json = json_encode($payload, JSON_UNESCAPED_SLASHES);
        if ($json === false) {
            $this->lastError = 'The request could not be encoded: ' . json_last_error_msg();
            return array('ok' => false, 'code' => 'bad_request', 'error' => $this->lastError);
        }

        $response = $this->send($this->endpoint(), $json, $this->headers());
        $this->lastHttp = isset($response['status']) ? (int) $response['status'] : 0;
        $body = isset($response['body']) ? (string) $response['body'] : '';

        if ($this->lastHttp === 0) {
            $this->lastError = 'The panel could not be reached at ' . $this->baseUrl . '. ' .
                ($this->lastError ? $this->lastError : 'Check the URL, the firewall and the TLS certificate.');
            return array('ok' => false, 'code' => 'network', 'error' => $this->lastError);
        }

        $decoded = json_decode($body, true);
        if (!is_array($decoded)) {
            $this->lastError = 'The panel answered HTTP ' . $this->lastHttp .
                ' but not with JSON — is ' . $this->baseUrl . ' the panel?';
            return array('ok' => false, 'code' => 'bad_response', 'error' => $this->lastError);
        }

        if (empty($decoded['ok'])) {
            $code = isset($decoded['code']) ? (string) $decoded['code'] : 'error';
            $message = isset($decoded['error']) ? (string) $decoded['error'] : 'The panel refused the request.';
            $hint = self::codeHint($code);
            $this->lastError = $hint ? $message . ' ' . $hint : $message;
            return array('ok' => false, 'code' => $code, 'error' => $this->lastError);
        }

        return $decoded;
    }

    /**
     * What to add to a refusal so the person reading the module log knows what
     * to do. The panel's message says what happened; this says why.
     */
    public static function codeHint($code)
    {
        switch ($code) {
            case 'unauthorized':
                return '(The provisioning key on this module row does not match the panel.)';
            case 'not_configured':
                return '(No provisioning key has been created on the panel yet.)';
            case 'disabled':
                return '(Provisioning is paused in the panel\'s admin settings.)';
            case 'not_found':
                return '(This service is not on the panel — add it, or it was terminated.)';
            case 'package_unknown':
                return '(That plan code is not in the panel\'s catalogue.)';
            case 'terminated':
                return '(The service was terminated; re-create it as a new order.)';
            case 'engine':
                return '(The stream engine refused the command — check the panel\'s server log.)';
            case 'network':
                return '(The panel did not answer at all.)';
            default:
                return '';
        }
    }

    private function headers()
    {
        return array(
            'Authorization: Bearer ' . $this->key,
            'Content-Type: application/json',
            'Accept: application/json',
            'User-Agent: LetsStreamIt-Blesta/' . self::API_VERSION . ' (PHP ' . PHP_VERSION . ')',
        );
    }

    /** One HTTP POST. Overridden by the self-test. */
    protected function send($url, $json, array $headers)
    {
        if (function_exists('curl_init')) {
            $curl = curl_init($url);
            curl_setopt($curl, CURLOPT_RETURNTRANSFER, true);
            curl_setopt($curl, CURLOPT_POST, true);
            curl_setopt($curl, CURLOPT_POSTFIELDS, $json);
            curl_setopt($curl, CURLOPT_HTTPHEADER, $headers);
            curl_setopt($curl, CURLOPT_CONNECTTIMEOUT, min(10, $this->timeout));
            curl_setopt($curl, CURLOPT_TIMEOUT, $this->timeout);
            curl_setopt($curl, CURLOPT_FOLLOWLOCATION, false);
            curl_setopt($curl, CURLOPT_SSL_VERIFYPEER, true);
            curl_setopt($curl, CURLOPT_SSL_VERIFYHOST, 2);
            $body = curl_exec($curl);
            $status = (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
            if ($body === false) {
                $this->lastError = 'cURL: ' . curl_error($curl);
                curl_close($curl);
                return array('status' => 0, 'body' => '');
            }
            curl_close($curl);
            return array('status' => $status, 'body' => (string) $body);
        }

        $context = stream_context_create(array(
            'http' => array(
                'method' => 'POST',
                'header' => implode("\r\n", $headers) . "\r\n",
                'content' => $json,
                'timeout' => $this->timeout,
                'ignore_errors' => true,
            ),
            'ssl' => array('verify_peer' => true, 'verify_peer_name' => true),
        ));
        $body = @file_get_contents($url, false, $context);
        if ($body === false) {
            $this->lastError = 'The HTTP stream could not be opened to ' . $url . '.';
            return array('status' => 0, 'body' => '');
        }
        $status = 0;
        if (isset($http_response_header[0]) && preg_match('#\s(\d{3})\s#', $http_response_header[0], $m)) {
            $status = (int) $m[1];
        }
        return array('status' => $status, 'body' => (string) $body);
    }
}
