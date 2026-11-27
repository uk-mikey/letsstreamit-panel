<?php
/**
 * LetsStreamIt — ClientExec 6.x server plugin.
 *
 * ClientExec's registered actions map onto the panel's provisioning API:
 *
 *   Create    → create    (idempotent per user package id)
 *   Suspend   → suspend   (stream stopped *and* locked)
 *   UnSuspend → unsuspend
 *   Delete    → terminate (station, media and runtime deleted)
 *   Update    → change    (a package change reaches the panel)
 *
 * Install: copy the `letsstreamit` folder to
 * `<clientexec>/plugins/server/letsstreamit/`, then Settings → Plugins → Servers
 * → LetsStreamIt → configure the server. See README.md.
 *
 * The panel URL and provisioning key live on the *server* (getVariables), while
 * the plan and station options live on the *package* — which is exactly ClientExec's
 * split between plugin variables and package variables.
 */

require_once dirname(__FILE__) . '/LetsStreamItClient.php';

// ClientExec's base class lives at modules/admin/models/ServerPlugin.php; the
// relative depth differs between installs (a custom plugin directory, or the
// standard plugins/server/<name>/ layout), so both are tried.
$lss_base = dirname(__FILE__);
foreach (array('/../../../', '/../../../../') as $lss_up) {
    $lss_file = $lss_base . $lss_up . 'modules/admin/models/ServerPlugin.php';
    if (file_exists($lss_file)) {
        require_once $lss_file;
        break;
    }
}

class PluginLetsstreamit extends ServerPlugin
{
    /**
     * Server-level configuration. `Name` is required by ClientExec; the key is
     * encrypted (`encryptable`) and never displayed again.
     */
    public function getVariables()
    {
        return array(
            'Name' => array(
                'type' => 'hidden',
                'description' => 'Used by ClientExec to show the plugin.',
                'value' => 'LetsStreamIt Radio Hosting',
            ),
            'Panel URL' => array(
                'type' => 'text',
                'description' => 'Your LetsStreamIt panel, e.g. https://radio.example.com (no trailing slash).',
                'value' => '',
            ),
            'API Key' => array(
                'type' => 'password',
                'description' => 'Provisioning key: panel → Admin → Server settings → Provisioning.',
                'value' => '',
                'encryptable' => true,
            ),
            'Plan Code' => array(
                'type' => 'text',
                'description' => 'Default plan: starter, growth, pro, broadcast or enterprise.',
                'value' => 'growth',
            ),
            'Engine' => array(
                'type' => 'text',
                'description' => 'icecast (default) or shoutcast.',
                'value' => 'icecast',
            ),
            'Station Type' => array(
                'type' => 'text',
                'description' => 'audio (default) or video (RTMP / OBS).',
                'value' => 'audio',
            ),
            'AutoDJ' => array(
                'type' => 'yesno',
                'description' => 'Let the station play its media library when nobody is live.',
                'value' => '1',
            ),
            'Delete Account On Delete' => array(
                'type' => 'yesno',
                'description' => 'Also remove the panel account when it owns no other station (never an admin account).',
                'value' => '0',
            ),
        );
    }

    /* ------------------------------------------------------- action wrappers */

    public function doCreate($args)
    {
        $userPackage = new UserPackage($args['userPackageId']);
        $this->create($this->buildParams($userPackage));
        return '';
    }

    public function doSuspend($args)
    {
        $userPackage = new UserPackage($args['userPackageId']);
        $this->suspend($this->buildParams($userPackage));
        return '';
    }

    public function doUnSuspend($args)
    {
        $userPackage = new UserPackage($args['userPackageId']);
        $this->unsuspend($this->buildParams($userPackage));
        return '';
    }

    public function doDelete($args)
    {
        $userPackage = new UserPackage($args['userPackageId']);
        $this->delete($this->buildParams($userPackage));
        return '';
    }

    public function doUpdate($args)
    {
        $userPackage = new UserPackage($args['userPackageId']);
        $this->update($this->buildParams($userPackage));
        return '';
    }

    /* -------------------------------------------------------------- lifecycle */

    /** Create the client account and the station on the panel. */
    public function create($args)
    {
        $client = $this->client($args);
        $payload = array(
            'externalId' => $this->externalId($args),
            'clientEmail' => isset($args['customer']['email']) ? $args['customer']['email'] : '',
            'clientName' => $this->customerName($args),
            'stationName' => $this->stationName($args),
            'domain' => $this->domain($args),
            'package' => $this->plan($args),
            'engine' => $this->engine($args),
            'kind' => $this->kind($args),
            'autodj' => $this->autodj($args),
        );
        if (!empty($args['package']['password'])) {
            $payload['password'] = (string) $args['package']['password'];
        }

        $result = $client->create($payload);
        if (empty($result['ok'])) {
            throw new CE_Exception($this->sentence($result));
        }

        // Remember the station id on the user package so later calls and the
        // client area do not have to guess.
        $station = isset($result['service']['station']) ? $result['service']['station'] : array();
        $this->remember($args, 'LetsStreamIt Station Id', isset($station['id']) ? $station['id'] : '');
        $this->remember($args, 'LetsStreamIt Stream Url', isset($station['streamUrl']) ? $station['streamUrl'] : '');
        return true;
    }

    public function suspend($args)
    {
        $result = $this->client($args)->suspend($this->externalId($args));
        if (empty($result['ok']) && $this->code($result) !== 'not_found') {
            throw new CE_Exception($this->sentence($result));
        }
        return true;
    }

    public function unsuspend($args)
    {
        $result = $this->client($args)->unsuspend($this->externalId($args));
        if (empty($result['ok'])) {
            throw new CE_Exception($this->sentence($result));
        }
        return true;
    }

    public function delete($args)
    {
        $result = $this->client($args)->terminate($this->externalId($args), $this->flag($args, 'Delete Account On Delete'));
        if (empty($result['ok']) && $this->code($result) !== 'not_found') {
            throw new CE_Exception($this->sentence($result));
        }
        return true;
    }

    /** A package change (or an edit) reaches the panel's plan. */
    public function update($args)
    {
        $result = $this->client($args)->change($this->externalId($args), array('package' => $this->plan($args)));
        if (empty($result['ok'])) {
            throw new CE_Exception($this->sentence($result));
        }
        return true;
    }

    /* ------------------------------------------------------------- admin/test */

    /** Settings → Plugins → Servers → Test: is the panel answering our key? */
    public function testConnection($args)
    {
        $result = $this->client($args)->ping();
        if (empty($result['ok'])) {
            throw new CE_Exception($this->sentence($result));
        }
        return true;
    }

    public function validateCredentials($args)
    {
        return $this->testConnection($args);
    }

    /** Which buttons ClientExec offers for this service. */
    public function getAvailableActions($userPackage)
    {
        $params = $this->buildParamsFromPackage($userPackage);
        $result = $this->client($params)->info($this->externalId($params));
        if (empty($result['ok']) && $this->code($result) === 'not_found') {
            return array('Create');
        }
        $status = isset($result['service']['status']) ? $result['service']['status'] : '';
        return $status === 'suspended'
            ? array('UnSuspend', 'Delete')
            : array('Suspend', 'Delete', 'Update');
    }

    /**
     * The "Login" / direct link button. With the real link it mints a one-time
     * sign-in URL; otherwise it returns the panel's own address.
     */
    public function getDirectLink($userPackage, $getRealLink = true, $fromAdmin = false, $isReseller = false)
    {
        $params = $this->buildParamsFromPackage($userPackage);
        if (!$getRealLink) {
            return $this->client($params)->baseUrl();
        }
        $result = $this->client($params)->sso($this->externalId($params));
        if (empty($result['ok']) || empty($result['sso']['url'])) {
            return $this->client($params)->baseUrl() . '/auth/sign-in';
        }
        return (string) $result['sso']['url'];
    }

    /** The "Login to panel" action: hand back a single-use sign-in URL. */
    public function dopanellogin($args)
    {
        $result = $this->client($args)->sso($this->externalId($args));
        if (empty($result['ok']) || empty($result['sso']['url'])) {
            return null;
        }
        return (string) $result['sso']['url'];
    }

    /* ---------------------------------------------------------------- helpers */

    /**
     * `$args['server']['variables']` holds the plugin's own variables, and
     * `$args['server']` the server hostname. Both are read defensively because
     * the wrapper and the raw array differ slightly between actions.
     */
    private function client($args)
    {
        $variables = isset($args['server']['variables']) && is_array($args['server']['variables'])
            ? $args['server']['variables']
            : array();
        $url = $this->var($args, $variables, 'Panel URL', '');
        $key = $this->var($args, $variables, 'API Key', '');
        $client = new LetsStreamIt_Clientexec_Client($url, $key, 'clientexec');
        $problem = $client->misconfigured();
        if ($problem !== null) {
            throw new CE_Exception($problem);
        }
        return $client;
    }

    private function var($args, array $variables, $name, $default)
    {
        if (isset($variables[$name]) && $variables[$name] !== '') {
            return (string) $variables[$name];
        }
        if (isset($args[$name]) && $args[$name] !== '') {
            return (string) $args[$name];
        }
        return $default;
    }

    /** Is this yes/no plugin variable set? */
    private function flag($args, $name)
    {
        $variables = isset($args['server']['variables']) && is_array($args['server']['variables'])
            ? $args['server']['variables']
            : array();
        $value = $this->var($args, $variables, $name, '0');
        return $value === '1' || strtolower($value) === 'yes' || strtolower($value) === 'true';
    }

    private function plan($args)
    {
        $variables = isset($args['server']['variables']) && is_array($args['server']['variables'])
            ? $args['server']['variables']
            : array();
        // A per-package override (the package's own plan variable) wins.
        if (!empty($args['package']['plan'])) {
            return (string) $args['package']['plan'];
        }
        return $this->var($args, $variables, 'Plan Code', 'growth');
    }

    private function engine($args)
    {
        $variables = isset($args['server']['variables']) && is_array($args['server']['variables'])
            ? $args['server']['variables']
            : array();
        return strtolower($this->var($args, $variables, 'Engine', 'icecast')) === 'shoutcast' ? 'shoutcast' : 'icecast';
    }

    private function kind($args)
    {
        $variables = isset($args['server']['variables']) && is_array($args['server']['variables'])
            ? $args['server']['variables']
            : array();
        return stripos($this->var($args, $variables, 'Station Type', 'audio'), 'video') !== false ? 'video' : 'audio';
    }

    private function autodj($args)
    {
        return !$this->flag($args, 'AutoDJ') ? false : true;
    }

    private function customerName($args)
    {
        if (!empty($args['customer']['firstname']) || !empty($args['customer']['lastname'])) {
            return trim(
                (isset($args['customer']['firstname']) ? $args['customer']['firstname'] : '') . ' ' .
                (isset($args['customer']['lastname']) ? $args['customer']['lastname'] : '')
            );
        }
        if (!empty($args['customer']['email'])) {
            return (string) $args['customer']['email'];
        }
        return '';
    }

    /** What the service is called on the panel: its ClientExec domain, else username. */
    private function domain($args)
    {
        foreach (array('domain', 'username') as $key) {
            if (!empty($args['package'][$key])) {
                return strtolower(trim((string) $args['package'][$key]));
            }
        }
        return '';
    }

    private function stationName($args)
    {
        $domain = $this->domain($args);
        return $domain !== '' ? substr($domain, 0, 60) : 'Radio Station';
    }

    /**
     * ClientExec's user package id is stable for the life of the order, which is
     * what makes a retried Create harmless.
     */
    private function externalId($args)
    {
        $id = isset($args['userPackageId']) ? $args['userPackageId'] : (isset($args['package']['id']) ? $args['package']['id'] : '');
        return 'clientexec-' . ($id !== '' ? (int) $id : 'unknown');
    }

    /** Store a value on the user package, when this ClientExec build allows it. */
    private function remember($args, $name, $value)
    {
        if (empty($args['userPackageId']) || !class_exists('UserPackage')) {
            return;
        }
        try {
            $userPackage = new UserPackage($args['userPackageId']);
            if (method_exists($userPackage, 'setCustomField')) {
                $userPackage->setCustomField($name, $value);
                $userPackage->save();
            }
        } catch (Exception $e) {
            // Remembering is a convenience — never fail an order over it.
        }
    }

    private function buildParamsFromPackage($userPackage)
    {
        // Mirrors the sample plugin's buildParams: the package, the customer and
        // the server, in the shape the actions above read.
        $params = array(
            'userPackageId' => method_exists($userPackage, 'getId') ? $userPackage->getId() : null,
            'package' => array(
                'name' => method_exists($userPackage, 'getProductName') ? $userPackage->getProductName() : '',
                'username' => method_exists($userPackage, 'getCustomField') ? $userPackage->getCustomField('User Name') : '',
                'domain' => method_exists($userPackage, 'getCustomField') ? $userPackage->getCustomField('Domain Name') : '',
            ),
            'customer' => array(),
            'server' => array('variables' => array()),
        );
        if (method_exists($userPackage, 'getCustomer')) {
            $customer = $userPackage->getCustomer();
            if (is_object($customer) && method_exists($customer, 'getEmail')) {
                $params['customer']['email'] = $customer->getEmail();
            }
        }
        if (method_exists($userPackage, 'getServer')) {
            $server = $userPackage->getServer();
            if (is_object($server) && method_exists($server, 'getVariables')) {
                $params['server']['variables'] = $server->getVariables();
            }
        }
        return $params;
    }

    /** ClientExec's own sample passes `$changes` into update; keep it available. */
    public function buildParams($userPackage, $changes = array())
    {
        $params = $this->buildParamsFromPackage($userPackage);
        $params['changes'] = $changes;
        return $params;
    }

    private function code($result)
    {
        return isset($result['code']) ? (string) $result['code'] : '';
    }

    private function sentence($result)
    {
        $message = isset($result['error']) ? (string) $result['error'] : 'The panel refused the request.';
        $hint = LetsStreamIt_Clientexec_Client::codeHint($this->code($result));
        return $hint !== '' ? $message . ' ' . $hint : $message;
    }
}
