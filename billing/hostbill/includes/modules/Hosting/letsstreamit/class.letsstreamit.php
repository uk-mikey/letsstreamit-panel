<?php
/**
 * LetsStreamIt — HostBill hosting module.
 *
 * HostBill calls connect() once with the app's server fields, then the lifecycle
 * methods per service. Each one here is a thin call to the panel's provisioning
 * API:
 *
 *   Create()          → create    (idempotent per service domain)
 *   Suspend()         → suspend   (stream stopped *and* locked)
 *   Unsuspend()       → unsuspend
 *   Terminate()       → terminate (station, media and runtime deleted)
 *   ChangePackage()   → change    (listeners, bitrate, AutoDJ)
 *   AdminInfo()       → usage     (disk, for your own reporting)
 *
 * Install: copy the `letsstreamit` folder into
 * `<hostbill>/includes/modules/Hosting/letsstreamit/`. The class name must match
 * the file name (`class.letsstreamit.php`), which is HostBill's own rule. Then
 * create an **App** of type LetsStreamIt and attach it to a product. See
 * README.md — it also lists what is verified about HostBill's module contract
 * and what is version-sensitive.
 */

require_once dirname(__FILE__) . '/LetsStreamItClient.php';

class letsstreamit extends HostingModule
{
    /**
     * Server fields HostBill renders on the App. `field1` is re-labelled as the
     * provisioning key; `hostname` is the panel URL.
     */
    protected $serverFields = array(
        'hostname' => true,
        'field1' => true,
        'username' => false,
        'password' => false,
        'ip' => false,
        'ssl' => true,
    );

    protected $serverFieldsDescription = array(
        'field1' => 'Provisioning key',
        'hostname' => 'Panel URL',
    );

    /** Product settings: what is sold (stored per product/app connection). */
    protected $options = array(
        'option1' => array(
            'name' => 'Plan code',
            'value' => false,
            'type' => 'input',
            'default' => 'growth',
        ),
        'option2' => array(
            'name' => 'Engine',
            'value' => '0',
            'type' => 'select',
            'default' => array('Icecast', 'Shoutcast DNAS'),
        ),
        'option3' => array(
            'name' => 'Station type',
            'value' => '0',
            'type' => 'select',
            'default' => array('Audio', 'Video (RTMP / OBS)'),
        ),
        'option4' => array(
            'name' => 'AutoDJ',
            'value' => '1',
            'type' => 'check',
            'default' => true,
        ),
        'option5' => array(
            'name' => 'Delete client account on terminate',
            'value' => '0',
            'type' => 'check',
            'default' => false,
        ),
    );

    /**
     * Per-service details. `domain` is what identifies the service on the panel
     * (and is shown to the client), so it is the field that must not be edited
     * after the order is created.
     */
    protected $details = array(
        'option1' => array(
            'name' => 'username',
            'value' => false,
            'type' => 'input',
            'default' => false,
        ),
        'option2' => array(
            'name' => 'password',
            'value' => false,
            'type' => 'input',
            'default' => false,
        ),
        'option3' => array(
            'name' => 'domain',
            'value' => false,
            'type' => 'input',
            'default' => false,
        ),
    );

    /** Which lifecycle commands this module implements. */
    protected $commands = array('Create', 'Suspend', 'Unsuspend', 'Terminate', 'ChangePackage');

    /** The module can be used without a template and has no admin-only surface. */
    protected $info = array(
        'haveuser' => true,
        'havetpl' => false,
        'haveadmin' => false,
        'needauth' => true,
    );

    /** @var LetsStreamIt_Hostbill_Client|null */
    private $client = null;

    /** @var string|null A sentence explaining why the client is unavailable. */
    private $problem = null;

    /* ------------------------------------------------------------ connection */

    /**
     * HostBill calls this before any lifecycle method with the App's server
     * fields: the hostname and our custom `field1` (the provisioning key).
     */
    public function connect($connect)
    {
        $host = '';
        foreach (array('hostname', 'host', 'url') as $key) {
            if (!empty($connect[$key])) {
                $host = (string) $connect[$key];
                break;
            }
        }
        // HostBill may pass a bare hostname; the panel speaks HTTPS.
        if ($host !== '' && !preg_match('#^https?://#i', $host)) {
            $host = 'https://' . $host;
        }
        $key = '';
        foreach (array('field1', 'key', 'api_key', 'accesshash') as $field) {
            if (!empty($connect[$field])) {
                $key = (string) $connect[$field];
                break;
            }
        }

        $client = new LetsStreamIt_Hostbill_Client($host, $key, 'hostbill');
        $problem = $client->misconfigured();
        if ($problem !== null) {
            $this->problem = $problem;
            $this->client = null;
            return false;
        }
        $this->client = $client;
        $this->problem = null;
        return true;
    }

    /** Is the app reachable and is the key accepted? */
    public function TestConnection()
    {
        if (!$this->ready()) {
            return false;
        }
        $result = $this->client->ping();
        if (empty($result['ok'])) {
            $this->fail($result);
            return false;
        }
        $this->addInfo('The panel answered and accepted the key.');
        return true;
    }

    /* ------------------------------------------------------------- lifecycle */

    public function Create()
    {
        if (!$this->ready()) {
            return false;
        }

        $domain = $this->domain();
        $payload = array(
            'externalId' => $this->externalId($domain),
            'clientEmail' => $this->clientEmail(),
            'clientName' => $this->clientName(),
            'stationName' => $this->stationName($domain),
            'domain' => $domain,
            'package' => $this->plan(),
            'engine' => $this->engine(),
            'kind' => $this->kind(),
            'autodj' => $this->option('option4', '1') === '1',
        );
        if ($this->password() !== '') {
            $payload['password'] = $this->password();
        }

        $result = $this->client->create($payload);
        if (empty($result['ok'])) {
            $this->fail($result);
            return false;
        }

        $station = isset($result['service']['station']) ? $result['service']['station'] : array();
        $this->addInfo('Station created on the panel' .
            (!empty($station['streamUrl']) ? ' — listeners use ' . $station['streamUrl'] : '') . '.');
        return true;
    }

    public function Suspend()
    {
        if (!$this->ready()) {
            return false;
        }
        $result = $this->client->suspend($this->externalId($this->domain()));
        // Suspending something that is not on the panel is already satisfied.
        if (empty($result['ok']) && (!isset($result['code']) || $result['code'] !== 'not_found')) {
            $this->fail($result);
            return false;
        }
        $this->addInfo('Stream stopped and the station locked.');
        return true;
    }

    public function Unsuspend()
    {
        if (!$this->ready()) {
            return false;
        }
        $result = $this->client->unsuspend($this->externalId($this->domain()));
        if (empty($result['ok'])) {
            $this->fail($result);
            return false;
        }
        $this->addInfo('Station unlocked — the client can start their stream again.');
        return true;
    }

    public function Terminate()
    {
        if (!$this->ready()) {
            return false;
        }
        $delete = $this->option('option5', '0') === '1';
        $result = $this->client->terminate($this->externalId($this->domain()), $delete);
        if (empty($result['ok']) && (!isset($result['code']) || $result['code'] !== 'not_found')) {
            $this->fail($result);
            return false;
        }
        $this->addInfo('Station deleted.');
        return true;
    }

    public function ChangePackage()
    {
        if (!$this->ready()) {
            return false;
        }
        $result = $this->client->change($this->externalId($this->domain()), array('package' => $this->plan()));
        if (empty($result['ok'])) {
            $this->fail($result);
            return false;
        }
        $this->addInfo('Plan applied on the panel.');
        return true;
    }

    /* ------------------------------------------------------------ admin facts */

    /**
     * Whatever the admin area renders for this service (HostBill calls module
     * "info" hooks variably across versions; returning an array of label => value
     * is the shape its own modules use).
     */
    public function AdminInfo()
    {
        if (!$this->ready()) {
            return array();
        }
        $result = $this->client->info($this->externalId($this->domain()));
        if (empty($result['ok'])) {
            return array('LetsStreamIt' => $this->sentence($result));
        }
        $station = isset($result['service']['station']) ? $result['service']['station'] : array();
        $usage = $this->client->usage($this->externalId($this->domain()));
        return array(
            'Panel status' => isset($result['service']['status']) ? $result['service']['status'] : '',
            'Stream status' => isset($station['status']) ? $station['status'] : '',
            'Plan' => isset($result['service']['package']) ? $result['service']['package'] : '',
            'Listeners allowed' => isset($station['maxListeners']) ? (string) $station['maxListeners'] : '',
            'Bitrate' => isset($station['bitrate']) ? $station['bitrate'] . ' kbps' : '',
            'Listen from' => isset($station['streamUrl']) ? $station['streamUrl'] : '',
            'Media used' => !empty($usage['ok']) && isset($usage['usage']['diskMb'])
                ? $usage['usage']['diskMb'] . ' MB'
                : '',
        );
    }

    /**
     * The client area's "manage" content: a one-time sign-in link so the
     * customer reaches their radio panel without a second password.
     *
     * HostBill's client-area hook is not part of the module contract the README
     * could verify, so this method is optional — if your build does not call it,
     * nothing else changes.
     */
    public function ClientArea()
    {
        if (!$this->ready()) {
            return '';
        }
        $result = $this->client->sso($this->externalId($this->domain()));
        if (empty($result['ok']) || empty($result['sso']['url'])) {
            return '';
        }
        return '<a href="' . htmlspecialchars((string) $result['sso']['url'], ENT_QUOTES, 'UTF-8') .
            '" target="_blank" rel="noopener">Open the radio panel</a> ' .
            '<small>(single use, 30 minutes)</small>';
    }

    /* ---------------------------------------------------------------- helpers */

    /** Is the app configured? Adds the error HostBill shows when it is not. */
    private function ready()
    {
        if ($this->client !== null) {
            return true;
        }
        $this->addError($this->problem !== null ? $this->problem : 'The LetsStreamIt app is not configured.');
        return false;
    }

    /** The per-service domain, else the app-level username as a fallback. */
    private function domain()
    {
        $domain = trim((string) $this->detail('option3'));
        if ($domain !== '') {
            return strtolower($domain);
        }
        $username = trim((string) $this->detail('option1'));
        return $username !== '' ? strtolower($username) : '';
    }

    private function password()
    {
        return (string) $this->detail('option2');
    }

    /**
     * A per-service detail value. HostBill exposes these as
     * `$this->details['optionN']['value']`; the property lookup is defensive
     * because a module can be instantiated before its details are hydrated.
     */
    private function detail($key)
    {
        if (isset($this->details[$key]) && is_array($this->details[$key]) && isset($this->details[$key]['value'])) {
            return $this->details[$key]['value'];
        }
        return '';
    }

    /** A product option value, with a default. */
    private function option($key, $default)
    {
        if (isset($this->options[$key]) && is_array($this->options[$key]) && isset($this->options[$key]['value']) && $this->options[$key]['value'] !== false) {
            return (string) $this->options[$key]['value'];
        }
        return $default;
    }

    private function plan()
    {
        $code = $this->option('option1', 'growth');
        return $code !== '' ? $code : 'growth';
    }

    /** The select options are index-based, matching their 'default' arrays. */
    private function engine()
    {
        $value = $this->option('option2', '0');
        return ($value === '1' || strtolower($value) === 'shoutcast') ? 'shoutcast' : 'icecast';
    }

    private function kind()
    {
        $value = $this->option('option3', '0');
        return ($value === '1' || stripos($value, 'video') !== false) ? 'video' : 'audio';
    }

    private function stationName($domain)
    {
        if ($domain !== '') {
            return substr($domain, 0, 60);
        }
        $name = $this->clientName();
        return $name !== '' ? substr($name . ' Radio', 0, 60) : 'Radio Station';
    }

    /** The client's email, from whichever structure this HostBill build uses. */
    private function clientEmail()
    {
        if (isset($this->client_data) && is_array($this->client_data)) {
            foreach (array('email', 'email_address') as $key) {
                if (!empty($this->client_data[$key])) {
                    return (string) $this->client_data[$key];
                }
            }
        }
        foreach (array('client_email', 'email') as $key) {
            if (!empty($this->{$key})) {
                return (string) $this->{$key};
            }
        }
        return '';
    }

    private function clientName()
    {
        if (isset($this->client_data) && is_array($this->client_data)) {
            $first = isset($this->client_data['firstname']) ? $this->client_data['firstname'] : '';
            $last = isset($this->client_data['lastname']) ? $this->client_data['lastname'] : '';
            $name = trim($first . ' ' . $last);
            if ($name !== '') {
                return $name;
            }
            if (!empty($this->client_data['company'])) {
                return (string) $this->client_data['company'];
            }
        }
        return $this->clientEmail();
    }

    /** The stable id this service is known by on the panel. */
    private function externalId($domain)
    {
        return 'hostbill-' . ($domain !== '' ? $domain : 'unknown');
    }

    /** Report a failure the HostBill way: an error, then false. */
    private function fail($result)
    {
        $this->addError($this->sentence($result));
    }

    private function sentence($result)
    {
        $message = isset($result['error']) ? (string) $result['error'] : 'The panel refused the request.';
        $hint = LetsStreamIt_Hostbill_Client::codeHint(isset($result['code']) ? $result['code'] : '');
        return $hint !== '' ? $message . ' ' . $hint : $message;
    }
}
